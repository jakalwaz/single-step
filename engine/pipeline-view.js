// Turns captured pipeline timings into the occupancy table (rows = instructions, columns = cycles).
import { REG_NAMES } from './isa.js';

const STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'];

/** captured: [{index, addr, text, line, timing, following}] in execution order; following = next 3 words in memory. */
export function occupancy(captured, currentIndex) {
  if (!captured.length) return { firstCycle: 0, lastCycle: 0, rows: [] };
  const firstCycle = captured[0].timing.fetch;
  const lastCycle = Math.max(...captured.map((c) => c.timing.wb));
  const width = lastCycle - firstCycle + 1;
  const rows = [];
  captured.forEach((c, i) => {
    rows.push(instructionRow(c, firstCycle, width, currentIndex));
    const next = captured[i + 1];
    if (next && next.timing.fetch > c.timing.id) rows.push(...flushedRows(c, next.timing.fetch, firstCycle, width));
  });
  return { firstCycle, lastCycle, rows };
}

const startsOf = ({ fetch, id, ex, mem, wb }) => [fetch, id, ex, mem, wb, wb + 1];

function cellsFor(starts, firstCycle, width) {
  const cells = new Array(width).fill('');
  for (let s = 0; s + 1 < starts.length; s++) {
    for (let cycle = starts[s]; cycle < starts[s + 1]; cycle++) cells[cycle - firstCycle] = STAGES[s];
  }
  return cells;
}

function instructionRow(c, firstCycle, width, currentIndex) {
  const { timing } = c;
  const [IF, ID, EX, MEM, WB] = startsOf(timing);
  return {
    index: c.index,
    addr: c.addr,
    text: c.text,
    line: c.line,
    current: c.index === currentIndex,
    flushed: false,
    stages: { IF, ID, EX, MEM, WB },
    cells: cellsFor(startsOf(timing), firstCycle, width),
    stalls: { data: timing.data, flush: timing.flush, memory: timing.memory },
    waitingFor: timing.data > 0 ? REG_NAMES[timing.blocker] : null,
  };
}

/** Instructions fetched behind a taken branch are thrown away once it resolves; they trail it stage by stage. */
function flushedRows(branch, refetch, firstCycle, width) {
  const rows = [];
  for (let n = 1; n <= branch.following.length; n++) {
    const starts = startsOf(branch.timing).slice(n).filter((cycle) => cycle < refetch);
    if (!starts.length) break;
    rows.push({
      ...branch.following[n - 1],
      index: null,
      current: false,
      flushed: true,
      stages: null,
      cells: cellsFor([...starts, refetch], firstCycle, width),
      stalls: null,
      waitingFor: null,
    });
  }
  return rows;
}
