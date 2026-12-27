// Lays out functions and data, places literal pools, resolves labels and encodes everything.
import { PC } from './isa.js';
import { encode } from './encode.js';
import { decode } from './decode.js';
import { disassemble, hex } from './disasm.js';
import { MAX_TEXT, TEXT_BASE } from './memory.js';
import { alignUp } from './types.js';
import { symbolText } from './emitter.js';

/** A literal must be within 4095 bytes of the load; flush the pool well before that. */
const POOL_REACH = 3600;

export class TooBig extends Error {}

export function layoutData(symbols, base, limit, what) {
  let addr = base;
  for (const sym of symbols) {
    addr = alignUp(addr, 4);
    sym.addr = addr;
    addr += sym.type.size;
    if (addr - base > limit) throw new TooBig(`${what} need more than ${limit >> 10} KB`);
  }
  return alignUp(addr - base, 4);
}

export function dataImage(symbols, base, size) {
  const image = new Uint8Array(size);
  const words = new DataView(image.buffer);
  for (const sym of symbols) {
    const at = sym.addr - base;
    const bytes = sym.bytes ?? sym.data?.bytes;
    if (bytes) image.set(bytes, at);
    for (const { offset, sym: target, add } of sym.data?.relocs ?? []) words.setUint32(at + offset, target.addr + add, true);
  }
  return image;
}

/** functions: [{items}]. Returns {rows, labels} with every row addressed but not yet encoded. */
export function layoutText(functions) {
  const state = { addr: TEXT_BASE, rows: [], labels: new Map(), pending: [], poolStart: 0, extra: 0 };
  for (const f of functions) {
    f.addr = state.addr;
    f.scopes = new Map();
    for (const it of f.items) layoutItem(state, f, it);
    f.end = state.addr;
    flushPool(state);
    if (state.addr - TEXT_BASE > MAX_TEXT) throw new TooBig(`the machine code needs more than ${MAX_TEXT >> 10} KB`);
  }
  return state;
}

function layoutItem(state, f, it) {
  if (it.label) state.labels.set(it.label, state.addr);
  else if (it.body) f.bodyStart = state.addr;
  else if (it.enter) f.scopes.set(it.enter, { from: state.addr, to: Infinity });
  else if (it.leave) for (const sym of it.leave) f.scopes.get(sym).to = state.addr;
  else {
    if (state.pending.length && state.addr - state.poolStart > POOL_REACH) jumpOverPool(state, it.line);
    const row = { ...it, addr: state.addr };
    if (it.op === 'LIT') addLiteral(state, row);
    state.rows.push(row);
    state.addr += 4;
  }
}

function jumpOverPool(state, line) {
  const label = `.Lskip${++state.extra}`;
  state.rows.push({ op: 'B', to: label, line, comment: 'skip the constants', addr: state.addr });
  state.addr += 4;
  flushPool(state);
  state.labels.set(label, state.addr);
}

const literalKey = (it) => (it.sym ? `${it.sym.label}+${it.value}` : String(it.value));

function addLiteral(state, row) {
  if (!state.pending.length) state.poolStart = state.addr;
  const key = literalKey(row);
  const shared = state.pending.find((p) => p.key === key);
  if (shared) shared.users.push(row);
  else state.pending.push({ key, sym: row.sym, value: row.value, users: [row] });
}

function flushPool(state) {
  for (const { sym, value, users } of state.pending) {
    const word = ((sym ? sym.addr : 0) + value) >>> 0;
    for (const user of users) user.literalAt = state.addr;
    const comment = sym ? `address of ${symbolText(sym)}` : `constant ${value}`;
    state.rows.push({ literal: true, word, addr: state.addr, line: 0, comment });
    state.addr += 4;
  }
  state.pending = [];
}

/** Encodes rows and produces the listing. The text column is disassembled from the encoded word. */
export function encodeText({ rows, labels }, functionNames) {
  const used = new Set(functionNames);
  rows.forEach((row) => row.to && used.add(row.to));
  const nameAt = new Map();
  for (const [label, addr] of labels) if (used.has(label) && !nameAt.has(addr)) nameAt.set(addr, label);
  return rows.map((row) => {
    if (row.literal) return literalRow(row);
    const ins = concrete(row, labels);
    const word = encode(ins, row.addr);
    const out = {
      addr: row.addr, word, text: disassemble(decode(word), row.addr, (a) => nameAt.get(a)), line: row.line, label: nameAt.get(row.addr) ?? '', comment: row.comment ?? '', stmt: row.stmt ?? false,
    };
    return ins.target === undefined ? out : { ...out, target: ins.target };
  });
}

const literalRow = ({ addr, word, line, comment }) => ({
  addr, word, text: `.word ${hex(word)}`, line, label: '', comment, stmt: false, data: true,
});

function concrete(row, labels) {
  if (row.op === 'LIT') return { op: 'LDR', rd: row.rd, rn: PC, off: { imm: row.literalAt - row.addr - 8 }, target: row.literalAt };
  if (row.to) return { ...row, target: labels.get(row.to) };
  return row;
}
