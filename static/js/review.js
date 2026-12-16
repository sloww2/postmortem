// Rates a whole game once its positions have engine scores. Shared by the review page and the best-game search.
import { Chess } from '../vendor/chess.js';
import { rateMove, missedBrilliant, winChance, gameAccuracy, estimateElo, phaseOf, phaseGrade } from './analysis.js';
import { isBook } from './openings.js';
import { settings, hash } from './store.js';

// Review depth is capped per position, so one sharp position can't stall a game.
export const QUALITY = {
  quick:    { label: 'Quick',    depth: 12, movetime: 600 },
  standard: { label: 'Standard', depth: 16, movetime: 1500 },
  deep:     { label: 'Deep',     depth: 20, movetime: 6000 },
};
// Capped by work instead of time (200 nodes is about 1 ms for the browser engine): the same game always
// gets the same result, however busy the computer is.
export const reviewOptions = () => {
  const { depth, movetime } = QUALITY[settings.quality] || QUALITY.standard;
  return { depth, nodes: movetime * 200, multipv: 2 };
};
// The Windows and full browser builds are the same engine, so their reviews are interchangeable.
export const reviewKey = main => hash([main[0].fen, ...main.slice(1).map(n => n.uci), settings.engine === 'lite' ? 'lite' : 'full', settings.quality].join(' '));

export function rateNode(node, book = false) {
  const before = node.parent.eval, after = node.eval;
  if (!before?.lines.length || !after?.lines.length || !before.lines[0].pv.length) return;
  const last = node.parent.rating && { ...node.parent.rating, captured: node.parent.move.captured, to: node.parent.move.to };
  node.rating = rateMove({ move: node.move, uci: node.uci, before, after, previous: last, isBook: book, legalMoves: new Chess(node.parent.fen).moves().length });
  // Trying the brilliant that was missed shouldn't rate it differently because of a shallower search.
  const found = !node.main && node.parent.children.find(c => c.missed?.uci === node.uci)?.missed;
  if (found) Object.assign(node.rating, { cls: 'brilliant', sacrificed: found.piece, loss: 0 });
  // Only for moves from the game: what was there to be found instead.
  node.missed = node.main && !book && node.rating.cls !== 'brilliant' ? missedBrilliant(node.parent.fen, before, node.uci) : null;
}

export function rateGame(main) {
  let inBook = true;
  main.slice(1).forEach(node => {
    inBook = inBook && isBook(node.fen);
    rateNode(node, inBook);
  });
}

// ratings: the players' known ratings, {w, b}
export function reportOn(main, ratings) {
  const moves = main.slice(1).filter(n => n.rating).map(n => ({ node: n, color: n.move.color, cls: n.rating.cls, loss: n.rating.loss, accuracy: n.rating.accuracy, white: winChance(n.eval.lines[0]), phase: phaseOf(n.parent.fen, n.ply) }));
  const side = color => {
    const own = moves.filter(m => m.color === color), accuracy = gameAccuracy(moves, color);
    const counts = {}, phases = {};
    for (const m of own) {
      (counts[m.cls] ||= []).push(m.node);
      if (m.node.missed) (counts.chance ||= []).push(m.node);
    }
    for (const p of ['opening', 'middlegame', 'endgame']) phases[p] = phaseGrade(own.filter(m => m.phase === p));
    return { accuracy, counts, phases, elo: estimateElo(accuracy, ratings[color], own.length) };
  };
  return { w: side('w'), b: side('b') };
}
