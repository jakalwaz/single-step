const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
class Safe { constructor(text) { this.text = text; } toString() { return this.text; } }
const show = (v) => (v instanceof Safe ? v.text : Array.isArray(v) ? v.map(show).join('') : v === null || v === undefined || v === false ? '' : String(v).replace(/[&<>"']/g, (c) => ENTITIES[c]));

/** Template tag: everything put in is escaped unless it came from h itself. */
export const h = (parts, ...values) => new Safe(parts.reduce((out, part, i) => out + show(values[i - 1]) + part));

/** Redraws only when something changed, so scroll position and focus survive. */
export function put(el, content) {
  const text = show(content);
  if (el.drawn === text) return false;
  el.drawn = text;
  el.innerHTML = text;
  return true;
}
export const $ = (id) => document.getElementById(id);
export const hex = (n, digits = 8) => `0x${(n >>> 0).toString(16).padStart(digits, '0')}`;
export const count = (n) => n.toLocaleString('en-CA');
export const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
