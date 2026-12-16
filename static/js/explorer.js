// Explorer data: master games, and any chess.com player's own games indexed by position.
import { Chess } from '../vendor/chess.js';
import { positionKey } from './openings.js';

import { api } from './web.js';
export { api };

const masters = new Map();
export async function mastersAt(fen) {
  const key = positionKey(fen);
  if (!masters.has(key)) masters.set(key, await api('/api/masters', { fen }));
  return masters.get(key);
}

const DEPTH = 30; // half-moves indexed per game
const START = new Chess().fen();
const steps = new Map();
export const total = m => m.white + m.draws + m.black;

export class PlayerIndex {
  constructor(user) { Object.assign(this, { user, next: 0, count: 0, sides: { w: new Map(), b: new Map() } }); }

  async load(months, onProgress) {
    const data = await api('/api/games', { user: this.user, months, skip: this.next });
    this.next = data.next;
    let since = performance.now();
    for (const game of data.games) {
      this.add(game);
      if (performance.now() - since > 25) { onProgress?.(this.count); await new Promise(r => setTimeout(r)); since = performance.now(); }
    }
    return this;
  }

  add(game) {
    if (game.rules !== 'chess' || /\[SetUp "1"\]/.test(game.pgn)) return;
    const color = game.white.name.toLowerCase() === this.user.toLowerCase() ? 'w' : 'b';
    const result = game.white.result === 'win' ? 'white' : game.black.result === 'win' ? 'black' : 'draws';
    const text = game.pgn.split(/\n\s*\n/).slice(1).join(' ').replace(/\{[^}]*\}/g, ' ');
    const sans = text.split(/\s+/).filter(t => /^[KQRBNa-hO]/.test(t)).slice(0, DEPTH);
    let fen = START, path = '';
    for (const san of sans) {
      path += san + ' ';
      let step = steps.get(path);
      if (!step) {
        try { const m = new Chess(fen).move(san); step = { fen: m.after, san: m.san, uci: m.from + m.to + (m.promotion || '') }; }
        catch { break; }
        steps.set(path, step);
      }
      const key = positionKey(fen), side = this.sides[color];
      if (!side.has(key)) side.set(key, new Map());
      const moves = side.get(key);
      if (!moves.has(step.uci)) moves.set(step.uci, { uci: step.uci, san: step.san, white: 0, draws: 0, black: 0 });
      moves.get(step.uci)[result]++;
      fen = step.fen;
    }
    this.count++;
  }

  at(fen, color) {
    const moves = [...(this.sides[color].get(positionKey(fen))?.values() || [])];
    return moves.sort((a, b) => total(b) - total(a));
  }
}
