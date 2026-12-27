// Timing model of a classic 5-stage in-order pipeline (IF ID EX MEM WB). It never affects results.
//
// Rules: one instruction per stage; branches resolve at the end of EX (2 lost cycles when taken, predict
// not taken); a return that pops pc resolves after MEM; PUSH/POP hold MEM for one cycle per word.
// With forwarding, ALU results are usable the next cycle and loads one cycle later. Without it, a value
// can be read in ID in the same cycle its producer writes back. Flags are always forwarded.
const PC_BIT = 1 << 15;

// Slots of the state vector: when the previous instruction entered each stage, then totals, then ready times.
const ID = 0, EX = 1, MEM = 2, WB = 3, REDIRECT = 4, COUNT = 5, DATA_STALLS = 6, FLUSHES = 7, OTHER = 8, READY = 9;

export class Pipeline {
  constructor({ forwarding = true } = {}) {
    this.forwarding = forwarding;
    this.t = new Float64Array(READY + 16);
    this.t[ID] = 1;
    this.capture = null;
    this.lost = null;
  }

  retire(d, taken) {
    const { t } = this;
    const fetch = Math.max(t[ID], t[REDIRECT]);
    const id = Math.max(fetch + 1, t[EX]);
    const earliest = Math.max(id + 1, t[MEM]);
    let ex = earliest;
    let blocker = -1;
    for (let reads = d.reads & ~PC_BIT, r = 0; reads !== 0; reads >>>= 1, r++) {
      if (reads & 1 && t[READY + r] > ex) {
        ex = t[READY + r];
        blocker = r;
      }
    }
    const mem = Math.max(ex + 1, t[WB]);
    const wb = mem + (d.words > 1 ? d.words : 1);
    const previous = t[COUNT] === 0 ? 4 : t[WB];
    this.account(wb - previous - 1, ex - earliest, Math.max(0, t[REDIRECT] - t[ID]));
    if (this.capture !== null) this.capture.push({ fetch, id, ex, mem, wb, blocker, ...this.lost });
    this.finish(d, taken, id, ex, mem, wb);
  }

  /** Splits the cycles this instruction added beyond one, so that cycles = instructions + 4 + all stalls. */
  account(lost, waited, redirected) {
    const data = Math.min(lost, waited);
    const flush = Math.min(lost - data, redirected);
    const memory = lost - data - flush;
    this.t[DATA_STALLS] += data;
    this.t[FLUSHES] += flush;
    this.t[OTHER] += memory;
    if (this.capture !== null) this.lost = { data, flush, memory };
  }

  finish(d, taken, id, ex, mem, wb) {
    const { t } = this;
    this.markReady(d.writes, this.forwarding ? ex + 1 : wb + 1);
    this.markReady(d.loads, this.forwarding ? wb : wb + 1);
    t[REDIRECT] = taken ? (d.loads & PC_BIT ? wb : ex + 1) : 0;
    t[ID] = id;
    t[EX] = ex;
    t[MEM] = mem;
    t[WB] = wb;
    t[COUNT]++;
  }

  markReady(mask, when) {
    for (let bits = mask, r = 0; bits !== 0; bits >>>= 1, r++) if (bits & 1) this.t[READY + r] = when;
  }

  save() { return this.t.slice(); }

  load(saved) { this.t.set(saved); }

  totals() {
    const { t } = this;
    const instructions = t[COUNT];
    const cycles = instructions ? t[WB] : 0;
    return {
      forwarding: this.forwarding, instructions, cycles, cpi: instructions ? cycles / instructions : 0, stalls: { data: t[DATA_STALLS], flush: t[FLUSHES], memory: t[OTHER] },
    };
  }
}
