import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile, createMachine, examples } from '../engine/index.js';
import { colour } from '../ui/editor.js';
import { explain } from '../ui/explain.js';
import { h } from '../ui/html.js';
import { layoutHeap, widthOf } from '../ui/layout.js';
import { pack, unpack } from '../ui/share.js';

const text = (parts) => String(h`${parts}`);
const run = (id, opt = 0) => { const c = compile(examples.find((e) => e.id === id).source, { opt }); return { asm: c.asm, m: createMachine(c.program, {}) }; };

test('code typed by the user is always escaped', () => {
  assert.equal(String(h`<b title="${'"><script>'}">${'<img>'}</b>`), '<b title="&quot;&gt;&lt;script&gt;">&lt;img&gt;</b>');
  assert.ok(!text(colour('// <img src=x onerror=alert(1)>\nchar *s = "<b>";')).includes('<img'));
});
test('colouring never changes the text', () => {
  const plain = (s) => s.replace(/<\/?i[^>]*>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  for (const { source } of [...examples, { source: '/* open\n"open' }, { source: "'" }]) assert.equal(plain(text(colour(source))), `${source}\n`);
});
test('links carry a program, and junk is refused', async () => {
  const state = { source: 'int main(void) { return 1 < 2; } // é', opt: 1, at: 7 };
  assert.deepEqual(await unpack(await pack(state)), state);
  for (const bad of ['', 'zzz', '%%%', 'a'.repeat(30000)]) assert.equal(await unpack(bad), null);
  assert.equal(await unpack(await pack({ source: 5 })), null);
});
test('every instruction in every example gets a sentence, and jump predictions come true', () => {
  for (const { id } of examples) for (const opt of [0, 1]) {
    const { asm, m } = run(id, opt);
    const rows = new Map(asm.map((r) => [r.addr, r]));
    for (let i = 0; i < 3000 && !m.done; i++) {
      const row = rows.get(m.pc);
      const said = explain(row, m.regs, m.flags);
      assert.ok(said && !/undefined|NaN|null/.test(said), `${id}: ${row.text}: ${said}`);
      if (!m.step()) break;
      if (said.includes('It will')) assert.equal(m.pc === row.target, said.endsWith('It will jump'), `${id}: ${row.text}`);
    }
  }
});
test('heap boxes never overlap, at any point of the pointer examples', () => {
  for (const id of ['linked-list', 'bst', 'hash-table', 'use-after-free']) {
    const { m } = run(id);
    while (!m.done && m.step()) {
      if (m.index % 7) continue;
      const nodes = m.graph().nodes;
      const heap = nodes.filter((n) => n.region === 'heap').sort((a, b) => a.addr - b.addr);
      const spots = layoutHeap(heap, nodes.filter((n) => n.region !== 'heap'), 360);
      assert.equal(spots.size, heap.length);
      heap.forEach((a, i) => heap.slice(i + 1).forEach((b) => {
        const [p, q] = [spots.get(a.id), spots.get(b.id)];
        assert.ok(p.y !== q.y ? Math.abs(p.y - q.y) >= 60 : p.x + widthOf(a) <= q.x || q.x + widthOf(b) <= p.x, `${id} at ${m.index}`);
      }));
    }
  }
});
