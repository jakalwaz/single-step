import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, createMachine } from '../../engine/index.js';

const FIXTURES = new URL('../fixtures/', import.meta.url);
export const fixture = (name) => readFileSync(new URL(name, FIXTURES), 'utf8').replace(/\r\n/g, '\n');
export const jsonFixture = (name) => JSON.parse(fixture(name));

/** Wraps statements in main; they start on line 2. */
export const inMain = (body) => `int main(void) {\n${body}\nreturn 0;\n}`;

export function build(source, opt = 0) {
  const result = compile(source, { opt });
  assert.deepEqual(result.errors, [], 'should compile');
  return result;
}

export const machineFor = (source, opt = 0, options = {}) => createMachine(build(source, opt).program, options);

export function run(source, opt = 0, options = { cache: false, pipeline: false }) {
  const m = machineFor(source, opt, options);
  m.runToEnd();
  return m;
}

/** Checks the same output at both optimisation levels. */
export function prints(source, expected) {
  for (const opt of [0, 1]) {
    const m = run(source, opt);
    assert.equal(m.trap, null, `O${opt} trapped: ${m.trap?.message}`);
    assert.equal(m.output, expected, `O${opt}`);
  }
}

/** Everything observable about a machine at its current step. */
export function state(m) {
  const memory = m.segments.map(({ start, end, name }) => {
    const words = [];
    const from = name === 'stack' ? Math.max(start, (m.regs[13] - 64) & ~3) : start;
    for (let a = from; a < end; a += 4) words.push(m.readWord(a));
    return [name, start, end, words];
  });
  return {
    index: m.index, regs: [...m.regs], flags: m.flags, line: m.line, depth: m.callDepth, output: m.output, trap: m.trap, done: m.done, exitCode: m.exitCode,
    memory, heap: m.heap(), frames: m.frames(), graph: m.graph(), globals: m.globals(), cache: m.cacheState(), pipeline: m.pipelineTotals(),
    writes: m.lastWrites, access: m.lastAccess,
  };
}
