// Typed expression nodes with C's type checking. Each builder returns a new node; on a type error it
// reports once and returns an 'err' typed node that silences follow-on errors.
//
// Node kinds: num var tmp deref member addr cast neg bnot not bin cmp logic ptradd ptrdiff
//             assign opassign postinc cond comma call
import {
  CHAR, ERR, INT, UINT, isComplete, isInteger, isPointer, isScalar, isStruct, ptr, sameType, typeName,
} from './types.js';
import { constValue } from './constants.js';

export const num = (value, type = INT) => ({ k: 'num', value: type === CHAR ? value & 255 : value | 0, type });
export const errNode = () => ({ k: 'num', value: 0, type: ERR });
export const isErr = (...nodes) => nodes.some((n) => n.type === ERR);
export const varRef = (sym) => ({ k: 'var', sym, type: sym.type });

export function fail(diag, at, message) {
  diag.error(at, message);
  return errNode();
}

export const isLvalue = (e) => e.k === 'var' || e.k === 'deref' || (e.k === 'member' && isLvalue(e.e));

/** Array and struct bases have an address even when they are not assignable. */
export function addressOf(e) {
  if (e.k === 'deref') return { ...e.e, type: ptr(e.type) };
  return { k: 'addr', e, type: ptr(e.type) };
}

/** Arrays used as values become a pointer to their first element. */
export function rvalue(e) {
  if (e.type.kind !== 'array') return e;
  return { ...addressOf(e), type: ptr(e.type.of) };
}

export function cast(e, type) {
  if (sameType(e.type, type)) return e;
  if (e.k === 'num') return num(e.value, type);
  return { k: 'cast', e, type };
}

const promote = (e) => (e.type === CHAR ? cast(e, INT) : e);
const isNullConstant = (e) => (isInteger(e.type) && constValue(e) === 0)
  || (isPointer(e.type) && e.type.to.kind === 'void' && constValue(e) === 0);

/** Implicit conversion for assignment, arguments, return and initialisers. */
export function convert(diag, value, type, at, where) {
  const e = rvalue(value);
  if (isErr(e) || type === ERR || sameType(e.type, type)) return e;
  if (isInteger(e.type) && isInteger(type)) return cast(e, type);
  if (isPointer(type) && isNullConstant(e)) return cast(num(0), type);
  if (isPointer(type) && isPointer(e.type)
    && (type.to.kind === 'void' || e.type.to.kind === 'void')) return noteAllocType(cast(e, type));
  return fail(diag, at, conversionMessage(e.type, type, where));
}

function conversionMessage(from, to, where) {
  const pair = `'${typeName(from)}' where '${typeName(to)}' is needed`;
  if (from.kind === 'void') return `${where}: this function returns nothing (void), so it has no value to use`;
  if (isPointer(to) && isInteger(from)) return `${where}: got ${pair}; a pointer needs an address, maybe you forgot &`;
  if (isInteger(to) && isPointer(from)) return `${where}: got ${pair}; maybe you forgot * to read through the pointer`;
  return `${where}: got ${pair}`;
}

/** Remembers what a malloc result is used as, so the heap view can name the block's type. */
export function noteAllocType(e) {
  if (e.k === 'cast' && e.e.k === 'call' && isPointer(e.type) && e.type.to.kind !== 'void') e.e.site.type ??= e.type.to;
  return e;
}

export function explicitCast(diag, value, type, at) {
  const e = rvalue(value);
  if (isErr(e)) return e;
  if (type.kind === 'void') return { k: 'cast', e, type };
  if (!isScalar(type) || !isScalar(e.type)) return fail(diag, at, `cannot cast '${typeName(e.type)}' to '${typeName(type)}'`);
  return noteAllocType(cast(e, type));
}

const ARITH_ONLY = new Set(['*', '/', '%', '&', '|', '^', '<<', '>>']);
const COMPARE = new Set(['==', '!=', '<', '<=', '>', '>=']);

export function binary(diag, op, left, right, at) {
  const l = rvalue(left);
  const r = rvalue(right);
  if (isErr(l, r)) return errNode();
  if (op === '&&' || op === '||') return logic(diag, op, l, r, at);
  if (COMPARE.has(op)) return compare(diag, op, l, r, at);
  if (isInteger(l.type) && isInteger(r.type)) return arithmetic(op, l, r);
  if (!ARITH_ONLY.has(op)) {
    if (isPointer(l.type) && isInteger(r.type)) return pointerAdd(diag, l, r, op === '-', at);
    if (op === '+' && isInteger(l.type) && isPointer(r.type)) return pointerAdd(diag, r, l, false, at);
    if (op === '-' && isPointer(l.type) && sameType(l.type, r.type)) return pointerDiff(diag, l, r, at);
  }
  return fail(diag, at, `'${op}' cannot combine '${typeName(l.type)}' and '${typeName(r.type)}'`);
}

const commonType = (l, r) => (l.type.kind === 'uint' || r.type.kind === 'uint' ? UINT : INT);

function arithmetic(op, l, r) {
  if (op === '<<' || op === '>>') {
    const value = promote(l);
    return { k: 'bin', op, l: value, r: promote(r), type: value.type };
  }
  const type = commonType(l, r);
  return { k: 'bin', op, l: cast(l, type), r: cast(r, type), type };
}

function compare(diag, op, l, r, at) {
  const node = (a, b, unsigned) => ({ k: 'cmp', op, l: a, r: b, unsigned, type: INT });
  if (isInteger(l.type) && isInteger(r.type)) {
    const type = commonType(l, r);
    return node(cast(l, type), cast(r, type), type === UINT);
  }
  if (isPointer(l.type) && isNullConstant(r)) return node(l, cast(num(0), l.type), true);
  if (isPointer(r.type) && isNullConstant(l)) return node(cast(num(0), r.type), r, true);
  if (isPointer(l.type) && isPointer(r.type)
    && (sameType(l.type, r.type) || l.type.to.kind === 'void' || r.type.to.kind === 'void')) return node(l, r, true);
  return fail(diag, at, `cannot compare '${typeName(l.type)}' with '${typeName(r.type)}'`);
}

function elementSize(diag, type, at) {
  if (isComplete(type.to)) return type.to.size;
  diag.error(at, `cannot do arithmetic on '${typeName(type)}': the size of what it points to is unknown`);
  return null;
}

export function pointerAdd(diag, p, i, subtract, at) {
  const size = elementSize(diag, p.type, at);
  if (size === null) return errNode();
  const index = promote(i);
  const c = constValue(index);
  if (c !== null) return { k: 'ptradd', p, i: num(subtract ? -c : c), size, subtract: false, type: p.type };
  return { k: 'ptradd', p, i: index, size, subtract, type: p.type };
}

function pointerDiff(diag, l, r, at) {
  const size = elementSize(diag, l.type, at);
  return size === null ? errNode() : { k: 'ptrdiff', l, r, size, type: INT };
}

export function condition(diag, value, at) {
  const e = rvalue(value);
  if (isErr(e) || isScalar(e.type)) return e;
  return fail(diag, at, `'${typeName(e.type)}' cannot be used as a true/false value`);
}

function logic(diag, op, left, right, at) {
  const l = condition(diag, left, at);
  const r = condition(diag, right, at);
  return isErr(l, r) ? errNode() : { k: 'logic', op, l, r, type: INT };
}

export function unary(diag, op, operand, at) {
  if (op === '&') return takeAddress(diag, operand, at);
  const e = rvalue(operand);
  if (isErr(e)) return e;
  if (op === '*') return dereference(diag, e, at);
  if (op === '!') {
    const c = condition(diag, e, at);
    return isErr(c) ? c : { k: 'not', e: c, type: INT };
  }
  if (!isInteger(e.type)) return fail(diag, at, `unary '${op}' needs a number, not '${typeName(e.type)}'`);
  const p = promote(e);
  if (op === '+') return p;
  if (p.k === 'num') return num(op === '-' ? -p.value : ~p.value, p.type);
  return { k: op === '-' ? 'neg' : 'bnot', e: p, type: p.type };
}

function takeAddress(diag, e, at) {
  if (isErr(e)) return e;
  if (!isLvalue(e)) return fail(diag, at, "'&' needs a variable or memory location, not a temporary value");
  if (e.k === 'var') e.sym.addrTaken = true;
  return addressOf(e);
}

export function dereference(diag, e, at) {
  if (!isPointer(e.type)) return fail(diag, at, `'*' needs a pointer, not '${typeName(e.type)}'`);
  if (e.type.to.kind === 'void') return fail(diag, at, "cannot read through a 'void *'; cast it to a real pointer type first");
  if (!isComplete(e.type.to)) return fail(diag, at, `'${typeName(e.type.to)}' has no definition, so it cannot be read`);
  return { k: 'deref', e, type: e.type.to };
}

export function member(diag, base, name, arrow, at) {
  if (isErr(base)) return base;
  const value = arrow ? rvalue(base) : base;
  if (arrow && !(isPointer(value.type) && isStruct(value.type.to))) {
    return fail(diag, at, isStruct(value.type)
      ? "'->' needs a pointer to a struct; this is a struct, so use '.'"
      : `'->' needs a pointer to a struct, not '${typeName(value.type)}'`);
  }
  if (!arrow && !isStruct(value.type)) {
    return fail(diag, at, isPointer(value.type) && isStruct(value.type.to)
      ? "'.' needs a struct; this is a pointer to a struct, so use '->'"
      : `'.' needs a struct, not '${typeName(value.type)}'`);
  }
  const struct = arrow ? value.type.to : value.type;
  if (!struct.complete) return fail(diag, at, `'${typeName(struct)}' has no definition`);
  const field = struct.fields.find((f) => f.name === name);
  if (!field) return fail(diag, at, `'${typeName(struct)}' has no member called '${name}'`);
  const e = arrow ? { k: 'deref', e: value, type: struct } : value;
  return { k: 'member', e, name, offset: field.offset, type: field.type };
}

function assignable(diag, target, at) {
  if (!isLvalue(target)) {
    diag.error(at, 'the left side of an assignment must be a variable or memory location');
    return false;
  }
  if (target.type.kind !== 'array') return true;
  diag.error(at, 'arrays cannot be assigned; copy the elements one by one');
  return false;
}

export function assign(diag, target, value, at) {
  if (isErr(target, value) || !assignable(diag, target, at)) return errNode();
  const e = convert(diag, value, target.type, at, 'assignment');
  return isErr(e) ? e : { k: 'assign', l: target, r: e, type: target.type };
}

/** target op= value. A plain variable becomes target = target op value; anything else keeps its address once. */
export function compoundAssign(diag, op, target, value, at) {
  if (isErr(target, value) || !assignable(diag, target, at)) return errNode();
  const old = target.k === 'var' ? target : { k: 'tmp', type: target.type };
  const e = update(diag, op, old, value, at);
  if (isErr(e)) return e;
  if (target.k === 'var') return { k: 'assign', l: target, r: e, type: target.type };
  return { k: 'opassign', l: target, old, e, type: target.type };
}

function update(diag, op, old, value, at) {
  const result = binary(diag, op, old, value, at);
  if (isErr(result)) return result;
  if (sameType(result.type, old.type)) return result;
  return convert(diag, result, old.type, at, `'${op}='`);
}

export function postIncrement(diag, op, target, at) {
  if (isErr(target) || !assignable(diag, target, at)) return errNode();
  const old = { k: 'tmp', type: target.type };
  const e = update(diag, op, old, num(1), at);
  return isErr(e) ? e : { k: 'postinc', l: target, old, e, type: target.type };
}

export function conditional(diag, c, left, right, at) {
  const a = rvalue(left);
  const b = rvalue(right);
  if (isErr(c, a, b)) return errNode();
  const node = (x, y, type) => ({ k: 'cond', c, a: x, b: y, type });
  if (isInteger(a.type) && isInteger(b.type)) {
    const type = commonType(a, b);
    return node(cast(a, type), cast(b, type), type);
  }
  if (sameType(a.type, b.type)) return node(a, b, a.type);
  if (isPointer(a.type) && isNullConstant(b)) return node(a, cast(num(0), a.type), a.type);
  if (isPointer(b.type) && isNullConstant(a)) return node(cast(num(0), b.type), b, b.type);
  if (isPointer(a.type) && isPointer(b.type)) {
    if (a.type.to.kind === 'void') return node(a, cast(b, a.type), a.type);
    if (b.type.to.kind === 'void') return node(cast(a, b.type), b, b.type);
  }
  return fail(diag, at, `the two results of ?: do not match: '${typeName(a.type)}' and '${typeName(b.type)}'`);
}

export const comma = (l, right) => {
  const r = rvalue(right);
  return { k: 'comma', l: rvalue(l), r, type: r.type };
};
