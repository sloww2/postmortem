// Turns engine scores into move ratings, accuracy, estimated rating and plain-language notes.
import { Chess } from '../vendor/chess.js';

export const CLASSES = {
  brilliant:  { label: 'Brilliant',  phrase: 'is brilliant' },
  great:      { label: 'Great',      phrase: 'is a great move' },
  best:       { label: 'Best',       phrase: 'is the best move' },
  excellent:  { label: 'Excellent',  phrase: 'is excellent' },
  good:       { label: 'Good',       phrase: 'is good' },
  book:       { label: 'Book',       phrase: 'is a book move' },
  forced:     { label: 'Forced',     phrase: 'is forced' },
  inaccuracy: { label: 'Inaccuracy', phrase: 'is an inaccuracy' },
  mistake:    { label: 'Mistake',    phrase: 'is a mistake' },
  miss:       { label: 'Miss',       phrase: 'is a miss' },
  blunder:    { label: 'Blunder',    phrase: 'is a blunder' },
};
export const BAD = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

// Chance of winning for White, 0..1
export function winChance(score) {
  if (!score) return 0.5;
  if (score.mate !== undefined) {
    if (score.mate === 0) return score.winner === 'w' ? 1 : 0;
    return score.mate > 0 ? 1 : 0;
  }
  return 1 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, score.cp))));
}
export const chanceFor = (score, color) => color === 'w' ? winChance(score) : 1 - winChance(score);

export function scoreText(score, signed = true) {
  if (!score) return '…';
  if (score.mate !== undefined) return score.mate === 0 ? '#' : (score.mate < 0 ? '-' : '') + 'M' + Math.abs(score.mate);
  const pawns = score.cp / 100;
  const text = Math.abs(pawns).toFixed(Math.abs(pawns) >= 10 ? 1 : 2);
  if (!signed) return text;
  return (pawns > 0.004 ? '+' : pawns < -0.004 ? '-' : '') + text;
}

export function uciToMove(uci) { return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }; }
export function playUci(fen, uci) {
  try { return new Chess(fen).move(uciToMove(uci)); } catch { return null; }
}
export function lineToSan(fen, pv, limit = 12) {
  const chess = new Chess(fen), out = [];
  for (const uci of pv.slice(0, limit)) {
    try { out.push(chess.move(uciToMove(uci)).san); } catch { break; }
  }
  return out;
}

// How much material the mover leaves on offer after a move, in pawns, net of what it just captured.
// Looks at each way to take a piece and the best immediate recapture.
export function sacrifice(move) {
  const chess = new Chess(move.after);
  let worst = 0, piece = null;
  for (const take of chess.moves({ verbose: true })) {
    if (!take.captured || take.captured === 'p') continue;
    chess.move(take);
    let back = 0;
    for (const reply of chess.moves({ verbose: true })) {
      if (!reply.captured) continue;
      chess.move(reply);
      const guarded = chess.moves({ verbose: true }).some(m => m.to === reply.to && m.captured);
      chess.undo();
      back = Math.max(back, VALUE[reply.captured] - (guarded ? VALUE[reply.piece] : 0));
      if (back >= VALUE[take.captured]) break;
    }
    chess.undo();
    const loss = VALUE[take.captured] - back;
    if (loss > worst) { worst = loss; piece = take.captured; }
  }
  const value = worst - (move.captured ? VALUE[move.captured] : 0);
  return { value, piece };
}

// A piece that was lost whatever you played isn't a sacrifice: some other move must have kept the material.
function couldKeepMaterial(fen, value) {
  return new Chess(fen).moves({ verbose: true }).some(m => sacrifice(m).value <= value - 2);
}

// The piece a move gives up on purpose, if it does so from a position where that takes some nerve.
// other: winning chances with the next best move. reached: chances after this one.
function brilliantOffer(move, { reached, other, legalMoves }) {
  if (reached < 0.45 || other >= 0.95 || legalMoves <= 2) return null;
  const offer = sacrifice(move);
  return offer.value >= 2 && couldKeepMaterial(move.before, offer.value) ? offer.piece : null;
}

// A brilliant move that was there while something else was played. Held to the same standard as a played one:
// the engine's first choice, or a second choice that is just as strong.
export function missedBrilliant(fen, before, played) {
  const legalMoves = new Chess(fen).moves().length;
  for (const line of [0, 1]) {
    const it = before.lines[line], rival = before.lines[1 - line];
    if (!it || !rival || !it.pv.length || it.pv[0] === played) continue;
    const move = playUci(fen, it.pv[0]);
    if (!move || move.san.endsWith('#')) continue;
    const reached = chanceFor(it, move.color), other = chanceFor(rival, move.color);
    if (other - reached >= 0.02) continue;
    const piece = brilliantOffer(move, { reached, other, legalMoves });
    if (piece) return { line, uci: it.pv[0], san: move.san, piece, text: `${move.san} was there. It offers the ${NAME[piece]}${it.mate ? ` and forces mate in ${Math.abs(it.mate)}` : ', and it works'}.` };
  }
  return null;
}

// before/after: engine results ({lines}) for the positions around the move.
// previous: the opponent's rated move just before, if any.
export function rateMove({ move, uci, before, after, previous, isBook, legalMoves }) {
  const color = move.color;
  const best = before.lines[0], second = before.lines[1];
  const isBest = best.pv[0] === uci || move.san.endsWith('#');
  const top = chanceFor(best, color);
  const reached = chanceFor(after.lines[0], color);
  const loss = isBest ? 0 : Math.max(0, top - reached);
  const rated = { loss, top, reached, best: best.pv[0], isBest };
  rated.accuracy = moveAccuracy(loss);

  const name = () => {
    if (isBook) return 'book';
    if (legalMoves === 1) return 'forced';
    if (loss < 0.02) {
      const other = second ? chanceFor(isBest ? second : best, color) : 0;
      rated.sacrificed = brilliantOffer(move, { reached, other, legalMoves });
      if (rated.sacrificed) return 'brilliant';
      const retake = move.captured && previous?.captured && previous.to === move.to;
      if (isBest && second && !retake && reached >= 0.45 && top - chanceFor(second, color) >= 0.15) return 'great';
      return isBest ? 'best' : 'excellent';
    }
    if (loss < 0.05) return 'good';
    // The opponent slipped and the chance to punish it went by, without making things worse than before.
    const chance = previous && previous.loss >= 0.1 && top >= 0.65;
    if (chance && loss >= 0.1 && reached >= 0.4) return 'miss';
    if (loss < 0.1) return 'inaccuracy';
    return loss < 0.2 ? 'mistake' : 'blunder';
  };
  rated.cls = name();
  return rated;
}

export function moveAccuracy(loss) {
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-4.354 * loss) - 3.1669));
}

// Game accuracy: moves in sharp phases weigh more, and single disasters pull the score down.
export function gameAccuracy(moves, color) {
  const chances = [0.5, ...moves.map(m => m.white)];
  const window = Math.max(2, Math.min(8, Math.round(moves.length / 10)));
  const items = [];
  moves.forEach((m, i) => {
    if (m.color !== color) return;
    const from = Math.max(0, Math.min(i + 1 - Math.floor(window / 2), chances.length - window));
    const part = chances.slice(from, from + window);
    const mean = part.reduce((a, b) => a + b, 0) / part.length;
    const spread = Math.sqrt(part.reduce((a, b) => a + (b - mean) ** 2, 0) / part.length) * 100;
    items.push({ accuracy: m.accuracy, weight: Math.max(0.5, Math.min(12, spread)) });
  });
  if (!items.length) return null;
  const total = items.reduce((a, b) => a + b.weight, 0);
  const weighted = items.reduce((a, b) => a + b.accuracy * b.weight, 0) / total;
  const harmonic = items.length / items.reduce((a, b) => a + 1 / Math.max(1, b.accuracy), 0);
  return (weighted + harmonic) / 2;
}

// Rough playing strength for one game. Accuracy sets the level; a known rating steadies it,
// because one short or easy game says little on its own.
const CURVE = [[0, 100], [40, 250], [50, 400], [60, 650], [70, 1050], [75, 1300], [80, 1580],
  [85, 1880], [90, 2220], [94, 2520], [97, 2780], [100, 3100]];
export function estimateElo(accuracy, rating, moveCount) {
  if (accuracy === null || moveCount < 5) return null;
  let elo = CURVE.at(-1)[1];
  for (let i = 1; i < CURVE.length; i++) {
    const [a0, e0] = CURVE[i - 1], [a1, e1] = CURVE[i];
    if (accuracy <= a1) { elo = e0 + (e1 - e0) * (accuracy - a0) / (a1 - a0); break; }
  }
  if (rating) {
    const trust = Math.min(0.6, 0.2 + moveCount / 80);
    elo = elo * trust + rating * (1 - trust);
  }
  return Math.round(elo / 50) * 50;
}

export function phaseOf(fen, ply) {
  const pieces = (fen.split(' ')[0].match(/[nbrq]/gi) || []).length;
  if (pieces <= 6) return 'endgame';
  return ply <= 20 && pieces > 10 ? 'opening' : 'middlegame';
}

export function phaseGrade(moves) {
  if (!moves.length) return null;
  const average = moves.reduce((a, m) => a + m.loss, 0) / moves.length;
  return average < 0.012 ? 'best' : average < 0.025 ? 'excellent' : average < 0.045 ? 'good'
    : average < 0.07 ? 'inaccuracy' : average < 0.11 ? 'mistake' : 'blunder';
}

// One or two sentences about a rated move.
export function explain(node, previousNode) {
  const r = node.rating, color = node.move.color;
  if (!r) return '';
  const bestLine = node.parent.eval?.lines[0], answer = node.eval?.lines[0];
  const bestSan = bestLine && lineToSan(node.parent.fen, bestLine.pv, 1)[0];
  const mates = s => s?.mate !== undefined && s.mate !== 0 && (s.mate > 0) === (color === 'w');
  const mated = s => s?.mate !== undefined && s.mate !== 0 && (s.mate > 0) !== (color === 'w');
  const in_ = n => `mate in ${Math.abs(n)}`;
  if (node.move.san.endsWith('#')) return 'Checkmate.';
  switch (r.cls) {
    case 'book': return 'Known opening theory.';
    case 'forced': return 'The only legal move.';
    case 'brilliant': return `Offers the ${NAME[r.sacrificed]}, and it works.`;
    case 'great': return 'The only move that keeps this result. Everything else is clearly worse.';
    case 'best': return mates(answer) ? `Keeps ${in_(answer.mate)} on the board.` : 'Exactly what the engine would play.';
    case 'excellent': return `Practically as strong as ${bestSan}.`;
    case 'good': return `Solid. ${bestSan} was slightly better.`;
  }
  if (mates(bestLine) && !mates(answer)) return `Misses ${in_(bestLine.mate)}, starting with ${bestSan}.`;
  if (mated(answer)) return `Allows ${in_(answer.mate)}. ${bestSan} was better.`;
  if (r.cls === 'miss') return `${previousNode ? previousNode.move.san + ' was an error, and ' : ''}${bestSan} would have punished it.`;
  const reply = answer?.pv?.[0] && playUci(node.fen, answer.pv[0]);
  if (reply?.captured && reply.captured !== 'p') {
    const guarded = new Chess(reply.after).isAttacked(reply.to, color);
    if (!guarded || VALUE[reply.captured] > VALUE[reply.piece]) return `Loses the ${NAME[reply.captured]} to ${reply.san}. ${bestSan} was better.`;
  }
  const tail = r.reached < 0.25 && r.top >= 0.4 ? ' This turns the game around.' : r.top > 0.7 && r.reached < 0.6 ? ' This lets the advantage go.' : '';
  return `${bestSan} was better.${tail}`;
}
