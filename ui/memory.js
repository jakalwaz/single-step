// The drawing: globals and call stack on the left, heap on the right, pointers as arrows.
import { $, h, put } from './html.js';
import { arrowLayer, drawArrows } from './arrows.js';
import { SOCKET, layoutHeap, widthOf } from './layout.js';

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const short = (addr) => (addr >>> 0).toString(16);
const letter = (d) => /^'(\\?.)'/.exec(d)?.[1] ?? d.replace(/^.*\((-?\d+)\)$/, '$1');
const isPointer = (v) => v.type.endsWith('*');
const whole = (type) => (/^struct \w+ \*$/.test(type) ? 1 : 0);

/** Every value on show, keyed by address (or frame and register), for spotting changes. */
function flatten(v, key, out) {
  const kids = v.fields ?? v.elements;
  if (kids) kids.forEach((k) => flatten(k, `${key}${k.name}`, out));
  else out.set(v.addr ?? key, v.display);
  return out;
}

export function createMemory() {
  const box = $('memory');
  const arrows = arrowLayer();
  box.innerHTML = '<div class="canvas"><div class="stack"></div><div class="heap"></div></div>';
  const canvas = box.firstChild;
  const [stack, heap] = canvas.children;
  canvas.append(arrows);
  let index = -1;
  let [values, before] = [new Map(), new Map()];

  const room = () => Math.max(180, box.clientWidth - stack.offsetWidth - 72);
  const changed = (key, now) => before.has(key) && before.get(key) !== now;

  function value(v, key) {
    if (v.elements) return cells(v, key);
    if (v.fields) return h`<div class="fields">${v.fields.map((f) => line(f, `${key}${f.name}`))}</div>`;
    const fresh = changed(v.addr ?? key, v.display) ? ' new' : '';
    const at = v.addr === undefined ? '' : h` data-a="${v.addr}"`;
    if (!isPointer(v)) return h`<span class="val${fresh}"${at}>${v.display}</span>`;
    if (v.text) return h`<span class="val text${fresh}"${at}>${v.text}</span>`;
    if (v.value === 0) return h`<span class="val null${fresh}"${at}>NULL</span>`;
    return h`<span class="val ptr${fresh}"${at}><b>${short(v.value)}</b><i class="dot${v.target ? '' : ' bad'}" data-to="${v.target ?? ''}" data-whole="${whole(v.type)}"></i></span>`;
  }

  function cells(v, key) {
    if (v.elements[0]?.elements) return h`<div class="grid">${v.elements.map((r) => cells(r, `${key}${r.name}`))}</div>`;
    if (v.elements[0]?.fields) return h`<div class="fields">${v.elements.map((e) => line(e, `${key}${e.name}`))}</div>`;
    const chars = v.type.startsWith('char [');
    return h`<div class="cells${chars ? ' chars' : ''}">${v.elements.map((e, i) => h`<span class="cell"><small>${i}</small>${chars ? h`<span class="val${changed(e.addr, e.display) ? ' new' : ''}" data-a="${e.addr}">${letter(e.display)}</span>` : value(e, `${key}${e.name}`)}</span>`)}${v.truncated && h`<span class="more">and more</span>`}</div>`;
  }

  const line = (v, key) => h`<div class="var${v.fields || v.elements ? ' wide' : ''}"${v.fields ? h` data-a="${v.addr}"` : ''}><span class="name" title="${v.type}">${v.name}<small>${v.addr === undefined ? v.reg : short(v.addr)}</small></span>${value(v, key)}</div>`;

  const frame = (f, i, all) => h`<section class="frame${i === all.length - 1 ? ' top' : ''}"><h3>${f.fn}${f.line && i < all.length - 1 && h`<small>waiting at line ${f.line}</small>`}</h3>${f.vars.length ? f.vars.map((v) => line(v, `${i}${f.fn}.${v.name}`)) : h`<p class="none">no variables</p>`}</section>`;

  function block(node, spot, blocks) {
    const info = blocks.get(node.addr);
    const state = node.freed || info?.free ? 'freed' : node.lost ? 'lost' : '';
    const note = state === 'freed' ? 'freed' : state === 'lost' ? 'nothing points here' : '';
    return h`<div class="box ${state}${before.size > 0 && !before.has(node.id) ? ' born' : ''}" data-id="${node.id}" data-a="${node.addr}" data-size="${Math.max(1, node.size)}" title="${node.type}, ${node.size} bytes${info?.line ? `, from line ${info.line}` : ''}" style="left:${spot.x}px;top:${spot.y}px;width:${widthOf(node)}px"><small class="where">${note || short(node.addr)}</small><div class="row">${node.fields.map((f) => {
      const addr = node.addr + f.offset;
      const fresh = changed(addr, f.display) ? ' new' : '';
      const inner = f.pointer === 'null' ? h`<span class="slash"></span>` : f.pointer ? h`<i class="dot${f.pointer === 'ok' ? '' : ' bad'}" data-to="${parseInt(f.display, 16)}" data-whole="${whole(f.type)}"></i>` : letter(f.display);
      return h`<span class="f${f.pointer ? ' p' : ''}${fresh}" style="${f.pointer ? `width:${SOCKET}px` : ''}" data-a="${addr}" title="${f.name}: ${f.display}"><span>${inner}</span><small>${f.name}</small></span>`;
    })}</div></div>`;
  }

  /** Reachable objects, plus blocks nothing points to any more. */
  function heapNodes(graph, blocks) {
    const nodes = graph.nodes.filter((n) => n.region === 'heap');
    const covered = (b) => nodes.some((n) => n.addr >= b.addr && n.addr < b.addr + Math.max(1, b.size));
    const lost = blocks.filter((b) => !b.free && !covered(b)).slice(0, 60).map((b) => ({ id: `m${short(b.addr)}`, addr: b.addr, kind: 'raw', type: b.type ?? 'memory', size: b.size, freed: false, lost: true, fields: [{ name: 'bytes', type: 'int', offset: 0, display: String(b.size) }] }));
    return [...nodes, ...lost].sort((a, b) => a.addr - b.addr);
  }

  function slide(old) {
    if (calm.matches) return;
    let moving = false;
    for (const el of heap.querySelectorAll('.box')) {
      const from = old.get(el.dataset.id);
      if (!from) continue;
      const [dx, dy] = [from.x - el.offsetLeft, from.y - el.offsetTop];
      if (!dx && !dy) continue;
      moving = true;
      el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    const until = performance.now() + 280;
    const follow = (t) => { drawArrows(canvas, arrows); if (t < until) requestAnimationFrame(follow); };
    if (moving) requestAnimationFrame(follow);
  }

  return {
    forget() { index = -1; values = new Map(); before = new Map(); },
    redraw() { drawArrows(canvas, arrows); },
    draw(machine, { smooth }) {
      const frames = machine.frames().reverse();
      const globals = machine.globals();
      const graph = machine.graph();
      const blocks = machine.heap();
      const nodes = heapNodes(graph, blocks);
      if (machine.index !== index) {
        before = values;
        values = new Map();
        globals.forEach((g) => flatten(g, `g.${g.name}`, values));
        frames.forEach((f, i) => f.vars.forEach((v) => flatten(v, `${i}${f.fn}.${v.name}`, values)));
        nodes.forEach((n) => { values.set(n.id, ''); n.fields.forEach((f) => values.set(n.addr + f.offset, f.display)); });
        index = machine.index;
      }
      const old = new Map([...heap.querySelectorAll('.box')].map((el) => [el.dataset.id, { x: el.offsetLeft, y: el.offsetTop }]));
      put(stack, h`${globals.length > 0 && h`<section class="frame globals"><h3>Globals</h3>${globals.map((g) => line(g, `g.${g.name}`))}</section>`}${frames.length ? frames.map(frame) : h`<p class="none">${machine.done ? 'The program has finished.' : 'Before main starts.'}</p>`}`);
      const has = nodes.length > 0;
      canvas.classList.toggle('noheap', !has);
      const spots = layoutHeap(nodes, graph.nodes.filter((n) => n.region !== 'heap'), room());
      const byAddr = new Map(blocks.map((b) => [b.addr, b]));
      const redrawn = put(heap, nodes.map((n) => block(n, spots.get(n.id), byAddr)));
      heap.style.minHeight = has ? `${Math.max(...[...spots.values()].map((s) => s.y)) + 70}px` : '';
      const need = has ? Math.max(...nodes.map((n) => spots.get(n.id).x + widthOf(n))) + 8 : 0;
      heap.style.minWidth = has ? `${need}px` : '';
      heap.style.zoom = has ? Math.min(1, Math.max(0.6, room() / need)) : 1;
      drawArrows(canvas, arrows);
      if (smooth && redrawn) slide(old);
      const top = stack.querySelector('.top');
      if (top) { const over = top.offsetTop + top.offsetHeight - box.scrollTop - box.clientHeight; if (over > 0 || top.offsetTop < box.scrollTop) box.scrollTop = Math.max(0, top.offsetTop + top.offsetHeight - box.clientHeight + 16); }
    },
  };
}
