import assert from 'node:assert/strict';
import test from 'node:test';
import { inMain, machineFor, run } from './support/helpers.js';

const STRUCT = 'struct N { int v; struct N *next; };\n';
/** [name, source, kind, line] */
const CASES = [
  ['null read', inMain('int *p = NULL;\nreturn *p;'), 'null-pointer', 3],
  ['null member', `${STRUCT}int main(void) {\nstruct N *p = NULL;\np->next = p;\n}`, 'null-pointer', 4],
  ['wild pointer', inMain('int *p = (int *)0x12345678;\n*p = 1;'), 'out-of-segment', 3],
  ['string literal write', inMain('char *s = "abc";\ns[0] = 1;'), 'read-only', 3],
  ['code write', inMain('int *p = (int *)0x8000;\n*p = 1;'), 'read-only', 3],
  ['unaligned stack', inMain('int a[2];\nint *p = (int *)((char *)a + 1);\n*p = 1;'), 'unaligned', 4],
  ['unaligned heap', inMain('int *p = (int *)((char *)malloc(16) + 2);\n*p = 1;'), 'unaligned', 3],
  ['runaway recursion', 'int f(int n) {\nreturn f(n + 1) + 1;\n}\nint main(void) { return f(0); }', 'stack-overflow', null],
  ['divide by zero', inMain('int z = 0;\nreturn 5 / z;'), 'divide-by-zero', 3],
  ['remainder by zero', inMain('unsigned z = 0;\nreturn 5 % z;'), 'divide-by-zero', 3],
  ['use after free', inMain('int *p = malloc(4);\nfree(p);\nreturn *p;'), 'use-after-free', 4],
  ['heap past the end', inMain('int *p = malloc(8);\np[2] = 1;'), 'heap-out-of-bounds', 3],
  ['heap one byte past', inMain('char *p = malloc(5);\np[5] = 1;'), 'heap-out-of-bounds', 3],
  ['heap word across the end', inMain('int *p = malloc(6);\np[1] = 1;'), 'heap-out-of-bounds', 3],
  ['heap before the start', inMain('int *p = malloc(8);\np[-1] = 1;'), 'heap-out-of-bounds', 3],
  ['double free', inMain('int *p = malloc(8);\nfree(p);\nfree(p);'), 'double-free', 4],
  ['free of a local', inMain('int x;\nfree(&x);'), 'bad-free', 3],
  ['free of the middle', inMain('int *p = malloc(8);\nfree(p + 1);'), 'bad-free', 3],
  ['printf %s of NULL', inMain('char *s = NULL;\nprintf("%s", s);'), 'null-pointer', 3],
  ['endless output', inMain('while (1)\nputs("0123456789012345678901234567890123456789012345678901234567890123456789");'), 'output-limit', 3],
  ['smashed return address', 'void f(void) {\nint a[1];\nfor (int i = 0; i < 8; i++) a[i] = 0;\n}\nint main(void) { int pad[20]; pad[0] = 1; f(); return pad[0]; }', 'bad-jump', 4],
];

for (const [name, source, kind, line] of CASES) {
  test(`trap: ${name}`, () => {
    for (const opt of [0, 1]) {
      const m = run(source, opt);
      assert.equal(m.trap?.kind, kind, `O${opt}: ${m.trap?.message}`);
      if (line) assert.equal(m.trap.line, line, `O${opt}`);
      assert.ok(m.trap.message.length > 20);
      assert.equal(m.done, true);
      assert.equal(m.exitCode, null);
      assert.ok(m.frames().length > 0 || kind === 'bad-jump');
    }
  });
}

test('an endless loop pauses at the step limit and can go on', () => {
  const m = machineFor(inMain('int i = 0; while (1) i++;'));
  const first = m.runToEnd({ maxSteps: 1000 });
  assert.deepEqual([first.index, first.done, first.trap.kind], [1000, false, 'step-limit']);
  assert.equal(m.step(), true);
  assert.equal(m.trap, null);
  assert.equal(m.runToEnd({ maxSteps: 1000 }).index, 2001);
});

test('malloc returns NULL when the heap is full', () => {
  assert.equal(run(inMain('return malloc(2000000) == NULL;')).exitCode, 1);
  assert.equal(run('int main(void) { int n = 0; while (malloc(1000)) n++; return n > 1000 && n < 1048; }').exitCode, 1);
});
