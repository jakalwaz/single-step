// Whole functions: AAPCS prologue, parameter homes, body, epilogue.
//
//   higher addresses   stack arguments      [fp, #8] and up
//                      saved lr             [fp, #4]
//                      saved fp             [fp]        <- fp
//                      saved r4-r10 (O1)    [fp, #-4n] ...
//   lower addresses    locals and temporaries           <- sp (8-byte aligned)
import { FP, LR, PC, SP } from './isa.js';
import { isStruct } from './types.js';
import { Emitter } from './emitter.js';
import { returnsInMemory } from './gen-expr.js';
import { load, store } from './gen-place.js';
import { slotAlign, statement } from './gen-stmt.js';
import { fallsThrough } from './parse-stmt.js';
import { allocateRegisters, dropUselessJumps, foldExpr, mapStatement, peephole } from './optimize.js';

const WORD = { size: 4 };

export function generateFunction(source, labels, optimize) {
  const fn = optimize ? { ...source, body: mapStatement(source.body, foldExpr) } : source;
  const g = new Emitter(labels, optimize);
  if (optimize) g.registers = allocateRegisters(fn);
  const saved = [...new Set(g.registers.values())].sort((a, b) => a - b);
  g.low = -4 * saved.length;
  g.caseLabels = new Map();
  g.returnLabel = `.Lreturn_${fn.name}`;
  g.line = fn.line;
  const arrivals = homeParameters(g, fn);
  g.mark({ body: true });
  fn.body.body.forEach((child) => statement(g, child));
  if (fn.name === 'main' && fallsThrough(fn.body)) {
    g.startStatement(fn.endLine);
    g.constant(0, 0, 'main returns 0');
  }
  g.bind(g.returnLabel);
  const locals = -4 * saved.length - g.low;
  const padding = (4 * saved.length + 8 + locals) % 8 === 0 ? 0 : 8 - ((4 * saved.length + 8 + locals) % 8);
  const frame = locals + padding;
  g.startStatement(fn.endLine);
  epilogue(g, saved, frame);
  const items = dropUselessJumps([...prologue(fn, saved, frame, labels), ...g.items]);
  return { fn, saved, arrivals, slots: g.slots, registers: g.registers, low: g.low, items: optimize ? dropUselessJumps(peephole(items)) : items };
}

function prologue(fn, saved, frame, labels) {
  const g = new Emitter(labels, false);
  g.line = fn.line;
  g.bind(fn.sym.label);
  g.emit({ op: 'PUSH', regs: [...saved, FP, LR] }, 'save caller state');
  g.addConstant(FP, SP, 4 * saved.length, 'set up frame pointer');
  if (frame) g.addConstant(SP, SP, -frame, 'room for locals');
  return g.items;
}

function epilogue(g, saved, frame) {
  if (frame && saved.length) g.addConstant(SP, FP, -4 * saved.length, 'drop locals');
  else if (frame) g.emit({ op: 'MOV', rd: SP, op2: { reg: FP } }, 'drop locals');
  g.emit({ op: 'POP', regs: [...saved, FP, PC] }, 'restore and return');
}

const stackArgument = (word) => 8 + (word - 4) * 4;

/** Moves parameters from r0-r3 / the caller's stack to where the body expects them. */
function homeParameters(g, fn) {
  const arrivals = new Map();
  let word = 0;
  if (returnsInMemory(fn.ret)) {
    g.hiddenSlot = g.allocate(4, 4);
    store(g, 0, { base: FP, imm: g.hiddenSlot }, WORD, 'result address');
    word = 1;
  }
  for (const p of fn.params) {
    if (isStruct(p.type)) homeStruct(g, p, word);
    else homeScalar(g, p, word, arrivals);
    word += isStruct(p.type) ? Math.ceil(p.type.size / 4) : 1;
  }
  return arrivals;
}

function homeScalar(g, p, word, arrivals) {
  const onStack = word >= 4;
  arrivals.set(p, onStack ? { stack: stackArgument(word) - 8 } : { reg: word });
  const reg = g.registers.get(p);
  if (reg !== undefined) {
    if (onStack) load(g, reg, { base: FP, imm: stackArgument(word) }, p.type, p.name);
    else g.emit({ op: 'MOV', rd: reg, op2: { reg: word } }, p.name);
  } else if (onStack) g.slots.set(p, stackArgument(word));
  else {
    g.slots.set(p, g.allocate(p.type.size, p.type.align));
    store(g, word, g.slotOf(p), p.type, `${p.name} =`);
  }
}

function homeStruct(g, p, first) {
  const words = Math.ceil(p.type.size / 4);
  if (first >= 4) {
    g.slots.set(p, stackArgument(first));
    return;
  }
  const at = g.allocate(words * 4, slotAlign(p.type));
  g.slots.set(p, at);
  for (let i = 0; i < words; i++) {
    const word = first + i;
    if (word >= 4) load(g, LR, { base: FP, imm: stackArgument(word) }, WORD, 'copy');
    store(g, word >= 4 ? LR : word, { base: FP, imm: at + i * 4 }, WORD, `${p.name} + ${i * 4} =`);
  }
}
