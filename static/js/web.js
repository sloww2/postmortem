// The website version: what the local server did, done in the browser.
// chess.com and Lichess both allow pages on any site to read their public data.

import { settings, saveSettings } from './store.js';

const USERNAME = /^[A-Za-z0-9_-]{2,40}$/;

// The strong engine is the desktop app's Stockfish 19 (same loader file, byte for byte).
// Its 99 MB network file is too big for free hosts, so it comes from npm through unpkg and the browser keeps it.
// (pm:test-strong lets a local test server stand in for unpkg. The fingerprint check below still applies.)
const testUrl = () => { try { return localStorage.getItem('pm:test-strong'); } catch { return null; } };
const STRONG = testUrl() || 'https://unpkg.com/stockfish@19.0.2/bin/stockfish-19-single.wasm';
// SHA-256 of that file, the same as the desktop app's copy and unpkg's listing: a changed file is refused.
const FINGERPRINT = '991bede2f253ebb08ff01fcc48270f4b9c8e66b12d5bd5f8d6f52eb3e3b3a740';
let verified = '';
// The engines load the checked bytes from this blob: URL, never the network copy.
export const strongWasm = () => verified;

// Downloads and checks it once before any engine starts.
export async function prepareEngine() {
  if (settings.engine === 'lite') return;
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99;padding:10px 16px;border-radius:10px;'
    + 'background:#1d2b24;color:#eef3ef;font:600 14px/1.4 system-ui,sans-serif;box-shadow:0 6px 24px #0006;max-width:calc(100% - 32px)';
  bar.textContent = 'Loading the strong engine…';
  document.body.append(bar);
  try {
    const response = await fetch(STRONG);
    if (!response.ok) throw new Error(response.status);
    const size = +response.headers.get('Content-Length') || 99169054, reader = response.body.getReader();
    const parts = [];
    let got = 0, shown = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (got - shown > 2e6) { shown = got; bar.textContent = `Downloading the strong engine (only once): ${Math.round(got / 1e6)} of ${Math.round(size / 1e6)} MB`; }
    }
    const blob = new Blob(parts, { type: 'application/wasm' });
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    if ([...hash].map(b => b.toString(16).padStart(2, '0')).join('') !== FINGERPRINT) throw new Error('changed file');
    verified = URL.createObjectURL(blob);
    bar.remove();
  } catch {
    saveSettings({ engine: 'lite' });
    bar.textContent = "Couldn't download the strong engine, so the fast one is used. You can try again in Settings.";
    setTimeout(() => bar.remove(), 6000);
  }
}
const fail = (code, message) => Object.assign(new Error(message), { code });

const memory = new Map();
async function get(url, { pgn = false, ttl = 60 } = {}) {
  const hit = memory.get(url);
  if (hit && hit.until > Date.now()) return hit.body;
  const host = new URL(url).hostname;
  let response;
  try { response = await fetch(url, { ...(pgn ? { headers: { Accept: 'application/x-chess-pgn' } } : {}), ...(ttl <= 2 ? { cache: 'no-store' } : {}) }); }
  catch { throw fail('offline', `Couldn't reach ${host}. Check your internet connection.`); }
  if (response.status === 404) throw fail('not_found', `${host} has nothing at that address.`);
  if (response.status === 429) throw fail('busy', `${host} is asking us to slow down. Wait a minute and try again.`);
  if (!response.ok) throw fail('upstream', `${host} answered with error ${response.status}.`);
  const body = pgn ? await response.text() : await response.json();
  if (memory.size > 800) memory.clear();
  memory.set(url, { until: Date.now() + ttl * 1000, body });
  return body;
}

function checkUser(name) {
  if (!USERNAME.test(name || '')) throw fail('bad_user', "That doesn't look like a username.");
  return name.toLowerCase();
}

async function archives(user) {
  try { return [...(await get(`https://api.chess.com/pub/player/${user}/games/archives`, { ttl: 600 })).archives].reverse(); }
  catch (error) {
    if (error.code === 'not_found') throw fail('no_user', `There is no chess.com player called ${user}.`);
    throw error;
  }
}

const side = s => ({ name: s.username, rating: s.rating, result: s.result });
const slim = g => ({
  url: g.url, uuid: g.uuid, pgn: g.pgn, end: g.end_time, timeClass: g.time_class, timeControl: g.time_control,
  rules: g.rules || 'chess', rated: g.rated, white: side(g.white), black: side(g.black), accuracies: g.accuracies, eco: g.eco,
});
const months = new Map();
async function monthGames(url) {
  if (!months.has(url)) {
    const job = get(url, { ttl: 20 }).then(d => d.games.filter(g => g.pgn).map(slim));
    months.set(url, job);
    job.catch(() => months.delete(url));
  }
  return months.get(url);
}

async function game(q) {
  const link = q.url || '';
  const lichess = link.match(/lichess\.org\/(?:game\/export\/)?([A-Za-z0-9]{8})/);
  if (lichess) {
    const pgn = await get(`https://lichess.org/game/export/${lichess[1]}?evals=false&clocks=true`, { pgn: true, ttl: q.live ? 2 : 30 });
    return { source: 'lichess', url: `https://lichess.org/${lichess[1]}`, pgn };
  }
  if (!link.includes('chess.com')) throw fail('bad_link', "That isn't a chess.com or Lichess game link.");
  const found = link.match(/game[^?#]*?\/([0-9a-f]{8}-[0-9a-f-]{27}|\d{5,})/);
  if (!found) throw fail('bad_link', "That chess.com link doesn't point to a game.");
  if (!q.user) throw fail('need_user', 'Who played in this game?');
  const user = checkUser(q.user), id = found[1];
  // The public API has no lookup by game number, so walk back through the player's months.
  const list = await archives(user);
  const hint = (q.t || '').match(/^(\d{4})-(\d{2})$/);
  const hinted = hint ? list.filter(m => m.endsWith(`/${hint[1]}/${hint[2]}`)) : [];
  for (const month of [...hinted, ...list.slice(0, 36)]) {
    for (const g of await monthGames(month)) {
      if (g.url.split('/').pop() === id || g.uuid === id) return { source: 'chess.com', ...g };
    }
  }
  throw fail('not_in_archive', `${user} has no finished game with that link. chess.com only shares games once they're over, so a game in progress can't be watched live (Lichess games can).`);
}

async function games(q) {
  const user = checkUser(q.user);
  const skip = +q.skip || 0, want = Math.min(+q.months || 1, 12);
  const list = await archives(user);
  let found = [], at = skip;
  while (at < list.length && (at < skip + want || (!found.length && at < skip + 6))) {
    found = found.concat((await monthGames(list[at])).sort((a, b) => (b.end || 0) - (a.end || 0)));
    at++;
  }
  return { user, games: found, next: at < list.length ? at : null };
}

async function masters(q) {
  const fen = q.fen || '';
  if (fen.length > 100 || !/^[pnbrqkPNBRQK1-8/]+ [wb] /.test(fen)) throw fail('bad_fen', "That isn't a valid position.");
  return get('https://explorer.lichess.ovh/masters?' + new URLSearchParams({ fen, moves: 12, topGames: 4 }), { ttl: 86400 });
}

async function masterGame(q) {
  if (!/^[A-Za-z0-9]{8}$/.test(q.id || '')) throw fail('bad_link', "That isn't a masters game.");
  return { source: 'masters', url: '', pgn: await get(`https://explorer.lichess.ovh/masters/pgn/${q.id}`, { pgn: true, ttl: 86400 }) };
}

// Best-game searches stay in this browser.
const bestKey = user => 'pm:best:' + checkUser(user);
function best(q) {
  try { return { best: JSON.parse(localStorage.getItem(bestKey(q.user))) }; } catch { return { best: null }; }
}
export function saveBest(data) {
  try { localStorage.setItem(bestKey(data.user), JSON.stringify(data)); }
  catch { throw new Error("The search couldn't be saved in this browser."); }
}

async function tv() {
  const channels = await get('https://lichess.org/api/tv/channels', { ttl: 10 });
  const games = Object.entries(channels).filter(([name]) => ['best', 'bullet', 'blitz', 'rapid', 'classical'].includes(name.toLowerCase()))
    .map(([channel, c]) => ({ channel, id: c.gameId, name: c.user.name, rating: c.rating }));
  return { games: games.sort((a, b) => (b.rating || 0) - (a.rating || 0)) };
}

const ROUTES = { '/api/tv': tv, '/api/game': game, '/api/games': games, '/api/masters': masters, '/api/master-game': masterGame, '/api/best': best };
export async function api(path, params = {}) {
  const run = ROUTES[path];
  if (!run) throw fail('missing', 'That part of Postmortem only works in the desktop version.');
  return run(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])));
}
