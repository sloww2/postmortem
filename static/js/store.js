// Settings and finished reviews, kept in this browser.
const DEFAULTS = { engine: 'lite', quality: 'standard', board: 'pine', sound: true, arrows: true, user: '' };
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };

export const settings = { ...DEFAULTS, ...read('pm:settings', {}) };
// 'full' was the default before the Windows engine existed, so it wasn't a choice against it.
if (!['lite', 'browser'].includes(settings.engine)) settings.engine = 'lite';
export function saveSettings(change) {
  Object.assign(settings, change);
  localStorage.setItem('pm:settings', JSON.stringify(settings));
}

const KEEP = 40;
export const loadReview = key => read('pm:review:' + key, null);
export const slimResults = results => results.map(r => ({ over: r.over, lines: r.lines.slice(0, 3).map(l => ({ ...l, pv: l.pv.slice(0, 10) })) }));
export function saveReview(key, results) {
  const slim = slimResults(results);
  const recent = [key, ...read('pm:recent', []).filter(k => k !== key)];
  for (const old of recent.splice(KEEP)) localStorage.removeItem('pm:review:' + old);
  try {
    localStorage.setItem('pm:review:' + key, JSON.stringify(slim));
    localStorage.setItem('pm:recent', JSON.stringify(recent));
  } catch { /* storage full: the review still shows, it just isn't remembered */ }
}
export function savePgn(pgn) {
  const id = hash(pgn);
  const recent = [id, ...read('pm:pgns', []).filter(k => k !== id)];
  for (const old of recent.splice(KEEP)) localStorage.removeItem('pm:pgn:' + old);
  localStorage.setItem('pm:pgn:' + id, JSON.stringify(pgn));
  localStorage.setItem('pm:pgns', JSON.stringify(recent));
  return id;
}
export const loadPgn = id => read('pm:pgn:' + id, null);

export function hash(text) {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
