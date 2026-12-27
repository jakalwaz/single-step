// Expressions. Scratch registers r0-r3 form a stack: evaluating at depth d may use r[d..3] (plus ip) and must
// leave r[0..d-1] alone. When that is not enough, or a call intervenes, the live ones are pushed and popped.
import { FP, IP, SP, fitImmediate } from './isa.js';
import { SCRATCH, symbolText } from './emitter.js';
import { isStruct } from './types.js';
import {
  addressInto, copyBlock, load, place, pointerPlace, reachable, stablePlace, store, structAssign,
} from './gen-place.js';

const RESULT = 0;
const isNoOpCast = (e) => e.k === 'cast' && e.type.kind !== 'void' && !(e.type.kind === 'char' && e.e.type.kind !== 'char');

/** The register an expression already lives in (O1 variables, or a value being updated), or null. */
export function resident(g, e) {
  if (e.k === 'tmp') return g.temps.get(e);
  if (e.k === 'var') return g.registers.get(e.sym) ?? null;
  return isNoOpCast(e) ? resident(g, e.e) : null;
}

/** Evaluates e and returns the register holding it, which is r[d] unless e is already resident. */
export function value(g, e, d) {
  const reg = resident(g, e);
  if (reg !== null) return reg;
  into(g, e, d, d);
  return d;
}

/** Evaluates e into dest: r[d], or a variable's own register. */
export function into(g, e, dest, d) {
  const reg = resident(g, e);
  if (reg !== null) return g.move(dest, reg);
  switch (e.k) {
    case 'num': return g.constant(dest, e.value);
    case 'var': case 'deref': case 'member':
      return load(g, dest, reachable(g, place(g, e, d), d), e.type, describe(e));
    case 'addr': return addressInto(g, place(g, e.e, d), dest, `&${describe(e.e)}`);
    case 'ptradd': return addressInto(g, pointerPlace(g, e, d), dest, 'address');
    case 'cast': return castInto(g, e, dest, d);
    case 'neg': return g.emit({ op: 'RSB', rd: dest, rn: value(g, e.e, d), op2: { imm: 0 } }, 'negate');
    case 'bnot': return g.emit({ op: 'MVN', rd: dest, op2: { reg: value(g, e.e, d) } });
    case 'not': case 'cmp': case 'logic': return booleanInto(g, e, dest, d);
    case 'bin': return binaryInto(g, e, dest, d);
    case 'ptrdiff': return pointerDifference(g, e, dest, d);
    case 'assign': return assignment(g, e, dest, d);
    case 'opassign': return update(g, e, dest, d);
    case 'postinc': return postIncrement(g, e, dest, d);
    case 'cond': return conditional(g, e, d, (x) => into(g, x, dest, d));
    case 'comma':
      effect(g, e.l, d);
      return into(g, e.r, dest, d);
    case 'call': return call(g, e, dest, d);
    default: throw new Error(`cannot generate ${e.k}`);
  }
}

/** Evaluates e only for its side effects. */
export function effect(g, e, d) {
  switch (e.k) {
    case 'num': case 'var': return undefined;
    case 'cast': return effect(g, e.e, d);
    case 'assign':
      if (isStruct(e.type)) return void structAssign(g, e, d);
      return assignment(g, e, null, d);
    case 'opassign': return update(g, e, null, d);
    case 'postinc': return postIncrement(g, e, null, d);
    case 'call': return call(g, e, null, d);
    case 'comma':
      effect(g, e.l, d);
      return effect(g, e.r, d);
    case 'cond': return conditional(g, e, d, (x) => effect(g, x, d));
    default:
      if (isStruct(e.type)) return void place(g, e, d);
      return into(g, e, d, d);
  }
}

const MAX_COMMENT = 32;

/** Short C-like text for listing comments. */
export function describe(e) {
  const text = expressionText(e);
  return text.length > MAX_COMMENT ? `${text.slice(0, MAX_COMMENT)}..` : text;
}

function expressionText(e) {
  switch (e.k) {
    case 'var': return symbolText(e.sym);
    case 'bin': return `${describe(e.l)} ${e.op} ${describe(e.r)}`;
    case 'call': return `${e.sym.name}(..)`;
    case 'num': return String(e.value);
    case 'cast': return describe(e.e);
    case 'addr': return e.e.type.kind === 'array' ? describe(e.e) : `&${describe(e.e)}`;
    case 'member': return e.e.k === 'deref' ? `${describe(e.e.e)}->${e.name}` : `${describe(e.e)}.${e.name}`;
    case 'deref':
      if (e.e.k === 'ptradd') return `${describe(e.e.p)}[${describe(e.e.i)}]`;
      return e.e.k === 'addr' ? `${describe(e.e)}[0]` : `*${describe(e.e)}`;
    default: return '..';
  }
}

function castInto(g, e, dest, d) {
  if (isNoOpCast(e)) return into(g, e.e, dest, d);
  if (e.type.kind === 'void') return effect(g, e.e, d);
  return g.emit({ op: 'AND', rd: dest, rn: value(g, e.e, d), op2: { imm: 255 } }, 'keep the low byte');
}

const OPCODES = { '+': 'ADD', '-': 'SUB', '&': 'AND', '|': 'ORR', '^': 'EOR' };
const COMMUTES = new Set(['+', '*', '&', '|', '^']);

function binaryInto(g, original, dest, d) {
  const swap = COMMUTES.has(original.op) && original.l.k === 'num' && original.r.k !== 'num';
  const e = swap ? { ...original, l: original.r, r: original.l } : original;
  if (reverseSubtract(g, e, dest, d)) return undefined;
  const immediate = immediateFor(e);
  const need = +(resident(g, e.l) === null) + (immediate || resident(g, e.r) !== null ? 0 : 1);
  if (d + need > SCRATCH) return g.withFreshRegisters(d, dest, () => binaryInto(g, e, RESULT, 0));
  const l = value(g, e.l, d);
  if (immediate) return g.emit({ ...immediate(l), rd: dest });
  return combine(g, e, dest, l, value(g, e.r, l === d ? d + 1 : d));
}

/** 5 - x reads naturally as RSB. */
function reverseSubtract(g, e, dest, d) {
  if (e.op !== '-' || e.l.k !== 'num' || e.r.k === 'num') return false;
  const fit = fitImmediate('RSB', e.l.value);
  if (!fit) return false;
  g.emit({ op: 'RSB', rd: dest, rn: value(g, e.r, d), op2: { imm: e.l.value } });
  return true;
}

const shiftName = (e) => (e.op === '<<' ? 'LSL' : e.type.kind === 'uint' ? 'LSR' : 'ASR');

/** Returns a function building the instruction when the right operand can be an immediate, else null. */
function immediateFor(e) {
  if (e.r.k !== 'num') return null;
  const v = e.r.value;
  if (e.op === '<<' || e.op === '>>') {
    if (v <= 0 || v > 31) return null;
    return (l) => ({ op: 'MOV', op2: { reg: l, shift: shiftName(e), amt: v } });
  }
  const fit = OPCODES[e.op] && fitImmediate(OPCODES[e.op], v);
  return fit ? (l) => ({ op: fit.op, rn: l, op2: { imm: fit.imm } }) : null;
}

function combine(g, e, dest, l, r) {
  const divide = e.type.kind === 'uint' ? 'UDIV' : 'SDIV';
  switch (e.op) {
    case '*': return g.emit({ op: 'MUL', rd: dest, rn: l, rm: r });
    case '/': return g.emit({ op: divide, rd: dest, rn: l, rm: r });
    case '%':
      g.emit({ op: divide, rd: IP, rn: l, rm: r }, 'quotient');
      g.emit({ op: 'MUL', rd: IP, rn: IP, rm: r }, 'quotient * divisor');
      return g.emit({ op: 'SUB', rd: dest, rn: l, op2: { reg: IP } }, 'remainder');
    case '<<': case '>>': return g.emit({ op: 'MOV', rd: dest, op2: { reg: l, shift: shiftName(e), rs: r } });
    default: return g.emit({ op: OPCODES[e.op], rd: dest, rn: l, op2: { reg: r } });
  }
}

function pointerDifference(g, e, dest, d) {
  binaryInto(g, { op: '-', l: e.l, r: e.r, type: e.type }, dest, d);
  if (e.size === 1) return;
  const shift = Math.log2(e.size);
  if (Number.isInteger(shift)) g.emit({ op: 'MOV', rd: dest, op2: { reg: dest, shift: 'ASR', amt: shift } }, 'bytes to elements');
  else {
    g.constant(IP, e.size, 'element size');
    g.emit({ op: 'SDIV', rd: dest, rn: dest, rm: IP }, 'bytes to elements');
  }
}

/** Storing to a char keeps only the low byte anyway, so the explicit narrowing can be skipped. */
const storedValue = (e, target, wanted) => (
  !wanted && target.type.kind === 'char' && e.k === 'cast' && e.type.kind === 'char' ? e.e : e);

function assignment(g, e, dest, d) {
  const reg = resident(g, e.l);
  if (reg !== null) {
    into(g, e.r, reg, d);
    return dest === null ? undefined : g.move(dest, reg);
  }
  if (d === SCRATCH - 1) return g.withFreshRegisters(d, dest, () => assignment(g, e, dest === null ? null : RESULT, 0));
  const v = value(g, storedValue(e.r, e.l, dest !== null), d);
  const next = v === d ? d + 1 : d;
  store(g, v, reachable(g, place(g, e.l, next), next), e.l.type, `${describe(e.l)} =`);
  return dest === null ? undefined : g.move(dest, v);
}

/** Compound assignment through a location that must be computed only once. */
function update(g, e, dest, d) {
  if (d > 1) return g.withFreshRegisters(d, dest, () => update(g, e, dest === null ? null : RESULT, 0));
  const p = stablePlace(g, e.l, d);
  const old = d + p.used;
  load(g, old, p, e.l.type, describe(e.l));
  g.temps.set(e.old, old);
  const v = value(g, storedValue(e.e, e.l, dest !== null), old + 1);
  store(g, v, p, e.l.type, `${describe(e.l)} =`);
  return dest === null ? undefined : g.move(dest, v);
}

function postIncrement(g, e, dest, d) {
  const reg = resident(g, e.l);
  if (reg !== null) {
    if (dest !== null) g.move(dest, reg);
    g.temps.set(e.old, reg);
    return into(g, e.e, reg, dest === d ? d + 1 : d);
  }
  if (d > 1) return g.withFreshRegisters(d, dest, () => postIncrement(g, e, dest === null ? null : RESULT, 0));
  const p = stablePlace(g, e.l, d);
  const old = d + p.used;
  load(g, old, p, e.l.type, describe(e.l));
  g.temps.set(e.old, old);
  const v = value(g, storedValue(e.e, e.l, false), old + 1);
  store(g, v, p, e.l.type, `${describe(e.l)} =`);
  return dest === null ? undefined : g.move(dest, old);
}

function conditional(g, e, d, branch) {
  const otherwise = g.newLabel('else');
  const end = g.newLabel('end');
  branchIf(g, e.c, false, otherwise, d);
  branch(e.a);
  g.branch(end);
  g.bind(otherwise);
  branch(e.b);
  g.bind(end);
}

const SIGNED = { '==': 'EQ', '!=': 'NE', '<': 'LT', '<=': 'LE', '>': 'GT', '>=': 'GE' };
const UNSIGNED = { '==': 'EQ', '!=': 'NE', '<': 'LO', '<=': 'LS', '>': 'HI', '>=': 'HS' };
const MIRROR = { '==': '==', '!=': '!=', '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
const INVERSE = {
  EQ: 'NE', NE: 'EQ', LT: 'GE', GE: 'LT', GT: 'LE', LE: 'GT', LO: 'HS', HS: 'LO', HI: 'LS', LS: 'HI',
};

/** Emits a CMP for a comparison and returns the condition under which it is true. */
function compareFlags(g, e, d) {
  if (e.l.k === 'num' && e.r.k !== 'num') return compareFlags(g, { ...e, op: MIRROR[e.op], l: e.r, r: e.l }, d);
  const cond = (e.unsigned ? UNSIGNED : SIGNED)[e.op];
  const fit = e.r.k === 'num' ? fitImmediate('CMP', e.r.value) : null;
  const need = +(resident(g, e.l) === null) + (fit || resident(g, e.r) !== null ? 0 : 1);
  if (d + need > SCRATCH) {
    g.withFreshRegisters(d, null, () => compareFlags(g, e, 0));
    return cond;
  }
  const l = value(g, e.l, d);
  if (fit) g.emit({ op: fit.op, rn: l, op2: { imm: fit.imm } });
  else g.emit({ op: 'CMP', rn: l, op2: { reg: value(g, e.r, l === d ? d + 1 : d) } });
  return cond;
}

/** Sets flags for "e is true" and returns the condition, or null when e needs branching (&& and ||). */
function truthFlags(g, e, d) {
  if (e.k === 'cmp') return compareFlags(g, e, d);
  if (isNoOpCast(e)) return truthFlags(g, e.e, d);
  if (e.k === 'logic' || e.k === 'num') return null;
  if (e.k === 'not') {
    const cond = truthFlags(g, e.e, d);
    return cond && INVERSE[cond];
  }
  g.emit({ op: 'CMP', rn: value(g, e, d), op2: { imm: 0 } });
  return 'NE';
}

/** Jumps to label when the truth of e equals 'when'; otherwise falls through. */
export function branchIf(g, e, when, label, d) {
  if (e.k === 'num') {
    if ((e.value !== 0) === when) g.branch(label);
  } else if (e.k === 'not') branchIf(g, e.e, !when, label, d);
  else if (isNoOpCast(e)) branchIf(g, e.e, when, label, d);
  else if (e.k === 'logic') branchLogic(g, e, when, label, d);
  else {
    const cond = truthFlags(g, e, d);
    g.branch(label, when ? cond : INVERSE[cond]);
  }
}

function branchLogic(g, e, when, label, d) {
  const shortCircuits = e.op === '||';
  if (shortCircuits === when) {
    branchIf(g, e.l, when, label, d);
    branchIf(g, e.r, when, label, d);
    return;
  }
  const skip = g.newLabel(shortCircuits ? 'or' : 'and');
  branchIf(g, e.l, !when, skip, d);
  branchIf(g, e.r, when, label, d);
  g.bind(skip);
}

function booleanInto(g, e, dest, d) {
  const cond = truthFlags(g, e, d);
  if (cond) {
    g.emit({ op: 'MOV', cond, rd: dest, op2: { imm: 1 } }, 'true');
    g.emit({ op: 'MOV', cond: INVERSE[cond], rd: dest, op2: { imm: 0 } }, 'false');
    return;
  }
  const no = g.newLabel('false');
  const end = g.newLabel('end');
  branchIf(g, e, false, no, d);
  g.emit({ op: 'MOV', rd: dest, op2: { imm: 1 } }, 'true');
  g.branch(end);
  g.bind(no);
  g.emit({ op: 'MOV', rd: dest, op2: { imm: 0 } }, 'false');
  g.bind(end);
}

/** Structs of one aligned word come back in r0; anything else is written through a hidden pointer. */
export const returnsInMemory = (type) => isStruct(type) && !(type.size === 4 && type.align === 4);

const wordsOf = (type) => (isStruct(type) ? Math.ceil(type.size / 4) : 1);

export function call(g, e, dest, d) {
  const live = Array.from({ length: d }, (_, i) => i);
  g.push(live);
  const args = e.args.map((a) => ({ words: wordsOf(a.type), e: a }));
  if (isStruct(e.type)) g.temps.set(e, g.allocate(e.type.size, 4));
  if (returnsInMemory(e.type)) args.unshift({ words: 1, resultAt: g.temps.get(e) });
  const total = args.reduce((n, a) => n + a.words, 0);
  const simple = total <= 4 && !e.args.some((a) => isStruct(a.type));
  const extra = simple ? registerArguments(g, args, e.sym) : memoryArguments(g, args, total);
  if (e.sym.builtin) g.emit({ op: 'SVC', imm: e.sym.svc, site: e.site }, e.sym.name);
  else g.emit({ op: 'BL', to: e.sym.label });
  g.moveStack(-extra);
  if (isStruct(e.type) && !returnsInMemory(e.type)) store(g, RESULT, { base: FP, imm: g.temps.get(e) }, { size: 4 });
  if (dest !== null && e.type.kind !== 'void') g.move(dest, RESULT);
  g.pop(live);
}

function argumentInto(g, a, i) {
  if (a.e) into(g, a.e, i, i);
  else g.addConstant(i, FP, a.resultAt, 'where to put the result');
}

/** Up to four words: evaluate straight into r0-r3. Returns the padding words to remove after the call. */
function registerArguments(g, args, sym) {
  const pad = !sym.builtin && g.pushed % 2;
  if (pad) g.moveStack(1);
  args.forEach((a, i) => argumentInto(g, a, i));
  return pad ? 1 : 0;
}

/** Builds all argument words in memory in order, then pops the first four into r0-r3 (AAPCS). */
function memoryArguments(g, args, total) {
  const inRegisters = Math.min(total, 4);
  const pad = (g.pushed + total - inRegisters) % 2;
  g.moveStack(total + pad);
  let at = 0;
  for (const a of args) {
    if (a.e && isStruct(a.e.type)) {
      const src = stablePlace(g, a.e, 0, a.e.type.size);
      copyBlock(g, { base: SP, imm: at }, src, a.e.type.size, a.e.type.align, 1);
    } else {
      argumentInto(g, a, 0);
      store(g, 0, { base: SP, imm: at }, { size: 4 }, 'argument');
    }
    at += a.words * 4;
  }
  g.pop(Array.from({ length: inRegisters }, (_, i) => i));
  return total + pad - inRegisters;
}
