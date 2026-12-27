// First-fit malloc with an address-ordered free list, stored inside the simulated heap.
//   HEAP_BASE + 0: address of the first free block   HEAP_BASE + 4: end of the used heap
//   block: [capacity | next free block, or the malloc call site while live] [payload ...]
import { HEAP_BASE, HEAP_SIZE, SHADOW, Trap } from './memory.js';
import { hex } from './disasm.js';

const HEADER = 8;
const FIRST = HEAP_BASE + 8;
const LIMIT = HEAP_BASE + HEAP_SIZE;

const freeHead = (mem) => mem.heapWord(HEAP_BASE);
export const heapEnd = (mem) => mem.heapWord(HEAP_BASE + 4) || FIRST;

const capacityOf = (mem, block) => mem.heapWord(block);
const nextOf = (mem, block) => mem.heapWord(block + 4);
const linkFrom = (mem, previous, block) => mem.setHeapWord(previous ? previous + 4 : HEAP_BASE, block);

export function malloc(mem, requested, site) {
  const size = requested >>> 0;
  if (size > HEAP_SIZE) return 0;
  const capacity = Math.max(8, (size + 7) & ~7);
  let previous = 0;
  let block = freeHead(mem);
  while (block && capacityOf(mem, block) < capacity) [previous, block] = [block, nextOf(mem, block)];
  if (block) split(mem, previous, block, capacity);
  else {
    block = heapEnd(mem);
    if (block + HEADER + capacity > LIMIT) return 0;
    mem.setHeapWord(block, capacity);
    mem.setShadow(block, HEADER, SHADOW.HEADER);
    mem.setHeapWord(HEAP_BASE + 4, block + HEADER + capacity);
  }
  mem.setHeapWord(block + 4, site);
  mem.setShadow(block + HEADER, capacityOf(mem, block), SHADOW.UNUSED);
  mem.setShadow(block + HEADER, size, SHADOW.LIVE);
  return block + HEADER;
}

function split(mem, previous, block, capacity) {
  const spare = capacityOf(mem, block) - capacity;
  const next = nextOf(mem, block);
  if (spare < HEADER + 8) return linkFrom(mem, previous, next);
  const rest = block + HEADER + capacity;
  mem.setHeapWord(block, capacity);
  mem.setHeapWord(rest, spare - HEADER);
  mem.setHeapWord(rest + 4, next);
  mem.setShadow(rest, HEADER, SHADOW.HEADER);
  return linkFrom(mem, previous, rest);
}

export function free(mem, signedPayload) {
  const payload = signedPayload >>> 0;
  if (payload === 0) return;
  const block = checkedBlock(mem, payload);
  const capacity = capacityOf(mem, block);
  mem.setShadow(payload, capacity, SHADOW.FREED);
  let previous = 0;
  let next = freeHead(mem);
  while (next && next < block) [previous, next] = [next, nextOf(mem, next)];
  mem.setHeapWord(block + 4, next);
  linkFrom(mem, previous, block);
  merge(mem, block, next);
  if (previous) merge(mem, previous, block);
}

function merge(mem, block, next) {
  const capacity = capacityOf(mem, block);
  if (!next || block + HEADER + capacity !== next) return;
  mem.setHeapWord(block, capacity + HEADER + capacityOf(mem, next));
  mem.setHeapWord(block + 4, nextOf(mem, next));
  mem.setShadow(next, HEADER, SHADOW.FREED);
}

function checkedBlock(mem, payload) {
  const fail = (kind, why) => new Trap(kind, `free(${hex(payload)}): ${why}`, payload);
  if (payload < FIRST + HEADER || payload >= heapEnd(mem) || payload & 7) {
    throw fail('bad-free', 'this address did not come from malloc.');
  }
  if (mem.shadowOf(payload) === SHADOW.FREED) throw fail('double-free', 'this block has already been freed.');
  if (mem.shadowOf(payload - 1) !== SHADOW.HEADER) throw fail('bad-free', 'free needs the exact address malloc returned, not one inside a block.');
  return payload - HEADER;
}

/** All blocks in address order: {addr, size, capacity, free, site}. addr is the payload address. */
export function blocks(mem) {
  const out = [];
  const end = heapEnd(mem);
  let nextFree = freeHead(mem);
  for (let block = FIRST; block < end; block += HEADER + capacityOf(mem, block)) {
    const capacity = capacityOf(mem, block);
    const free = block === nextFree;
    if (free) nextFree = nextOf(mem, block);
    const size = free ? capacity : liveBytes(mem, block + HEADER, capacity);
    out.push({ addr: block + HEADER, size, capacity, free, site: free ? 0 : nextOf(mem, block) });
  }
  return out;
}

function liveBytes(mem, payload, capacity) {
  let n = capacity;
  while (n > 0 && mem.shadowOf(payload + n - 1) !== SHADOW.LIVE) n--;
  return n;
}
