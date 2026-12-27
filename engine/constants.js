// Compile-time evaluation. Values are signed 32-bit JS numbers; semantics match what the ARM code does.
import { isPointer } from './types.js';

const shiftCount = (b) => b & 255;

/** Returns null where the machine would trap (division by zero). */
export function evalBinary(op, a, b, unsigned) {
  switch (op) {
    case '+': return (a + b) | 0;
    case '-': return (a - b) | 0;
    case '*': return Math.imul(a, b);
    case '/': return b === 0 ? null : unsigned ? ((a >>> 0) / (b >>> 0)) | 0 : (a / b) | 0;
    case '%': return b === 0 ? null : unsigned ? ((a >>> 0) % (b >>> 0)) | 0 : (a % b) | 0;
    case '&': return a & b;
    case '|': return a | b;
    case '^': return a ^ b;
    case '<<': return shiftCount(b) > 31 ? 0 : a << shiftCount(b);
    case '>>':
      if (unsigned) return shiftCount(b) > 31 ? 0 : (a >>> shiftCount(b)) | 0;
      return a >> Math.min(shiftCount(b), 31);
    default: throw new Error(`evalBinary: ${op}`);
  }
}

export function evalCompare(op, a, b, unsigned) {
  const [x, y] = unsigned ? [a >>> 0, b >>> 0] : [a, b];
  switch (op) {
    case '==': return +(x === y);
    case '!=': return +(x !== y);
    case '<': return +(x < y);
    case '<=': return +(x <= y);
    case '>': return +(x > y);
    default: return +(x >= y);
  }
}

/** Value of a constant integer expression, or null if it is not constant. */
export function constValue(e) {
  switch (e.k) {
    case 'num': return e.value;
    case 'cast': return castConst(constValue(e.e), e.type);
    case 'neg': return mapConst(e.e, (v) => -v | 0);
    case 'bnot': return mapConst(e.e, (v) => ~v);
    case 'not': return mapConst(e.e, (v) => +(v === 0));
    case 'bin': return both(e, (a, b) => evalBinary(e.op, a, b, e.type.kind === 'uint'));
    case 'cmp': return both(e, (a, b) => evalCompare(e.op, a, b, e.unsigned));
    case 'logic': return logic(e);
    case 'cond': {
      const c = constValue(e.c);
      return c === null ? null : constValue(c ? e.a : e.b);
    }
    default: return null;
  }
}

const castConst = (v, type) => (v !== null && type.kind === 'char' ? v & 255 : v);

function mapConst(e, fn) {
  const v = constValue(e);
  return v === null ? null : fn(v);
}

function both(e, fn) {
  const a = constValue(e.l);
  const b = constValue(e.r);
  return a === null || b === null ? null : fn(a, b);
}

function logic(e) {
  const a = constValue(e.l);
  if (a === null) return null;
  if (e.op === '&&' ? a === 0 : a !== 0) return +(a !== 0);
  return mapConst(e.r, (v) => +(v !== 0));
}

/** Link-time constant for a global initialiser: {sym, value} with sym null for plain numbers. */
export function linkConstant(e) {
  const plain = constValue(e);
  if (plain !== null) return { sym: null, value: plain };
  if (e.k === 'cast' && (isPointer(e.type) || e.type.size === 4)) return linkConstant(e.e);
  if (e.k === 'addr') return addressConstant(e.e);
  if (e.k === 'ptradd') {
    const base = linkConstant(e.p);
    const index = constValue(e.i);
    return base && index !== null ? { ...base, value: (base.value + index * e.size) | 0 } : null;
  }
  return null;
}

function addressConstant(lv) {
  if (lv.k === 'var') return lv.sym.kind === 'global' ? { sym: lv.sym, value: 0 } : null;
  if (lv.k === 'deref') return linkConstant(lv.e);
  if (lv.k === 'member') {
    const base = addressConstant(lv.e);
    return base && { ...base, value: base.value + lv.offset };
  }
  return null;
}
