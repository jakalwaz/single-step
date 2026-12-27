// Expected output here came from the same programs built by clang
// (-O0 -fwrapv -funsigned-char, 32-bit target), not from this engine.
import assert from 'node:assert/strict';
import test from 'node:test';
import { examples } from '../engine/index.js';
import { fixture, jsonFixture, run } from './support/helpers.js';
import { randomProgram } from './support/random-c.js';
import { hashText } from './support/random.js';

test('300 random programs print and return what clang\'s build did, at O0 and O1', () => {
  for (const [seed, depth, exitCode, hash, length] of jsonFixture('random-programs.json')) {
    const source = randomProgram(seed, depth);
    for (const opt of [0, 1]) {
      const m = run(source, opt);
      assert.equal(m.trap, null, `seed ${seed} O${opt}: ${m.trap?.message}`);
      assert.deepEqual([m.exitCode, m.output.length, hashText(m.output)], [exitCode, length, hash], `seed ${seed} O${opt}`);
    }
  }
});

for (const name of ['frames', 'misc', 'constants']) {
  test(`${name}.c matches clang at O0 and O1`, () => {
    for (const opt of [0, 1]) {
      const m = run(fixture(`programs/${name}.c`), opt);
      assert.equal(`${m.output}exit ${m.exitCode}\n`, fixture(`programs/${name}.out`), `O${opt} ${m.trap?.message}`);
    }
  });
}

test('every example gives its expected result, the same at O0 and O1', () => {
  const expected = jsonFixture('example-output.json');
  assert.equal(examples.length, 10);
  for (const { id, source } of examples) {
    const [a, b] = [run(source, 0), run(source, 1)];
    assert.equal(a.output, b.output, id);
    assert.equal(a.trap?.kind, b.trap?.kind, id);
    assert.equal(a.trap?.kind ?? null, id === 'use-after-free' ? 'use-after-free' : null, id);
    if (expected[id] !== undefined) assert.equal(a.output, expected[id], id);
    assert.ok(a.output.length > 0, id);
  }
  assert.match(run(examples.find((e) => e.id === 'overrun').source).output, /\d/);
});
