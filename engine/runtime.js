// The library behind SVC: exit, putchar, puts, printf, malloc, free.
import { SVC } from './builtins.js';
import { parseFormat, renderFormat } from './printf.js';
import { free, malloc } from './allocator.js';
import { Trap } from './memory.js';

export const MAX_OUTPUT = 1 << 20;

/** Handles one SVC. r0-r3 and the stack hold the arguments; the result goes to r0. */
export function serviceCall(cpu, number, pc) {
  const { r } = cpu;
  switch (number) {
    case SVC.exit:
      cpu.halted = true;
      cpu.exitCode = r[0];
      break;
    case SVC.putchar:
      print(cpu, [r[0] & 255]);
      r[0] &= 255;
      break;
    case SVC.puts:
      print(cpu, [...cString(cpu, r[0], Infinity, 'puts'), 10]);
      r[0] = 1;
      break;
    case SVC.printf:
      r[0] = printf(cpu);
      break;
    case SVC.malloc:
      r[0] = malloc(cpu.mem, r[0], pc);
      break;
    case SVC.free:
      free(cpu.mem, r[0]);
      break;
    default:
      throw new Trap('bad-instruction', `SVC #${number} is not a known service.`);
  }
}

function printf(cpu) {
  let index = 1;
  const nextArg = () => {
    const i = index++;
    return i < 4 ? cpu.r[i] : cpu.mem.load32(cpu.r[13] + (i - 4) * 4);
  };
  const readString = (addr, limit) => cString(cpu, addr, limit, 'printf %s');
  const bytes = renderFormat(cpu.formatAt(cpu.r[0]), nextArg, readString);
  print(cpu, bytes);
  return bytes.length;
}

export const readFormat = (cpu, addr) => parseFormat(cString(cpu, addr, Infinity, 'printf'));

function cString(cpu, signedAddr, limit, who) {
  const start = signedAddr >>> 0;
  if (start === 0 && limit > 0) throw new Trap('null-pointer', `${who} was given a NULL pointer instead of a string.`, 0);
  const bytes = [];
  while (bytes.length < limit) {
    const b = cpu.mem.load8(start + bytes.length);
    if (b === 0) break;
    bytes.push(b);
  }
  return bytes;
}

function print(cpu, bytes) {
  const end = cpu.outLength + bytes.length;
  if (end > MAX_OUTPUT) throw new Trap('output-limit', 'The program printed more than 1 MB, so it was stopped.');
  if (end > cpu.out.length) {
    const bigger = new Uint8Array(Math.max(end, cpu.out.length * 2));
    bigger.set(cpu.out);
    cpu.out = bigger;
  }
  cpu.out.set(bytes, cpu.outLength);
  cpu.outLength = end;
}
