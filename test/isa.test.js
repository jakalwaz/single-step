// Fixtures: encodings.json was confirmed by capstone (word to text) and keystone (text to word);
// cpu-steps.json holds single instructions whose results matched unicorn's Cortex-A15.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Cpu } from '../engine/cpu.js';
import { decode } from '../engine/decode.js';
import { disassemble } from '../engine/disasm.js';
import { jsonFixture } from './support/helpers.js';

const CODE = 0x8000;

test('2500 instruction words disassemble to the text capstone and keystone agree on', () => {
  for (const [word, addr, text] of jsonFixture('encodings.json')) assert.equal(disassemble(decode(word), addr), text);
});

test('1200 single instructions give the registers, flags and memory writes unicorn gave', () => {
  const none = new Uint8Array(0);
  const cpu = new Cpu({ text: new Uint32Array(128), isCode: new Uint8Array(128).fill(1), rodata: none, data: none, entry: CODE }, null, null);
  for (const [word, regs, flags, memory, regsAfter, flagsAfter, writes] of jsonFixture('cpu-steps.json')) {
    cpu.r.set(regs);
    [cpu.n, cpu.z, cpu.c, cpu.v] = flags;
    for (const [addr, value] of memory) cpu.mem.store32(addr, value);
    cpu.code[0] = decode(word);
    cpu.mem.log = [];
    cpu.step();
    const name = disassemble(decode(word), CODE);
    assert.deepEqual(Array.from(cpu.r, (x) => x >>> 0), regsAfter, name);
    assert.deepEqual([cpu.n, cpu.z, cpu.c, cpu.v], flagsAfter, name);
    assert.deepEqual(cpu.mem.log.map((w) => [w.addr, w.size, w.after]), writes, name);
    cpu.mem.log = null;
  }
});
