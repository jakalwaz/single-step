import { $, count, h, put } from './html.js';

const REGION = { stack: 'stack', heap: 'heap', data: 'globals', rodata: 'text', text: 'code' };
const regionAt = (addr, segments) => segments.find((s) => addr >= s.start && addr < s.end)?.name ?? 'stack';
const pick = (name, label, value, options) => h`<label>${label}<select data-cache="${name}">${options.map((o) => h`<option value="${o}"${o === value ? h` selected` : ''}>${o}</option>`)}</select></label>`;
const rate = (hits, misses) => (hits + misses ? `${Math.round((hits / (hits + misses)) * 100)}%` : '');

export function drawCache(machine, profile) {
  const c = machine.cacheState();
  const segments = machine.segments;
  const last = new Map(c.last.map((a) => [`${a.set}.${a.way}`, a.hit ? 'hit' : 'miss']));
  const functions = [...(profile?.misses ?? [])].filter(([, m]) => m.hits + m.misses > 0).sort((a, b) => b[1].misses - a[1].misses).slice(0, 6);
  put($('cache'), h`<div class="cachetop"><p class="big"><b>${count(c.hits)}</b> hits <b class="missed">${count(c.misses)}</b> misses <b>${rate(c.hits, c.misses)}</b> found in cache so far</p>
    <div class="set">${pick('size', 'Bytes', c.config.size, [64, 128, 256, 512, 1024, 2048, 4096])}${pick('line', 'Per line', c.config.line, [4, 8, 16, 32, 64])}${pick('ways', 'Ways', c.config.ways, [1, 2, 4, 8])}</div></div>
    <div class="cacheboth"><div class="sets" style="--ways:${c.config.ways}">${c.sets.map((set, s) => h`<div class="cset"><small>${s}</small>${set.map((l) => h`<span class="${l.valid ? regionAt(l.addr, segments) : 'empty'} ${last.get(`${s}.${l.way}`) ?? ''}" title="${l.valid ? `Set ${s}: ${c.config.line} bytes from 0x${l.addr.toString(16)}${l.dirty ? ', not yet written back' : ''}` : `Set ${s}: empty`}">${l.valid ? l.addr.toString(16).slice(-5) : ''}</span>`)}</div>`)}</div>
    <div><p class="key">${Object.entries(REGION).filter(([k]) => c.byRegion[k]?.hits + c.byRegion[k]?.misses > 0).map(([k, name]) => h`<span class="${k}">${name}</span>`)}</p>
    ${functions.length > 0 && h`<table><caption>Whole run, by function</caption><tr><th>Function</th><th>Accesses</th><th>Misses</th></tr>${functions.map(([name, m]) => h`<tr><td>${name}</td><td>${count(m.hits + m.misses)}</td><td>${count(m.misses)}</td></tr>`)}</table>`}</div></div>`);
}
