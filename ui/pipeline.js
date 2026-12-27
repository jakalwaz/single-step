import { $, count, h, put } from './html.js';

const NAME = { IF: 'fetch', ID: 'decode', EX: 'execute', MEM: 'memory', WB: 'write back' };
const LETTER = { IF: 'F', ID: 'D', EX: 'E', MEM: 'M', WB: 'W' };

export function drawPipeline(machine) {
  const p = machine.pipelineWindow(14);
  if (!p) return;
  put($('pipeline'), h`<div class="cachetop"><p class="big"><b>${count(p.cycles)}</b> cycles for <b>${count(p.instructions)}</b> instructions${p.instructions > 0 && h`, <b>${p.cpi.toFixed(2)}</b> each`}</p>
    <label class="check"><input type="checkbox" data-forwarding${p.forwarding ? h` checked` : ''}>Forwarding</label></div>
    <p class="key stages">${Object.entries(NAME).map(([k, v]) => h`<span class="${k}">${LETTER[k]} ${v}</span>`)}<span class="wait">waiting</span></p>
    <p class="key lost">Cycles lost: ${count(p.stalls.data)} waiting for a value, ${count(p.stalls.flush)} after a jump, ${count(p.stalls.memory)} moving several words</p>
    <div class="pipe" style="--n:${p.lastCycle - p.firstCycle + 1}"><div class="prow names"><span></span>${p.rows[0]?.cells.map((_, i) => h`<small>${(p.firstCycle + i) % 5 === 0 && h`<span>${p.firstCycle + i}</span>`}</small>`)}</div>
    ${p.rows.map((r) => h`<div class="prow${r.current ? ' here' : ''}${r.flushed ? ' flushed' : ''}"><span title="${r.flushed ? 'Fetched, then thrown away because of a jump' : r.waitingFor ? `Waits for ${r.waitingFor}` : ''}">${r.text}</span>${r.cells.map((c, i) => h`<i class="${c}${c && c === r.cells[i - 1] ? ' wait' : ''}" title="${NAME[c] ?? ''}">${LETTER[c]}</i>`)}</div>`)}</div>`);
}
