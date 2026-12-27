// Snapshots for time travel. Each holds registers, observers and a table of 4 KB pages shared between
// snapshots, so only pages written since the previous one cost memory.
//
// Bound: at most MAX_SNAPSHOTS snapshots and about MAX_PAGES distinct pages (64 MB). On reaching either,
// every second snapshot is dropped and the spacing doubles, so memory stays bounded for any run length
// and a seek replays at most one interval (4096 steps up to 2 million, then roughly length / 256).
const FIRST_INTERVAL = 4096;
const MAX_SNAPSHOTS = 512;
const MAX_PAGES = 16384;

export class History {
  constructor(cpu) {
    this.cpu = cpu;
    this.interval = FIRST_INTERVAL;
    this.snapshots = [];
    this.pages = 0;
    this.take(0);
  }

  /** The next index after i at which visit() wants to be called. */
  boundaryAfter(i) { return (Math.floor(i / this.interval) + 1) * this.interval; }

  /** Called when execution reaches index i; takes a snapshot if i is a new boundary. */
  visit(i) {
    if (i % this.interval !== 0 || i / this.interval < this.snapshots.length) return;
    this.take(i);
    if (this.snapshots.length > MAX_SNAPSHOTS || this.pages > MAX_PAGES) this.thin();
  }

  take(index) {
    const { cpu } = this;
    this.pages += cpu.mem.dirty.reduce((n, d) => n + d, 0);
    this.snapshots.push({
      index,
      r: cpu.r.slice(),
      flags: [cpu.n, cpu.z, cpu.c, cpu.v],
      depth: cpu.depth,
      outLength: cpu.outLength,
      pages: cpu.mem.snapshot(),
      cache: cpu.cache?.save(),
      pipeline: cpu.pipeline?.save(),
    });
  }

  thin() {
    while (this.snapshots.length > 1 && (this.snapshots.length > MAX_SNAPSHOTS / 2 + 1 || this.pages > MAX_PAGES / 2)) {
      this.interval *= 2;
      this.snapshots = this.snapshots.filter((s) => s.index % this.interval === 0);
      this.pages = new Set(this.snapshots.flatMap((s) => s.pages)).size;
    }
  }

  nearest(n) {
    return this.snapshots[Math.min(Math.floor(n / this.interval), this.snapshots.length - 1)];
  }

  /** index must be 0 or the index of an existing snapshot. */
  restore(index) {
    const { cpu } = this;
    const s = this.nearest(index);
    cpu.r.set(s.r);
    [cpu.n, cpu.z, cpu.c, cpu.v] = s.flags;
    cpu.depth = s.depth;
    cpu.outLength = s.outLength;
    cpu.halted = false;
    cpu.exitCode = null;
    cpu.mem.restore(s.pages);
    cpu.cache?.load(s.cache);
    cpu.pipeline?.load(s.pipeline);
  }
}
