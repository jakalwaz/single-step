import { $, h, hex, put } from './html.js';

const NAMES = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'fp', 'ip', 'sp', 'lr', 'pc'];
const ROLE = { fp: 'frame', sp: 'stack top', lr: 'return to', pc: 'next' };
const FLAGS = { n: 'negative', z: 'zero', c: 'carry', v: 'overflow' };

/** 32 bits as one drawing: set bits filled, flipped bits yellow. */
function bits(value, before) {
  const run = (test) => Array.from({ length: 32 }, (_, i) => (test(31 - i) ? `M${i * 7 + (i >> 3) * 4} 0h6v12h-6z` : '')).join('');
  return h`<svg viewBox="0 0 236 12" aria-hidden="true"><path class="off" d="${run((b) => !((value >>> b) & 1))}"/><path class="on" d="${run((b) => (value >>> b) & 1)}"/><path class="flip" d="${run((b) => ((value ^ before) >>> b) & 1)}"/></svg>`;
}

export function drawRegisters(machine) {
  const writes = new Map(machine.lastWrites.registers.map((w) => [w.index, w.before]));
  const flags = machine.flags;
  const was = machine.lastWrites.flags?.before ?? flags;
  put($('registers'), h`<div class="regs">${[...machine.regs].map((v, i) => h`<div class="reg${writes.has(i) ? ' new' : ''}"><b>${NAMES[i]}</b><small>${ROLE[NAMES[i]] ?? ''}</small>${bits(v, writes.has(i) ? writes.get(i) >>> 0 : v)}<code>${hex(v)}</code><span>${i < 11 ? v | 0 : ''}</span></div>`)}</div>
  <p class="flags">${Object.entries(FLAGS).map(([k, name]) => h`<span class="${flags[k] ? 'on' : ''}${flags[k] !== was[k] ? ' new' : ''}"><b>${k.toUpperCase()}</b> ${name} ${flags[k]}</span>`)}</p>`);
}
