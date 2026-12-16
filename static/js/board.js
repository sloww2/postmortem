// The board: sliding pieces, drag or click to move, rating badge, arrows.
import { Chess } from '../vendor/chess.js';
import { badge } from './icons.js';

const FILES = 'abcdefgh';

export class Board {
  constructor(el, { onMove, interactive = true } = {}) {
    Object.assign(this, { el, onMove, interactive, pieces: new Map(), flipped: false, fen: '', marks: [] });
    el.classList.add('board');
    el.innerHTML = '<div class="b-coords"></div><div class="b-squares"></div><div class="b-pieces"></div><svg class="b-arrows" viewBox="0 0 8 8" aria-hidden="true"></svg><div class="b-badge"></div><div class="b-promo" hidden></div>';
    [this.coords, this.squares, this.layer, this.svg, this.badgeEl, this.promo] = el.children;
    this.drawCoords();
    if (interactive) this.listen();
  }

  xy(square) {
    const x = FILES.indexOf(square[0]), y = 8 - +square[1];
    return this.flipped ? [7 - x, 7 - y] : [x, y];
  }
  squareAt(event) {
    const box = this.el.getBoundingClientRect();
    let x = Math.floor((event.clientX - box.left) / box.width * 8), y = Math.floor((event.clientY - box.top) / box.height * 8);
    if (x < 0 || y < 0 || x > 7 || y > 7) return null;
    if (this.flipped) { x = 7 - x; y = 7 - y; }
    return FILES[x] + (8 - y);
  }
  place(el, square) { const [x, y] = this.xy(square); el.style.transform = `translate(${x * 100}%, ${y * 100}%)`; }

  drawCoords() {
    let html = '';
    for (let i = 0; i < 8; i++) {
      const rank = this.flipped ? i + 1 : 8 - i, file = FILES[this.flipped ? 7 - i : i];
      html += `<i class="${i % 2 ? 'on-dark' : 'on-light'}" style="left:.6%;top:${i * 12.5 + .4}%">${rank}</i>`;
      html += `<i class="${i % 2 ? 'on-light' : 'on-dark'} file" style="left:${i * 12.5}%;bottom:.3%">${file}</i>`;
    }
    this.coords.innerHTML = html;
  }

  setFlipped(flipped) {
    if (this.flipped === flipped) return;
    this.flipped = flipped;
    this.drawCoords();
    this.layer.classList.add('still');
    for (const [square, p] of this.pieces) this.place(p.el, square);
    this.layer.offsetWidth;
    this.layer.classList.remove('still');
    this.paint();
  }

  set({ fen, last, cls, arrows = [] }) {
    if (fen !== this.fen) {
      this.fen = fen;
      this.chess = new Chess(fen);
      this.select(null);
      this.marks = [];
      this.promo.hidden = true;
      this.syncPieces(last);
    }
    Object.assign(this, { last, cls, arrows });
    this.paint();
  }

  syncPieces(last) {
    const want = new Map();
    for (const row of this.chess.board()) for (const p of row) if (p) want.set(p.square, p.color + p.type.toUpperCase());
    const spare = [];
    for (const [square, p] of this.pieces) if (want.get(square) !== p.code) { spare.push({ ...p, square }); this.pieces.delete(square); }
    for (const [square, code] of want) {
      if (this.pieces.has(square)) continue;
      // Slide the piece that moved, else the nearest identical piece that has nowhere else to be.
      let i = last && square === last.to ? spare.findIndex(p => p.square === last.from && p.code === code) : -1;
      if (i < 0) i = spare.findIndex(p => p.code === code);
      let piece;
      if (i >= 0) piece = spare.splice(i, 1)[0];
      else {
        const el = document.createElement('div');
        el.className = 'piece';
        el.style.backgroundImage = `url(static/pieces/${code}.svg)`;
        this.layer.append(el);
        piece = { el };
      }
      this.pieces.set(square, { el: piece.el, code });
      this.place(piece.el, square);
    }
    for (const p of spare) { p.el.classList.add('gone'); setTimeout(() => p.el.remove(), 160); }
  }

  paint() {
    const cell = (square, name, style = '') => { const [x, y] = this.xy(square); return `<b class="${name}" style="left:${x * 12.5}%;top:${y * 12.5}%;${style}"></b>`; };
    let html = '';
    if (this.last) {
      const tint = this.cls ? `background:var(--c-${this.cls})` : '';
      html += cell(this.last.from, 'last', tint) + cell(this.last.to, 'last to', tint);
    }
    if (this.chess?.isCheck()) html += cell(this.chess.findPiece({ type: 'k', color: this.chess.turn() })[0], 'check');
    if (this.selected) {
      html += cell(this.selected, 'chosen');
      for (const m of this.targets) html += cell(m.to, m.captured ? 'take' : 'dot');
    }
    for (const m of this.marks) if (!m.to) html += cell(m.from, 'marked');
    this.squares.innerHTML = html;

    if (this.last && this.cls) {
      const [x, y] = this.xy(this.last.to);
      this.badgeEl.innerHTML = badge(this.cls, 32);
      this.badgeEl.style.cssText = `left:${Math.min(x * 12.5 + 8.3, 94.2)}%;top:${Math.max(y * 12.5 - 2.4, -1.5)}%`;
      this.badgeEl.hidden = false;
    } else this.badgeEl.hidden = true;

    this.svg.innerHTML = [...(this.arrows || []), ...this.marks.filter(m => m.to).map(m => ({ ...m, color: 'var(--mark)' }))].map(a => this.arrow(a)).join('');
  }

  arrow({ from, to, color, width = .17, opacity = .82 }) {
    const [x0, y0] = this.xy(from).map(v => v + .5), [x1, y1] = this.xy(to).map(v => v + .5);
    const len = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / len, uy = (y1 - y0) / len;
    const head = width * 2.4, bx = x1 - ux * (head + .08), by = y1 - uy * (head + .08), tx = x1 - ux * .08, ty = y1 - uy * .08;
    const p = (x, y, s) => `${(x - uy * s).toFixed(3)},${(y + ux * s).toFixed(3)}`;
    const h = width / 2, sx = x0 + ux * .28, sy = y0 + uy * .28;
    return `<polygon points="${p(sx, sy, h)} ${p(bx, by, h)} ${p(bx, by, head * .62)} ${tx.toFixed(3)},${ty.toFixed(3)} ${p(bx, by, -head * .62)} ${p(bx, by, -h)} ${p(sx, sy, -h)}" style="fill:${color};opacity:${opacity}"/>`;
  }

  select(square) {
    this.selected = square;
    this.targets = square ? this.chess.moves({ square, verbose: true }) : [];
    if (!this.targets.length) this.selected = null;
  }

  tryMove(from, to) {
    const options = this.targets.filter(m => m.to === to);
    if (!options.length) return false;
    if (options.length > 1) this.askPromotion(from, to, options[0].color);
    else this.onMove(from, to);
    return true;
  }

  askPromotion(from, to, color) {
    const [x, y] = this.xy(to);
    this.promo.innerHTML = ['q', 'n', 'r', 'b'].map(t => `<button aria-label="Promote to ${t}" data-t="${t}" style="background-image:url(static/pieces/${color}${t.toUpperCase()}.svg)"></button>`).join('');
    this.promo.style.cssText = `left:${x * 12.5}%;${y < 4 ? 'top:0' : 'bottom:0'}`;
    this.promo.hidden = false;
    this.promo.onclick = e => { const t = e.target.dataset.t; if (t) { this.promo.hidden = true; this.onMove(from, to, t); } };
  }

  listen() {
    let drag = null, mark = null;
    this.el.addEventListener('contextmenu', e => e.preventDefault());
    this.el.addEventListener('pointerdown', e => {
      if (e.target.closest('.b-promo')) return;
      this.promo.hidden = true;
      const square = this.squareAt(e);
      if (!square) return;
      if (e.button === 2) { mark = square; return; }
      if (e.button !== 0) return;
      if (this.marks.length) this.marks = [];
      if (this.selected && this.tryMove(this.selected, square)) { this.select(null); this.paint(); return; }
      const piece = this.pieces.get(square), again = this.selected === square;
      this.select(piece && piece.code[0] === this.chess.turn() ? square : null);
      this.paint();
      if (this.selected) {
        drag = { square, el: piece.el, again, x: e.clientX, y: e.clientY };
        this.el.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    });
    this.el.addEventListener('pointermove', e => {
      if (!drag) return;
      if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      drag.moving = true;
      const box = this.el.getBoundingClientRect(), size = box.width / 8;
      drag.el.classList.add('held');
      drag.el.style.transform = `translate(${e.clientX - box.left - size / 2}px, ${e.clientY - box.top - size / 2}px)`;
    });
    const end = e => {
      if (mark) {
        const to = this.squareAt(e);
        if (to) {
          const next = to === mark ? { from: mark } : { from: mark, to };
          const i = this.marks.findIndex(m => m.from === next.from && m.to === next.to);
          i >= 0 ? this.marks.splice(i, 1) : this.marks.push(next);
          this.paint();
        }
        mark = null;
      }
      if (!drag) return;
      const { square, el, moving, again } = drag;
      drag = null;
      el.classList.remove('held');
      if (moving) {
        const to = e.type === 'pointerup' && this.squareAt(e);
        el.classList.add('still');
        this.place(el, to && this.targets.some(m => m.to === to) ? to : square);
        el.offsetWidth;
        el.classList.remove('still');
        if (to && to !== square && this.tryMove(square, to)) { this.select(null); if (!this.promo.hidden) this.place(el, square); }
      } else if (again) this.select(null);
      this.paint();
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }

  // Puts pieces back where the position says, after a move was refused.
  reset() { for (const [square, p] of this.pieces) this.place(p.el, square); this.select(null); this.paint(); }
}
