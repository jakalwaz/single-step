// Collects compile errors and warnings. Positions are 1-based.
const MAX_ERRORS = 20;

/** Thrown to abandon the current declaration or statement after its error was reported. */
export class Bail extends Error {}

export class Diagnostics {
  constructor() {
    this.errors = [];
    this.warnings = [];
  }

  error(at, message) {
    const entry = { line: at.line, col: at.col, length: Math.max(1, at.length), message };
    const duplicate = this.errors.some((e) => e.line === entry.line && e.col === entry.col);
    if (!duplicate && this.errors.length < MAX_ERRORS) this.errors.push(entry);
  }

  warn(at, message) {
    this.warnings.push({ line: at.line, col: at.col, length: Math.max(1, at.length), message });
  }

  fatal(at, message) {
    this.error(at, message);
    throw new Bail(message);
  }
}

/** Closest known name within two edits, for "did you mean" hints. */
export function closestName(name, candidates) {
  let best = null;
  let bestDistance = name.length <= 3 ? 2 : 3;
  for (const candidate of candidates) {
    const d = editDistance(name, candidate);
    if (d > 0 && d < bestDistance) [best, bestDistance] = [candidate, d];
  }
  return best;
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(swap, row[j] + 1, next[j - 1] + 1));
    }
    row = next;
  }
  return row[b.length];
}
