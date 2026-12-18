import { Chess } from '../vendor/chess.js';
import { Board } from './board.js';
import { Pool, liveEngine, findEngine, hasWindowsEngine, terminalScore } from './engine.js';
import { CLASSES, BAD, winChance, chanceFor, scoreText, lineToSan, uciToMove, playUci, explain } from './analysis.js';
import { QUALITY, reviewOptions, reviewKey, rateNode, rateGame, reportOn } from './review.js';
import { BestSearch, loadBest } from './best.js';
import { loadOpenings, isBook, openingAt, variationsFrom, bookMoves } from './openings.js';
import { newTree, addMove, readPgn, numberOf } from './tree.js';
import { settings, saveSettings, loadReview, saveReview, savePgn, loadPgn } from './store.js';
import { api, mastersAt, PlayerIndex, total } from './explorer.js';
import { badge, chanceBadge, UI } from './icons.js';

const $ = id => document.getElementById(id);
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

const BOARDS = { pine: 'Pine', walnut: 'Walnut', slate: 'Slate', tournament: 'Green' };
const LIVE = { depth: 24, multipv: 3, movetime: 10000 };
const QUIET_CLASSES = ['best', 'excellent', 'good', 'book', 'forced'];
const SAMPLE = `[Event "Third Rosenwald Trophy"]
[Site "New York, NY USA"]
[Date "1956.10.17"]
[White "Donald Byrne"]
[Black "Robert James Fischer"]
[Result "0-1"]

1. Nf3 Nf6 2. c4 g6 3. Nc3 Bg7 4. d4 O-O 5. Bf4 d5 6. Qb3 dxc4 7. Qxc4 c6 8. e4 Nbd7 9. Rd1 Nb6 10. Qc5 Bg4 11. Bg5 Na4 12. Qa3 Nxc3 13. bxc3 Nxe4 14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1 Be6 18. Bxb6 Bxc4+ 19. Kg1 Ne2+ 20. Kf1 Nxd4+ 21. Kg1 Ne2+ 22. Kf1 Nc3+ 23. Kg1 axb6 24. Qb4 Ra4 25. Qxb6 Nxd1 26. h3 Rxa2 27. Kh2 Nxf2 28. Re1 Rxe1 29. Qd8+ Bf8 30. Nxe1 Bd5 31. Nf3 Ne4 32. Qb8 b5 33. h4 h5 34. Ne5 Kg7 35. Kg1 Bc5+ 36. Kf1 Ng3+ 37. Ke1 Bb4+ 38. Kd1 Bb3+ 39. Kc1 Ne2+ 40. Kb1 Nc3+ 41. Kc1 Rc2# 0-1`;

const S = { game: null, root: null, main: [], cur: null, tab: 'report', report: null, retry: null, playing: null, source: 'masters', side: 'w', player: null, hover: null };
let pool = null, live = null, liveToken = 0, gameToken = 0;
const board = new Board($('board'), { onMove });

// ---------- navigation between pages ----------

function show(view) {
  for (const id of ['home', 'review', 'status']) $(id).hidden = id !== view;
  const current = view === 'home' ? 'home' : view === 'review' && !S.game ? 'explore' : '';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === current));
  if (view !== 'home') stopDemo();
}
function go(path) { history.pushState(null, '', path); route(); }
addEventListener('popstate', () => route());
document.addEventListener('click', e => {
  const link = e.target.closest('a[data-go]');
  if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); go(link.getAttribute('href')); }
});

function route() {
  leaveGame();
  const back = new URLSearchParams(location.search).get('go');
  if (back !== null) history.replaceState(null, '', document.baseURI + back.replace(/^\/+/, ''));
  let path = location.pathname.slice(new URL(document.baseURI).pathname.length);
  try { path = decodeURIComponent(path); } catch { /* keep it as typed */ }
  const query = new URLSearchParams(location.search);
  // localhost/https://www.chess.com/game/live/123
  if (/(chess\.com|lichess\.org)\//i.test(path)) {
    history.replaceState(null, '', 'review?' + reviewQuery(path + location.search));
    return route();
  }
  if (path === 'explore') return startExplorer();
  if (path === 'review') {
    if (query.get('sample')) return openPgn(SAMPLE, { sample: true });
    if (query.get('p')) { const pgn = loadPgn(query.get('p')); if (pgn) return openPgn(pgn); }
    if (query.get('m')) return openLink('/api/master-game', { id: query.get('m') });
    if (query.get('g')) return openLink('/api/game', { url: query.get('g'), user: query.get('u') || settings.user, ...(query.get('t') ? { t: query.get('t') } : {}) });
  }
  showHome();
}

// end: when the game finished, which lets the server go straight to the right month.
function reviewQuery(link, user, end) {
  link = link.trim().replace(/^(https?):\/+/i, '$1://');
  if (!/^https?:/i.test(link)) link = 'https://' + link;
  const named = user || link.match(/[?&]username=([\w-]+)/i)?.[1];
  return new URLSearchParams({ g: link.split(/[?#]/)[0], ...(named ? { u: named } : {}), ...(end ? { t: new Date(end * 1000).toISOString().slice(0, 7) } : {}) });
}

function status(html) { show('status'); $('status').firstElementChild.innerHTML = html; }
const homeLink = '<a class="primary" href="./" data-go>Back to games</a>';

async function openLink(path, params) {
  const token = gameToken;
  status('<div class="spinner"></div><p>Finding the game…</p>');
  try {
    const game = await api(path, params);
    if (token !== gameToken) return;
    if (game.rules && game.rules !== 'chess') throw new Error('This game uses variant rules. Only standard chess can be reviewed.');
    const ongoing = game.source === 'lichess' && /\[Result "\*"\]/.test(game.pgn);
    const me = settings.user.toLowerCase();
    if (ongoing && me && [...game.pgn.matchAll(/\[(?:White|Black) "([^"]*)"\]/g)].some(m => m[1].toLowerCase() === me))
      throw new Error("You're playing in this game. Postmortem won't analyse it until it's over.");
    openPgn(game.pgn, { ...game, live: ongoing });
  } catch (error) {
    if (token !== gameToken) return;
    if (['need_user', 'not_in_archive', 'no_user', 'bad_user'].includes(error.code)) return askPlayer(params, error);
    status(`<h2>Couldn't open this game</h2><p>${esc(error.message)}</p>${homeLink}`);
  }
}

function askPlayer(params, error) {
  const first = error.code === 'need_user';
  status(`<h2>Who played in this game?</h2>
    <p>${first ? 'chess.com only lists games by player, so enter either player’s username. Yours is remembered for next time.'
      : esc(error.message) + ' Enter either player’s username. A game that just ended can take a few minutes to appear.'}</p>
    <form class="field"><input id="who" aria-label="chess.com username" placeholder="Username" value="${esc(first ? '' : params.user)}" autocomplete="off" spellcheck="false"><button class="primary">Find game</button></form>`);
  $('who').focus();
  $('status').querySelector('form').onsubmit = e => {
    e.preventDefault();
    const user = $('who').value.trim();
    if (!user) return;
    if (!settings.user) saveSettings({ user });
    history.replaceState(null, '', 'review?' + reviewQuery(params.url, user));
    route();
  };
}

// ---------- home ----------

let demoTimer = null, demo = null;
function showHome() {
  show('home');
  document.title = 'Postmortem';
  $('prefix').textContent = $('prefix-text').textContent = location.host + new URL(document.baseURI).pathname;
  $('bookmarklet').href = `javascript:location.href='${document.baseURI}'+location.href`;
  $('open-problem').hidden = true;
  startDemo();
  if (settings.user) showPlayer(settings.user); else $('games').hidden = $('best').hidden = true;
}
$('watch-tv').onclick = async () => {
  $('open-problem').hidden = true;
  try {
    const { games } = await api('/api/tv');
    const pick = ['rapid', 'blitz', 'best'].map(c => games.find(g => g.channel.toLowerCase() === c)).find(Boolean) || games[0];
    if (!pick) throw new Error('Lichess has no game on right now.');
    go('review?' + reviewQuery('https://lichess.org/' + pick.id));
  } catch (error) { problem(error.message); }
};
$('bookmarklet').onclick = e => { e.preventDefault(); problem('Drag that button up to your bookmarks bar. Press Ctrl+Shift+B if the bar is hidden.'); };

function problem(text) { $('open-problem').textContent = text; $('open-problem').hidden = false; }

$('open-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('open-form').requestSubmit(); } });
$('open-form').onsubmit = e => {
  e.preventDefault();
  const text = $('open-input').value.trim();
  $('open-problem').hidden = true;
  if (!text) return problem('Paste a game link, a PGN or a username first.');
  if (/(chess\.com|lichess\.org)\//i.test(text) && !/\n/.test(text)) {
    const member = text.match(/chess\.com\/member\/([\w-]+)/i);
    return member ? pickUser(member[1]) : go('review?' + reviewQuery(text));
  }
  if (/^[\w-]{2,40}$/.test(text) && !/^[a-h][1-8]$/.test(text)) return pickUser(text);
  try { if (readPgn(text).main.length < 2) throw new Error('empty'); }
  catch { return problem("That isn't a game link, a PGN or a username. Check for missing characters and try again."); }
  go('review?p=' + savePgn(text));
};
function pickUser(user) { saveSettings({ user }); $('open-input').value = ''; stopSearch(); showPlayer(user); }
function showPlayer(user) { listGames(user); showBest(user); }
$('change-user').onclick = () => { $('open-input').placeholder = 'Another chess.com username'; $('open-input').focus(); };
$('demo-open').onclick = () => go('review?sample=1');

let listToken = 0;
async function listGames(user, skip = 0) {
  const token = ++listToken, list = $('games-list');
  $('games').hidden = false;
  $('games-title').textContent = `${user}’s games`;
  if (!skip) list.innerHTML = '<div class="spinner"></div>';
  $('games-more').hidden = true;
  try {
    const data = await api('/api/games', { user, skip });
    if (token !== listToken) return;
    const rows = data.games.filter(g => g.rules === 'chess').map(g => gameRow(g, user)).join('');
    if (!skip) list.innerHTML = rows || '<p class="note">No standard games found.</p>'; else list.insertAdjacentHTML('beforeend', rows);
    $('games-more').hidden = data.next === null;
    $('games-more').onclick = () => listGames(user, data.next);
  } catch (error) {
    if (token !== listToken) return;
    if (!skip) list.innerHTML = '';
    if (['no_user', 'bad_user'].includes(error.code)) { $('games').hidden = $('best').hidden = true; stopSearch(); saveSettings({ user: '' }); }
    problem(error.message);
  }
}

// ---------- best game ever ----------

let search = null, bestToken = 0, bestBoard = null;
function stopSearch() { search?.cancel(); search = null; bestToken++; }

async function showBest(user) {
  const token = ++bestToken;
  try {
    const data = await loadBest(user);
    if (token === bestToken) drawBest(user, data);
  } catch { if (token === bestToken) $('best').hidden = true; }
}
function findBest(user) {
  stopSearch();
  const el = $('best');
  el.innerHTML = `<div class="best-ask"><div><h2>Looking for your best game</h2><p id="best-step" role="status">Reading the profile</p><div class="best-bar"><div></div></div></div><button class="quiet" id="best-stop">Stop</button></div>`;
  $('best-stop').onclick = () => { stopSearch(); showBest(user); };
  search = new BestSearch(user, {
    onStep({ text, part }) { $('best-step').textContent = text; el.querySelector('.best-bar div').style.width = part * 100 + '%'; },
    onDone(data) { search = null; drawBest(user, data); },
    onFail(error) { search = null; showBest(user).then(() => el.insertAdjacentHTML('beforeend', `<p class="problem" role="alert">The search stopped: ${esc(error.message)}</p>`)); },
  });
  search.run();
}

const dayOf = end => new Date(end * 1000).toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' });
function drawBest(user, data) {
  const el = $('best'), best = data?.top[0];
  el.hidden = false;
  if (!best) {
    const checked = Object.keys(data?.scans || {}).length;
    const text = data?.date ? 'None of the wins on this profile were long enough to judge. Win one of 15 moves or more and look again.'
      : checked ? `${plural(checked, 'win')} checked so far. The search picks up where it stopped.`
      : 'Stockfish goes through every win on your profile and picks the best one. It takes a few minutes the first time.';
    el.innerHTML = `<div class="best-ask"><div><h2>What’s the best game you ever played?</h2><p>${text}</p></div><button class="primary" data-best="find">${checked && !data.date ? 'Keep looking' : 'Find it'}</button></div>`;
    return;
  }
  const { key, counts } = best, link = g => 'review?' + esc(reviewQuery(g.url, user, g.end));
  const marks = g => ['brilliant', 'great'].filter(c => g.counts[c]).map(c => `<span title="${plural(g.counts[c], CLASSES[c].label.toLowerCase() + ' move')}">${badge(c, 20)}${g.counts[c]}</span>`).join('');
  const move = `${Math.ceil(key.ply / 2)}${best.me === 'white' ? '.' : '…'} ${key.san}`;
  const moment = key.cls === 'brilliant' || key.cls === 'great' ? `${move} ${CLASSES[key.cls].phrase}.` : best.mate ? 'The final position, checkmate.' : 'The final position.';
  el.innerHTML = `<div class="best-main">
      <a class="best-board" data-go data-entry="0" href="${link(best)}" aria-label="Review your best game"><div></div></a>
      <div class="best-text"><h2>Your best game ever</h2>
        <p class="best-who"><i class="side ${best.me}"></i>Won against <b>${esc(best.opponent.name)}</b> (${esc(best.opponent.rating)}) in ${plural(best.moves, 'move')}</p>
        <p>${dayOf(best.end)}, ${esc(best.timeClass)}${best.opening ? `<br>${esc(best.opening)}` : ''}</p>
        <dl><div><dt>accuracy</dt><dd>${best.accuracy.toFixed(1)}</dd></div><div><dt>est. Elo, rated ${esc(best.rating)}</dt><dd>${best.elo ?? '––'}</dd></div>
          ${counts.brilliant ? `<div class="teal"><dt>brilliant</dt><dd>${counts.brilliant}</dd></div>` : ''}${counts.great ? `<div class="blue"><dt>great</dt><dd>${counts.great}</dd></div>` : ''}</dl>
        <p>On the board: ${esc(moment)}</p>
        <div class="best-actions"><a class="primary" data-go data-entry="0" href="${link(best)}">Review it</a><button class="quiet" data-best="find">Check new wins</button></div>
        <p class="fine">Picked from ${plural(data.won, 'win')} in ${plural(data.games, 'game')}. Accuracy counts most, then brilliant and great moves, how long it was a fight, and the opponent’s rating.</p></div></div>
    ${data.top.length > 1 ? `<h3>Runners-up</h3><div class="best-rest">${data.top.slice(1).map((g, i) => `<a class="game" data-go data-entry="${i + 1}" href="${link(g)}"><span class="result">${i + 2}</span>
      <span class="who"><i class="side ${g.me}"></i><b>${esc(g.opponent.name)}</b> <span>${esc(g.opponent.rating)}</span></span><span class="opening">${esc(g.opening)}</span>
      <span class="marks">${marks(g)}</span><span class="meta">${g.accuracy.toFixed(1)}%</span><span class="meta">${new Date(g.end * 1000).toLocaleDateString('en', { month: 'short', year: 'numeric' })}</span></a>`).join('')}</div>` : ''}`;
  bestBoard = new Board(el.querySelector('.best-board div'), { interactive: false });
  bestBoard.setFlipped(best.me === 'black');
  bestBoard.set({ fen: key.fen, last: key, cls: key.cls === 'brilliant' || key.cls === 'great' ? key.cls : null });
  // The full review is already done, so hand it over instead of running it again.
  el.querySelectorAll('[data-entry]').forEach(a => a.addEventListener('click', () => { const g = data.top[a.dataset.entry]; saveReview(g.reviewKey, g.results); }));
}
$('best').onclick = e => { if (e.target.closest('[data-best]')) findBest(settings.user); };

function openingFromUrl(url) {
  if (!url) return '';
  return decodeURIComponent(url.split('/').pop()).replace(/-\d+\..*$/, '').replace(/-/g, ' ');
}
function gameRow(g, user) {
  const mine = g.white.name.toLowerCase() === user.toLowerCase() ? 'white' : 'black', other = mine === 'white' ? 'black' : 'white';
  const won = g[mine].result === 'win', lost = g[other].result === 'win';
  const when = new Date(g.end * 1000).toLocaleDateString('en', { day: 'numeric', month: 'short' });
  const accuracy = g.accuracies?.[mine];
  return `<a class="game" data-go href="review?${esc(reviewQuery(g.url, user, g.end))}">
    <span class="result ${won ? 'won' : lost ? 'lost' : 'drew'}">${won ? 'Won' : lost ? 'Lost' : 'Draw'}</span>
    <span class="who"><i class="side ${mine}" title="Played ${mine}"></i><b>${esc(g[other].name)}</b> <span>${esc(g[other].rating)}</span></span>
    <span class="opening">${esc(openingFromUrl(g.eco))}</span>
    <span class="meta">${accuracy ? accuracy.toFixed(1) + '%' : ''}</span>
    <span class="meta">${esc(g.timeClass)}</span><span class="meta">${when}</span></a>`;
}

function startDemo() {
  stopDemo();
  demo ||= new Board($('demo-board'), { interactive: false });
  demo.setFlipped(true);
  const { main } = readPgn(SAMPLE);
  let i = 34; // 17...Be6, the queen sacrifice
  const step = () => {
    const node = main[i];
    demo.set({ fen: node.fen, last: node.move, cls: i === 34 ? 'brilliant' : null });
    const pause = i === 34 ? 4500 : i === 46 ? 3000 : 1300;
    i = i >= 46 ? 28 : i + 1;
    demoTimer = setTimeout(step, pause);
  };
  step();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) stopDemo();
}
function stopDemo() { clearTimeout(demoTimer); }

// ---------- opening a game ----------

function leaveGame() {
  stopSearch();
  gameToken++; liveToken++;
  stopPlay();
  pool?.quit(); pool = null;
  live?.quit(); live = null;
  Object.assign(S, { game: null, root: null, main: [], cur: null, report: null, retry: null, hover: null, praise: null });
  $('progress').hidden = true;
}

function openPgn(pgn, info = {}) {
  let game;
  try { game = readPgn(pgn); }
  catch { return status(`<h2>Couldn't read this game</h2><p>The moves don't follow standard chess rules.</p>${homeLink}`); }
  if (game.main.length < 2 && !info.live) return status(`<h2>No moves to review</h2><p>This game ended before anyone moved.</p>${homeLink}`);
  const h = game.headers;
  const rating = v => /^\d+$/.test(v) && +v > 0 ? +v : null;
  Object.assign(S, {
    root: game.root, main: game.main, cur: game.main.at(-1), tab: info.live ? 'moves' : 'report', report: null,
    game: {
      white: { name: h.White || 'White', rating: rating(h.WhiteElo) }, black: { name: h.Black || 'Black', rating: rating(h.BlackElo) },
      result: h.Result || '*', ending: h.Termination || '', source: info.source, official: info.accuracies, live: !!info.live,
    },
  });
  const me = settings.user.toLowerCase();
  board.setFlipped(!!info.sample || (!!me && S.game.black.name.toLowerCase() === me));
  S.side = board.flipped ? 'b' : 'w';
  document.title = `${S.game.live ? '● ' : ''}${S.game.white.name} vs ${S.game.black.name} · Postmortem`;
  show('review');
  render();
  review();
  if (info.live) watch(info.url);
}

function startExplorer() {
  const root = newTree();
  Object.assign(S, { root, main: [root], cur: root, tab: 'explorer', game: null });
  document.title = 'Explorer · Postmortem';
  show('review');
  render();
  think();
}

// ---------- review ----------

async function review() {
  const token = gameToken, main = S.main;
  const key = reviewKey(main);
  const stored = loadReview(key);
  if (stored?.length === main.length) {
    main.forEach((n, i) => { n.eval = stored[i]; });
    return finishReview();
  }
  const bar = $('progress');
  bar.hidden = false;
  bar.className = 'progress';
  bar.lastElementChild.textContent = 'Starting Stockfish…';
  bar.firstElementChild.style.width = '0';
  let done = 0;
  const mine = pool = new Pool(settings.engine);
  try {
    const results = await mine.review([main.map(n => n.fen)], reviewOptions(), (_, i, result) => {
      if (token !== gameToken) return;
      main[i].eval = result;
      bar.firstElementChild.style.width = (++done / main.length * 100) + '%';
      bar.lastElementChild.textContent = `Reviewing position ${done} of ${main.length}`;
      drawGraph();
      if (main[i] === S.cur) drawEval();
    });
    if (!results || token !== gameToken) return;
    saveReview(key, results[0]);
    mine.quit();
    pool = null;
    finishReview();
  } catch (error) {
    mine.quit();
    if (token !== gameToken) return;
    pool = null;
    bar.className = 'progress failed';
    bar.lastElementChild.innerHTML = `The engine stopped: ${esc(error.message)} <button class="quiet" id="try-again">Try again</button>`;
    $('try-again').onclick = review;
  }
}

function finishReview() {
  $('progress').hidden = true;
  rateGame(S.main);
  S.report = reportOn(S.main, { w: S.game.white.rating, b: S.game.black.rating });
  render();
  think();
}

// ---------- following a game that is still being played ----------

const sleep = ms => new Promise(done => setTimeout(done, ms));
async function watch(url) {
  const token = gameToken;
  let wait = 2000;
  for (;;) {
    await sleep(wait);
    if (token !== gameToken) return;
    let game;
    try { game = await api('/api/game', { url, live: 1 }); wait = 2000; }
    catch (error) { wait = error.code === 'busy' ? 60000 : 6000; continue; }
    if (token !== gameToken) return;
    let fresh;
    try { fresh = readPgn(game.pgn); } catch { continue; }
    const end = S.main.at(-1), following = S.cur === end && !S.retry && !S.playing;
    for (const played of fresh.main.slice(S.main.length)) {
      // A move you tried yourself may turn out to be the one played.
      const node = addMove(S.main.at(-1), played.move, true);
      node.main = true;
      if (played.clock !== undefined) node.clock = played.clock;
      S.main.push(node);
    }
    const over = fresh.headers.Result && fresh.headers.Result !== '*';
    if (over) Object.assign(S.game, { result: fresh.headers.Result, ending: fresh.headers.Termination || '', live: false });
    if (S.main.at(-1) !== end) {
      if (following) select(S.main.at(-1));
      else { drawMoves(); drawControls(); drawGraph(); }
    }
    if (over) {
      // Now the whole game can get a full review and report.
      document.title = `${S.game.white.name} vs ${S.game.black.name} · Postmortem`;
      pool?.quit(); pool = null;
      gameToken++;
      render();
      return review();
    }
  }
}

// ---------- live analysis of the position on the board ----------

async function think() {
  const token = ++liveToken, node = S.cur;
  live?.stop();
  if (pool || !node || $('review').hidden) return;
  const engine = live ||= liveEngine(settings.engine);
  const cancelled = () => token !== liveToken;
  node.live = null;
  try {
    // A move you try needs the position before it scored too, or it can't be rated.
    if (node.parent && !node.rating) {
      for (const n of [node.parent, node]) {
        if (n.eval) continue;
        const result = await engine.analyse(n.fen, { depth: 14, multipv: 2, movetime: 900, cancelled });
        if (result.lines.length && (!result.stopped || result.lines[0].depth >= 10)) n.eval = result;
        if (cancelled()) return;
      }
      rateNode(node, isBook(node.fen));
      drawBoard(); sayMove(); drawMoves();
    }
    let drawn = 0;
    const result = await engine.analyse(node.fen, { ...LIVE, cancelled, onInfo: lines => {
      if (cancelled() || lines[0].depth < 8 || performance.now() - drawn < 120) return;
      drawn = performance.now();
      node.live = lines.map(l => ({ ...l }));
      drawEval(); drawLines(); drawBoard();
    } });
    if (cancelled()) {
      if (node.live?.[0]?.depth >= 12) node.eval ||= { lines: node.live };
      return;
    }
    node.live = result.lines;
    node.eval ||= { lines: result.lines };
    drawEval(); drawLines(); drawBoard();
  } catch (error) {
    if (!cancelled()) $('lines').innerHTML = `<p class="note">The engine couldn't start: ${esc(error.message)}</p>`;
  }
}

const bestLines = node => node.live?.length ? node.live : node.eval?.lines || [];

// ---------- moving around ----------

function select(node, { sound = true } = {}) {
  if (!node || node === S.cur) return;
  const forward = node.parent === S.cur;
  S.cur = node;
  S.hover = null;
  if (S.retry && node !== S.retry.parent) S.retry = null;
  if (sound && node.move && forward) knock(node.move);
  render();
  think();
}
const next = () => S.cur?.children.find(c => c.main) || S.cur?.children[0];
const acts = {
  first: () => select(S.root), prev: () => select(S.cur.parent), next: () => select(next()),
  last: () => { let n = S.cur; while (n.children.length) n = n.children.find(c => c.main) || n.children[0]; select(n); },
  flip: () => { board.setFlipped(!board.flipped); render(); },
  play: () => S.playing ? stopPlay() : startPlay(),
};
function startPlay() {
  if (!next()) select(S.root);
  S.playing = setInterval(() => next() ? select(next()) : stopPlay(), 1100);
  drawControls();
}
function stopPlay() { clearInterval(S.playing); S.playing = null; drawControls(); }
function act(name) {
  if (name !== 'play' && name !== 'flip') stopPlay();
  acts[name]();
}
document.querySelector('.controls').onclick = e => { const name = e.target.closest('button')?.dataset.act; if (name) act(name); };
addEventListener('keydown', e => {
  if ($('review').hidden || e.target.closest?.('input, textarea, select, dialog') || e.ctrlKey || e.metaKey || e.altKey) return;
  const name = { ArrowLeft: 'prev', ArrowRight: 'next', ArrowUp: 'first', ArrowDown: 'last', f: 'flip', ' ': 'play' }[e.key];
  if (!name || (e.key === ' ' && e.target.closest?.('button, a'))) return;
  e.preventDefault();
  act(name);
});

function onMove(from, to, promotion) {
  stopPlay();
  let move;
  try { move = new Chess(S.cur.fen).move({ from, to, promotion }); } catch { return board.reset(); }
  if (S.retry) return checkRetry(move);
  // With no game open, the first line played is the main line.
  const node = addMove(S.cur, move, !S.game && S.cur.main && !S.cur.children.length);
  if (S.tab === 'report') S.tab = 'moves';
  select(node);
}
function playLine(start, ucis) {
  let node = start, first = null;
  for (const uci of ucis) {
    const move = playUci(node.fen, uci);
    if (!move) break;
    node = addMove(node, move, !S.game && node.main && !node.children.length);
    first ||= node;
  }
  return { first, last: node };
}

// ---------- retry a bad move ----------

function startRetry(node) {
  S.retry = { node, parent: node.parent, state: 'ask' };
  select(node.parent, { sound: false });
}
async function checkRetry(move) {
  const retry = S.retry, uci = move.from + move.to + (move.promotion || ''), before = retry.parent.eval.lines[0];
  if (retry.state === 'checking') return board.reset();
  retry.san = move.san;
  const goal = retry.node.missed?.uci || before.pv[0];
  if (uci === goal) retry.state = 'solved';
  else {
    retry.state = 'checking';
    sayMove();
    live ||= liveEngine(settings.engine);
    liveToken++;
    live.stop();
    const result = await live.analyse(move.after, { depth: 16, movetime: 1500 });
    if (S.retry !== retry) return;
    const loss = chanceFor(before, move.color) - chanceFor(result.lines[0], move.color);
    retry.state = loss <= 0.025 ? 'close' : 'wrong';
  }
  if (retry.state === 'wrong') { board.reset(); return sayMove(); }
  S.retry = null;
  const node = addMove(retry.parent, move);
  S.praise = { node, text: retry.state !== 'solved' ? `Strong move, as good as the engine’s choice.${retry.node.missed ? ` The brilliant was ${retry.node.missed.san}.` : ''}` : retry.node.missed ? 'You found the brilliant!' : 'You found it. This is the best move here.' };
  select(node);
}

// ---------- drawing ----------

function render() {
  if (!S.cur) return;
  drawBoard(); drawPlayers(); drawEval(); drawTabs(); sayMove();
  if (S.tab === 'report') drawReport(); else { drawMoves(); drawLines(); }
  if (S.tab === 'explorer') drawExplorer();
  drawGraph(); drawControls();
}

function drawBoard() {
  const node = S.cur, arrows = [];
  if (S.hover) arrows.push({ ...uciToMove(S.hover), color: 'var(--mark)' });
  else if (settings.arrows && !S.retry) {
    // After a weak move, show what should have been played. Otherwise show the engine's idea for the next move.
    const weak = notBest(node);
    const uci = bestLines(node)[0]?.pv[0];
    if (node.missed) arrows.push({ ...uciToMove(node.missed.uci), color: 'var(--c-brilliant)' });
    else if (weak) arrows.push({ ...uciToMove(node.rating.best), color: 'var(--c-best)' });
    else if (uci && S.tab !== 'report') arrows.push({ ...uciToMove(uci), color: 'var(--c-best)', opacity: .55 });
  }
  board.set({ fen: node.fen, last: node.move, cls: S.retry ? null : node.rating?.cls, arrows });
}

function drawEval() {
  const score = S.cur && bestLines(S.cur)[0], el = $('evalbar');
  const white = score ? winChance(score) : 0.5;
  // Keep a sliver visible for both sides until it is actually mate.
  const height = score?.mate !== undefined ? white * 100 : Math.max(4, Math.min(96, white * 100));
  el.classList.toggle('flipped', board.flipped);
  el.firstElementChild.style.height = height + '%';
  const label = el.lastElementChild;
  label.textContent = !score ? '' : score.mate === 0 ? (score.winner === 'w' ? '1–0' : '0–1')
    : score.mate !== undefined ? 'M' + Math.abs(score.mate) : Math.abs(score.cp / 100).toFixed(1);
  label.className = white >= 0.5 ? 'white' : 'black';
  el.setAttribute('aria-label', 'Evaluation ' + (score ? scoreText(score) : 'pending'));
}

// Any move that wasn't the engine's choice, when knowing the better one is useful.
const notBest = node => node.rating && !node.rating.isBest && node.rating.best && !['book', 'forced', 'brilliant'].includes(node.rating.cls);

// The engine's answer to a weak move, cut where the material settles, and what it costs.
const AMOUNT = { 1: 'a pawn', 2: 'two pawns', 3: 'a piece', 9: 'the queen' };
function materialFor(fen, color) {
  let sum = 0;
  for (const c of fen.split(' ')[0]) {
    const worth = WORTH[c.toLowerCase()];
    if (worth) sum += (c === c.toUpperCase()) === (color === 'w') ? worth : -worth;
  }
  return sum;
}
function punishment(node) {
  const line = node.eval?.lines[0], color = node.move.color;
  if (!line?.pv.length) return null;
  const side = color === 'w' ? 'White' : 'Black', foe = color === 'w' ? 'Black' : 'White';
  const chess = new Chess(node.fen), steps = [], start = materialFor(node.parent.fen, color);
  for (const uci of line.pv.slice(0, 10)) {
    let move;
    try { move = chess.move(uciToMove(uci)); } catch { break; }
    steps.push({ uci, san: move.san, sharp: !!move.captured || /[+#]/.test(move.san), material: materialFor(move.after, color) });
  }
  if (!steps.length) return null;
  const mated = line.mate !== undefined && line.mate !== 0 && (line.mate > 0) !== (color === 'w');
  // Stop at the first calm moment after material is gone: no capture or check comes next.
  const calm = steps.findIndex((s, i) => i >= 1 && s.material < start && !steps[i + 1]?.sharp);
  const lost = calm >= 0 ? start - steps[calm].material : 0;
  let end = steps.length, text;
  if (mated) text = `It allows ${foe} to force mate in ${Math.abs(line.mate)}:`;
  else if (lost > 0) {
    end = calm + 1;
    text = `${side} loses ${AMOUNT[lost] || `${lost} points of material`}. ${foe}'s best answer:`;
  } else {
    end = Math.min(4, steps.length);
    const before = node.parent.eval?.lines[0];
    text = `No material is lost, but ${side}'s position gets worse${before ? `: ${scoreText(before)} before the move, ${scoreText(line)} after` : ''}. Best play from here:`;
  }
  const shown = steps.slice(0, end);
  let ply = node.ply;
  const moves = shown.map((s, j) => {
    const number = ply % 2 === 0 ? `${ply / 2 + 1}.` : j === 0 ? `${(ply + 1) / 2}…` : '';
    ply++;
    return `${number ? `<i>${number}</i>` : ''}${esc(s.san)}`;
  }).join(' ');
  return { text, moves, pv: shown.map(s => s.uci) };
}
function showWhy(node) {
  const why = punishment(node);
  if (!why) return;
  const { last } = playLine(node, why.pv), steps = [];
  for (let n = last; n && n !== node; n = n.parent) steps.unshift(n);
  stopPlay();
  select(steps[0]);
  let i = 1;
  S.playing = setInterval(() => i < steps.length && S.cur === steps[i - 1] ? select(steps[i++]) : stopPlay(), 1300);
  drawControls();
}

const START_COUNT = { p: 8, n: 2, b: 2, r: 2, q: 1 }, WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9 };
function drawPlayers() {
  const pieces = S.cur.fen.split(' ')[0], count = c => pieces.split(c).length - 1;
  const lead = Object.keys(WORTH).reduce((sum, t) => sum + WORTH[t] * (count(t.toUpperCase()) - count(t)), 0);
  const draw = (el, color) => {
    const info = S.game?.[color === 'w' ? 'white' : 'black'] || { name: color === 'w' ? 'White' : 'Black' };
    const theirs = t => color === 'w' ? t : t.toUpperCase(), foe = color === 'w' ? 'b' : 'w';
    const taken = Object.keys(START_COUNT).map(t => `<img src="static/pieces/${foe}${t.toUpperCase()}.svg" alt="">`.repeat(Math.max(0, START_COUNT[t] - count(theirs(t))))).join('');
    const ahead = color === 'w' ? lead : -lead;
    let timed = S.cur;
    while (timed && !(timed.move?.color === color && timed.clock !== undefined)) timed = timed.parent;
    const moving = S.cur.fen.split(' ')[1] === color;
    el.innerHTML = `<i class="side ${color === 'w' ? 'white' : 'black'}"></i><b>${esc(info.name)}</b>${info.rating ? `<span class="rating">${info.rating}</span>` : ''}
      <span class="taken">${taken}${ahead > 0 ? `<em>+${ahead}</em>` : ''}</span>${timed ? `<time class="${moving ? 'on' : ''}">${clockText(timed.clock)}</time>` : ''}`;
  };
  draw($('player-top'), board.flipped ? 'w' : 'b');
  draw($('player-bottom'), board.flipped ? 'b' : 'w');
}
function clockText(s) {
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60, two = n => String(Math.floor(n)).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : s < 20 ? `0:${sec.toFixed(1).padStart(4, '0')}` : `${m}:${two(sec)}`;
}

function drawTabs() {
  document.querySelectorAll('.tabs button').forEach(b => {
    b.hidden = b.dataset.tab === 'report' && !S.game;
    b.setAttribute('aria-selected', b.dataset.tab === S.tab);
  });
  for (const t of ['report', 'moves', 'explorer']) $('tab-' + t).hidden = t !== S.tab;
  $('panel-body').className = 'body ' + S.tab;
  $('coach').hidden = S.tab === 'report';
  $('graph').hidden = !S.game || S.tab === 'explorer';
  // Both working tabs show the engine's lines.
  if (S.tab !== 'report' && $('lines').parentElement.id !== 'tab-' + S.tab) $('tab-' + S.tab).prepend($('lines'));
}
document.querySelector('.tabs').onclick = e => {
  const tab = e.target.closest('button')?.dataset.tab;
  if (tab) { S.tab = tab; S.hover = null; $('panel-body').scrollTop = 0; render(); }
};

function drawControls() {
  const off = { first: !S.cur?.parent, prev: !S.cur?.parent, next: !next(), last: !next() };
  document.querySelectorAll('.controls button').forEach(b => {
    b.innerHTML = UI[b.dataset.act === 'play' && S.playing ? 'pause' : b.dataset.act];
    b.disabled = !!off[b.dataset.act];
  });
}

function sayMove() {
  const el = $('coach'), node = S.cur;
  if (S.retry) {
    const { state, san, node: bad } = S.retry;
    const text = state === 'checking' ? `Checking ${san}…` : state === 'wrong' ? `${san} isn't it. Try another move.` : bad.missed ? 'There is a brilliant move here. Can you see it?' : `Find something better than ${bad.move.san}.`;
    el.innerHTML = `<div class="say"><div><b>${esc(text)}</b><p>Play it on the board.</p></div></div><div class="say-actions"><button class="quiet" data-say="reveal">Show the answer</button><button class="quiet" data-say="quit-retry">Stop</button></div>`;
    return;
  }
  const name = node.opening ? `<p class="opening-name"><span>${node.opening.eco}</span> ${esc(node.opening.name)}</p>` : '';
  if (!node.move) {
    el.innerHTML = `<div class="say"><div><b>Starting position</b><p>${S.game ? 'Step through with the arrow keys.' : 'Play moves on the board, or pick one below.'}</p></div></div>`;
    return;
  }
  const r = node.rating, score = bestLines(node)[0];
  const praise = S.praise?.node === node ? S.praise.text : '';
  const head = r ? `${badge(r.cls, 28)}<div><b>${numberOf(node)} ${esc(node.move.san)} ${CLASSES[r.cls].phrase}</b><p>${esc(praise || explain(node, node.parent.move ? node.parent : null))}</p></div>`
    : `<div><b>${numberOf(node)} ${esc(node.move.san)}</b><p>${pool ? 'Waiting for the review to finish.' : 'Checking this move…'}</p></div>`;
  const why = r && !praise && ['inaccuracy', 'mistake', 'blunder'].includes(r.cls) ? punishment(node) : null;
  const actions = !r ? [] : node.missed ? [['best', 'Show the brilliant'], ['retry', 'Try it yourself']]
    : BAD.has(r.cls) ? [...(why ? [['why', 'Show why']] : []), ['best', 'Play the best line'], ['retry', 'Try it yourself']]
    : notBest(node) ? [['best', 'Show the best move']] : [];
  el.innerHTML = `<div class="say">${head}${score ? `<span class="pill ${winChance(score) >= .5 ? 'white' : 'black'}">${scoreText(score)}</span>` : ''}</div>
    ${why ? `<div class="why" style="--tint:var(--c-${r.cls})"><b>Why it's ${r.cls === 'inaccuracy' ? 'an' : 'a'} ${r.cls}</b><p>${esc(why.text)}</p><p class="why-line">${why.moves}</p></div>` : ''}
    ${node.missed ? `<div class="chance">${chanceBadge(28)}<div><b>You could have been brilliant</b><p>${esc(node.missed.text)}</p></div></div>` : ''}
    ${actions.length ? `<div class="say-actions">${actions.map(([say, label]) => `<button class="quiet" data-say="${say}">${label}</button>`).join('')}</div>` : ''}${name}`;
}
// The line to show instead of a move: the brilliant if there was one, otherwise the engine's first choice.
const bestFor = node => playLine(node.parent, node.parent.eval.lines[node.missed?.line || 0].pv.slice(0, 7)).first;
$('coach').onclick = e => {
  const name = e.target.closest('[data-say]')?.dataset.say;
  if (name === 'best') select(bestFor(S.cur));
  if (name === 'retry') startRetry(S.cur);
  if (name === 'why') showWhy(S.cur);
  if (name === 'reveal') { const { node } = S.retry; S.retry = null; select(bestFor(node)); }
  if (name === 'quit-retry') { const { node } = S.retry; S.retry = null; select(node, { sound: false }); }
};

function drawLines() {
  const node = S.cur, el = $('lines');
  // During a retry the lines would give the answer away.
  if (S.retry || terminalScore(node.fen)) { el.innerHTML = ''; return; }
  const lines = bestLines(node), depth = lines[0]?.depth;
  el.innerHTML = `<div class="lines-head"><span>Stockfish 19</span><span>${depth ? 'depth ' + depth : 'thinking…'}</span></div>` + [0, 1, 2].map(i => {
    const l = lines[i];
    if (!l) return '<div class="line"></div>';
    let ply = node.ply;
    const sans = lineToSan(node.fen, l.pv, 10).map((san, j) => {
      const number = ply % 2 === 0 ? `${ply / 2 + 1}.` : j === 0 ? `${(ply + 1) / 2}…` : '';
      ply++;
      return `<button data-line="${i}" data-steps="${j + 1}">${number ? `<i>${number}</i>` : ''}${san}</button>`;
    }).join('');
    return `<div class="line" data-uci="${l.pv[0]}"><span class="pill ${winChance(l) >= .5 ? 'white' : 'black'}">${scoreText(l)}</span><div>${sans}</div></div>`;
  }).join('');
}
$('lines').onclick = e => {
  const b = e.target.closest('button'), line = b && bestLines(S.cur)[+b.dataset.line];
  if (line) select(playLine(S.cur, line.pv.slice(0, +b.dataset.steps)).last);
};
$('panel-body').addEventListener('pointerover', e => {
  const uci = S.retry ? null : e.target.closest('[data-uci]')?.dataset.uci || null;
  if (S.cur && uci !== S.hover) { S.hover = uci; drawBoard(); }
});
$('panel-body').addEventListener('pointerleave', () => { if (S.cur && S.hover) { S.hover = null; drawBoard(); } });

// The moves played, in two columns, with variations indented under the move they branch from.
function drawMoves() {
  const marked = node => node.rating && !QUIET_CLASSES.includes(node.rating.cls);
  const cell = node => {
    const score = node.eval?.lines[0], cls = node.rating?.cls;
    return `<button class="mv${node === S.cur ? ' on' : ''}" data-node="${node.id}"${marked(node) ? ` style="--tint:var(--c-${cls})"` : ''}>${marked(node) || cls === 'book' ? badge(cls, 17) : '<s></s>'}<span>${esc(node.move.san)}</span>${node.missed ? `<em title="Missed brilliant: ${esc(node.missed.san)}">${chanceBadge(15)}</em>` : ''}${score ? `<small>${scoreText(score)}</small>` : ''}</button>`;
  };
  const variation = start => {
    let html = '', first = true;
    for (let n = start; n; n = n.children[0]) {
      html += `<button class="vm${n === S.cur ? ' on' : ''}" data-node="${n.id}">${marked(n) ? badge(n.rating.cls, 14) : ''}${n.move.color === 'w' || first ? `<i>${numberOf(n)}</i>` : ''}${esc(n.move.san)}</button>`;
      first = false;
      if (n !== start) for (const other of n.parent.children.slice(1)) { html += ` <span class="sub">(${variation(other)})</span> `; first = true; }
    }
    return html;
  };
  let html = '', open = false;
  for (let node = S.main[0]; node;) {
    const child = node.children.find(c => c.main);
    const branches = node.children.filter(c => !c.main).map(c => `<div class="variation">${variation(c)}</div>`).join('');
    if (child) {
      const white = child.move.color === 'w';
      if (!open) html += `<div class="row"><i>${Math.ceil(child.ply / 2)}</i>${white ? '' : '<span class="gap">…</span>'}`;
      html += cell(child);
      open = white;
      if (!white) html += '</div>';
    }
    if (branches) { if (open) html += '</div>'; open = false; html += branches; }
    node = child;
  }
  if (open) html += '</div>';
  if (S.game?.live) html += '<p class="final live"><i></i>Live. New moves show up by themselves.</p>';
  else if (S.game && S.game.result !== '*') html += `<p class="final">${esc(S.game.result.replace('1/2-1/2', '½–½').replace('-', '–'))}${S.game.ending ? ` · ${esc(S.game.ending)}` : ''}</p>`;
  $('movelist').innerHTML = html || '<p class="note">Moves you play show up here.</p>';
  const on = $('movelist').querySelector('.on'), list = $('movelist');
  if (S.tab !== 'moves' || !on || innerWidth <= 980) return;
  const a = on.getBoundingClientRect(), b = list.getBoundingClientRect();
  if (a.top < b.top + 8 || a.bottom > b.bottom - 8) list.scrollTop += a.top - b.top - b.height / 2;
}
function findNode(id) {
  const walk = [S.root];
  while (walk.length) { const n = walk.pop(); if (n.id === id) return n; walk.push(...n.children); }
}
$('movelist').onclick = e => { const id = e.target.closest('[data-node]')?.dataset.node; if (id) { stopPlay(); select(findNode(+id)); } };

// ---------- graph ----------

function drawGraph() {
  const el = $('graph');
  if (!S.game || el.hidden) return;
  let here = S.cur;
  while (here && !here.main) here = here.parent;
  const x = i => i / (S.main.length - 1) * 100, y = n => 100 - winChance(n.eval.lines[0]) * 100;
  const points = S.main.map((n, i) => n.eval?.lines[0] ? [x(i), y(n)] : null).filter(Boolean);
  const path = points.map(p => p.map(v => v.toFixed(2)).join(',')).join(' L');
  const dots = S.report ? S.main.map((n, i) => n.missed ? `<i class="chance-dot" style="left:${x(i)}%;top:${y(n)}%"></i>` : n.rating && ['brilliant', 'great', 'mistake', 'miss', 'blunder'].includes(n.rating.cls)
    ? `<i style="left:${x(i)}%;top:${y(n)}%;background:var(--c-${n.rating.cls})"></i>` : '').join('') : '';
  el.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${points.length > 1 ? `<path class="area" d="M${points[0][0]},100 L${path} L${points.at(-1)[0]},100 Z"/>` : ''}<path class="mid" d="M0,50H100"/></svg>${dots}<span class="here" style="left:${x(S.main.indexOf(here))}%"></span><span class="tip" hidden></span>`;
}
const graphIndex = e => {
  const box = $('graph').getBoundingClientRect(), last = S.main.length - 1;
  return Math.max(0, Math.min(last, Math.round((e.clientX - box.left) / box.width * last)));
};
$('graph').onclick = e => { stopPlay(); select(S.main[graphIndex(e)]); };
$('graph').onpointermove = e => {
  const i = graphIndex(e), node = S.main[i], tip = $('graph').querySelector('.tip');
  if (!tip) return;
  tip.hidden = !node?.move;
  if (!node?.move) return;
  tip.textContent = `${numberOf(node)} ${node.move.san}  ${scoreText(node.eval?.lines[0])}`;
  const at = i / (S.main.length - 1) * 100;
  tip.style.left = at + '%';
  tip.style.transform = `translateX(${-at}%)`;
};
$('graph').onpointerleave = () => { const tip = $('graph').querySelector('.tip'); if (tip) tip.hidden = true; };

// ---------- report ----------

const cycle = {};
function drawReport() {
  const g = S.game, r = S.report;
  const winner = { '1-0': `${g.white.name} won`, '0-1': `${g.black.name} won`, '1/2-1/2': 'Draw' }[g.result] || 'Unfinished';
  const how = g.ending && g.ending !== 'Normal' ? g.ending : winner;
  const opening = S.main.at(-1).opening;
  const cards = ['w', 'b'].map(c => {
    const p = g[c === 'w' ? 'white' : 'black'];
    return `<div class="card ${c === 'w' ? 'white' : 'black'}"><span class="name">${esc(p.name)}</span>
      <strong>${r?.[c].accuracy != null ? r[c].accuracy.toFixed(1) : '––'}</strong><span class="what">accuracy</span>
      <div class="elo"><b>${r?.[c].elo ?? '––'}</b><span>est. Elo${p.rating ? `, rated ${p.rating}` : ''}</span></div></div>`;
  }).join('');
  let html = `<p class="summary"><b>${esc(how)}</b>${opening ? `<br>${esc(opening.name)}` : ''}</p><div class="cards">${cards}</div>`;
  if (r) {
    const { brilliant, ...others } = CLASSES;
    const rows = Object.entries({ brilliant, chance: { label: 'Missed brilliant' }, ...others }).filter(([c]) => c !== 'forced').map(([c, { label }]) => {
      const n = s => r[s].counts[c]?.length || 0;
      const b = s => `<button data-cls="${c}" data-side="${s}" ${n(s) ? `aria-label="${label}, ${s === 'w' ? 'White' : 'Black'}: ${n(s)}. Show next"` : 'disabled'}>${n(s)}</button>`;
      return `<div class="tally" style="--tint:var(--c-${c === 'chance' ? 'brilliant' : c})"><span>${label}</span>${b('w')}${c === 'chance' ? chanceBadge(22) : badge(c, 22)}${b('b')}</div>`;
    }).join('');
    const grade = (s, p) => r[s].phases[p] ? `<em title="${CLASSES[r[s].phases[p]].label}">${badge(r[s].phases[p], 22)}</em>` : '<em>–</em>';
    const phases = ['opening', 'middlegame', 'endgame'].filter(p => r.w.phases[p] || r.b.phases[p])
      .map(p => `<div class="tally phase"><span>${p[0].toUpperCase() + p.slice(1)}</span>${grade('w', p)}<u></u>${grade('b', p)}</div>`).join('');
    html += `<button class="primary wide" id="walk">Walk through the game</button><div class="tallies">${rows}</div><div class="tallies">${phases}</div>
      <p class="fine">Accuracy, move ratings and Elo are Postmortem's own estimates, so they can differ from chess.com's.${g.official ? ` chess.com gave ${g.official.white} and ${g.official.black}.` : ''}</p>`;
  }
  $('tab-report').innerHTML = html;
}
$('tab-report').onclick = e => {
  if (e.target.id === 'walk') { S.tab = 'moves'; $('panel-body').scrollTop = 0; S.cur = S.root; return act('next'); }
  const b = e.target.closest('[data-cls]');
  if (!b) return;
  const nodes = S.report[b.dataset.side].counts[b.dataset.cls], key = b.dataset.cls + b.dataset.side;
  cycle[key] = ((cycle[key] ?? -1) + 1) % nodes.length;
  select(nodes[cycle[key]]);
};

// ---------- explorer ----------

const indexes = new Map();
let explorerToken = 0;
const short = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n.toLocaleString('en');
function resultBar(m) {
  const part = (n, c) => { const p = n / total(m) * 100; return n ? `<span class="${c}" style="width:${p}%">${p >= 14 ? Math.round(p) + '%' : ''}</span>` : ''; };
  return `<div class="wdl" title="White wins ${+m.white}, draws ${+m.draws}, Black wins ${+m.black}">${part(m.white, 'w')}${part(m.draws, 'd')}${part(m.black, 'b')}</div>`;
}

function drawExplorer() {
  const el = $('tab-explorer');
  if (!el.querySelector('.ex')) {
    el.insertAdjacentHTML('beforeend', '<div class="ex"><div class="ex-source"></div><div class="ex-moves"></div><div class="ex-names"></div><div class="ex-games"></div></div>');
    el.addEventListener('click', explorerClick);
  }
  const own = S.source === 'own';
  S.player ??= settings.user || (S.game?.source === 'chess.com' ? S.game.white.name : '');
  el.querySelector('.ex-source').innerHTML = `<div class="switch"><button data-source="masters" aria-pressed="${!own}">Masters</button><button data-source="own" aria-pressed="${own}">Player’s games</button></div>
    ${own ? `<form class="ex-player"><input aria-label="chess.com username" value="${esc(S.player)}" placeholder="chess.com username" autocomplete="off" spellcheck="false">
      <div class="switch"><button type="button" data-side="w" aria-pressed="${S.side === 'w'}">White</button><button type="button" data-side="b" aria-pressed="${S.side === 'b'}">Black</button></div></form>` : ''}`;
  const form = el.querySelector('.ex-player');
  if (form) {
    const pick = () => { const v = form.querySelector('input').value.trim(); if (v !== S.player) { S.player = v; drawExplorer(); } };
    form.onsubmit = e => { e.preventDefault(); pick(); };
    form.querySelector('input').onchange = pick;
  }
  const names = variationsFrom(S.cur.fen);
  el.querySelector('.ex-names').innerHTML = names.length ? `<h3>Variations from here</h3>${names.map((v, i) => `<button class="named" data-named="${i}" data-uci="${v.moves[0]}"><span>${v.eco}</span><b>${esc(v.name)}</b><i>${lineToSan(S.cur.fen, v.moves, 3).join(' ')}${v.moves.length > 3 ? ' …' : ''}</i></button>`).join('')}` : '';
  fillExplorer();
}

async function fillExplorer() {
  const token = ++explorerToken, node = S.cur, el = $('tab-explorer');
  const moves = el.querySelector('.ex-moves'), games = el.querySelector('.ex-games');
  const stale = () => token !== explorerToken || S.cur !== node || S.tab !== 'explorer';
  const table = list => {
    const all = list.reduce((a, m) => a + total(m), 0);
    return list.map(m => {
      const after = playUci(node.fen, m.uci), name = after && openingAt(after.after);
      return `<button class="ex-row" data-uci="${esc(m.uci)}" data-play="${esc(m.uci)}"><b>${esc(m.san)}</b><span title="${total(m).toLocaleString('en')} games">${short(total(m))}</span><span>${Math.round(total(m) / all * 100)}%</span>${resultBar(m)}${name && name.name !== node.opening?.name ? `<i>${esc(name.name)}</i>` : ''}</button>`;
    }).join('');
  };
  // When the database can't be reached, book moves still give something to click.
  const bookTable = () => bookMoves(node.fen).map(({ uci, opening }) => `<button class="ex-row" data-uci="${uci}" data-play="${uci}"><b>${playUci(node.fen, uci).san}</b><i>${esc(opening?.name || '')}</i></button>`).join('');
  moves.classList.add('loading');
  try {
    if (S.source === 'masters') {
      await new Promise(r => setTimeout(r, 180)); // skip positions that are only passed through
      if (stale()) return;
      const data = await mastersAt(node.fen);
      if (stale()) return;
      moves.innerHTML = data.moves.length ? table(data.moves) : '<p class="note">No master games continued from this position.</p>';
      games.innerHTML = data.topGames?.length ? `<h3>Top games</h3>${data.topGames.map(g => `<a class="top-game" data-go href="review?m=${esc(g.id)}"><span>${esc(g.white.name)} <i>${esc(g.white.rating)}</i><br>${esc(g.black.name)} <i>${esc(g.black.rating)}</i></span><b>${g.winner === 'white' ? '1–0' : g.winner === 'black' ? '0–1' : '½–½'}</b><span>${esc(g.year)}</span></a>`).join('')}` : '';
    } else {
      games.innerHTML = '';
      if (!S.player) { moves.innerHTML = '<p class="note">Enter a chess.com username to see what they play here.</p>'; return; }
      const key = S.player.toLowerCase();
      if (!indexes.has(key)) {
        const index = new PlayerIndex(S.player);
        moves.innerHTML = '<p class="note">Fetching games…</p>';
        const first = index.load(3, n => { if (S.tab === 'explorer') moves.innerHTML = `<p class="note">Reading ${plural(n, 'game')}…</p>`; });
        indexes.set(key, { index, first });
        first.catch(() => indexes.delete(key));
      }
      const { index, first } = indexes.get(key);
      await first;
      if (stale()) return;
      const list = index.at(node.fen, S.side);
      moves.innerHTML = (list.length ? table(list) : `<p class="note">${esc(S.player)} hasn't continued from this position as ${S.side === 'w' ? 'White' : 'Black'} in these games.</p>`)
        + `<p class="note">${plural(index.count, 'game')} read. ${index.next !== null ? '<button class="quiet" data-older>Add older games</button>' : ''}</p>`;
    }
  } catch (error) {
    if (!stale()) { moves.innerHTML = `<p class="note">${esc(error.message)}</p>` + bookTable(); games.innerHTML = ''; }
  } finally { if (!stale()) moves.classList.remove('loading'); }
}

async function explorerClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.source) { S.source = b.dataset.source; drawExplorer(); }
  else if (b.dataset.side) { S.side = b.dataset.side; drawExplorer(); }
  else if (b.dataset.play) { stopPlay(); select(playLine(S.cur, [b.dataset.play]).last); }
  else if (b.dataset.named) { stopPlay(); select(playLine(S.cur, variationsFrom(S.cur.fen)[+b.dataset.named].moves).last); }
  else if ('older' in b.dataset) {
    const entry = indexes.get(S.player.toLowerCase());
    b.disabled = true;
    b.textContent = 'Fetching…';
    try { await entry.index.load(6); if (S.tab === 'explorer') fillExplorer(); }
    catch (error) { b.disabled = false; b.textContent = error.message; }
  }
}

// ---------- sound ----------

let audio = null;
function knock(move) {
  if (!settings.sound) return;
  audio ||= new AudioContext();
  const t = audio.currentTime, hit = (at, pitch, volume) => {
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, at);
    osc.frequency.exponentialRampToValueAtTime(pitch * .45, at + .06);
    gain.gain.setValueAtTime(volume, at);
    gain.gain.exponentialRampToValueAtTime(.001, at + .09);
    osc.connect(gain).connect(audio.destination);
    osc.start(at); osc.stop(at + .1);
  };
  hit(t, move.captured ? 420 : 300, .22);
  if (move.captured) hit(t + .045, 250, .2);
  if (/[+#]/.test(move.san)) hit(t + .09, 640, .12);
}

// ---------- settings ----------

$('open-settings').innerHTML = UI.settings;
$('open-settings').onclick = () => {
  const choice = (name, label, options, note = '') => `<fieldset><legend>${label}</legend><div class="switch">${Object.entries(options).map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}" ${settings[name] === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>${note ? `<p>${note}</p>` : ''}</fieldset>`;
  const toggle = (name, label) => `<label class="check"><input type="checkbox" name="${name}" ${settings[name] ? 'checked' : ''}>${label}</label>`;
  $('settings').innerHTML = `<form method="dialog"><h2>Settings</h2>
    <label class="text">Your chess.com username<input name="user" value="${esc(settings.user)}" autocomplete="off" spellcheck="false"></label>
    ${choice('quality', 'Review depth', Object.fromEntries(Object.entries(QUALITY).map(([k, q]) => [k, q.label])), 'Deep takes several times longer.')}
    ${choice('engine', 'Engine', { lite: 'Fast', browser: 'Strong' }, 'Strong is the same Stockfish as the desktop app. It is a one-time 99 MB download, and reviews take longer. Fast is a smaller version of it.')}
    ${choice('board', 'Board', BOARDS)}
    ${toggle('arrows', 'Show best-move arrows')}${toggle('sound', 'Move sounds')}
    <button class="primary wide">Done</button></form>`;
  $('settings').showModal();
};
let mustReload = false;
$('settings').addEventListener('change', e => {
  const { name, type, checked, value } = e.target, old = settings[name];
  saveSettings({ [name]: type === 'checkbox' ? checked : value.trim() });
  if (name === 'engine') return location.reload();
  applyTheme();
  if (['quality', 'engine', 'user'].includes(name) && old !== settings[name]) mustReload = true;
  if (name === 'arrows' && S.cur) drawBoard();
});
$('settings').addEventListener('click', e => { if (e.target === $('settings')) $('settings').close(); });
$('settings').addEventListener('close', () => { if (mustReload) { mustReload = false; S.player = null; route(); } });
function applyTheme() { document.documentElement.dataset.board = settings.board; }

applyTheme();
Promise.all([loadOpenings().catch(() => {}), findEngine()]).then(route);
