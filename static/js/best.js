// Finds the best game a chess.com player ever won.
// Every win gets a fast check first; the strongest few then get a full review and are ranked on that.
import { Pool, terminalScore } from './engine.js';
import { chanceFor, winChance, moveAccuracy, gameAccuracy, sacrifice } from './analysis.js';
import { reviewKey, reviewOptions, rateGame, reportOn } from './review.js';
import { readPgn } from './tree.js';
import { api } from './explorer.js';
import { settings, slimResults } from './store.js';

const MIN_PLIES = 30, FINALISTS = 15, SHOWN = 5;
const METHOD = 'steady-2:', SCAN = 'steady-2'; // change it when finalists are judged differently, so old results aren't mixed in
const BATCH = 60;
const FAST = { depth: 10, nodes: 30000, multipv: 1 };

export const loadBest = async user => (await api('/api/best', { user })).best;
import { saveBest as keepBest } from './web.js';
async function saveBest(data) { keepBest(data); }

// Accuracy leads. Brilliant and great moves, a long fight and a stronger opponent add to it, blunders cost.
function gameScore({ accuracy, brilliant = 0, great = 0, blunder = 0, contested, gap }) {
  return accuracy + Math.min(9, brilliant * 3) + Math.min(4, great) - blunder * 2
    + Math.min(6, contested / 4) + Math.max(-3, Math.min(3, gap / 75));
}
// Moves made while the game could still go either way. An accurate win is worth more if it had to be earned.
const contestedMoves = (main, color) => main.slice(1).filter(n => {
  const chance = n.move.color === color && chanceFor(n.parent.eval.lines[0], color);
  return chance > 0.1 && chance < 0.92;
}).length;

const idOf = game => game.url.split('/').pop();
const plies = pgn => (pgn.split(/\n\s*\n/).slice(1).join(' ').replace(/\{[^}]*\}/g, '').match(/(^|\s)[KQRBNa-hO]\S*/g) || []).length;

export class BestSearch {
  // onStep: ({text, part}) while working. onDone: the finished data. onFail: an error.
  constructor(user, handlers) { Object.assign(this, { user, ...handlers, pool: new Pool(settings.engine, { big: true }) }); }

  cancel() {
    this.stopped = true;
    this.pool.quit();
  }
  say(text, part) { if (!this.stopped) this.onStep({ text, part }); }

  async run() {
    try {
      const data = await loadBest(this.user) || { user: this.user.toLowerCase(), scans: {}, top: [] };
      if (data.scanMethod !== SCAN) Object.assign(data, { scans: {}, scanMethod: SCAN });
      const games = await this.readProfile();
      if (this.stopped) return;
      const won = games.filter(g => g.rules === 'chess' && !/\[SetUp "1"\]/.test(g.pgn) && g[this.side(g)].result === 'win');
      const wins = won.filter(g => plies(g.pgn) >= MIN_PLIES);
      Object.assign(data, { games: games.length, won: won.length });
      await this.scan(wins.filter(g => data.scans[idOf(g)] === undefined), data);
      if (this.stopped) return;
      await this.finals(wins, data);
      if (this.stopped) return;
      data.date = Date.now();
      await saveBest(data);
      this.pool.quit();
      this.onDone(data);
    } catch (error) {
      if (!this.stopped) { this.cancel(); this.onFail(error); }
    }
  }
  side(game) { return game.white.name.toLowerCase() === this.user.toLowerCase() ? 'white' : 'black'; }

  async readProfile() {
    const games = [];
    for (let skip = 0; skip !== null && !this.stopped;) {
      this.say(`Reading the profile, ${games.length.toLocaleString('en')} games so far`, 0);
      const page = await api('/api/games', { user: this.user, months: 6, skip });
      games.push(...page.games);
      skip = page.next;
    }
    return games;
  }

  async scan(todo, data) {
    this.share = todo.length / (todo.length + 250); // how much of the progress bar the quick checks get
    let done = 0;
    for (let from = 0; from < todo.length; from += BATCH) {
      const games = [];
      for (const game of todo.slice(from, from + BATCH)) {
        try { games.push({ game, main: readPgn(game.pgn).main }); }
        catch { data.scans[idOf(game)] = null; }
        await new Promise(r => setTimeout(r)); // keep the page responsive
      }
      const left = games.map(g => g.main.length);
      const results = await this.pool.review(games.map(g => g.main.map(n => n.fen)), FAST, (g, i, result) => {
        games[g].main[i].eval = result;
        if (!--left[g]) this.say(`Checking win ${++done} of ${todo.length}`, done / todo.length * this.share);
      });
      if (!results) return;
      for (const { game, main } of games) data.scans[idOf(game)] = this.fastScore(game, main);
      // Progress is kept, so leaving the page doesn't throw the work away.
      await saveBest(data);
    }
  }

  fastScore(game, main) {
    const color = this.side(game)[0];
    // Wins on time or by a walkover from a lost position don't count.
    if (chanceFor(main.at(-1).eval.lines[0], color) < 0.6) return null;
    let blunder = 0, brilliant = 0;
    const moves = main.slice(1).map(n => {
      const mover = n.move.color, best = n.parent.eval.lines[0], top = chanceFor(best, mover);
      const isBest = best.pv[0] === n.uci, reached = chanceFor(n.eval.lines[0], mover);
      const loss = isBest ? 0 : Math.max(0, top - reached);
      if (mover === color) {
        if (loss >= 0.2) blunder++;
        if (loss < 0.02 && top > 0.45 && top < 0.95 && sacrifice(n.move).value >= 2) brilliant++;
      }
      return { color: mover, accuracy: moveAccuracy(loss), white: winChance(n.eval.lines[0]) };
    });
    const score = gameScore({ accuracy: gameAccuracy(moves, color), brilliant: Math.min(2, brilliant), blunder, contested: contestedMoves(main, color), gap: this.gap(game) });
    return Math.round(score * 10) / 10;
  }
  gap(game) {
    const me = this.side(game), other = me === 'white' ? 'black' : 'white';
    return (game[other].rating || 0) - (game[me].rating || 0);
  }

  // All finalists are reviewed at the same time.
  async finals(wins, data) {
    const ranked = wins.filter(g => data.scans[idOf(g)] != null).sort((a, b) => data.scans[idOf(b)] - data.scans[idOf(a)]).slice(0, FINALISTS);
    const standing = wins.filter(g => !ranked.includes(g) && data.top.some(t => t.id === idOf(g)));
    const top = [], jobs = [], reviewed = data.reviewed ||= {}; // id -> key, so a later search only does new finalists
    for (const game of [...ranked, ...standing]) {
      const { main, headers } = readPgn(game.pgn), key = METHOD + reviewKey(main), id = idOf(game);
      const known = data.top.find(t => t.id === id && t.method === METHOD && METHOD + t.reviewKey === key);
      if (known) top.push(known);
      else if (reviewed[id] !== key) jobs.push({ game, main, headers, key });
    }
    if (jobs.length) {
      const total = jobs.reduce((n, j) => n + j.main.length, 0), left = jobs.map(j => j.main.length);
      const many = jobs.length === 1 ? 'the new finalist' : `${jobs.length} finalists at once`;
      let done = 0;
      const report = () => this.say(`Reviewing ${many}, ${Math.round(done / total * 100)}%`, this.share + (1 - this.share) * done / total);
      report();
      const results = await this.pool.review(jobs.map(j => j.main.map(n => n.fen)), { ...reviewOptions(), together: true }, (j, i, result) => {
        jobs[j].main[i].eval = result;
        done++;
        report();
      });
      if (!results) return;
      for (const [j, job] of jobs.entries()) {
        rateGame(job.main);
        top.push({ ...this.summary(job.game, job.main, job.headers), method: METHOD, reviewKey: reviewKey(job.main), results: slimResults(results[j]) });
        reviewed[idOf(job.game)] = job.key;
      }
    }
    data.top = top.sort((a, b) => b.score - a.score).slice(0, SHOWN);
  }

  summary(game, main, headers) {
    const me = this.side(game), other = me === 'white' ? 'black' : 'white', color = me[0];
    const report = reportOn(main, { w: game.white.rating, b: game.black.rating })[color];
    const count = cls => report.counts[cls]?.length || 0;
    const counts = Object.fromEntries(['brilliant', 'great', 'chance', 'blunder'].map(c => [c, count(c)]));
    const key = report.counts.brilliant?.at(-1) || report.counts.great?.at(-1) || main.at(-1);
    return {
      id: idOf(game), url: game.url, end: game.end, timeClass: game.timeClass, me, rating: game[me].rating,
      opponent: { name: game[other].name, rating: game[other].rating }, ending: headers.Termination || '',
      accuracy: report.accuracy, elo: report.elo, counts, moves: Math.ceil((main.length - 1) / 2),
      opening: main.at(-1).opening?.name || '', mate: !!terminalScore(main.at(-1).fen)?.winner,
      key: { fen: key.fen, from: key.move.from, to: key.move.to, san: key.move.san, ply: key.ply, cls: key.rating?.cls || null },
      score: gameScore({ ...counts, accuracy: report.accuracy, contested: contestedMoves(main, color), gap: this.gap(game) }),
    };
  }
}
