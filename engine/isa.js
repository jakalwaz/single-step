// The A32 vocabulary: registers, conditions, opcodes and immediate encoding.
export const SP = 13;
export const LR = 14;
export const PC = 15;
export const FP = 11;
export const IP = 12;

export const REG_NAMES = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'fp', 'ip', 'sp', 'lr', 'pc'];

export const CONDITIONS = ['EQ', 'NE', 'HS', 'LO', 'MI', 'PL', 'VS', 'VC', 'HI', 'LS', 'GE', 'LT', 'GT', 'LE', ''];
export const ALWAYS = 14;

export const DATA_OPS = ['AND', 'EOR', 'SUB', 'RSB', 'ADD', 'ADC', 'SBC', 'RSC', 'TST', 'TEQ', 'CMP', 'CMN', 'ORR', 'MOV', 'BIC', 'MVN'];
export const SHIFTS = ['LSL', 'LSR', 'ASR', 'ROR'];

/** 12-bit "8 bits rotated right by an even amount" form, or -1 if the value does not fit. */
export function encodeImmediate(value) {
  let v = value >>> 0;
  for (let rotate = 0; rotate < 16; rotate++) {
    if (v < 256) return (rotate << 8) | v;
    v = ((v << 2) | (v >>> 30)) >>> 0;
  }
  return -1;
}

export function decodeImmediate(field) {
  const rotate = (field >>> 8) * 2;
  const v = field & 255;
  return rotate === 0 ? v : (v >>> rotate) | (v << (32 - rotate));
}

const NEGATED = { ADD: 'SUB', SUB: 'ADD', CMP: 'CMN', CMN: 'CMP' };
const INVERTED = { MOV: 'MVN', MVN: 'MOV', AND: 'BIC', BIC: 'AND' };

/** Finds an opcode and immediate that do the same job, e.g. ADD #-4 becomes SUB #4. Null if none fits. */
export function fitImmediate(op, value) {
  if (encodeImmediate(value) >= 0) return { op, imm: value };
  if (NEGATED[op] && encodeImmediate(-value) >= 0) return { op: NEGATED[op], imm: -value };
  if (INVERTED[op] && encodeImmediate(~value) >= 0) return { op: INVERTED[op], imm: ~value };
  return null;
}
