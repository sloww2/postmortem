// Move-rating badges, drawn on a 24x24 disc coloured by CSS variables.
const stroke = d => `<path d="${d}" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
const bang = x => `<path d="M${x} 6.2v7" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="${x}" cy="17.6" r="1.75" fill="#fff"/>`;
const hook = x => `<path d="M${x - 2.6} 8.6c.2-1.7 1.3-2.6 2.8-2.6 1.6 0 2.8 1 2.8 2.5 0 2.2-2.8 2.3-2.8 4.9" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><circle cx="${x + .2}" cy="17.6" r="1.65" fill="#fff"/>`;
const GLYPHS = {
  brilliant: bang(8.7) + bang(15.3),
  great: bang(12),
  best: '<path d="M12 5.2l2.05 4.4 4.75.6-3.5 3.3.9 4.8L12 15.9l-4.2 2.4.9-4.8-3.5-3.3 4.75-.6z" fill="#fff"/>',
  excellent: '<path d="M6 11.2h2.4v6.6H6zM9.6 17.1v-5.7l3-5.6c1.2 0 1.9.9 1.7 2l-.4 2.4h3.3c1 0 1.7.9 1.5 1.8l-1 4.4c-.2.8-.9 1.4-1.7 1.4h-4.6c-.7 0-1.3-.3-1.8-.7z" fill="#fff"/>',
  good: stroke('M7 12.6l3.4 3.4L17.2 8.6'),
  book: '<path d="M11.2 8.3C9.700 7.300 7.800 7 5.900 7.200v8.900c1.900-.2 3.800.1 5.300 1.100zM12.800 8.300c1.500-1 3.400-1.300 5.300-1.100v8.900c-1.900-.2-3.800.1-5.300 1.100z" fill="#fff"/>',
  forced: stroke('M6.500 12h10M12.800 8l4 4-4 4'),
  inaccuracy: hook(8.4) + bang(15.9),
  mistake: hook(11.8),
  miss: stroke('M8.300 8.300l7.400 7.400M15.700 8.300l-7.400 7.400'),
  blunder: hook(7.9) + hook(15.9),
};
export const badge = (cls, size = 20) =>
  `<svg class="badge" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11.5" fill="var(--c-${cls})"/>${GLYPHS[cls]}</svg>`;

// A brilliant that stayed on the board: the same mark, as an outline.
export const chanceBadge = (size = 20) =>
  `<svg class="badge" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.4" fill="#0e2a27" stroke="var(--c-brilliant)" stroke-width="2.2" stroke-dasharray="3.6 2.84"/><g transform="translate(12 12) scale(.82) translate(-12 -12)">${GLYPHS.brilliant.replaceAll('#fff', 'var(--c-brilliant)')}</g></svg>`;

const ui = d => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const UI = {
  first: ui('<path d="M18 6l-6 6 6 6M7 6v12"/>'), prev: ui('<path d="M15 6l-6 6 6 6"/>'),
  next: ui('<path d="M9 6l6 6-6 6"/>'), last: ui('<path d="M6 6l6 6-6 6M17 6v12"/>'),
  play: ui('<path d="M8 5.500v13l10.500-6.500z" fill="currentColor"/>'), pause: ui('<path d="M9 6v12M15 6v12"/>'),
  flip: ui('<path d="M7 4v15M7 19l-3-3M7 19l3-3M17 20V5M17 5l-3 3M17 5l3 3"/>'),
  settings: ui('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
};
