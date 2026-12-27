import { blocks } from './allocator.js';
import { TEXT_BASE } from './memory.js';
import { typeName } from './types.js';

/** Heap blocks in address order. type comes from the malloc call that made the block, when its use shows it. */
export function heapBlocks(machine) {
  return blocks(machine.cpu.mem).map(({ addr, size, capacity, free, site }) => {
    const type = blockType(machine, site, size);
    const line = site ? machine.program.lineOf[(site - TEXT_BASE) >> 2] : null;
    return { addr, size, capacity, free, type: type && typeName(type), line };
  });
}

/** The block's C type: T for one element, T[n] when it holds several. */
export function blockType(machine, site, size) {
  const element = machine.program.mallocTypes.get(site);
  return element?.size ? repeated(element, size) : null;
}

/** T, or T[n] when n > 1 of them fit in size bytes. */
export function repeated(element, size) {
  const len = Math.floor(size / element.size);
  return len > 1 ? { kind: 'array', of: element, len, size: len * element.size, align: element.align } : element;
}
