// O1 passes: constant folding and strength reduction on the tree, register allocation, and a peephole.
import { constValue } from './constants.js';
import { num } from './build.js';
import { INT, isScalar } from './types.js';

const EXPR_FIELDS = ['l', 'r', 'e', 'c', 'a', 'b', 'p', 'i'];

/** Rebuilds an expression with fn applied to each child expression. */
function mapChildren(e, fn) {
  const next = { ...e };
  let changed = false;
  for (const key of EXPR_FIELDS) {
    if (!e[key]?.k) continue;
    next[key] = fn(e[key]);
    changed ||= next[key] !== e[key];
  }
  if (e.k === 'call') {
    next.args = e.args.map(fn);
    changed = true;
  }
  return changed ? next : e;
}

export function foldExpr(original) {
  const e = mapChildren(original, foldExpr);
  if (e.k === 'num' || !isScalar(e.type)) return e;
  const value = constValue(e);
  if (value !== null) return num(value, e.type);
  if (e.k === 'bin') return foldBinary(e);
  if (e.k === 'cond' && constValue(e.c) !== null) return constValue(e.c) ? e.a : e.b;
  if (e.k === 'ptradd' && e.i.k === 'num') return foldOffset(e);
  return e;
}

const powerOfTwo = (n) => (n > 0 && (n & (n - 1)) === 0 ? Math.log2(n) : -1);
const COMMUTES = new Set(['+', '*', '&', '|', '^']);

function foldBinary(original) {
  const swap = COMMUTES.has(original.op) && original.l.k === 'num';
  const e = swap ? { ...original, l: original.r, r: original.l } : original;
  if (e.r.k !== 'num') return e;
  const v = e.r.value;
  const unsigned = e.type.kind === 'uint';
  const withOp = (op, value) => ({ ...e, op, r: num(value, INT) });
  if (v === 0 && ['+', '-', '|', '^', '<<', '>>'].includes(e.op)) return e.l;
  if (v === 1 && (e.op === '*' || e.op === '/')) return e.l;
  const shift = powerOfTwo(v);
  if (shift > 0 && e.op === '*') return withOp('<<', shift);
  if (shift > 0 && unsigned && e.op === '/') return withOp('>>', shift);
  if (shift >= 0 && unsigned && e.op === '%') return withOp('&', v - 1);
  return e;
}

/** p + 0 is p, and (p + a) + b is p + (a + b) when the element sizes agree. */
function foldOffset(e) {
  if (e.i.value === 0) return e.p.type === e.type ? e.p : { ...e.p, type: e.type };
  if (e.p.k === 'ptradd' && e.p.i.k === 'num' && e.p.size === e.size) {
    return { ...e, p: e.p.p, i: num(e.p.i.value + e.i.value) };
  }
  return e;
}

/** Applies fn to every expression in a statement, returning a new statement. */
export function mapStatement(stmt, fn) {
  if (!stmt || stmt.s === 'case') return stmt;
  const next = { ...stmt };
  if (stmt.e) next.e = fn(stmt.e);
  if (stmt.c) next.c = fn(stmt.c);
  for (const key of ['a', 'b', 'step']) if (stmt[key]) next[key] = mapStatement(stmt[key], fn);
  if (Array.isArray(stmt.init)) next.init = stmt.init.map((s) => mapStatement(s, fn));
  else if (stmt.init) next.init = { ...stmt.init, items: stmt.init.items.map((it) => ({ ...it, e: fn(it.e) })) };
  if (Array.isArray(stmt.body)) next.body = stmt.body.map((s) => mapStatement(s, fn));
  else if (stmt.body) next.body = mapStatement(stmt.body, fn);
  return next;
}

const SAVED_REGISTERS = [4, 5, 6, 7, 8, 9, 10];

/**
 * Gives the busiest scalar locals and parameters a callee-saved register. Variables whose address is taken
 * stay in memory. Two variables may share a register only if their scopes do not overlap.
 * Returns Map(sym -> register).
 */
export function allocateRegisters(fn) {
  const usage = new Map();
  const add = (sym, weight, from) => {
    if (sym.addrTaken || !isScalar(sym.type)) return;
    const u = usage.get(sym) ?? { sym, weight: 0, from, to: Infinity };
    usage.set(sym, { ...u, weight: u.weight + weight });
  };
  const clock = { now: 0 };
  fn.params.forEach((p) => add(p, 1, 0));
  scan(fn.body, 1, clock, add, usage);
  const taken = [];
  const assigned = new Map();
  for (const u of [...usage.values()].sort((a, b) => b.weight - a.weight)) {
    const clash = (reg) => taken.some((t) => t.reg === reg && t.from <= u.to && u.from <= t.to);
    const reg = SAVED_REGISTERS.find((r) => !clash(r));
    if (reg === undefined) continue;
    taken.push({ reg, from: u.from, to: u.to });
    assigned.set(u.sym, reg);
  }
  return assigned;
}

function scan(stmt, weight, clock, add, usage) {
  if (!stmt) return;
  clock.now++;
  const uses = (e) => countUses(e, weight, clock, add);
  const start = clock.now;
  if (stmt.s === 'decl') {
    add(stmt.sym, 0, clock.now);
    stmt.init?.items.forEach((it) => uses(it.e));
    if (stmt.init) add(stmt.sym, weight, clock.now);
    return;
  }
  const inner = ['while', 'do', 'for'].includes(stmt.s) ? weight * 8 : weight;
  if (stmt.e) uses(stmt.e);
  if (Array.isArray(stmt.init)) stmt.init.forEach((s) => scan(s, weight, clock, add, usage));
  if (stmt.c) countUses(stmt.c, inner, clock, add);
  scan(stmt.a, weight, clock, add, usage);
  scan(stmt.b, weight, clock, add, usage);
  if (Array.isArray(stmt.body)) stmt.body.forEach((s) => scan(s, inner, clock, add, usage));
  else scan(stmt.body, inner, clock, add, usage);
  scan(stmt.step, inner, clock, add, usage);
  clock.now++;
  if (stmt.s === 'block' || stmt.s === 'for') closeScope(usage, start, clock.now);
}

function closeScope(usage, start, end) {
  for (const [sym, u] of usage) {
    if (u.from >= start && u.to === Infinity) usage.set(sym, { ...u, to: end });
  }
}

function countUses(e, weight, clock, add) {
  if (e.k === 'var' && (e.sym.kind === 'local' || e.sym.kind === 'param')) add(e.sym, weight, clock.now);
  for (const key of EXPR_FIELDS) if (e[key]?.k) countUses(e[key], weight, clock, add);
  if (e.k === 'call') e.args.forEach((a) => countUses(a, weight, clock, add));
}

const isJump = (ins) => ins.op === 'B' && !ins.cond;

/** Removes jumps to the next instruction. Runs at every level because the generator emits them freely. */
export function dropUselessJumps(items) {
  return items.filter((it, i) => {
    if (it.op !== 'B') return true;
    for (let j = i + 1; j < items.length && !items[j].op; j++) if (items[j].label === it.to) return false;
    return true;
  });
}

/** O1 cleanups on one function's instruction list. */
export function peephole(items) {
  const threaded = threadJumps(items);
  const out = [];
  let reachable = true;
  for (const it of threaded) {
    if (it.label) reachable = true;
    if (it.op && !reachable) continue;
    const last = out.at(-1);
    if (it.op === 'MOV' && it.op2.reg === it.rd && !it.op2.shift) continue;
    // A statement keeps its first load even when redundant, so its line can still hold a breakpoint.
    if (last && !it.stmt && isReload(last, it)) continue;
    out.push(it);
    if (it.op && isJump(it)) reachable = false;
  }
  return out;
}

const isReload = (store, load) => store.op === 'STR' && load.op === 'LDR' && store.rd === load.rd && store.rn === load.rn
  && store.off.imm !== undefined && store.off.imm === load.off.imm;

function threadJumps(items) {
  const target = new Map();
  items.forEach((it, i) => {
    if (!it.label) return;
    const next = items.slice(i, i + 8).find((x) => x.op);
    if (next && isJump(next)) target.set(it.label, next.to);
  });
  const resolve = (label) => {
    let to = label;
    for (let hops = 0; target.has(to) && hops < 8; hops++) to = target.get(to);
    return to;
  };
  return items.map((it) => (it.op === 'B' && target.has(it.to) ? { ...it, to: resolve(it.to) } : it));
}
