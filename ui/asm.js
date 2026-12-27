import { $, h, hex, put } from './html.js';
import { explain } from './explain.js';
import { reveal } from './editor.js';

const rowsOf = (asm) => asm.map((r) => h`${r.label && h`<div class="label">${r.label}:</div>`}<div class="row${r.stmt ? ' stmt' : ''}${r.data ? ' data' : ''}" data-addr="${r.addr}" data-line="${r.line}"><span class="at">${r.addr.toString(16)}</span><span class="word">${hex(r.word).slice(2)}</span><span class="op">${r.text}</span><span class="why">${r.comment}</span></div>`);

export function createAsm({ onPick }) {
  const box = $('asm');
  let rows = new Map();
  let marked = [];
  box.addEventListener('click', (e) => { const row = e.target.closest('.row'); if (row?.dataset.line > 0) onPick(Number(row.dataset.addr)); });
  return {
    load(asm) {
      put(box, rowsOf(asm));
      rows = new Map(asm.map((r) => [r.addr, { ...r }]));
      for (const el of box.querySelectorAll('.row')) rows.get(Number(el.dataset.addr)).el = el;
      marked = [];
    },
    draw(machine) {
      for (const el of marked) el.classList.remove('here', 'same');
      const now = machine.done ? null : rows.get(machine.pc);
      marked = now?.line ? [...rows.values()].filter((r) => r.line === now.line).map((r) => r.el) : [];
      for (const el of marked) el.classList.add('same');
      if (now) { now.el.classList.add('here'); marked = [...marked, now.el]; reveal(box, now.el); }
      $('next').textContent = machine.done ? '' : explain(now, machine.regs, machine.flags);
    },
  };
}
