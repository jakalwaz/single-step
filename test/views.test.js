import assert from 'node:assert/strict';
import test from 'node:test';
import { examples } from '../engine/index.js';
import { machineFor } from './support/helpers.js';
import { randomProgram } from './support/random-c.js';

const LIST = `struct Node { int value; struct Node *next; };
struct Node *push(struct Node *head, int value) {
  struct Node *node = malloc(sizeof(struct Node));
  node->value = value;
  node->next = head;
  return node;
}
int main(void) {
  struct Node *list = NULL;
  list = push(list, 1);
  list = push(list, 2);
  struct Node *old = list->next;
  free(old);
  return 0;
}`;
const variable = (frame, name) => frame.vars.find((v) => v.name === name);

test('frames show each caller with its own variables, at O0 and O1', () => {
  for (const opt of [0, 1]) {
    const m = machineFor(LIST, opt);
    assert.equal(m.runToLine(5), true);
    assert.equal(m.runToLine(5), true);
    const [inner, outer, ...rest] = m.frames();
    assert.deepEqual([inner.fn, inner.line, inner.settled, outer.fn, outer.line, rest], ['push', 5, true, 'main', 11, []]);
    assert.equal(variable(inner, 'value').value, 2);
    assert.equal(variable(outer, 'list').value, variable(inner, 'head').value);
    assert.equal(variable(outer, 'old'), undefined);
  }
});

test('parameters are right at every step of the prologue', () => {
  const source = 'int f(int a, int b, int c, int d, int e, int g) {\nint x = a + g;\nreturn x;\n}\nint main(void) { return f(1, 2, 3, 4, 5, 6); }';
  for (const opt of [0, 1]) {
    const m = machineFor(source, opt);
    let seen = 0;
    while (m.step()) {
      const [frame] = m.frames();
      if (frame?.fn !== 'f') continue;
      seen++;
      if (m.done || m.regs[15] >= m.program.functions[0].end) break;
      for (const [i, name] of ['a', 'b', 'c', 'd', 'e', 'g'].entries()) if (variable(frame, name)) assert.equal(variable(frame, name).value, i + 1, `O${opt} ${name} at step ${m.index}`);
      if (!frame.settled) assert.equal(frame.vars.length, 6);
    }
    assert.ok(seen > 5);
  }
});

test('heap and graph follow malloc and free', () => {
  const m = machineFor(LIST);
  m.runToLine(13);
  let [a, b] = m.heap();
  assert.deepEqual([a.size, a.type, a.line, a.free, b.free], [8, 'struct Node', 3, false, false]);
  let list = m.graph().edges.filter((e) => e.field === 'next');
  assert.equal(list.length, 1);
  assert.equal(list[0].dangling, false);
  m.runToLine(14);
  [a, b] = m.heap();
  assert.deepEqual([a.free, a.type, b.free], [true, null, false]);
  const graph = m.graph();
  list = graph.edges.filter((e) => e.field === 'next');
  assert.equal(list[0].dangling, true);
  assert.ok(graph.nodes.some((n) => n.freed));
  assert.equal(graph.edges.every((e) => graph.nodes.some((n) => n.id === e.from) && graph.nodes.some((n) => n.id === e.to)), true);
});

test('heap blocks never overlap and free blocks merge', () => {
  const m = machineFor(`int main(void) { char *p[12]; for (int i = 0; i < 12; i++) p[i] = malloc(5 + i * 7);
  for (int r = 0; r < 60; r++) { int k = (r * 7) % 12; free(p[k]); p[k] = malloc((r * 37) % 90); }
  for (int i = 0; i < 12; i++) free(p[i]); return 0; }`);
  while (m.step()) {
    if (m.index % 7) continue;
    const blocks = m.heap();
    for (let i = 1; i < blocks.length; i++) assert.ok(blocks[i - 1].addr + blocks[i - 1].capacity + 8 <= blocks[i].addr);
    for (const b of blocks) assert.ok(b.size <= b.capacity && b.addr % 8 === 0);
  }
  assert.ok(m.heap().every((b) => b.free) && m.heap().length <= 1);
});

const CALLS = 'int sq(int x) {\nint y = x * x;\nreturn y;\n}\nint main(void) {\nint a = 1;\na = sq(3);\na = a + 1;\nreturn a;\n}';

test('moving by line, over calls and out of calls', () => {
  const m = machineFor(CALLS);
  const lines = [];
  while (m.nextLine()) lines.push(m.line);
  assert.deepEqual(lines, [6, 7, 2, 3, 4, 8, 9, 10]);
  const back = [];
  while (m.prevLine()) back.push(m.line);
  assert.deepEqual(back, [10, 9, 8, 4, 3, 2, 7, 6]);
  m.runToLine(7);
  assert.equal(m.stepOver(), true);
  assert.equal(m.line, 8);
  assert.equal(m.stepBackOver(), true);
  assert.equal(m.line, 7);
  m.runToLine(2);
  assert.equal(m.callDepth, 2);
  assert.equal(m.stepOut(), true);
  assert.deepEqual([m.callDepth, m.line, m.regs[0]], [1, 7, 9]);
});

test('breakpoints forwards and backwards', () => {
  const m = machineFor('int main(void) {\nint s = 0;\nfor (int i = 0; i < 5; i++)\ns += i;\nreturn s;\n}');
  let hits = 0;
  while (m.runToLine([4])) hits++;
  assert.deepEqual([hits, m.exitCode], [5, 10]);
  while (m.runBackToLine(new Set([4]))) hits--;
  assert.deepEqual([hits, m.index], [0, 0]);
});

test('lastWrites describes exactly what each step changed', () => {
  const m = machineFor(randomProgram(5));
  let before = m.regs;
  while (m.index < 3000 && m.step()) {
    const after = m.regs;
    const { registers, memory } = m.lastWrites;
    const changed = [...after.keys()].filter((i) => i < 15 && after[i] !== before[i]);
    assert.deepEqual(registers.map((r) => [r.index, r.before, r.after]), changed.map((i) => [i, before[i], after[i]]));
    for (const w of memory) if (!memory.some((x) => x !== w && x.addr === w.addr)) assert.equal(w.size === 4 ? m.readWord(w.addr) : m.readByte(w.addr), w.after);
    before = after;
  }
});

test('every view works at every step of every example', () => {
  for (const { source, id } of examples) {
    if (id === 'matrix-cache') continue;
    for (const opt of [0, 1]) {
      const m = machineFor(source, opt);
      do {
        const views = [m.frames(), m.graph(), m.heap(), m.globals(), m.segments, m.lastAccess];
        assert.ok(views.every(Boolean));
        assert.equal(m.frames().length, m.callDepth, `${id} O${opt} step ${m.index}`);
      } while (m.step());
    }
  }
});

test('unmapped memory reads as null', () => {
  const m = machineFor(CALLS);
  assert.deepEqual([m.readByte(0), m.readWord(0x12345678), m.readWord(0xfffffffe)], [null, null, null]);
  assert.equal(m.readWord(0x8000), m.program.text[0]);
});

test('optimised statements keep their breakpoint when their first instruction is dropped', () => {
  const m = machineFor('int g;\nint f(int *p) {\n*p = 5;\nreturn *p;\n}\nint main(void) {\nreturn f(&g);\n}', 1);
  assert.equal(m.runToLine(4), true);
});
