// Runs Stockfish: the Windows build through the local server, or a copy in web workers as a backup.
// Scores are always from White's point of view: {cp} or {mate} (mate > 0: White mates).
import { Chess } from '../vendor/chess.js';
import { strongWasm, prepareEngine } from './web.js';

const BUILDS = {
  get full() { return 'static/engine/stockfish-19-single.js#' + encodeURIComponent(strongWasm()); },
  lite: 'static/engine/stockfish-19-lite-single.js',
};

export class Engine {
  constructor(build = 'full') {
    this.worker = new Worker(BUILDS[build] || BUILDS.full);
    this.job = null;
    this.chain = Promise.resolve();
    this.dead = false;
    this.ready = new Promise((resolve, reject) => {
      this.worker.onerror = e => { this.failed = true; reject(new Error(e.message || 'The engine failed to start.')); };
      this.worker.onmessage = e => {
        const line = typeof e.data === 'string' ? e.data : '';
        if (line === 'uciok') {
          this.send('setoption name Hash value 64');
          this.send('isready');
        } else if (line === 'readyok' && !this.isReady) {
          this.isReady = true;
          resolve();
        } else this.read(line);
      };
    });
    this.ready.catch(() => {});
    this.send('uci');
  }

  send(text) { this.worker.postMessage(text); }

  read(line) {
    const job = this.job;
    if (!job) return;
    if (line.startsWith('info ') && line.includes(' pv ')) {
      if (/ (lowerbound|upperbound)/.test(line)) return;
      const num = key => { const m = line.match(new RegExp(` ${key} (-?\\d+)`)); return m ? +m[1] : undefined; };
      const sign = job.fen.split(' ')[1] === 'w' ? 1 : -1;
      const out = { depth: num('depth'), pv: line.split(' pv ')[1].trim().split(' ') };
      const mate = num('mate');
      if (mate !== undefined) out.mate = mate * sign; else out.cp = num('cp') * sign || 0;
      job.lines[(num('multipv') || 1) - 1] = out;
      job.nps = num('nps') || job.nps;
      job.onInfo?.(job.lines.filter(Boolean), job);
    } else if (line.startsWith('bestmove')) {
      this.job = null;
      job.resolve({ lines: job.lines.filter(Boolean), stopped: job.stopped, nps: job.nps });
    }
  }

  // Jobs run one after another; stop() ends the current one early.
  analyse(fen, options = {}) {
    const run = this.chain.then(() => this.ready).then(() => this.start(fen, options));
    this.chain = run.catch(() => {});
    return run;
  }

  start(fen, { depth = 16, multipv = 1, movetime, nodes, fresh, onInfo, cancelled }) {
    if (this.dead || cancelled?.()) return { lines: [], stopped: true };
    const over = terminalScore(fen);
    if (over) return { lines: [{ ...over, depth: 0, pv: [] }], over: true };
    return new Promise(resolve => {
      this.job = { fen, lines: [], onInfo, resolve };
      if (fresh) this.send('ucinewgame'); // forget earlier positions, so the answer doesn't depend on them
      this.send(`setoption name MultiPV value ${multipv}`);
      this.send(`position fen ${fen}`);
      this.send(`go depth ${depth}${movetime ? ` movetime ${movetime}` : ''}${nodes ? ` nodes ${nodes}` : ''}`);
    });
  }

  stop() { if (this.job && !this.job.stopped) { this.job.stopped = true; this.send('stop'); } }

  quit() {
    this.dead = true;
    this.worker.terminate();
    this.job?.resolve({ lines: [], stopped: true });
    this.job = null;
  }
}

export function terminalScore(fen) {
  const chess = new Chess(fen);
  if (chess.moves().length === 0) {
    if (chess.isCheck()) return { mate: 0, winner: chess.turn() === 'w' ? 'b' : 'w' };
    return { cp: 0 };
  }
  return chess.isInsufficientMaterial() ? { cp: 0 } : null;
}

// ---------- Stockfish for Windows, run by the local server ----------

let installed = false;
export async function findEngine() { installed = false; await prepareEngine(); return false; }
export const hasWindowsEngine = () => installed;
const onServer = kind => kind === 'windows' && installed;
const inBrowser = kind => kind === 'lite' ? 'lite' : 'full';

// Reads one JSON message per line until the server is done.
async function stream(path, body, signal, onMessage) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || 'The engine is unavailable.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (let rest = ''; ;) {
    const { done, value } = await reader.read();
    if (done) return;
    const parts = (rest + value).split('\n');
    rest = parts.pop();
    for (const part of parts) {
      const message = part && JSON.parse(part);
      if (message?.error) throw new Error(message.error);
      if (message?.lines) onMessage(message);
    }
  }
}

// Same interface as Engine, for one position at a time.
class WindowsEngine {
  constructor() { this.chain = Promise.resolve(); this.job = null; this.dead = false; }

  analyse(fen, options = {}) {
    const run = this.chain.then(() => this.start(fen, options));
    this.chain = run.catch(() => {});
    return run;
  }

  async start(fen, options) {
    const { depth = 16, multipv = 1, movetime, nodes, onInfo, cancelled } = options;
    if (this.dead || cancelled?.()) return { lines: [], stopped: true };
    if (this.spare) { await this.spare.ready; return this.spare.start(fen, options); }
    const over = terminalScore(fen);
    if (over) return { lines: [{ ...over, depth: 0, pv: [] }], over: true };
    const job = this.job = { lines: [], abort: new AbortController() };
    let finished = false;
    try {
      await stream('/api/engine/live', { fen, depth, multipv, movetime, nodes }, job.abort.signal, message => {
        job.lines = message.lines;
        if (message.done) finished = true; else onInfo?.(job.lines);
      });
      if (!finished) throw new Error('The engine stopped early.');
      return { lines: job.lines };
    } catch (error) {
      if (job.stopped) return { lines: job.lines, stopped: true };
      console.warn('Using the browser engine instead:', error.message);
      this.spare = new Engine('full');
      await this.spare.ready;
      return this.spare.start(fen, options);
    } finally { this.job = null; }
  }

  stop() {
    this.spare?.stop();
    if (this.job && !this.job.stopped) { this.job.stopped = true; this.job.abort.abort(); }
  }
  quit() { this.dead = true; this.stop(); this.spare?.quit(); }
}
export const liveEngine = kind => onServer(kind) ? new WindowsEngine() : new Engine(inBrowser(kind));

// ---------- whole games ----------

// Neighbouring positions are searched in order by one engine, which is faster because each search helps the next.
// The engine forgets everything between segments, so a game gets the same result whichever engine takes which part.
const SEGMENT = 4;

export class Pool {
  // big: use most of the computer, for a search the player is waiting on.
  constructor(kind, { big = false } = {}) { Object.assign(this, { kind, big, engines: [], abort: new AbortController() }); }

  // games: lists of positions. onResult(game, position, result) is called as results come in.
  // together: move through all games at the same pace instead of one after the other.
  async review(games, { together = false, ...options }, onResult) {
    const results = games.map(fens => new Array(fens.length));
    let segments = games.flatMap((fens, game) => Array.from({ length: Math.ceil(fens.length / SEGMENT) }, (_, i) => ({ game, from: i * SEGMENT, fens: fens.slice(i * SEGMENT, (i + 1) * SEGMENT) })));
    if (together) segments.sort((a, b) => a.from - b.from);
    const take = (segment, i, result) => {
      if (this.dead || results[segment.game][segment.from + i]) return;
      results[segment.game][segment.from + i] = result;
      onResult(segment.game, segment.from + i, result);
    };
    const missing = () => segments.filter(s => s.fens.some((_, i) => !results[s.game][s.from + i]));
    if (onServer(this.kind)) {
      try {
        await stream('/api/engine/review', { ...options, segments: segments.map(s => s.fens) }, this.abort.signal,
          ({ s, i, lines, over }) => take(segments[s], i, over ? { lines, over } : { lines }));
      } catch (error) { if (!this.dead) console.warn('Using the browser engine instead:', error.message); }
    }
    segments = missing();
    if (!this.dead && segments.length) {
      const failure = await this.inBrowser(segments, options, take);
      if (!this.dead && missing().length) throw failure || new Error('The engine stopped early.');
    }
    return this.dead ? null : results;
  }

  async inBrowser(segments, options, take) {
    const build = inBrowser(this.kind);
    let failure = null;
    while (this.engines.length < Math.min(poolSize(build, this.big), segments.length)) this.engines.push(new Engine(build));
    await Promise.all(this.engines.map(async engine => {
      while (segments.length && !this.dead) {
        const segment = segments.shift();
        try {
          for (const [i, fen] of segment.fens.entries()) {
            const result = await engine.analyse(fen, { ...options, fresh: !i });
            if (this.dead) return;
            take(segment, i, result);
          }
        } catch (error) { failure = error; segments.unshift(segment); return; } // another engine picks it up
      }
    }));
    return failure;
  }

  quit() { this.dead = true; this.abort.abort(); this.engines.forEach(e => e.quit()); }
}

function poolSize(build, big) {
  const cores = navigator.hardwareConcurrency || 4, memory = navigator.deviceMemory || 4;
  if (big) return Math.max(1, Math.min(build === 'lite' || memory > 8 ? 16 : memory >= 8 ? 8 : 3, Math.floor(cores * 2 / 3)));
  if (build === 'lite') return Math.max(1, Math.min(10, Math.floor(cores / 2)));
  return Math.max(1, Math.min(memory >= 8 ? 8 : 3, Math.floor(cores / 3)));
}
