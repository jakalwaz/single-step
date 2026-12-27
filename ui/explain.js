// Says in words what the next instruction will do, with the values it will use.
const NAMES = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'fp', 'ip', 'sp', 'lr', 'pc'];
const MATH = { ADD: '+', SUB: '−', MUL: '×', AND: '&', ORR: '|', EOR: '^', LSL: '<<', LSR: '>>', ASR: '>>', SDIV: '÷', UDIV: '÷' };
const WHEN = {
  EQ: ['they were equal', (f) => f.z], NE: ['they were not equal', (f) => !f.z],
  LT: ['it was less', (f) => f.n !== f.v], GE: ['it was greater or equal', (f) => f.n === f.v],
  GT: ['it was greater', (f) => !f.z && f.n === f.v], LE: ['it was less or equal', (f) => f.z || f.n !== f.v],
  LO: ['it was lower', (f) => !f.c], HS: ['it was higher or equal', (f) => f.c], HI: ['it was higher', (f) => f.c && !f.z], LS: ['it was lower or equal', (f) => !f.c || f.z],
  CC: ['it was lower', (f) => !f.c], CS: ['it was higher or equal', (f) => f.c], MI: ['it was negative', (f) => f.n], PL: ['it was not negative', (f) => !f.n],
};
const SVC = { 0: 'end the program' };

const amount = (n) => (Math.abs(n | 0) < 65536 ? String(n | 0) : `0x${(n >>> 0).toString(16)}`);

export function explain(row, regs, flags) {
  if (!row) return '';
  const [op, ...rest] = row.text.split(' ');
  const args = rest.join(' ');
  const value = (name) => { const i = NAMES.indexOf(name); return i < 0 ? null : regs[i]; };
  const said = (arg) => (arg?.startsWith('#') ? arg.slice(1) : value(arg) === null ? arg : amount(value(arg)));
  const parts = args.split(/,\s*(?![^[]*\])/);

  if (op === 'PUSH') return `Save ${args.replace(/[{}]/g, '')} on the stack`;
  if (op === 'POP') return args.includes('pc') ? 'Restore the saved registers and return to the caller' : `Restore ${args.replace(/[{}]/g, '')} from the stack`;
  if (op === 'BL') return `Call ${args}`;
  if (op === 'BX') return 'Return to the caller';
  if (op === 'B') return `Jump to ${args.replace(/^\.L/, '')}`;
  if (op === 'SVC') return row.comment ? `Ask the system to ${SVC[args.slice(1)] ?? row.comment}` : 'Ask the system for something';
  if (op === 'CMP') return `Compare ${parts[0]} (${said(parts[0])}) with ${said(parts[1])}`;
  if (/^B[A-Z]{2}$/.test(op) && WHEN[op.slice(1)]) {
    const [why, test] = WHEN[op.slice(1)];
    return `Jump to ${args.replace(/^\.L/, '')} if ${why}. ${test(flags) ? 'It will jump' : 'It will carry on'}`;
  }
  if (/^(LDR|STR)(S?[BH])?$/.test(op)) {
    const size = op.endsWith('B') ? 'one byte' : null;
    const inside = /\[(\w+)(?:, (#-?\d+|\w+))?/.exec(parts[1]);
    if (inside?.[1] === 'pc') return `Load a constant into ${parts[0]}`;
    const offset = inside?.[2] ? (inside[2].startsWith('#') ? Number(inside[2].slice(1)) : value(inside[2])) : 0;
    const where = inside && !/LSL/.test(parts[1]) ? `address 0x${((value(inside[1]) + offset) >>> 0).toString(16)}` : 'memory';
    const name = row.comment.replace(/ =$/, '').trim();
    if (name && op.startsWith('LDR')) return `Load ${name} into ${parts[0]} from ${where}`;
    if (name && row.comment.endsWith('=')) return `Store ${parts[0]} (${amount(value(parts[0]) ?? 0)}) in ${name}, at ${where}`;
    return op.startsWith('LDR') ? `Load ${size ? `${size} ` : ''}into ${parts[0]} from ${where}` : `Store ${size ? `${size} of ` : ''}${parts[0]} (${amount(value(parts[0]) ?? 0)}) at ${where}`;
  }
  if (op === 'MOV' || op === 'MVN') return parts.length === 2 ? `Put ${op === 'MVN' ? 'the inverse of ' : ''}${said(parts[1])} in ${parts[0]}` : `Put ${parts[1]}, shifted, in ${parts[0]}`;
  if (op === 'RSB') return `${parts[0]} = ${said(parts[2])} − ${said(parts[1])}`;
  if (MATH[op] && parts.length === 3) return `${parts[0]} = ${said(parts[1])} ${MATH[op]} ${said(parts[2])}`;
  return row.comment || row.text;
}
