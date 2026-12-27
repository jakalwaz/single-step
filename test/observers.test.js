import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, createMachine, examples } from '../engine/index.js';
import { decode } from '../engine/decode.js';
import { build, machineFor } from './support/helpers.js';
import { randomProgram } from './support/random-c.js';

const programs = [...examples.filter((e) => e.id !== 'matrix-cache').map((e) => e.source), randomProgram(3), randomProgram(4)];
const LIMIT = 3000;

/** The executed instructions, with whether each one redirected the fetch. */
function trace(program, limit) {
  const m = createMachine(program, { cache: false, pipeline: false });
  const list = [];
  while (m.index < limit && !m.done) {
    const { pc } = m;
    const d = decode(m.readWord(pc));
    if (!m.step()) break;
    list.push({ d, taken: !m.done && m.pc !== pc + 4 });
  }
  return list;
}

/** Cycle-by-cycle simulation of the documented rules, written independently of engine/pipeline.js. */
function simulate(list, forwarding) {
  const entered = list.map(() => ({ IF: 0, ID: 0, EX: 0, MEM: 0, WB: 0 }));
  const writer = {};
  const sources = list.map(({ d }, i) => {
    const needs = [];
    for (let r = 0; r < 15; r++) if (d.reads >> r & 1 && writer[r]) needs.push(writer[r]);
    for (let r = 0; r < 15; r++) {
      if (d.writes >> r & 1) writer[r] = { by: i, load: false };
      if (d.loads >> r & 1) writer[r] = { by: i, load: true };
    }
    return needs;
  });
  const holds = { IF: null, ID: null, EX: null, MEM: null };
  let next = 0;
  let cycle = 0;
  const canExecute = (i) => sources[i].every(({ by, load }) => {
    const p = entered[by];
    if (!forwarding) return p.WB !== 0 && p.WB < cycle;
    return load ? p.WB !== 0 && p.WB <= cycle : p.EX < cycle;
  });
  const canFetch = (i) => {
    if (i === 0 || !list[i - 1].taken) return true;
    const p = entered[i - 1];
    return list[i - 1].d.loads >> 15 & 1 ? p.WB !== 0 && p.WB <= cycle : p.EX !== 0 && p.EX < cycle;
  };
  const move = (from, to) => {
    entered[holds[from]][to] = cycle;
    if (to !== 'WB') holds[to] = holds[from];
    holds[from] = null;
  };
  while (entered.at(-1).WB === 0) {
    cycle++;
    if (holds.MEM !== null && cycle - entered[holds.MEM].MEM >= Math.max(1, list[holds.MEM].d.words)) move('MEM', 'WB');
    if (holds.EX !== null && holds.MEM === null) move('EX', 'MEM');
    if (holds.ID !== null && holds.EX === null && canExecute(holds.ID)) move('ID', 'EX');
    if (holds.IF !== null && holds.ID === null) move('IF', 'ID');
    if (holds.IF === null && next < list.length && canFetch(next)) {
      holds.IF = next++;
      entered[holds.IF].IF = cycle;
    }
  }
  return entered;
}

for (const forwarding of [true, false]) {
  test(`pipeline timing equals a cycle-by-cycle simulation, forwarding ${forwarding ? 'on' : 'off'}`, () => {
    for (const source of programs) {
      for (const opt of [0, 1]) {
        const { program } = build(source, opt);
        const list = trace(program, LIMIT);
        const stages = simulate(list, forwarding);
        const m = createMachine(program, { cache: false, pipeline: { forwarding } });
        m.seek(list.length);
        const t = m.pipelineTotals();
        assert.equal(t.cycles, stages.at(-1).WB);
        assert.equal(t.cycles, t.instructions + 4 + t.stalls.data + t.stalls.flush + t.stalls.memory);
        assert.equal(t.instructions, list.length);
        for (const at of [3, list.length >> 1, list.length - 5]) {
          m.seek(at);
          for (const row of m.pipelineWindow(24).rows) if (row.stages && row.index < list.length) assert.deepEqual(row.stages, stages[row.index]);
        }
      }
    }
  });
}

test('a load followed by its use costs one cycle with forwarding and two without', () => {
  const source = 'int g = 5; int main(void) { int *p = &g; int x = *p + 1; return x; }';
  const stalls = (forwarding) => {
    const m = machineFor(source, 0, { pipeline: { forwarding } });
    m.runToEnd();
    return m.pipelineTotals().stalls.data;
  };
  assert.ok(stalls(true) > 0 && stalls(false) > stalls(true));
});

/** Least-recently-used cache as plain lists, most recent last. */
function naiveCache({ size, line, ways }) {
  const sets = Array.from({ length: size / line / ways }, () => []);
  const totals = { hits: 0, misses: 0, writebacks: 0 };
  return {
    totals,
    access(addr, write) {
      const number = Math.floor(addr / line);
      const set = sets[number % sets.length];
      const at = set.findIndex((l) => l.number === number);
      const entry = at < 0 ? { number, dirty: false } : set.splice(at, 1)[0];
      if (at < 0 && set.length === ways && set.shift().dirty) totals.writebacks++;
      entry.dirty ||= write;
      set.push(entry);
      totals[at < 0 ? 'misses' : 'hits']++;
      return at >= 0;
    },
  };
}

test('cache hits, misses and write-backs equal a naive LRU model', () => {
  for (const config of [{ size: 1024, line: 16, ways: 2 }, { size: 64, line: 16, ways: 1 }, { size: 128, line: 8, ways: 16 }, { size: 256, line: 32, ways: 4 }]) {
    for (const source of programs) {
      const m = machineFor(source, 0, { cache: config, pipeline: false });
      const naive = naiveCache(config);
      while (m.index < LIMIT && m.step()) {
        for (const { addr, write, hit } of m.lastAccess) if (hit !== null) assert.equal(hit, naive.access(addr, write));
      }
      const { hits, misses, writebacks, accesses, sets } = m.cacheState();
      assert.deepEqual({ hits, misses, writebacks }, naive.totals);
      assert.equal(accesses, hits + misses);
      assert.equal(sets.length * config.ways * config.line, config.size);
    }
  }
});

test('walking a matrix by rows misses once per line, by columns every time', () => {
  const misses = (index) => {
    const m = machineFor(`int a[64][64]; int main(void) { int s = 0; for (int i = 0; i < 64; i++) for (int j = 0; j < 64; j++) s += ${index}; return s; }`);
    m.runToEnd();
    return m.cacheState().byRegion.data.misses;
  };
  assert.equal(misses('a[i][j]'), 64 * 64 / 4);
  assert.equal(misses('a[j][i]'), 64 * 64);
});

test('observers never change the result', () => {
  for (const source of programs) {
    const { program } = compile(source);
    const results = [{ cache: false, pipeline: false }, { cache: { size: 64, line: 16, ways: 1 }, pipeline: { forwarding: false } }, {}].map((options) => {
      const m = createMachine(program, options);
      m.runToEnd();
      return [m.index, m.output, m.exitCode, m.trap, [...m.regs], m.flags];
    });
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(results[2], results[0]);
  }
});

test('bad cache settings are refused', () => {
  const { program } = build('int main(void) { return 0; }');
  for (const cache of [{ size: 1000 }, { line: 2 }, { ways: 3 }, { size: 32, line: 32, ways: 2 }]) assert.throws(() => createMachine(program, { cache }), RangeError);
});
