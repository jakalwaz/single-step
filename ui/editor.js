// A textarea with a coloured copy of its text drawn underneath.
import { $, h, put } from './html.js';

const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(^[ \t]*#[^\n]*)|\b(int|char|unsigned|void|struct|typedef|enum|const|static|sizeof|if|else|while|do|for|break|continue|switch|case|default|return|NULL)\b|\b(0x[\da-fA-F]+|\d+)\b|\b([A-Za-z_]\w*)(?=\s*\()/gm;
const KINDS = ['note', 'text', 'pre', 'word', 'num', 'call'];

export function colour(source) {
  const out = [];
  let from = 0;
  for (const m of source.matchAll(TOKEN)) {
    const kind = KINDS[m.slice(1).findIndex((g) => g !== undefined)];
    out.push(source.slice(from, m.index), h`<i class="${kind}">${m[0]}</i>`);
    from = m.index + m[0].length;
  }
  return [...out, source.slice(from), '\n'];
}

export function createEditor({ onEdit, onBreak }) {
  const area = $('source');
  const gutter = $('gutter');
  const paint = () => put($('paint'), colour(area.value));
  let leaving = false; // Escape, then Tab, moves focus out instead of indenting

  area.addEventListener('input', () => { paint(); onEdit(area.value); });
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { leaving = true; return; }
    if (e.key === 'Tab' && !leaving && !e.shiftKey) { e.preventDefault(); insert('  '); }
    if (e.key === 'Enter' && !e.isComposing) {
      const line = area.value.slice(0, area.selectionStart).split('\n').at(-1);
      e.preventDefault();
      insert(`\n${/^\s*/.exec(line)[0]}${/\{\s*$/.test(line) ? '  ' : ''}`);
    }
    leaving = false;
  });
  // execCommand keeps the browser's own undo history, which setting the value would wipe.
  const insert = (text) => { if (!document.execCommand('insertText', false, text)) { area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); } };
  gutter.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) onBreak(Number(b.dataset.line)); });

  let shown = 0;
  return {
    set(text) { area.value = text; paint(); $('editor').scrollTo(0, 0); },
    /** line: the C line about to run; stops: lines that can hold a breakpoint. */
    mark({ line, breaks, stops, errors }) {
      const lines = area.value.split('\n');
      put(gutter, lines.map((_, i) => {
        const n = i + 1;
        const kind = [n === line && 'here', breaks.has(n) && 'stop', errors.some((e) => e.line === n) && 'bad'].filter(Boolean).join(' ');
        return stops.has(n)
          ? h`<button type="button" class="${kind}" data-line="${n}" aria-pressed="${breaks.has(n)}" aria-label="Stop at line ${n}">${n}</button>`
          : h`<span class="${kind}">${n}</span>`;
      }));
      $('editor').style.setProperty('--here', line ?? -9);
      if (line && line !== shown && document.activeElement !== area) reveal($('editor'), gutter.children[line - 1]);
      shown = line;
    },
  };
}

/** Scrolls only inside the panel, and only when the row is near or past an edge. */
export function reveal(box, row) {
  if (!row || !box.clientHeight) return;
  const [a, b] = [box.getBoundingClientRect(), row.getBoundingClientRect()];
  if (b.top < a.top + 40 || b.bottom > a.bottom - 40) box.scrollTop += b.top - a.top - a.height * 0.4;
}
