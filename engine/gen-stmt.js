// Statements and local initialisers.
import { FP, fitImmediate } from './isa.js';
import { isStruct } from './types.js';
import { branchIf, effect, into, resident, returnsInMemory, value } from './gen-expr.js';
import { addressInto, copyBlock, load, reachable, stablePlace, store } from './gen-place.js';

const GENERATORS = {
  expr: (g, s) => effect(g, s.e, 0),
  block, decl, if: ifStatement, while: whileLoop, do: doLoop, for: forLoop, switch: switchStatement, return: returnStatement,
  case: (g, s) => g.bind(g.caseLabels.get(s)),
  break: (g) => g.branch(g.breaks.at(-1)),
  continue: (g) => g.branch(g.continues.at(-1)),
};

export function statement(g, s) {
  if (s.s !== 'block') g.startStatement(s.line);
  GENERATORS[s.s](g, s);
}

function block(g, s) {
  s.body.forEach((child) => statement(g, child));
  g.mark({ leave: s.body.filter((child) => child.s === 'decl').map((child) => child.sym) });
}

function ifStatement(g, s) {
  const otherwise = g.newLabel(s.b ? 'else' : 'endif');
  branchIf(g, s.c, false, otherwise, 0);
  statement(g, s.a);
  if (!s.b) return g.bind(otherwise);
  const end = g.newLabel('endif');
  g.branch(end);
  g.bind(otherwise);
  statement(g, s.b);
  return g.bind(end);
}

function loopBody(g, body, breakTo, continueTo) {
  g.breaks.push(breakTo);
  g.continues.push(continueTo);
  statement(g, body);
  g.breaks.pop();
  g.continues.pop();
}

function whileLoop(g, s) {
  const top = g.newLabel('while');
  const end = g.newLabel('endwhile');
  g.bind(top);
  branchIf(g, s.c, false, end, 0);
  loopBody(g, s.body, end, top);
  g.line = s.line;
  g.branch(top);
  g.bind(end);
}

function doLoop(g, s) {
  const top = g.newLabel('do');
  const test = g.newLabel('dotest');
  const end = g.newLabel('enddo');
  g.bind(top);
  loopBody(g, s.body, end, test);
  g.bind(test);
  g.startStatement(s.testLine);
  branchIf(g, s.c, true, top, 0);
  g.bind(end);
}

function forLoop(g, s) {
  const top = g.newLabel('for');
  const step = g.newLabel('next');
  const end = g.newLabel('endfor');
  s.init.forEach((child) => statement(g, child));
  g.bind(top);
  if (s.c) {
    g.startStatement(s.testLine);
    branchIf(g, s.c, false, end, 0);
  }
  loopBody(g, s.body, end, step);
  g.bind(step);
  if (s.step) statement(g, s.step);
  else g.line = s.line;
  g.branch(top);
  g.bind(end);
  g.mark({ leave: s.init.filter((child) => child.s === 'decl').map((child) => child.sym) });
}

function switchStatement(g, s) {
  const end = g.newLabel('endswitch');
  const reg = value(g, s.e, 0);
  for (const c of s.cases) {
    g.caseLabels.set(c, g.newLabel(c.value === null ? 'default' : 'case'));
    if (c.value === null) continue;
    const fit = fitImmediate('CMP', c.value);
    if (fit) g.emit({ op: fit.op, rn: reg, op2: { imm: fit.imm } });
    else {
      g.constant(1, c.value);
      g.emit({ op: 'CMP', rn: reg, op2: { reg: 1 } });
    }
    g.branch(g.caseLabels.get(c), 'EQ');
  }
  const fallback = s.cases.find((c) => c.value === null);
  g.branch(fallback ? g.caseLabels.get(fallback) : end);
  g.breaks.push(end);
  statement(g, s.body);
  g.breaks.pop();
  g.bind(end);
}

function returnStatement(g, s) {
  if (s.e && returnsInMemory(s.e.type)) {
    const { size, align } = s.e.type;
    const src = stablePlace(g, s.e, 0, size);
    load(g, src.used, { base: FP, imm: g.hiddenSlot }, { size: 4 }, 'where to put the result');
    copyBlock(g, { base: src.used, imm: 0 }, src, size, align, src.used + 1);
  } else if (s.e && isStruct(s.e.type)) load(g, 0, stablePlace(g, s.e, 0), { size: 4 }, 'struct result');
  else if (s.e) into(g, s.e, 0, 0);
  g.branch(g.returnLabel);
}

function decl(g, s) {
  const { sym, init } = s;
  if (!g.registers.has(sym)) g.slots.set(sym, g.allocate(sym.type.size, slotAlign(sym.type)));
  g.mark({ enter: sym });
  if (!init) return;
  if (g.registers.has(sym)) {
    if (init.items.length) into(g, init.items[0].e, g.registers.get(sym), 0);
    return;
  }
  const at = g.slots.get(sym);
  if (init.string) {
    g.symbolAddress(0, init.string);
    copyBlock(g, { base: FP, imm: at }, { base: 0, imm: 0 }, sym.type.size, 4, 1);
    return;
  }
  for (const [from, to] of gaps(init.items, sym.type.size)) zeroRange(g, at + from, to - from);
  init.items.forEach((item) => initItem(g, item, at));
}

/** Arrays and structs start on a word boundary so they can be copied and cleared word by word. */
export const slotAlign = (type) => (type.kind === 'array' || isStruct(type) ? 4 : type.align);

function initItem(g, { offset, type, e, name }, at) {
  const target = { base: FP, imm: at + offset };
  if (isStruct(type)) {
    const src = stablePlace(g, e, 0, type.size);
    copyBlock(g, reachable(g, target, src.used, type.size), src, type.size, type.align, src.used + 1);
    return;
  }
  const narrowing = type.kind === 'char' && e.k === 'cast' && resident(g, e) === null;
  const reg = value(g, narrowing ? e.e : e, 0);
  store(g, reg, reachable(g, target, 1), type, `${name} =`);
}

function gaps(items, size) {
  const out = [];
  let end = 0;
  for (const { offset, type } of items) {
    if (offset > end) out.push([end, offset]);
    end = Math.max(end, offset + type.size);
  }
  if (end < size) out.push([end, size]);
  return out;
}

const UNROLL_WORDS = 8;

/** Clears frame bytes [at, at + size). fp is word-aligned, so offsets tell the alignment. */
function zeroRange(g, at, size) {
  let from = at;
  const end = at + size;
  const clear = (bytes) => {
    store(g, 0, reachable(g, { base: FP, imm: from }, 1), { size: bytes }, 'zero');
    from += bytes;
  };
  g.constant(0, 0);
  while (from < end && from % 4 !== 0) clear(1);
  const words = Math.floor((end - from) / 4);
  if (words > UNROLL_WORDS) {
    zeroLoop(g, from, words * 4);
    from += words * 4;
  } else for (let i = 0; i < words; i++) clear(4);
  while (from < end) clear(1);
}

function zeroLoop(g, at, bytes) {
  const loop = g.newLabel('zero');
  addressInto(g, { base: FP, imm: at }, 1);
  g.constant(2, bytes, 'bytes to clear');
  g.bind(loop);
  g.emit({ op: 'SUB', s: true, rd: 2, rn: 2, op2: { imm: 4 } });
  store(g, 0, { base: 1, index: 2, shift: 0 }, { size: 4 });
  g.branch(loop, 'NE');
}
