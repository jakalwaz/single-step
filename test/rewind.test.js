import assert from 'node:assert/strict';
import test from 'node:test';
import { createMachine, examples } from '../engine/index.js';
import { build, machineFor, state } from './support/helpers.js';
import { randomSource } from './support/random.js';

const source = (id) => examples.find((e) => e.id === id).source;

/** A fresh machine walked forward with step() only: no snapshot is ever restored. */
function freshRun(program, n, end) {
  const m = createMachine(program);
  while (m.index < n && m.step());
  if (n === end) m.step(); // a trap is only known once its step has been tried
  return m;
}

for (const { id } of examples) {
  test(`seek equals a fresh run to the same step: ${id}`, () => {
    const random = randomSource(id.length);
    for (const opt of [0, 1]) {
      const { program } = build(source(id), opt);
      const m = createMachine(program);
      const end = m.runToEnd().index;
      const targets = [0, 1, end, end - 1, ...Array.from({ length: 6 }, () => random.below(end))];
      for (const n of targets) {
        m.seek(random.below(end));
        m.seek(n);
        assert.deepEqual(state(m), state(freshRun(program, n, end)), `O${opt} step ${n}`);
      }
    }
  });
}

test('back() from the end visits exactly the states step() went through', () => {
  const m = machineFor(source('linked-list'));
  const seen = [state(m)];
  while (m.step()) seen.push(state(m));
  for (let i = seen.length - 1; i >= 0; i--) {
    assert.deepEqual(state(m).regs, seen[i].regs);
    assert.deepEqual(state(m), { ...seen[i], done: i === seen.length - 1, exitCode: i === seen.length - 1 ? 0 : null });
    assert.equal(m.back(), i > 0);
  }
});

const LONG = `int a[4000]; int seen;
int main(void) {
  unsigned x = 1;
  for (int i = 0; i < 150000; i++) { x = x * 1103515245 + 12345; a[(x >> 8) % 4000] += i; if (i % 5000 == 0) printf("%u\\n", x); }
  return 0;
}`;

test('rewind stays exact after snapshots have been thinned, with bounded snapshots', () => {
  const { program } = build(LONG);
  const m = createMachine(program);
  const end = m.runToEnd({ maxSteps: 1e7 }).index;
  assert.ok(end > 2_300_000, `only ${end} steps`);
  assert.ok(m.history.interval > 4096 && m.history.snapshots.length <= 512);
  const fresh = createMachine(program);
  for (const n of [4097, 1_000_000, 2_200_001]) {
    fresh.advance(n - 1);
    fresh.step();
    m.seek(end);
    m.seek(n);
    assert.deepEqual(state(m), state(fresh), `step ${n}`);
  }
});

test('looking at a machine never moves it', () => {
  const m = machineFor(source('bst'));
  m.seek(300);
  const before = state(m);
  m.pipelineWindow(40);
  m.graph();
  m.frames();
  m.cacheState();
  assert.deepEqual(state(m), before);
  assert.equal(m.length, 300);
});

test('a trap comes back when its step is reached again', () => {
  const m = machineFor(source('use-after-free'));
  m.runToEnd();
  const { trap, index } = m;
  m.back();
  assert.equal(m.trap, null);
  assert.equal(m.step(), true);
  assert.deepEqual([m.trap, m.index, m.step()], [trap, index, false]);
});

test('freed and live heap memory is still told apart after a rewind', () => {
  const m = machineFor(`int main(void) {
  char *big = malloc(20000); int *p = malloc(8); int s = 0;
  for (int i = 0; i < 3000; i++) { big[i] = i; s += big[i]; }
  free(p); free(big);
  for (int i = 0; i < 3000; i++) s += i;
  return *p + s;
}`);
  const { index, trap } = m.runToEnd();
  assert.equal(trap.kind, 'use-after-free');
  for (const n of [5000, index - 10, 9000, 100]) {
    m.seek(n);
    assert.deepEqual(m.runToEnd(), { index, done: true, trap });
  }
});
