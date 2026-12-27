// L1 data cache model: set-associative, LRU, write-back, write-allocate. It only watches addresses.
import { regionOf } from './memory.js';

export const DEFAULT_CACHE = { size: 1024, line: 16, ways: 2 };
const REGIONS = ['stack', 'heap', 'data', 'rodata', 'text'];
const isPowerOfTwo = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

export class Cache {
  constructor(config) {
    const { size, line, ways } = { ...DEFAULT_CACHE, ...config };
    if (![size, line, ways].every(isPowerOfTwo) || line < 4 || line * ways > size || size > 1 << 20) {
      throw new RangeError('cache size, line and ways must be powers of two with line >= 4 and line * ways <= size <= 1 MB');
    }
    this.config = { size, line, ways, sets: size / (line * ways) };
    this.lineShift = Math.log2(line);
    this.lines = new Int32Array(size / line).fill(-1);
    this.dirty = new Uint8Array(size / line);
    this.used = new Float64Array(size / line);
    this.clock = 0;
    this.writebacks = 0;
    this.counts = new Float64Array(REGIONS.length * 2);
    this.region = 0;
    this.last = null;
  }

  /** Returns true on a hit. */
  access(addr, write) {
    const { ways, sets } = this.config;
    const lineNumber = addr >>> this.lineShift;
    const first = (lineNumber & (sets - 1)) * ways;
    let slot = first;
    let hit = false;
    for (let i = first; i < first + ways; i++) {
      if (this.lines[i] === lineNumber) {
        slot = i;
        hit = true;
        break;
      }
      if (this.used[i] < this.used[slot]) slot = i;
    }
    const evicted = hit ? -1 : this.lines[slot];
    if (!hit) this.fill(slot, lineNumber);
    this.used[slot] = ++this.clock;
    if (write) this.dirty[slot] = 1;
    this.counts[regionIndex(addr) * 2 + (hit ? 0 : 1)]++;
    if (this.last !== null) this.last.push({ addr: addr >>> 0, write, hit, set: first / ways, way: slot - first, evicted: evicted < 0 ? null : evicted * this.config.line });
    return hit;
  }

  fill(slot, lineNumber) {
    if (this.dirty[slot]) this.writebacks++;
    this.lines[slot] = lineNumber;
    this.dirty[slot] = 0;
  }

  save() {
    return {
      lines: this.lines.slice(), dirty: this.dirty.slice(), used: this.used.slice(), counts: this.counts.slice(), clock: this.clock, writebacks: this.writebacks,
    };
  }

  load(s) {
    this.lines.set(s.lines);
    this.dirty.set(s.dirty);
    this.used.set(s.used);
    this.counts.set(s.counts);
    this.clock = s.clock;
    this.writebacks = s.writebacks;
  }

  /** Plain-data view: totals, per-region counts and every set with its lines (age 0 = most recent). */
  state(last) {
    const byRegion = Object.fromEntries(REGIONS.map((name, i) => [name, { hits: this.counts[i * 2], misses: this.counts[i * 2 + 1] }]));
    const hits = REGIONS.reduce((n, name) => n + byRegion[name].hits, 0);
    const misses = REGIONS.reduce((n, name) => n + byRegion[name].misses, 0);
    const accesses = hits + misses;
    return {
      config: { ...this.config }, hits, misses, accesses, hitRate: accesses ? hits / accesses : 0, writebacks: this.writebacks, byRegion, sets: this.describeSets(), last,
    };
  }

  describeSets() {
    const { ways, sets, line } = this.config;
    return Array.from({ length: sets }, (_, set) => {
      const slots = Array.from({ length: ways }, (__, way) => set * ways + way);
      return slots.map((slot, way) => {
        const valid = this.lines[slot] >= 0;
        return {
          way,
          valid,
          dirty: this.dirty[slot] === 1,
          tag: valid ? Math.floor(this.lines[slot] / sets) : null,
          addr: valid ? this.lines[slot] * line : null,
          age: valid ? slots.filter((s) => this.used[s] > this.used[slot]).length : null,
        };
      });
    });
  }
}

const LOOKUP = { stack: 0, heap: 1, data: 2, rodata: 3, text: 4 };
const regionIndex = (addr) => LOOKUP[regionOf(addr >>> 0)];
