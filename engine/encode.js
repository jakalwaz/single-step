// Instruction objects -> 32-bit A32 words.
//   {op:'ADD', rd, rn, op2}   op2: {imm} | {reg, shift, amt} | {reg, shift, rs}
//   {op:'LDR', rd, rn, off}   off: {imm} | {reg, shift, amt}
//   {op:'PUSH'|'POP', regs} {op:'MUL'|'SDIV'|'UDIV', rd, rn, rm} {op:'BX', rm} {op:'SVC', imm}
//   {op:'B'|'BL', target}     target: absolute address
// Any of them may carry cond (a name from CONDITIONS) and s (set flags).
import { CONDITIONS, DATA_OPS, SHIFTS, SP, encodeImmediate } from './isa.js';

const COMPARES = new Set(['TST', 'TEQ', 'CMP', 'CMN']);

export function encode(ins, addr) {
  const cond = CONDITIONS.indexOf(ins.cond ?? '') << 28;
  return (cond | body(ins, addr)) >>> 0;
}

function body(ins, addr) {
  switch (ins.op) {
    case 'MUL': return (ins.rd << 16) | (ins.rm << 8) | 0x90 | ins.rn;
    case 'SDIV': return 0x0710f010 | (ins.rd << 16) | (ins.rm << 8) | ins.rn;
    case 'UDIV': return 0x0730f010 | (ins.rd << 16) | (ins.rm << 8) | ins.rn;
    case 'LDR': return transfer(ins, 0x00100000);
    case 'STR': return transfer(ins, 0);
    case 'LDRB': return transfer(ins, 0x00500000);
    case 'STRB': return transfer(ins, 0x00400000);
    case 'PUSH': return push(ins.regs);
    case 'POP': return pop(ins.regs);
    case 'B': return 0x0a000000 | branchOffset(ins, addr);
    case 'BL': return 0x0b000000 | branchOffset(ins, addr);
    case 'BX': return 0x012fff10 | ins.rm;
    case 'SVC': return 0x0f000000 | ins.imm;
    default: return dataProcessing(ins);
  }
}

const branchOffset = (ins, addr) => ((ins.target - addr - 8) >> 2) & 0xffffff;

function dataProcessing(ins) {
  const opcode = DATA_OPS.indexOf(ins.op);
  if (opcode < 0) throw new Error(`cannot encode ${ins.op}`);
  const s = ins.s || COMPARES.has(ins.op) ? 1 << 20 : 0;
  return (opcode << 21) | s | ((ins.rn ?? 0) << 16) | ((ins.rd ?? 0) << 12) | operand2(ins.op2);
}

function operand2(op2) {
  if (op2.imm === undefined) return shiftedRegister(op2);
  const field = encodeImmediate(op2.imm);
  if (field < 0) throw new Error(`immediate ${op2.imm} does not fit`);
  return 0x02000000 | field;
}

function shiftedRegister({ reg, shift = 'LSL', amt = 0, rs }) {
  const type = SHIFTS.indexOf(shift) << 5;
  if (rs !== undefined) return (rs << 8) | type | 0x10 | reg;
  return ((amt & 31) << 7) | type | reg;
}

function transfer(ins, bits) {
  const base = 0x05000000 | bits | (ins.rn << 16) | (ins.rd << 12);
  if (ins.off.imm === undefined) return base | 0x02800000 | shiftedRegister(ins.off);
  const { imm } = ins.off;
  if (Math.abs(imm) > 4095) throw new Error(`offset ${imm} does not fit`);
  return base | (imm >= 0 ? 0x00800000 : 0) | Math.abs(imm);
}

const registerList = (regs) => regs.reduce((mask, r) => mask | (1 << r), 0);

/** One register uses STR/LDR with writeback, as real assemblers do; several use STMDB/LDMIA. */
function push(regs) {
  if (regs.length === 1) return 0x05200004 | (SP << 16) | (regs[0] << 12);
  return 0x09200000 | (SP << 16) | registerList(regs);
}

function pop(regs) {
  if (regs.length === 1) return 0x04900004 | (SP << 16) | (regs[0] << 12);
  return 0x08b00000 | (SP << 16) | registerList(regs);
}
