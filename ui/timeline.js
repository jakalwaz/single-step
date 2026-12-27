// Runs the whole program once on its own machine and draws it: height is call depth, colour is the function.
import { createMachine } from '../engine/index.js';
import { $ } from './html.js';

export const LIMIT = 2_000_000;
const SLICE = 12; // ms of work per frame, so typing stays smooth
const TONES = ['#ffffff', '#93a8ff', '#c9d3ff', '#6b85ff', '#e2e7ff', '#7f97ff'];

/** Calls done(profile) when finished. Returns a function that stops it. */
export function profileRun(compiled, cache, done) {
  const machine = createMachine(compiled.program, { cache, pipeline: false });
  const base = compiled.asm[0].addr;
  const names = compiled.symbols.functions.map((f) => f.name);
  const owner = compiled.asm.map((r) => compiled.symbols.functions.findIndex((f) => r.addr >= f.addr && r.addr < f.end));
  let depth = new Uint16Array(4096);
  let fn = new Uint8Array(4096);
  let missed = new Uint8Array(4096);
  const misses = new Map(names.map((n) => [n, { hits: 0, misses: 0 }]));
  let id = 0;
  const grow = (a) => { const b = new a.constructor(a.length * 2); b.set(a); return b; };
  const one = () => {
    const at = machine.index;
    if (at >= depth.length) { depth = grow(depth); fn = grow(fn); missed = grow(missed); }
    const who = owner[(machine.pc - base) >> 2] ?? -1;
    depth[at] = machine.callDepth;
    fn[at] = who + 1;
    if (!machine.step()) return false;
    const mine = misses.get(names[who]);
    for (const a of machine.lastAccess) {
      if (!a.hit) missed[at] = 1;
      if (mine) mine[a.hit ? 'hits' : 'misses']++;
    }
    return machine.index < LIMIT;
  };
  const work = () => {
    const until = performance.now() + SLICE;
    let going = true;
    while (going && performance.now() < until) for (let i = 0; i < 500 && going; i++) going = one();
    if (going) { id = requestAnimationFrame(work); return; }
    done({ total: machine.index, ended: machine.done, trap: machine.trap, depth, fn, missed, names, misses });
  };
  id = requestAnimationFrame(work);
  return () => cancelAnimationFrame(id);
}

/** One column per device pixel: the deepest call in it, whose it was, and whether the cache missed. */
export function columns(profile, width) {
  const { total, depth, fn, missed } = profile;
  return Array.from({ length: width }, (_, x) => {
    const from = Math.floor((x / width) * total);
    const to = Math.max(from + 1, Math.floor(((x + 1) / width) * total));
    let [deep, who, miss] = [0, 0, 0];
    for (let i = from; i < to; i++) { if (depth[i] >= deep) { deep = depth[i]; who = fn[i]; } miss |= missed[i]; }
    return { deep, who, miss };
  });
}

export function drawSkyline(profile) {
  const canvas = $('skyline');
  const ratio = devicePixelRatio || 1;
  const [w, tall] = [canvas.clientWidth, canvas.clientHeight].map((v) => Math.round(v * ratio));
  canvas.width = w;
  canvas.height = tall;
  if (!profile || !w) return;
  const g = canvas.getContext('2d');
  const cols = columns(profile, w);
  const top = Math.max(2, ...cols.map((c) => c.deep));
  const [floor, unit] = [tall - 7 * ratio, (tall - 9 * ratio) / top];
  cols.forEach((c, x) => {
    if (c.deep) { g.fillStyle = TONES[Math.max(0, c.who - 1) % TONES.length]; g.fillRect(x, floor - c.deep * unit, 1, c.deep * unit); }
    if (c.miss) { g.fillStyle = '#ff8a75'; g.fillRect(x, tall - 5 * ratio, 1, 4 * ratio); }
  });
  label(g, cols, profile.names, { floor, unit, ratio });
}

/** Names each function once, on its widest stretch, when there is room. */
function label(g, cols, names, { floor, unit, ratio }) {
  const best = new Map();
  let start = 0;
  cols.forEach((c, x) => {
    if (x + 1 < cols.length && cols[x + 1].who === c.who && cols[x + 1].deep === c.deep) return;
    if (c.who && x - start > (best.get(c.who)?.size ?? 0)) best.set(c.who, { size: x - start, start, deep: c.deep });
    start = x + 1;
  });
  g.font = `600 ${11 * ratio}px Overpass, sans-serif`;
  g.fillStyle = '#10195c';
  for (const [who, b] of best) {
    const text = names[who - 1];
    if (g.measureText(text).width + 8 * ratio < b.size && b.deep * unit > 13 * ratio) g.fillText(text, b.start + 4 * ratio, floor - b.deep * unit + 11 * ratio);
  }
}
