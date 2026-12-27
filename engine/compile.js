// compile(source, {opt}) -> machine code, listing, symbols and a program the machine can run.
import { TooBig, dataImage, encodeText, layoutData, layoutText } from './assemble.js';
import { SVC } from './builtins.js';
import { Diagnostics } from './diagnostics.js';
import { generateFunction } from './gen-function.js';
import { REG_NAMES } from './isa.js';
import { DATA_BASE, MAX_DATA, MAX_RODATA, RODATA_BASE, STACK_SIZE, TEXT_BASE } from './memory.js';
import { parse } from './parser.js';
import { typeName } from './types.js';

export function compile(source, { opt = 0 } = {}) {
  const diag = new Diagnostics();
  try {
    const unit = parse(String(source), diag);
    if (!diag.errors.length) {
      const program = build(unit, opt ? 1 : 0);
      return { ok: true, errors: [], warnings: diag.warnings, asm: program.asm, symbols: describeSymbols(program), program };
    }
  } catch (error) {
    diag.error({ line: 1, col: 1, length: 1 }, explainFailure(error));
  }
  const errors = [...diag.errors].sort((a, b) => a.line - b.line || a.col - b.col);
  return { ok: false, errors, warnings: diag.warnings, asm: [], symbols: { globals: [], functions: [], structs: [] }, program: null };
}

function explainFailure(error) {
  if (error instanceof TooBig) return `This program is too big: ${error.message}.`;
  if (error instanceof RangeError) return 'This program is nested too deeply to compile; split the long expression or block.';
  return `The compiler hit a problem of its own (${error.message}). Please simplify the last thing you changed.`;
}

function build(unit, opt) {
  const labels = { next: 0 };
  const generated = unit.functions.map((fn) => generateFunction(fn, labels, opt === 1));
  const rodataSize = layoutData(unit.strings, RODATA_BASE, MAX_RODATA, 'the string literals');
  const dataSize = layoutData(unit.globals, DATA_BASE, MAX_DATA, 'the global variables');
  const start = { items: startupCode() };
  const layout = layoutText([start, ...generated]);
  const asm = encodeText(layout, ['_start', ...generated.map((g) => g.fn.name)]);
  const isCode = Uint8Array.from(asm, (row) => (row.data ? 0 : 1));
  return {
    opt,
    asm,
    entry: TEXT_BASE,
    text: Uint32Array.from(asm, (row) => row.word),
    isCode,
    lineOf: Int32Array.from(asm, (row) => row.line),
    isStatement: Uint8Array.from(asm, (row) => (row.stmt && !row.data ? 1 : 0)),
    rodata: dataImage(unit.strings, RODATA_BASE, rodataSize),
    data: dataImage(unit.globals, DATA_BASE, dataSize),
    functions: generated.map(describeFunction),
    globals: unit.globals.map((sym) => ({ name: sym.name, type: sym.type, addr: sym.addr, owner: sym.owner ?? null })),
    strings: unit.strings.map((sym) => ({ addr: sym.addr, type: sym.type })),
    structs: unit.structs,
    mallocTypes: new Map(layout.rows.filter((row) => row.site && row.imm === SVC.malloc).map((row) => [row.addr, row.site.type])),
  };
}

const startupCode = () => [
  { label: '_start' },
  { op: 'BL', to: 'main', line: 0, comment: 'run the program' },
  { op: 'SVC', imm: SVC.exit, line: 0, comment: 'exit(result of main)' },
];

function describeFunction(g) {
  const { fn, addr, end, bodyStart, saved, scopes } = g;
  const home = (sym) => (g.registers.has(sym) ? { reg: g.registers.get(sym) } : { offset: g.slots.get(sym) });
  const params = fn.params.map((sym) => ({ name: sym.name, type: sym.type, ...home(sym), arrival: g.arrivals.get(sym) ?? null }));
  const locals = fn.locals.map((sym) => {
    const scope = scopes.get(sym);
    return { name: sym.name, type: sym.type, line: sym.line, ...home(sym), from: scope?.from ?? end, to: Math.min(scope?.to ?? end, end) };
  });
  if (-g.low > 4 * STACK_SIZE) throw new TooBig(`the local variables of '${fn.name}' do not fit on the stack`);
  return { name: fn.name, addr, end, bodyStart, saved, line: fn.line, endLine: fn.endLine, returnType: fn.ret, params, locals };
}

const whereText = (v) => (v.reg !== undefined ? REG_NAMES[v.reg] : `[fp, #${v.offset}]`);

function describeSymbols(program) {
  const variable = (v) => ({ name: v.name, type: typeName(v.type), where: whereText(v) });
  return {
    globals: program.globals.map((g) => ({ name: g.name, type: typeName(g.type), addr: g.addr, size: g.type.size, owner: g.owner })),
    functions: program.functions.map((f) => ({
      name: f.name, addr: f.addr, end: f.end, line: f.line, endLine: f.endLine, returnType: typeName(f.returnType), params: f.params.map(variable), locals: f.locals.map((v) => ({ ...variable(v), line: v.line })),
    })),
    structs: program.structs.map((s) => ({
      name: typeName(s), size: s.size, align: s.align, fields: s.fields.map((f) => ({ name: f.name, type: typeName(f.type), offset: f.offset, size: f.type.size })),
    })),
  };
}
