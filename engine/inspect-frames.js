// The call stack, rebuilt from fp chains and the prologue shape described in gen-function.js.
import { FP, LR, REG_NAMES, SP } from './isa.js';
import { STACK_BASE, STACK_TOP, TEXT_BASE } from './memory.js';
import { describeRegister, describeValue } from './inspect-values.js';

const MAX_FRAMES = 200;

/** Active functions, innermost first, as {f, pc, regs, fp, sp, entrySp, settled}. */
export function activeFrames(machine) {
  const { cpu, program } = machine;
  const read = (addr) => cpu.mem.peek(addr >>> 0, 4);
  const frames = [];
  let regs = Array.from(cpu.r, (v) => v >>> 0);
  let { pc } = machine;
  while (frames.length < MAX_FRAMES) {
    const at = pc;
    const f = program.functions.find((x) => at >= x.addr && at < x.end);
    if (!f) break;
    const frame = locate(f, pc, regs, frames.length === 0);
    if (frame.entrySp > STACK_TOP || frame.entrySp < STACK_BASE) break;
    frames.push({ f, pc, regs, sp: regs[SP], ...frame });
    const caller = unwind(f, frame, regs, read);
    if (!caller) break;
    pc = caller.returnTo - 4;
    regs = caller.regs;
  }
  return frames;
}

/** Finds the frame even half-way through the prologue. pushed says whether PUSH has run. */
function locate(f, pc, regs, innermost) {
  const savedBytes = 4 * (f.saved.length + 2);
  if (innermost && pc === f.addr) return { fp: regs[FP], entrySp: regs[SP], pushed: false, settled: false };
  if (innermost && pc === f.addr + 4) {
    return { fp: regs[SP] + savedBytes - 8, entrySp: regs[SP] + savedBytes, pushed: true, settled: false };
  }
  return { fp: regs[FP], entrySp: regs[FP] + 8, pushed: true, settled: !innermost || pc >= f.bodyStart };
}

function unwind(f, { fp, entrySp, pushed }, regs, read) {
  if (!pushed) return { returnTo: regs[LR], regs };
  const returnTo = read(fp + 4);
  const callerFp = read(fp);
  if (returnTo === null || callerFp === null) return null;
  const next = regs.slice();
  f.saved.forEach((r, i) => { next[r] = read(fp - 4 * (f.saved.length - i)) ?? 0; });
  next[FP] = callerFp;
  next[SP] = entrySp;
  return { returnTo, regs: next };
}

/** Variables visible in a frame: [{name, type, addr | reg}] with C type objects. */
export function frameVariables({ f, pc, fp, entrySp, settled }) {
  if (!settled) return f.params.filter((p) => p.arrival).map((p) => arriving(p, entrySp));
  const visible = f.locals.filter((v) => pc >= v.from && pc < v.to);
  return [...f.params, ...visible].map(({ name, type, reg, offset }) => (
    reg !== undefined ? { name, type, reg } : { name, type, addr: (fp + offset) >>> 0 }));
}

const arriving = ({ name, type, arrival }, entrySp) => (
  arrival.reg !== undefined ? { name, type, reg: arrival.reg } : { name, type, addr: entrySp + arrival.stack });

export function frameList(machine) {
  const read = (addr, size) => machine.cpu.mem.peek(addr >>> 0, size);
  const describe = (frame) => ({ name, type, reg, addr }) => (reg === undefined
    ? describeValue(read, name, type, addr)
    : describeRegister(read, name, type, REG_NAMES[reg], frame.regs[reg]));
  return activeFrames(machine).map((frame) => ({
    fn: frame.f.name,
    fp: frame.fp,
    sp: frame.sp,
    pc: frame.pc,
    line: machine.program.lineOf[(frame.pc - TEXT_BASE) >> 2] || null,
    settled: frame.settled,
    vars: frameVariables(frame).map(describe(frame)),
  }));
}

export function globalValues(machine) {
  const read = (addr, size) => machine.cpu.mem.peek(addr >>> 0, size);
  return machine.program.globals.map((g) => ({ ...describeValue(read, g.name, g.type, g.addr), owner: g.owner }));
}
