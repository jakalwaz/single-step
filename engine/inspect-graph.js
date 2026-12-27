// Box-and-arrow view: every pointer-bearing variable, plus every object reachable from them.
import { blocks } from './allocator.js';
import { activeFrames, frameVariables } from './inspect-frames.js';
import { blockType, repeated } from './inspect-heap.js';
import { scalarDisplay, stringAt } from './inspect-values.js';
import { regionOf } from './memory.js';
import { CHAR, array, isComplete, typeName } from './types.js';

const MAX_NODES = 400;
const MAX_CELLS = 64;

export function memoryGraph(machine) {
  const read = (addr, size) => machine.cpu.mem.peek(addr >>> 0, size);
  const variables = collectVariables(machine);
  const heap = blocks(machine.cpu.mem);
  const nodes = new Map();
  const queue = [];
  const visit = (object) => {
    if (!nodes.has(object.id) && nodes.size < MAX_NODES) {
      nodes.set(object.id, null);
      queue.push(object);
    }
    return nodes.has(object.id) ? object.id : null;
  };
  variables.filter((v) => holdsPointers(v.type)).forEach(visit);
  const edges = [];
  while (queue.length) {
    const object = queue.shift();
    const follow = (leaf) => pointTo(leaf, object, { machine, variables, heap, visit, edges });
    nodes.set(object.id, describeNode(read, object, follow));
  }
  return { nodes: [...nodes.values()], edges, truncated: nodes.size >= MAX_NODES };
}

const holdsPointers = (t) => t.kind === 'ptr' || t.kind === 'struct' || (t.kind === 'array' && holdsPointers(t.of));

const idFor = (addr) => `m${addr.toString(16)}`;

/** Globals, then locals from the outermost frame inwards. Register variables have no address. */
function collectVariables(machine) {
  const globals = machine.program.globals.map((g) => ({ id: idFor(g.addr), name: g.name, fn: g.owner, type: g.type, addr: g.addr, region: 'data' }));
  const frames = activeFrames(machine).reverse();
  const locals = frames.flatMap((frame, depth) => frameVariables(frame).map((v) => ({
    id: v.addr === undefined ? `r${depth}.${v.name}` : idFor(v.addr),
    name: v.name,
    fn: frame.f.name,
    type: v.type,
    addr: v.addr ?? null,
    region: v.addr === undefined ? 'register' : 'stack',
    raw: v.reg === undefined ? null : frame.regs[v.reg],
  })));
  return [...globals, ...locals];
}

function describeNode(read, object, follow) {
  const { id, addr, type, region, name = null, fn = null, freed = false } = object;
  const kind = type.kind === 'struct' || type.kind === 'array' ? type.kind : 'scalar';
  const cells = isText(type)
    ? [{ name: '', type, display: stringAt(read, addr, type.size) ?? '?', raw: null }]
    : leaves(type, '', 0).map((leaf) => ({ ...leaf, raw: object.raw ?? read(addr + leaf.offset, leaf.type.size) }));
  const fields = cells.map((cell) => ({
    name: cell.name,
    type: typeName(cell.type),
    offset: cell.offset ?? 0,
    display: cell.display ?? scalarDisplay(cell.type, cell.raw),
    ...(cell.type.kind === 'ptr' ? follow(cell) : { pointsTo: null }),
  }));
  return { id, addr, kind, type: typeName(type), region, name, fn, size: type.size, freed, fields };
}

const isText = (t) => t.kind === 'array' && t.of.kind === 'char';

/** Flattens structs and arrays into named scalar cells: "next", "pos.x", "[2].key". */
function leaves(type, name, offset) {
  if (type.kind === 'struct') {
    return type.fields.flatMap((f) => leaves(f.type, name ? `${name}.${f.name}` : f.name, offset + f.offset)).slice(0, MAX_CELLS);
  }
  if (type.kind === 'array') {
    const shown = Math.min(type.len ?? 0, MAX_CELLS);
    return Array.from({ length: shown }, (_, i) => leaves(type.of, `${name}[${i}]`, offset + i * type.of.size)).flat().slice(0, MAX_CELLS);
  }
  return [{ name, type, offset }];
}

/** pointer: 'null' | 'ok' | 'dangling' (freed memory) | 'invalid'. */
function pointTo(cell, from, context) {
  if (!cell.raw) return { pointsTo: null, pointer: cell.raw === 0 ? 'null' : 'invalid' };
  const target = resolve(cell.raw, cell.type.to, context);
  if (!target) return { pointsTo: null, pointer: 'invalid' };
  if (from.freed) return { pointsTo: null, pointer: target.freed ? 'dangling' : 'ok' };
  const to = context.visit(target);
  if (to === null) return { pointsTo: null, pointer: 'ok' };
  context.edges.push({ from: from.id, to, field: cell.name, offset: cell.raw - target.addr, dangling: target.freed ?? false });
  return { pointsTo: to, pointer: target.freed ? 'dangling' : 'ok' };
}

function resolve(addr, pointee, { machine, variables, heap }) {
  const region = regionOf(addr);
  if (region === 'heap') return heapObject(machine, heap, addr, pointee);
  const inside = (o, size) => o.addr !== null && addr >= o.addr && addr < o.addr + size;
  if (region === 'rodata') {
    const s = machine.program.strings.find((x) => inside(x, x.type.size));
    return s && { id: idFor(s.addr), addr: s.addr, type: s.type, region };
  }
  return variables.find((v) => inside(v, v.type.size));
}

function heapObject(machine, heap, addr, pointee) {
  const block = heap.find((b) => addr >= b.addr && addr < b.addr + b.capacity);
  if (!block) return null;
  const element = isComplete(pointee) ? pointee : CHAR;
  if (block.free) return { id: idFor(addr), addr, type: element, region: 'heap', freed: true };
  const type = blockType(machine, block.site, block.size)
    ?? (block.size < element.size ? array(CHAR, block.size) : repeated(element, block.size));
  return { id: idFor(block.addr), addr: block.addr, type, region: 'heap' };
}
