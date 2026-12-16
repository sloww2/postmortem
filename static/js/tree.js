// A game as a tree: the moves played, plus any variations tried from them.
import { Chess } from '../vendor/chess.js';
import { openingAt } from './openings.js';

let nextId = 1;
const makeNode = (parent, move) => ({
  id: nextId++, parent, move, children: [],
  uci: move && move.from + move.to + (move.promotion || ''),
  fen: move ? move.after : null, ply: parent ? parent.ply + 1 : 0,
  opening: null, main: false, eval: null, rating: null,
});

export function newTree(fen = new Chess().fen()) {
  const root = makeNode(null, null);
  root.fen = fen;
  root.main = true;
  const [, turn, , , , number] = fen.split(' ');
  root.ply = (Math.max(1, +number || 1) - 1) * 2 + (turn === 'b' ? 1 : 0);
  root.opening = openingAt(fen);
  return root;
}

export function addMove(parent, move, main = false) {
  const uci = move.from + move.to + (move.promotion || '');
  const existing = parent.children.find(c => c.uci === uci);
  if (existing) return existing;
  const node = makeNode(parent, move);
  node.main = main;
  node.opening = openingAt(node.fen) || parent.opening;
  parent.children.push(node);
  return node;
}

export function readPgn(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const headers = chess.getHeaders();
  const clocks = new Map(chess.getComments().map(c => [c.fen, (c.comment || '').match(/%clk (\d+):(\d+):([\d.]+)/)]));
  const history = chess.history({ verbose: true });
  const root = newTree(history[0]?.before || chess.fen());
  const main = [root];
  for (const move of history) {
    const node = addMove(main.at(-1), move, true);
    const clock = clocks.get(node.fen);
    if (clock) node.clock = +clock[1] * 3600 + +clock[2] * 60 + +clock[3];
    main.push(node);
  }
  return { headers, root, main };
}
export const numberOf = node => Math.ceil(node.ply / 2) + (node.move.color === 'w' ? '.' : '…');
