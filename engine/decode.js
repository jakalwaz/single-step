// 32-bit A32 words -> decoded fields. The machine executes these; nothing else reaches it.
import { ALWAYS, LR, PC, SP, decodeImmediate } from './isa.js';

export const KIND = {
  UNDEFINED: 0, DATA: 1, MUL: 2, SDIV: 3, UDIV: 4, LOAD: 5, STORE: 6, LDM: 7, STM: 8, B: 9, BL: 10, BX: 11, SVC: 12,
};

/** One shape for every instruction keeps the interpreter loop monomorphic, hence fast. */
class Decoded {
  constructor(word) {
    this.word = word;
    this.kind = KIND.UNDEFINED;
    this.cond = word >>> 28;
    this.op = 0;
    this.setFlags = false;
    this.rd = 0;
    this.rn = 0;
    this.rm = 0;
    this.rs = -1;
    this.isImm = false;
    this.imm = 0;
    this.carryImm = -1;
    this.shift = 0;
    this.amount = 0;
    this.byte = false;
    this.add = true;
    this.pre = true;
    this.writeback = false;
    this.list = 0;
    this.words = 0;
    this.reads = 0;
    this.writes = 0;
    this.loads = 0;
  }
}

export function decode(word) {
  const d = new Decoded(word >>> 0);
  if (d.cond === 15) return d;
  switch ((word >>> 25) & 7) {
    case 0: case 1: decodeDataSpace(d); break;
    case 2: case 3: decodeTransfer(d); break;
    case 4: decodeMultiple(d); break;
    case 5: decodeBranch(d); break;
    case 7: if ((word >>> 24) & 1) decodeSvc(d); break;
    default:
  }
  return d;
}

const field = (d, shift) => (d.word >>> shift) & 15;

function decodeDataSpace(d) {
  const { word } = d;
  if ((word & 0x0ffffff0) === 0x012fff10) {
    d.kind = KIND.BX;
    d.rm = word & 15;
    d.reads = 1 << d.rm;
  } else if ((word & 0x0fe0f0f0) === 0x00000090) decodeMultiply(d, KIND.MUL);
  else if ((word & 0x02000090) !== 0x90) decodeData(d);
}

function decodeMultiply(d, kind) {
  d.kind = kind;
  d.setFlags = ((d.word >>> 20) & 1) === 1;
  d.rd = field(d, 16);
  d.rm = field(d, 8);
  d.rn = field(d, 0);
  d.reads = (1 << d.rn) | (1 << d.rm);
  d.writes = 1 << d.rd;
}

function decodeData(d) {
  const { word } = d;
  const op = (word >>> 21) & 15;
  const setFlags = ((word >>> 20) & 1) === 1;
  const isCompare = op >= 8 && op <= 11;
  const isMove = op === 13 || op === 15;
  if ((isCompare && !setFlags) || (!isCompare && field(d, 12) === PC)) return;
  d.kind = KIND.DATA;
  d.op = op;
  d.setFlags = setFlags;
  d.rd = field(d, 12);
  d.rn = field(d, 16);
  if ((word >>> 25) & 1) {
    d.isImm = true;
    d.imm = decodeImmediate(word & 0xfff);
    if ((word >>> 8) & 15) d.carryImm = d.imm >>> 31;
  } else decodeShift(d, true);
  if (!isMove) d.reads |= 1 << d.rn;
  if (!isCompare) d.writes = 1 << d.rd;
}

function decodeShift(d, allowRegister) {
  const { word } = d;
  d.rm = word & 15;
  d.shift = (word >>> 5) & 3;
  d.reads |= 1 << d.rm;
  if (allowRegister && (word >>> 4) & 1) {
    d.rs = field(d, 8);
    d.reads |= 1 << d.rs;
    return;
  }
  d.amount = (word >>> 7) & 31;
  if (d.amount === 0 && (d.shift === 1 || d.shift === 2)) d.amount = 32;
}

function decodeTransfer(d) {
  const { word } = d;
  const registerOffset = (word >>> 25) & 1;
  if (registerOffset && (word >>> 4) & 1) return decodeMedia(d);
  const isLoad = (word >>> 20) & 1;
  d.pre = ((word >>> 24) & 1) === 1;
  d.writeback = !d.pre || ((word >>> 21) & 1) === 1;
  if (!d.pre && (word >>> 21) & 1) return undefined;
  d.kind = isLoad ? KIND.LOAD : KIND.STORE;
  d.add = ((word >>> 23) & 1) === 1;
  d.byte = ((word >>> 22) & 1) === 1;
  d.rd = field(d, 12);
  d.rn = field(d, 16);
  d.words = 1;
  if (registerOffset) decodeShift(d, false);
  else {
    d.isImm = true;
    d.imm = word & 0xfff;
  }
  d.reads |= 1 << d.rn;
  if (isLoad) d.loads = 1 << d.rd;
  else d.reads |= 1 << d.rd;
  if (d.writeback) d.writes = 1 << d.rn;
  return undefined;
}

function decodeMedia(d) {
  if ((d.word & 0x0ff0f0f0) === 0x0710f010) decodeMultiply(d, KIND.SDIV);
  else if ((d.word & 0x0ff0f0f0) === 0x0730f010) decodeMultiply(d, KIND.UDIV);
  d.setFlags = false;
}

/** Only the full-descending stack forms (PUSH is STMDB!, POP is LDMIA!) are implemented. */
function decodeMultiple(d) {
  const { word } = d;
  const mode = (word >>> 20) & 31;
  if (mode !== 0b10010 && mode !== 0b01011) return;
  d.kind = mode === 0b10010 ? KIND.STM : KIND.LDM;
  d.rn = field(d, 16);
  d.list = word & 0xffff;
  d.writeback = true;
  for (let r = 0; r < 16; r++) d.words += (d.list >>> r) & 1;
  d.reads = 1 << d.rn;
  d.writes = 1 << d.rn;
  if (d.kind === KIND.STM) d.reads |= d.list;
  else d.loads = d.list;
  if (d.rn !== SP || d.words === 0) d.kind = KIND.UNDEFINED;
}

function decodeBranch(d) {
  d.kind = (d.word >>> 24) & 1 ? KIND.BL : KIND.B;
  d.imm = ((d.word << 8) >> 6) + 8;
  if (d.kind === KIND.BL) d.writes = 1 << LR;
}

function decodeSvc(d) {
  d.kind = KIND.SVC;
  d.imm = d.word & 0xffffff;
  d.reads = 0b1111;
  d.writes = 1;
}

