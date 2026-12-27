// Per-function instruction buffer plus the small helpers every generator module needs.
import { FP, IP, SP, encodeImmediate, fitImmediate } from './isa.js';

/** Scratch registers for expression evaluation, used in order. r12 (ip) and lr are transient extras. */
export const SCRATCH = 4;

const MAX_TEXT = 24;

/** A symbol's name, or a string literal's (shortened) text. */
export function symbolText(sym) {
  if (sym.name) return sym.name;
  const text = JSON.stringify(String.fromCharCode(...sym.bytes.slice(0, Math.min(MAX_TEXT, sym.bytes.length - 1))));
  return sym.bytes.length - 1 > MAX_TEXT ? `${text.slice(0, -1)}.."` : text;
}

export class Emitter {
  constructor(labels, optimize) {
    this.labels = labels;
    this.optimize = optimize;
    this.items = [];
    this.line = 0;
    this.stmtStart = false;
    this.pushed = 0;
    this.low = 0;
    this.registers = new Map();
    this.slots = new Map();
    this.temps = new Map();
    this.breaks = [];
    this.continues = [];
    this.returnLabel = null;
    this.hiddenSlot = null;
  }

  emit(ins, comment = '') {
    this.items.push({ ...ins, line: this.line, stmt: this.stmtStart, comment });
    this.stmtStart = false;
  }

  /** Marks the next instruction as the start of a source statement. */
  startStatement(line) {
    this.line = line;
    this.stmtStart = true;
  }

  newLabel(hint) {
    this.labels.next++;
    return `.L${hint}${this.labels.next}`;
  }

  bind(label) { this.items.push({ label }); }

  mark(info) { this.items.push(info); }

  branch(to, cond = '') { this.emit({ op: 'B', cond, to }); }

  move(rd, rm) {
    if (rd !== rm) this.emit({ op: 'MOV', rd, op2: { reg: rm } });
  }

  constant(rd, value, comment) {
    const fit = fitImmediate('MOV', value);
    if (fit) this.emit({ op: fit.op, rd, op2: { imm: fit.imm } }, comment);
    else this.emit({ op: 'LIT', rd, value }, comment || `= ${value}`);
  }

  symbolAddress(rd, sym) { this.emit({ op: 'LIT', rd, sym, value: 0 }, `= ${sym.name ? '&' : ''}${symbolText(sym)}`); }

  /** rd = rn + value, using ip when the value is not encodable. */
  addConstant(rd, rn, value, comment) {
    if (value === 0) return this.move(rd, rn);
    if (value < 0 && encodeImmediate(-value) >= 0) return this.emit({ op: 'SUB', rd, rn, op2: { imm: -value } }, comment);
    const fit = fitImmediate('ADD', value);
    if (fit) return this.emit({ op: fit.op, rd, rn, op2: { imm: fit.imm } }, comment);
    this.constant(IP, value);
    return this.emit({ op: 'ADD', rd, rn, op2: { reg: IP } }, comment);
  }

  push(regs) {
    if (!regs.length) return;
    this.emit({ op: 'PUSH', regs }, 'save');
    this.pushed += regs.length;
  }

  pop(regs) {
    if (!regs.length) return;
    this.emit({ op: 'POP', regs }, 'restore');
    this.pushed -= regs.length;
  }

  moveStack(words) {
    if (words === 0) return;
    this.addConstant(SP, SP, -words * 4);
    this.pushed += words;
  }

  /** Reserves frame space below fp and returns its (negative) offset. */
  allocate(size, align) {
    this.low = -Math.ceil((size - this.low) / align) * align;
    return this.low;
  }

  slotOf(sym) {
    return { base: FP, imm: this.slots.get(sym), used: 0 };
  }

  /** Runs gen with all scratch registers free, preserving the first d of them; the result ends up in dest. */
  withFreshRegisters(d, dest, gen) {
    const live = Array.from({ length: d }, (_, i) => i);
    this.push(live);
    gen();
    if (dest !== null) this.move(dest, 0);
    this.pop(live);
  }
}
