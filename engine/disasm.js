// Decoded instructions -> assembly text. The listing is produced from the encoded word, so what the
// student reads is always what the machine runs.
import { CONDITIONS, DATA_OPS, PC, REG_NAMES, SHIFTS, SP } from './isa.js';
import { KIND } from './decode.js';

/** nameOf(address) may supply a label for branch targets. */
export function disassemble(d, addr, nameOf = () => null) {
  const cond = CONDITIONS[d.cond];
  switch (d.kind) {
    case KIND.DATA: return data(d, cond);
    case KIND.MUL: return `MUL${d.setFlags ? 'S' : ''}${cond} ${threeRegisters(d)}`;
    case KIND.SDIV: return `SDIV${cond} ${threeRegisters(d)}`;
    case KIND.UDIV: return `UDIV${cond} ${threeRegisters(d)}`;
    case KIND.LOAD: case KIND.STORE: return transfer(d, cond);
    case KIND.LDM: return `POP${cond} ${registerList(d.list)}`;
    case KIND.STM: return `PUSH${cond} ${registerList(d.list)}`;
    case KIND.B: case KIND.BL: return branch(d, cond, addr, nameOf);
    case KIND.BX: return `BX${cond} ${REG_NAMES[d.rm]}`;
    case KIND.SVC: return `SVC${cond} #${d.imm}`;
    default: return `.word ${hex(d.word)}`;
  }
}

export const hex = (value) => `0x${(value >>> 0).toString(16).padStart(8, '0')}`;

const threeRegisters = (d) => `${REG_NAMES[d.rd]}, ${REG_NAMES[d.rn]}, ${REG_NAMES[d.rm]}`;

function branch(d, cond, addr, nameOf) {
  const target = (addr + d.imm) >>> 0;
  return `${d.kind === KIND.BL ? 'BL' : 'B'}${cond} ${nameOf(target) ?? hex(target)}`;
}

function data(d, cond) {
  const name = DATA_OPS[d.op];
  const s = d.setFlags && !(d.op >= 8 && d.op <= 11) ? 'S' : '';
  const isShift = d.op === 13 && !d.isImm && (d.rs >= 0 || d.amount !== 0);
  if (isShift) {
    const by = d.rs >= 0 ? REG_NAMES[d.rs] : `#${d.amount}`;
    return `${SHIFTS[d.shift]}${s}${cond} ${REG_NAMES[d.rd]}, ${REG_NAMES[d.rm]}, ${by}`;
  }
  const operands = [];
  if (d.op < 8 || d.op > 11) operands.push(REG_NAMES[d.rd]);
  if (d.op !== 13 && d.op !== 15) operands.push(REG_NAMES[d.rn]);
  operands.push(d.isImm ? `#${d.imm}` : shifted(d));
  return `${name}${s}${cond} ${operands.join(', ')}`;
}

function shifted(d) {
  const reg = REG_NAMES[d.rm];
  if (d.rs >= 0) return `${reg}, ${SHIFTS[d.shift]} ${REG_NAMES[d.rs]}`;
  if (d.amount === 0) return d.shift === 3 ? `${reg}, RRX` : reg;
  return `${reg}, ${SHIFTS[d.shift]} #${d.amount}`;
}

function transfer(d, cond) {
  const isLoad = d.kind === KIND.LOAD;
  const single = d.rn === SP && d.writeback && d.isImm && d.imm === 4 && !d.byte;
  if (single && isLoad && !d.pre && d.add) return `POP${cond} {${REG_NAMES[d.rd]}}`;
  if (single && !isLoad && d.pre && !d.add) return `PUSH${cond} {${REG_NAMES[d.rd]}}`;
  const name = `${isLoad ? 'LDR' : 'STR'}${d.byte ? 'B' : ''}${cond}`;
  const base = REG_NAMES[d.rn];
  const sign = d.add ? '' : '-';
  const zero = d.isImm && d.imm === 0 && d.rn !== PC;
  const offset = d.isImm ? `#${sign}${d.imm}` : `${sign}${shifted(d)}`;
  const address = d.pre
    ? `[${base}${zero ? '' : `, ${offset}`}]${d.writeback ? '!' : ''}`
    : `[${base}], ${offset}`;
  return `${name} ${REG_NAMES[d.rd]}, ${address}`;
}

function registerList(mask) {
  const names = REG_NAMES.filter((_, r) => (mask >>> r) & 1);
  return `{${names.join(', ')}}`;
}
