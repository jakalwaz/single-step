// 32-bit little-endian memory: five segments, access checks, and copy-on-write page snapshots.
import { hex } from './disasm.js';

export const TEXT_BASE = 0x00008000;
export const RODATA_BASE = 0x00080000;
export const DATA_BASE = 0x00100000;
export const HEAP_BASE = 0x00400000;
export const HEAP_SIZE = 0x00100000;
export const STACK_TOP = 0x7fff0000;
export const STACK_SIZE = 0x00100000;
export const STACK_BASE = STACK_TOP - STACK_SIZE;
export const MAX_TEXT = RODATA_BASE - TEXT_BASE;
export const MAX_RODATA = DATA_BASE - RODATA_BASE;
export const MAX_DATA = 0x00200000;

const PAGE_SHIFT = 12;
const PAGE = 1 << PAGE_SHIFT;
const ZERO_PAGE = new Uint8Array(PAGE);
const NULL_ZONE = 4096;
const GUARD = 65536;

/** Heap shadow: one byte per heap byte. */
export const SHADOW = { UNUSED: 0, LIVE: 1, FREED: 2, HEADER: 3 };

export class Trap extends Error {
  constructor(kind, message, addr = null) {
    super(message);
    this.kind = kind;
    this.addr = addr;
  }
}

const roundPage = (n) => (n + PAGE - 1) & ~(PAGE - 1);

export class Memory {
  /** program: {text: Uint32Array, rodata: Uint8Array, data: Uint8Array}; regs is only read for messages. */
  constructor(program, regs) {
    this.regs = regs;
    this.textSize = program.text.length * 4;
    this.rodataSize = program.rodata.length;
    this.dataSize = program.data.length;
    this.rodataAt = roundPage(this.textSize);
    this.dataAt = this.rodataAt + roundPage(this.rodataSize);
    this.heapAt = this.dataAt + roundPage(this.dataSize);
    this.stackAt = this.heapAt + HEAP_SIZE;
    this.shadowAt = this.stackAt + STACK_SIZE;
    const total = this.shadowAt + HEAP_SIZE;
    this.u8 = new Uint8Array(total);
    this.i32 = new Int32Array(this.u8.buffer);
    this.dirty = new Uint8Array(total >> PAGE_SHIFT);
    this.base = new Array(this.dirty.length).fill(ZERO_PAGE);
    this.log = null;
    new Uint32Array(this.u8.buffer).set(program.text);
    this.u8.set(program.rodata, this.rodataAt);
    this.u8.set(program.data, this.dataAt);
    this.dirty.fill(1, 0, this.heapAt >> PAGE_SHIFT);
  }

  /** Physical index for an access, or -1 when it is not allowed. */
  locate(addr, size, write) {
    let o = addr - STACK_BASE;
    if (o >= 0 && o < STACK_SIZE) return this.stackAt + o;
    o = addr - HEAP_BASE;
    if (o >= 0 && o < HEAP_SIZE) {
      const s = this.shadowAt + o;
      return this.u8[s] === 1 && this.u8[s + size - 1] === 1 ? this.heapAt + o : -1;
    }
    o = addr - DATA_BASE;
    if (o >= 0 && o < this.dataSize) return this.dataAt + o;
    if (write) return -1;
    o = addr - RODATA_BASE;
    if (o >= 0 && o < this.rodataSize) return this.rodataAt + o;
    o = addr - TEXT_BASE;
    return o >= 0 && o < this.textSize ? o : -1;
  }

  load32(addr) {
    const p = this.locate(addr, 4, false);
    if (p < 0 || p & 3) throw accessTrap(this, addr, 4, false);
    return this.i32[p >> 2];
  }

  load8(addr) {
    const p = this.locate(addr, 1, false);
    if (p < 0) throw accessTrap(this, addr, 1, false);
    return this.u8[p];
  }

  store32(addr, value) {
    const p = this.locate(addr, 4, true);
    if (p < 0 || p & 3) throw accessTrap(this, addr, 4, true);
    if (this.log) this.log.push({ addr: addr >>> 0, size: 4, before: this.i32[p >> 2] >>> 0, after: value >>> 0 });
    this.i32[p >> 2] = value;
    this.dirty[p >> PAGE_SHIFT] = 1;
  }

  store8(addr, value) {
    const p = this.locate(addr, 1, true);
    if (p < 0) throw accessTrap(this, addr, 1, true);
    if (this.log) this.log.push({ addr: addr >>> 0, size: 1, before: this.u8[p], after: value & 255 });
    this.u8[p] = value;
    this.dirty[p >> PAGE_SHIFT] = 1;
  }

  fault(addr, size, write) {
    throw accessTrap(this, addr, size, write);
  }

  /** Allocator access to heap words; ignores the shadow because headers are never program-visible. */
  heapWord(addr) {
    return this.i32[(this.heapAt + addr - HEAP_BASE) >> 2];
  }

  setHeapWord(addr, value) {
    const p = this.heapAt + addr - HEAP_BASE;
    if (this.log) this.log.push({ addr, size: 4, before: this.i32[p >> 2] >>> 0, after: value >>> 0 });
    this.i32[p >> 2] = value;
    this.dirty[p >> PAGE_SHIFT] = 1;
  }

  shadowOf(addr) {
    return this.u8[this.shadowAt + addr - HEAP_BASE];
  }

  setShadow(addr, size, state) {
    if (size <= 0) return;
    const p = this.shadowAt + addr - HEAP_BASE;
    this.u8.fill(state, p, p + size);
    this.dirty.fill(1, p >> PAGE_SHIFT, ((p + size - 1) >> PAGE_SHIFT) + 1);
  }

  /** Reads for the inspectors: null instead of a trap, and heap checks are skipped. */
  peek(addr, size) {
    let p = this.locate(addr, size, false);
    const heap = addr - HEAP_BASE;
    if (heap >= 0 && heap <= HEAP_SIZE - size) p = this.heapAt + heap;
    if (p < 0) return null;
    if (size === 1) return this.u8[p];
    return (this.u8[p] | (this.u8[p + 1] << 8) | (this.u8[p + 2] << 16) | (this.u8[p + 3] << 24)) >>> 0;
  }

  /** Returns an immutable page table; unchanged pages are shared with the previous snapshot. */
  snapshot() {
    const pages = this.base.slice();
    for (let i = 0; i < pages.length; i++) {
      if (this.dirty[i]) pages[i] = this.u8.slice(i << PAGE_SHIFT, (i + 1) << PAGE_SHIFT);
    }
    this.base = pages;
    this.dirty.fill(0);
    return pages;
  }

  restore(pages) {
    for (let i = 0; i < pages.length; i++) {
      if (this.dirty[i] || this.base[i] !== pages[i]) this.u8.set(pages[i], i << PAGE_SHIFT);
    }
    this.base = pages;
    this.dirty.fill(0);
  }

  segments(brk) {
    const segment = (name, start, size, access) => ({ name, start, end: start + size, size, access });
    return [
      segment('text', TEXT_BASE, this.textSize, 'r-x'),
      segment('rodata', RODATA_BASE, this.rodataSize, 'r--'),
      segment('data', DATA_BASE, this.dataSize, 'rw-'),
      { ...segment('heap', HEAP_BASE, HEAP_SIZE, 'rw-'), used: brk - HEAP_BASE },
      { ...segment('stack', STACK_BASE, STACK_SIZE, 'rw-'), used: STACK_TOP - this.regs[13] },
    ];
  }
}

/** Which named region an address falls in, or null. */
export function regionOf(addr) {
  if (addr >= STACK_BASE && addr < STACK_TOP) return 'stack';
  if (addr >= HEAP_BASE && addr < HEAP_BASE + HEAP_SIZE) return 'heap';
  if (addr >= DATA_BASE && addr < DATA_BASE + MAX_DATA) return 'data';
  if (addr >= RODATA_BASE && addr < RODATA_BASE + MAX_RODATA) return 'rodata';
  return addr >= TEXT_BASE && addr < TEXT_BASE + MAX_TEXT ? 'text' : null;
}

function accessTrap(mem, signedAddr, size, write) {
  const addr = signedAddr >>> 0;
  const what = `${write ? 'write' : 'read'} ${size === 1 ? 'a byte' : '4 bytes'} at ${hex(addr)}`;
  const verb = `tried to ${what}`;
  const sp = mem.regs[13];
  if (addr < NULL_ZONE) return new Trap('null-pointer', `Null pointer dereference: ${verb}. The pointer was NULL${addr ? ` (plus an offset of ${addr})` : ''}.`, addr);
  if (sp < STACK_BASE || (addr < STACK_BASE && addr >= STACK_BASE - GUARD)) {
    return new Trap('stack-overflow', 'Stack overflow: the stack is full. Usually this is recursion that never reaches its base case, or a very large local array.', addr);
  }
  const region = regionOf(addr);
  if (region === 'heap') return heapTrap(mem, addr, size, verb);
  if (write && region === 'rodata') return new Trap('read-only', `${capital(verb)}, inside a string literal. String literals are read-only; use a char array instead.`, addr);
  if (write && region === 'text') return new Trap('read-only', `${capital(verb)}, inside the program's own code, which is read-only.`, addr);
  if (addr & (size - 1)) return new Trap('unaligned', `Unaligned access: ${verb}. An int must sit at an address divisible by 4.`, addr);
  return new Trap('out-of-segment', `Invalid memory access: ${verb}, which is not part of the program's memory. The pointer is probably uninitialised or an index is far out of range.`, addr);
}

function heapTrap(mem, addr, size, verb) {
  let bad = addr;
  while (bad < addr + size - 1 && mem.shadowOf(bad) === SHADOW.LIVE) bad++;
  if (mem.shadowOf(bad) === SHADOW.FREED) {
    return new Trap('use-after-free', `Use after free: ${verb}, but that block has already been freed.`, addr);
  }
  if (mem.shadowOf(bad) === SHADOW.LIVE) return new Trap('unaligned', `Unaligned access: ${verb}. An int must sit at an address divisible by 4.`, addr);
  return new Trap('heap-out-of-bounds', `Heap out of bounds: ${verb}, which is not inside any block returned by malloc.`, addr);
}

const capital = (s) => s[0].toUpperCase() + s.slice(1);
