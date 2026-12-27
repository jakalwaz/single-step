// Executes decoded A32 instructions one at a time. This is the hot loop, so it mutates in place.
import { KIND, decode } from './decode.js';
import { hex } from './disasm.js';
import { LR, PC, SP } from './isa.js';
import { DATA_BASE, Memory, RODATA_BASE, STACK_TOP, TEXT_BASE, Trap } from './memory.js';
import { readFormat, serviceCall } from './runtime.js';

export class Cpu {
  constructor(program, cache, pipeline) {
    this.r = new Int32Array(16);
    this.mem = new Memory(program, this.r);
    this.code = Array.from(program.text, decode);
    this.isCode = program.isCode;
    this.r[SP] = STACK_TOP;
    this.r[PC] = program.entry;
    this.n = 0;
    this.z = 0;
    this.c = 0;
    this.v = 0;
    this.depth = 0;
    this.out = new Uint8Array(1024);
    this.outLength = 0;
    this.halted = false;
    this.exitCode = null;
    this.cache = cache;
    this.pipeline = pipeline;
    this.accesses = null;
    this.formats = new Map();
  }

  /** Read-only format strings are parsed once. */
  formatAt(addr) {
    const constant = addr >= RODATA_BASE && addr < DATA_BASE;
    const known = constant && this.formats.get(addr);
    if (known) return known;
    const parts = readFormat(this, addr);
    if (constant) this.formats.set(addr, parts);
    return parts;
  }

  /** Runs one instruction. Throws Trap before changing anything if it cannot complete. */
  step() {
    const { r } = this;
    const pc = r[PC];
    const index = (pc - TEXT_BASE) >> 2;
    const d = this.code[index];
    if (d === undefined || !this.isCode[index]) throw badJump(pc);
    let taken = false;
    if (d.cond === 14 || passes(this, d.cond)) taken = perform(this, d, pc);
    if (!taken) r[PC] = pc + 4;
    if (this.pipeline !== null) this.pipeline.retire(d, taken);
  }

  touch(addr, write, size, value) {
    const hit = this.cache === null ? null : this.cache.access(addr, write);
    if (this.accesses !== null) this.accesses.push({ addr: addr >>> 0, size, write, value: value >>> 0, hit });
  }
}

function passes(cpu, cond) {
  switch (cond) {
    case 0: return cpu.z === 1;
    case 1: return cpu.z === 0;
    case 2: return cpu.c === 1;
    case 3: return cpu.c === 0;
    case 4: return cpu.n === 1;
    case 5: return cpu.n === 0;
    case 6: return cpu.v === 1;
    case 7: return cpu.v === 0;
    case 8: return cpu.c === 1 && cpu.z === 0;
    case 9: return cpu.c === 0 || cpu.z === 1;
    case 10: return cpu.n === cpu.v;
    case 11: return cpu.n !== cpu.v;
    case 12: return cpu.z === 0 && cpu.n === cpu.v;
    default: return cpu.z === 1 || cpu.n !== cpu.v;
  }
}

/** Returns true when the instruction set the program counter itself. */
function perform(cpu, d, pc) {
  const { r } = cpu;
  switch (d.kind) {
    case KIND.DATA: dataProcessing(cpu, d, pc); return false;
    case KIND.LOAD: return load(cpu, d, pc);
    case KIND.STORE: store(cpu, d, pc); return false;
    case KIND.B: r[PC] = pc + d.imm; return true;
    case KIND.BL:
      r[LR] = pc + 4;
      r[PC] = pc + d.imm;
      cpu.depth++;
      return true;
    case KIND.LDM: return popMany(cpu, d);
    case KIND.STM: pushMany(cpu, d); return false;
    case KIND.MUL: multiply(cpu, d); return false;
    case KIND.SDIV: r[d.rd] = (r[d.rn] / divisor(r[d.rm])) | 0; return false;
    case KIND.UDIV: r[d.rd] = ((r[d.rn] >>> 0) / (divisor(r[d.rm]) >>> 0)) | 0; return false;
    case KIND.BX: jump(cpu, r[d.rm]); return true;
    case KIND.SVC: serviceCall(cpu, d.imm, pc); return cpu.halted;
    default: throw new Trap('bad-instruction', `The word ${hex(d.word)} is not an instruction this machine knows.`);
  }
}

function divisor(value) {
  if (value === 0) throw new Trap('divide-by-zero', 'Division by zero: the right side of / or % is 0.');
  return value;
}

function multiply(cpu, d) {
  const result = Math.imul(cpu.r[d.rn], cpu.r[d.rm]);
  cpu.r[d.rd] = result;
  if (d.setFlags) setNZ(cpu, result);
}

function setNZ(cpu, result) {
  cpu.n = result < 0 ? 1 : 0;
  cpu.z = result === 0 ? 1 : 0;
}

const register = (cpu, n, pc) => (n === PC ? pc + 8 : cpu.r[n]);

function shifted(cpu, d, pc) {
  const value = register(cpu, d.rm, pc);
  if (d.rs < 0 && d.amount === 0) return d.shift === 3 ? (cpu.c << 31) | (value >>> 1) : value;
  const amount = d.rs < 0 ? d.amount : cpu.r[d.rs] & 255;
  switch (d.shift) {
    case 0: return amount > 31 ? 0 : value << amount;
    case 1: return amount > 31 ? 0 : value >>> amount;
    case 2: return value >> Math.min(amount, 31);
    default: return (value >>> (amount & 31)) | (value << (32 - (amount & 31)));
  }
}

/** Carry out of the shifter, needed only by flag-setting logical instructions. */
function shifterCarry(cpu, d, pc) {
  if (d.isImm) return d.carryImm < 0 ? cpu.c : d.carryImm;
  const value = register(cpu, d.rm, pc);
  const amount = d.rs < 0 ? d.amount : cpu.r[d.rs] & 255;
  if (amount === 0) return d.rs < 0 && d.shift === 3 ? value & 1 : cpu.c;
  switch (d.shift) {
    case 0: return amount > 32 ? 0 : (value >>> (32 - amount)) & 1;
    case 1: return amount > 32 ? 0 : (value >>> (amount - 1)) & 1;
    case 2: return (value >> Math.min(amount - 1, 31)) & 1;
    default: return (value >>> ((amount - 1) & 31)) & 1;
  }
}

function dataProcessing(cpu, d, pc) {
  const { r } = cpu;
  const a = register(cpu, d.rn, pc);
  const b = d.isImm ? d.imm : shifted(cpu, d, pc);
  if (d.setFlags) return flagged(cpu, d, a, b, pc);
  switch (d.op) {
    case 0: r[d.rd] = a & b; break;
    case 1: r[d.rd] = a ^ b; break;
    case 2: r[d.rd] = a - b; break;
    case 3: r[d.rd] = b - a; break;
    case 4: r[d.rd] = a + b; break;
    case 5: r[d.rd] = a + b + cpu.c; break;
    case 6: r[d.rd] = a - b - 1 + cpu.c; break;
    case 7: r[d.rd] = b - a - 1 + cpu.c; break;
    case 12: r[d.rd] = a | b; break;
    case 13: r[d.rd] = b; break;
    case 14: r[d.rd] = a & ~b; break;
    default: r[d.rd] = ~b;
  }
  return undefined;
}

function flagged(cpu, d, a, b, pc) {
  const { r } = cpu;
  switch (d.op) {
    case 2: r[d.rd] = addFlags(cpu, a, ~b, 1); return;
    case 3: r[d.rd] = addFlags(cpu, b, ~a, 1); return;
    case 4: r[d.rd] = addFlags(cpu, a, b, 0); return;
    case 5: r[d.rd] = addFlags(cpu, a, b, cpu.c); return;
    case 6: r[d.rd] = addFlags(cpu, a, ~b, cpu.c); return;
    case 7: r[d.rd] = addFlags(cpu, b, ~a, cpu.c); return;
    case 10: addFlags(cpu, a, ~b, 1); return;
    case 11: addFlags(cpu, a, b, 0); return;
    default: logicalFlags(cpu, d, a, b, pc);
  }
}

function addFlags(cpu, a, b, carry) {
  const sum = (a >>> 0) + (b >>> 0) + carry;
  const result = sum | 0;
  setNZ(cpu, result);
  cpu.c = sum > 0xffffffff ? 1 : 0;
  cpu.v = ((a ^ result) & (b ^ result)) < 0 ? 1 : 0;
  return result;
}

function logicalFlags(cpu, d, a, b, pc) {
  const carry = shifterCarry(cpu, d, pc);
  const result = logicalResult(d.op, a, b);
  setNZ(cpu, result);
  cpu.c = carry;
  if (d.op !== 8 && d.op !== 9) cpu.r[d.rd] = result;
}

function logicalResult(op, a, b) {
  switch (op) {
    case 0: case 8: return a & b;
    case 1: case 9: return a ^ b;
    case 12: return a | b;
    case 13: return b | 0;
    case 14: return a & ~b;
    default: return ~b;
  }
}

function transferAddress(cpu, d, pc) {
  const offset = d.isImm ? d.imm : shifted(cpu, d, pc);
  return (register(cpu, d.rn, pc) + (d.add ? offset : -offset)) | 0;
}

function load(cpu, d, pc) {
  const { r, mem } = cpu;
  const moved = transferAddress(cpu, d, pc);
  const addr = d.pre ? moved : r[d.rn];
  const value = d.byte ? mem.load8(addr) : mem.load32(addr);
  if (d.rd === PC) checkJump(cpu, value);
  cpu.touch(addr, false, d.byte ? 1 : 4, value);
  if (d.writeback) r[d.rn] = moved;
  r[d.rd] = value;
  if (d.rd !== PC) return false;
  cpu.depth--;
  return true;
}

function store(cpu, d, pc) {
  const { r, mem } = cpu;
  const moved = transferAddress(cpu, d, pc);
  const addr = d.pre ? moved : r[d.rn];
  const value = register(cpu, d.rd, pc);
  if (d.byte) mem.store8(addr, value);
  else mem.store32(addr, value);
  cpu.touch(addr, true, d.byte ? 1 : 4, d.byte ? value & 255 : value);
  if (d.writeback) r[d.rn] = moved;
}

function pushMany(cpu, d) {
  const { r, mem } = cpu;
  const start = r[SP] - d.words * 4;
  checkRange(mem, start, d.words, true);
  let addr = start;
  for (let n = 0; n < 16; n++) {
    if (((d.list >>> n) & 1) === 0) continue;
    mem.store32(addr, r[n]);
    cpu.touch(addr, true, 4, r[n]);
    addr += 4;
  }
  r[SP] = start;
}

function popMany(cpu, d) {
  const { r, mem } = cpu;
  let addr = r[SP];
  checkRange(mem, addr, d.words, false);
  const returns = ((d.list >>> PC) & 1) === 1;
  if (returns) checkJump(cpu, mem.load32(addr + (d.words - 1) * 4));
  const end = addr + d.words * 4;
  for (let n = 0; n < 16; n++) {
    if (((d.list >>> n) & 1) === 0) continue;
    const value = mem.load32(addr);
    cpu.touch(addr, false, 4, value);
    r[n] = value;
    addr += 4;
  }
  if (((d.list >>> SP) & 1) === 0) r[SP] = end;
  if (returns) cpu.depth--;
  return returns;
}

/** Every word must be accessible before any is touched, so a trap leaves no partial effect. */
function checkRange(mem, start, words, write) {
  mem.regs[SP] = start;
  try {
    for (let i = 0; i < words; i++) {
      const p = mem.locate(start + i * 4, 4, write);
      if (p < 0 || p & 3) mem.fault(start + i * 4, 4, write);
    }
  } finally {
    mem.regs[SP] = write ? start + words * 4 : start;
  }
}

function jump(cpu, target) {
  checkJump(cpu, target);
  cpu.r[PC] = target;
  cpu.depth--;
}

function checkJump(cpu, target) {
  const index = (target - TEXT_BASE) >> 2;
  if (target & 3 || !(index >= 0 && index < cpu.code.length) || !cpu.isCode[index]) throw badJump(target);
}

const badJump = (target) => new Trap('bad-jump', `Bad return address: the function tried to return to ${hex(target)}, which is not code. A write past the end of a local array probably overwrote the saved return address.`, target >>> 0);
