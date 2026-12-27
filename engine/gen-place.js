// Memory locations. A place is {base, imm, used} or {base, index, shift, used}: registers plus an offset,
// where 'used' says how many scratch registers from d upwards it occupies.
import { FP, IP, LR } from './isa.js';
import { SCRATCH } from './emitter.js';
import { branchIf, call, effect, into, resident, value } from './gen-expr.js';

const MAX_OFFSET = 4095;
const log2 = (n) => (n > 0 && (n & (n - 1)) === 0 ? Math.log2(n) : -1);

export function place(g, e, d) {
  switch (e.k) {
    case 'var':
      if (e.sym.kind !== 'global') return g.slotOf(e.sym);
      g.symbolAddress(d, e.sym);
      return { base: d, imm: 0, used: 1 };
    case 'deref': return pointerPlace(g, e.e, d);
    case 'member': {
      const p = direct(g, place(g, e.e, d), d);
      return { ...p, imm: p.imm + e.offset };
    }
    default: return structValue(g, e, d);
  }
}

/** The location a pointer expression points to, folding constant offsets and scaled indexes. */
export function pointerPlace(g, e, d) {
  if (e.k === 'addr') return place(g, e.e, d);
  if (e.k === 'ptradd' && e.i.k === 'num') {
    const p = direct(g, pointerPlace(g, e.p, d), d);
    return { ...p, imm: p.imm + e.i.value * e.size };
  }
  if (e.k === 'ptradd') return indexed(g, e, d);
  const reg = value(g, e, d);
  return { base: reg, imm: 0, used: reg === d ? 1 : 0 };
}

function indexed(g, e, d) {
  const scale = log2(e.size);
  const fixedBase = resident(g, e.p) !== null;
  const fixedIndex = scale >= 0 && resident(g, e.i) !== null;
  if (d + !fixedBase + !fixedIndex > SCRATCH) {
    g.withFreshRegisters(d, d, () => into(g, e, 0, 0));
    return { base: d, imm: 0, used: 1 };
  }
  const base = value(g, e.p, d);
  const at = fixedBase ? d : d + 1;
  let index = value(g, e.i, at);
  if (scale < 0) {
    g.constant(IP, e.size, 'element size');
    g.emit({ op: 'MUL', rd: at, rn: index, rm: IP });
    index = at;
  }
  const used = Math.max(base === d ? 1 : 0, index === at ? at - d + 1 : 0);
  const p = { base, index, shift: Math.max(scale, 0), used };
  if (!e.subtract) return p;
  g.emit({ op: 'SUB', rd: d, rn: base, op2: shiftedIndex(p) });
  return { base: d, imm: 0, used: 1 };
}

const shiftedIndex = (p) => (p.shift ? { reg: p.index, shift: 'LSL', amt: p.shift } : { reg: p.index });

/** Turns a place into base + immediate form. */
function direct(g, p, d) {
  if (p.index === undefined) return p;
  g.emit({ op: 'ADD', rd: d, rn: p.base, op2: shiftedIndex(p) });
  return { base: d, imm: 0, used: 1 };
}

/** Puts the address itself into a register. */
export function addressInto(g, p, dest, comment = 'address') {
  if (p.index !== undefined) g.emit({ op: 'ADD', rd: dest, rn: p.base, op2: shiftedIndex(p) }, comment);
  else g.addConstant(dest, p.base, p.imm, comment);
}

/** Makes sure the immediate (plus a little slack) is encodable in a load or store. */
export function reachable(g, p, d, extra = 0) {
  if (p.index !== undefined || (Math.abs(p.imm) <= MAX_OFFSET && Math.abs(p.imm + extra) <= MAX_OFFSET)) return p;
  g.addConstant(d, p.base, p.imm);
  return { base: d, imm: 0, used: 1 };
}

/** A place that stays valid while other code runs: base + immediate only. */
export const stablePlace = (g, e, d, extra = 0) => reachable(g, direct(g, place(g, e, d), d), d, extra);

const memoryOperand = (p) => (p.index === undefined ? { imm: p.imm } : { ...shiftedIndex(p) });

export function load(g, dest, p, type, comment) {
  g.emit({ op: type.size === 1 ? 'LDRB' : 'LDR', rd: dest, rn: p.base, off: memoryOperand(p) }, comment);
}

export function store(g, src, p, type, comment) {
  g.emit({ op: type.size === 1 ? 'STRB' : 'STR', rd: src, rn: p.base, off: memoryOperand(p) }, comment);
}

const UNROLL_LIMIT = 8;

/** Copies size bytes using ip and lr. Large copies loop, which needs both addresses in scratch registers. */
export function copyBlock(g, dst, src, size, align, freeFrom) {
  const unit = align >= 4 ? 4 : 1;
  const whole = Math.floor(size / unit);
  const type = { size: unit };
  if (size <= UNROLL_LIMIT * unit) {
    for (let i = 0; i < whole; i++) {
      load(g, IP, { ...src, imm: src.imm + i * unit }, type, 'copy');
      store(g, IP, { ...dst, imm: dst.imm + i * unit }, type);
    }
    copyTail(g, dst, src, whole * unit, size);
    return;
  }
  const from = inRegister(g, src, freeFrom);
  const to = inRegister(g, dst, from.base === freeFrom ? freeFrom + 1 : freeFrom);
  copyTail(g, to, from, whole * unit, size);
  const loop = g.newLabel('copy');
  g.constant(LR, whole * unit, 'bytes to copy');
  g.bind(loop);
  g.emit({ op: 'SUB', s: true, rd: LR, rn: LR, op2: { imm: unit } });
  load(g, IP, { base: from.base, index: LR, shift: 0 }, type);
  store(g, IP, { base: to.base, index: LR, shift: 0 }, type);
  g.branch(loop, 'NE');
}

function inRegister(g, p, d) {
  if (p.imm === 0 && p.base !== FP) return p;
  const dest = p.base < SCRATCH ? p.base : d;
  addressInto(g, p, dest);
  return { base: dest, imm: 0 };
}

function copyTail(g, dst, src, from, size) {
  for (let i = from; i < size; i++) {
    load(g, IP, { ...src, imm: src.imm + i }, { size: 1 }, 'copy');
    store(g, IP, { ...dst, imm: dst.imm + i }, { size: 1 });
  }
}

/** Struct-typed expressions other than plain locations: calls, assignments, ?: and comma. */
function structValue(g, e, d) {
  if (e.k === 'call') {
    call(g, e, null, d);
    return { base: FP, imm: g.temps.get(e), used: 0 };
  }
  if (e.k === 'assign') return structAssign(g, e, d);
  if (e.k === 'comma') {
    effect(g, e.l, d);
    return place(g, e.r, d);
  }
  if (e.k !== 'cond') throw new Error(`no location for ${e.k}`);
  const otherwise = g.newLabel('else');
  const end = g.newLabel('end');
  branchIf(g, e.c, false, otherwise, d);
  addressInto(g, place(g, e.a, d), d);
  g.branch(end);
  g.bind(otherwise);
  addressInto(g, place(g, e.b, d), d);
  g.bind(end);
  return { base: d, imm: 0, used: 1 };
}

export function structAssign(g, e, d) {
  if (d > SCRATCH - 2) {
    g.withFreshRegisters(d, d, () => addressInto(g, structAssign(g, e, 0), 0));
    return { base: d, imm: 0, used: 1 };
  }
  const { size, align } = e.type;
  const loops = size > UNROLL_LIMIT * (align >= 4 ? 4 : 1);
  const operand = (node, at) => {
    const p = stablePlace(g, node, at, size);
    if (!loops) return p;
    addressInto(g, p, at);
    return { base: at, imm: 0, used: 1 };
  };
  const src = operand(e.r, d);
  const next = d + src.used;
  const dst = operand(e.l, next);
  copyBlock(g, dst, src, size, align, next + dst.used);
  if (dst.used === 0) return dst;
  g.move(d, dst.base);
  return { ...dst, base: d, used: 1 };
}
