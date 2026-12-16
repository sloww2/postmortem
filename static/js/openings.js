// Opening names and named variations, from the CC0 lichess-org/chess-openings list.
// nodes: [lineIndex or -1, [[uci, childIndex], ...]], keys: position -> node index.
let book = { lines: [], nodes: [], keys: new Map() };

export const positionKey = fen => fen.split(' ').slice(0, 4).join(' ');

export async function loadOpenings() {
  const data = await (await fetch('static/data/openings.json')).json();
  book = { lines: data.lines, nodes: data.nodes, keys: new Map(data.keys.map((k, i) => [k, i])) };
}
const line = i => i >= 0 ? { eco: book.lines[i][0], name: book.lines[i][1] } : null;

export function isBook(fen) { return book.keys.has(positionKey(fen)); }
export function openingAt(fen) {
  const i = book.keys.get(positionKey(fen));
  return i === undefined ? null : line(book.nodes[i][0]);
}

// Named lines that can still be reached from this position, shortest first.
export function variationsFrom(fen, limit = 60) {
  const start = book.keys.get(positionKey(fen));
  if (start === undefined) return [];
  const here = line(book.nodes[start][0])?.name;
  const found = [], names = new Set([here]), seen = new Set([start]);
  let layer = [{ i: start, path: [] }];
  while (layer.length && found.length < limit) {
    const next = [];
    for (const { i, path } of layer) for (const [uci, child] of book.nodes[i][1]) {
      if (seen.has(child)) continue;
      seen.add(child);
      const moves = [...path, uci], named = line(book.nodes[child][0]);
      if (named && !names.has(named.name)) { names.add(named.name); found.push({ ...named, moves }); }
      next.push({ i: child, path: moves });
    }
    layer = next;
  }
  return found.slice(0, limit);
}
export function bookMoves(fen) {
  const i = book.keys.get(positionKey(fen));
  return i === undefined ? [] : book.nodes[i][1].map(([uci, child]) => ({ uci, opening: line(book.nodes[child][0]) }));
}
