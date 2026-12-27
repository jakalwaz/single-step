// The time-travelling machine: runs forward, and moves to any earlier step by restoring the nearest
// snapshot and replaying. Execution is deterministic, so a replay is exact, observers included.
import { Cache } from './cache.js';
import { Cpu } from './cpu.js';
import { heapEnd } from './allocator.js';
import { History } from './history.js';
import { frameList, globalValues } from './inspect-frames.js';
import { memoryGraph } from './inspect-graph.js';
import { heapBlocks } from './inspect-heap.js';
import { PC, REG_NAMES } from './isa.js';
import { TEXT_BASE, Trap } from './memory.js';
import { Pipeline } from './pipeline.js';
import { occupancy } from './pipeline-view.js';

const DEFAULT_MAX_STEPS = 5_000_000;
const NOTHING = { registers: [], memory: [], flags: null, accesses: [], cache: [] };
const decoder = new TextDecoder();

/** cache: {size, line, ways} or false; pipeline: {forwarding} or false. */
export function createMachine(program, { cache = {}, pipeline = {} } = {}) {
  return new Machine(program, cache ? new Cache(cache) : null, pipeline ? new Pipeline(pipeline) : null);
}

class Machine {
  constructor(program, cache, pipeline) {
    this.program = program;
    this.cpu = new Cpu(program, cache, pipeline);
    this.position = 0;
    this.furthest = 0;
    this.end = null;
    this.paused = null;
    this.recorded = null;
    this.history = new History(this.cpu);
  }

  // ---- position ----

  /** Number of instructions executed so far. */
  get index() { return this.position; }

  /** Highest step index reached so far; grows until the program ends. */
  get length() { return this.furthest; }

  /** True at the final state: the program exited or trapped. */
  get done() { return this.end !== null && this.position === this.end.index; }

  get trap() { return this.done ? this.end.trap : this.paused; }

  get exitCode() { return this.done ? this.end.exitCode : null; }

  // ---- moving ----

  /** Runs one instruction. Returns false if the program has ended, or traps instead. */
  step() {
    this.paused = null;
    return this.recordStep();
  }

  /** Undoes one instruction. Returns false at the start. */
  back() {
    if (this.position === 0) return false;
    this.seek(this.position - 1);
    return true;
  }

  /** Moves to the state after n instructions (or the end, if earlier). Returns the index reached. */
  seek(n) {
    this.paused = null;
    const target = Math.max(0, Math.floor(Number(n) || 0));
    const goal = this.end ? Math.min(target, this.end.index) : target;
    if (goal === 0) this.rewindTo(0);
    else {
      this.approach(goal - 1);
      if (this.position === goal - 1) this.recordStep();
    }
    return this.position;
  }

  /** Runs until the program ends or maxSteps more instructions have run. */
  runToEnd({ maxSteps = DEFAULT_MAX_STEPS } = {}) {
    this.paused = null;
    this.advance(this.position + maxSteps);
    if (!this.done) this.pauseAtLimit(maxSteps);
    return { index: this.position, done: this.done, trap: this.trap };
  }

  /** Moves to n without recording, from the best snapshot unless continuing from here is as good. */
  approach(n) {
    const snapshot = this.history.nearest(n);
    if (this.position > n || snapshot.index > this.position) this.rewindTo(snapshot.index);
    this.advance(n);
  }

  /** index must be 0 or a snapshot index. */
  rewindTo(index) {
    this.history.restore(index);
    this.position = index;
    this.recorded = null;
  }

  /** The bulk loop: runs to target or the end of the program. */
  advance(target) {
    const { cpu, history } = this;
    const last = this.end ? Math.min(target, this.end.index) : target;
    let i = this.position;
    if (i < last) this.recorded = null;
    try {
      while (i < last && !cpu.halted) {
        const stop = Math.min(last, history.boundaryAfter(i));
        while (i < stop && !cpu.halted) {
          cpu.step();
          i++;
        }
        if (!cpu.halted) history.visit(i);
      }
    } catch (error) {
      this.fail(error, i);
    }
    this.arrive(i);
  }

  arrive(index) {
    this.position = index;
    this.furthest = Math.max(this.furthest, index);
    if (this.cpu.halted) this.end = { index, trap: null, exitCode: this.cpu.exitCode };
  }

  fail(error, index) {
    if (!(error instanceof Trap)) throw error;
    const { kind, message, addr } = error;
    this.end = { index, exitCode: null, trap: { kind, message, addr, line: this.line, pc: this.pc } };
  }

  pauseAtLimit(maxSteps) {
    const message = `Paused after ${maxSteps.toLocaleString('en-US')} steps. The program may be in an infinite loop; run again to continue.`;
    this.paused = { kind: 'step-limit', message, addr: null, line: this.line, pc: this.pc };
  }

  /** One instruction, remembering everything it changed. */
  recordStep() {
    if (this.done) return false;
    const { cpu, position } = this;
    const before = { r: cpu.r.slice(), flags: this.flags };
    cpu.accesses = [];
    cpu.mem.log = [];
    if (cpu.cache) cpu.cache.last = [];
    try {
      cpu.step();
      if (!cpu.halted) this.history.visit(position + 1);
      this.arrive(position + 1);
      this.recorded = this.changesSince(before);
    } catch (error) {
      this.fail(error, position);
    } finally {
      cpu.accesses = null;
      cpu.mem.log = null;
      if (cpu.cache) cpu.cache.last = null;
    }
    return this.position > position;
  }

  changesSince(before) {
    const { cpu } = this;
    const registers = [];
    for (let i = 0; i < PC; i++) {
      if (cpu.r[i] !== before.r[i]) registers.push({ reg: REG_NAMES[i], index: i, before: before.r[i] >>> 0, after: cpu.r[i] >>> 0 });
    }
    const after = this.flags;
    const changed = Object.keys(after).some((k) => after[k] !== before.flags[k]);
    return {
      registers, memory: cpu.mem.log, flags: changed ? { before: before.flags, after } : null, accesses: cpu.accesses, cache: cpu.cache?.last ?? [],
    };
  }

  /** What the last step did; after a bulk run the last step is replayed to find out. */
  get details() {
    if (this.position === 0) return NOTHING;
    if (!this.recorded) {
      const { paused } = this;
      this.seek(this.position);
      this.paused = paused;
    }
    return this.recorded;
  }

  // ---- moving by source line ----

  codeIndex() { return (this.cpu.r[PC] - TEXT_BASE) >> 2; }

  get atStatement() { return this.program.isStatement[this.codeIndex()] === 1; }

  get place() { return { line: this.line, pc: this.pc, depth: this.cpu.depth }; }

  /** To the start of the next statement on another line, entering calls. */
  nextLine(options) {
    const from = this.place;
    return this.walk(() => this.atStatement && this.movedFrom(from), options);
  }

  /** Like nextLine, but calls run to completion. */
  stepOver(options) {
    const from = this.place;
    return this.walk(() => this.cpu.depth <= from.depth && this.atStatement && this.movedFrom(from), options);
  }

  /** To just after the return to the caller (from main: to the end). */
  stepOut(options) {
    const { depth } = this.cpu;
    return this.walk(() => this.cpu.depth < depth && this.cpu.depth > 0, options);
  }

  /** Back to the start of the previous statement on another line, entering calls from their end. */
  prevLine() {
    const from = this.place;
    return this.searchBack(() => this.atStatement && this.movedFrom(from));
  }

  /** Like prevLine, but stays out of calls made by this function. */
  stepBackOver() {
    const from = this.place;
    return this.searchBack(() => this.cpu.depth <= from.depth && this.atStatement && this.movedFrom(from));
  }

  /** Forward to a statement on any of the given lines (a number or an iterable). False if never reached. */
  runToLine(lines, options) {
    const wanted = lineSet(lines);
    return this.walk(() => this.atStatement && wanted.has(this.line), options);
  }

  /** Backward to the most recent statement on any of the given lines; stops at step 0 if there is none. */
  runBackToLine(lines) {
    const wanted = lineSet(lines);
    return this.searchBack(() => this.atStatement && wanted.has(this.line));
  }

  movedFrom(from) {
    return this.line !== from.line || this.pc === from.pc || this.cpu.depth !== from.depth;
  }

  walk(arrived, { maxSteps = DEFAULT_MAX_STEPS } = {}) {
    this.paused = null;
    const limit = this.position + maxSteps;
    while (!this.done) {
      if (this.position >= limit) {
        this.pauseAtLimit(maxSteps);
        return false;
      }
      this.advance(this.position + 1);
      if (!this.done && arrived()) return true;
    }
    return false;
  }

  searchBack(matches) {
    let high = this.position;
    while (high > 0) {
      const start = this.history.nearest(high - 1).index;
      this.rewindTo(start);
      let found = -1;
      for (;;) {
        if (matches()) found = this.position;
        if (this.position >= high - 1) break;
        this.advance(this.position + 1);
      }
      if (found >= 0) {
        this.seek(found);
        return true;
      }
      high = start;
    }
    this.seek(0);
    return false;
  }

  // ---- registers, memory, output ----

  /** r0-r15 as unsigned values; r15 is the address of the next instruction. */
  get regs() { return Uint32Array.from(this.cpu.r); }

  get flags() {
    const { n, z, c, v } = this.cpu;
    return { n, z, c, v };
  }

  get pc() { return this.cpu.r[PC] >>> 0; }

  /** C line of the next instruction, or null in startup code. */
  get line() { return this.program.lineOf[this.codeIndex()] || null; }

  get callDepth() { return this.cpu.depth; }

  get output() { return decoder.decode(this.cpu.out.subarray(0, this.cpu.outLength)); }

  get lastWrites() {
    const { registers, memory, flags } = this.details;
    return { registers, memory, flags };
  }

  /** Data accesses of the last step in order: [{addr, size, write, value, hit}]. */
  get lastAccess() { return this.details.accesses; }

  /** Unmapped addresses read as null instead of trapping. */
  readByte(addr) { return this.cpu.mem.peek(addr >>> 0, 1); }

  readWord(addr) { return this.cpu.mem.peek(addr >>> 0, 4); }

  get segments() { return this.cpu.mem.segments(heapEnd(this.cpu.mem)); }

  // ---- views ----

  frames() { return frameList(this); }

  globals() { return globalValues(this); }

  heap() { return heapBlocks(this); }

  graph() { return memoryGraph(this); }

  cacheState() { return this.cpu.cache ? this.cpu.cache.state(this.details.cache) : null; }

  pipelineTotals() { return this.cpu.pipeline ? this.cpu.pipeline.totals() : null; }

  /** Occupancy table for about n instructions around the next one to run, plus running totals. */
  pipelineWindow(n = 16) {
    const { pipeline } = this.cpu;
    if (!pipeline) return null;
    const totals = pipeline.totals();
    const { position, furthest, end, paused, recorded } = this;
    const from = Math.max(0, position - Math.floor(n / 2));
    const captured = this.captureTimings(from, from + n);
    Object.assign(this, { furthest, end });
    this.approach(position);
    Object.assign(this, { paused, recorded });
    return { ...totals, ...occupancy(captured, position) };
  }

  captureTimings(from, to) {
    const { pipeline } = this.cpu;
    const { asm } = this.program;
    this.approach(from);
    pipeline.capture = [];
    const visited = [];
    while (this.position < to && !this.done) {
      visited.push({ index: this.position, at: this.codeIndex() });
      this.advance(this.position + 1);
    }
    const timings = pipeline.capture;
    pipeline.capture = null;
    const describe = ({ addr, text, line }) => ({ addr, text, line });
    return timings.map((timing, i) => {
      const { index, at } = visited[i];
      return { index, ...describe(asm[at]), timing, following: asm.slice(at + 1, at + 4).map(describe) };
    });
  }
}

const lineSet = (lines) => new Set(typeof lines === 'number' ? [lines] : lines);
