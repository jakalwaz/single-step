// Declarations: globals, functions, locals, typedefs.
import { linkConstant } from './constants.js';
import { Bail } from './diagnostics.js';
import { ERR, isComplete, isStruct, sameType, typeName } from './types.js';
import { parseInitializer } from './parse-init.js';
import { fallsThrough, parseBlock } from './parse-stmt.js';
import { parseDeclarator, parseSpecifiers } from './parse-type.js';

/** Parses a whole translation unit into the cursor's globals, functions and structs. */
export function parseProgram(c) {
  while (c.tok.kind !== 'eof') {
    const start = c.pos;
    const depth = c.scopes.length;
    try {
      parseExternal(c);
    } catch (error) {
      if (!(error instanceof Bail)) throw error;
      c.scopes.length = depth;
      c.fn = null;
      c.synchronize();
      if (c.is('}')) c.advance();
      if (c.pos === start) c.advance();
    }
  }
  checkDefinitions(c);
}

function checkDefinitions(c) {
  for (const { sym, at, count } of c.calls) {
    if (!sym.defined) c.diag.error(at, `'${sym.name}' is declared but never defined`);
    else if (!sym.type.variadic && sym.type.params.length !== count) {
      c.diag.error(at, `'${sym.name}' takes ${sym.type.params.length} arguments but got ${count}`);
    }
  }
  const main = c.functions.find((f) => f.name === 'main');
  if (!main && !c.diag.errors.length) c.diag.error({ line: 1, col: 1, length: 1 }, "there is no 'main' function; every C program starts at int main(void)");
}

function parseExternal(c) {
  if (c.accept(';')) return;
  if (c.is('}')) c.diag.fatal(c.tok, "extra '}' with no matching '{'");
  const spec = parseSpecifiers(c);
  if (c.accept(';')) return;
  for (;;) {
    const d = named(c, parseDeclarator(c, spec.type));
    if (spec.storage === 'typedef') declareTypedef(c, d);
    else if (d.type.kind === 'func') {
      if (c.is('{')) return void parseFunction(c, d);
      declareFunction(c, d);
    } else parseGlobal(c, d, spec);
    if (!c.accept(',')) break;
  }
  c.expectSemicolon('this declaration');
}

function named(c, d) {
  if (!d.name) c.diag.fatal(c.tok, `expected a name but found '${c.tok.text}'`);
  return d;
}

function declareTypedef(c, d) {
  if (isStruct(d.type) && !d.type.tag) d.type.alias ??= d.name;
  const old = c.scopes.at(-1).names.get(d.name);
  if (old?.kind === 'typedef' && sameType(old.type, d.type)) return;
  c.declare({ kind: 'typedef', name: d.name, type: d.type, line: d.at.line }, d.at);
}

function declareFunction(c, d) {
  const { names } = c.scopes[1];
  const old = names.get(d.name);
  if (old?.kind === 'func') {
    if (!sameType(old.type, d.type)) c.diag.error(d.at, `'${d.name}' was declared differently on line ${old.line}: '${typeName(old.type)}'`);
    if (old.type.unspecified) old.type = d.type;
    return old;
  }
  const sym = { kind: 'func', name: d.name, label: d.name, type: d.type, defined: false, line: d.at.line };
  if (old) c.diag.error(d.at, `'${d.name}' is already declared (line ${old.line})`);
  names.set(d.name, sym);
  return sym;
}

function parseFunction(c, d) {
  const sym = declareFunction(c, d);
  if (sym.defined) c.diag.error(d.at, `'${d.name}' is already defined on line ${sym.line}`);
  sym.defined = true;
  sym.type = { ...d.type, unspecified: false };
  sym.line = d.at.line;
  const { ret } = d.type;
  if (isStruct(ret) && !ret.complete) c.diag.error(d.at, `return type '${typeName(ret)}' has no definition`);
  c.fn = { name: d.name, sym, ret, params: [], locals: [], loops: 0, switches: [], line: d.at.line };
  c.enterScope();
  for (const p of d.type.params) {
    if (!p.name) c.diag.error(p.at, 'this parameter needs a name');
    const param = { kind: 'param', name: p.name ?? '?', type: p.type, line: p.at.line, addrTaken: false };
    c.declare(param, p.at);
    c.fn.params.push(param);
  }
  const body = parseBlock(c, false);
  c.leaveScope();
  if (ret.kind !== 'void' && d.name !== 'main' && fallsThrough(body)) {
    c.diag.warn(d.at, `'${d.name}' can reach its end without returning a value`);
  }
  c.functions.push({ ...c.fn, body, endLine: body.endLine });
  c.fn = null;
}

function parseGlobal(c, d, spec) {
  const old = c.scopes.at(-1).names.get(d.name);
  const merge = old?.kind === 'global' && sameType(old.type, d.type) && !(old.data && c.is('='));
  const sym = merge ? old : declareGlobal(c, d, d.name);
  if (c.accept('=')) initGlobal(c, sym, d);
  else if (sym.type.len === null && spec.storage !== 'extern') c.diag.error(d.at, `array '${d.name}' needs a size or an initialiser`);
}

const cannotDeclare = (d) => (isStruct(d.type)
  ? `'${typeName(d.type)}' has no definition, so '${d.name}' cannot be created`
  : `'${d.name}' cannot have type '${typeName(d.type)}'`);

function declareGlobal(c, d, label) {
  if (d.type.kind === 'void' || (!isComplete(d.type) && d.type.kind !== 'array')) {
    c.diag.fatal(d.at, cannotDeclare(d));
  }
  const sym = { kind: 'global', name: d.name, label, type: d.type, line: d.at.line, data: null };
  c.declare(sym, d.at);
  c.globals.push(sym);
  return sym;
}

/** data is {bytes, relocs}: relocs patch in the final address of another symbol. */
function initGlobal(c, sym, d) {
  const init = parseInitializer(c, sym.type, d.name);
  sym.type = init.type;
  const bytes = init.bytes ?? new Array(sym.type.size).fill(0);
  const relocs = [];
  for (const { offset, type, e } of init.items) {
    if (e.type === ERR) continue;
    const value = linkConstant(e);
    if (!value) {
      c.diag.error(d.at, `the initialiser of global '${d.name}' must be a constant`);
      break;
    }
    if (value.sym) relocs.push({ offset, sym: value.sym, add: value.value });
    for (let i = 0; i < type.size; i++) bytes[offset + i] = (value.value >>> (8 * i)) & 255;
  }
  sym.data = { bytes, relocs };
}

/** Returns statements: one 'decl' per variable. */
export function parseLocalDeclaration(c) {
  const spec = parseSpecifiers(c);
  const out = [];
  if (c.accept(';')) return out;
  do {
    const d = named(c, parseDeclarator(c, spec.type));
    if (spec.storage === 'typedef') declareTypedef(c, d);
    else if (d.type.kind === 'func') {
      if (c.is('{')) c.diag.fatal(d.at, 'a function cannot be defined inside another function');
      declareFunction(c, d);
    } else if (spec.storage === 'static') {
      const sym = declareGlobal(c, d, `${c.fn.name}.${d.name}${c.globals.length}`);
      sym.owner = c.fn.name;
      if (c.accept('=')) initGlobal(c, sym, d);
    } else if (spec.storage === 'extern') c.diag.fatal(spec.at, 'extern is not needed inside a function; declare the global above');
    else out.push(parseLocal(c, d));
  } while (c.accept(','));
  c.expectSemicolon('this declaration');
  return out;
}

function parseLocal(c, d) {
  if (d.type.kind !== 'array' && !isComplete(d.type)) c.diag.fatal(d.at, cannotDeclare(d));
  const sym = { kind: 'local', name: d.name, type: d.type, line: d.at.line, addrTaken: false };
  c.declare(sym, d.at);
  c.fn.locals.push(sym);
  const node = { s: 'decl', line: d.at.line, sym, init: null };
  if (!c.accept('=')) {
    if (d.type.len === null) c.diag.error(d.at, `array '${d.name}' needs a size or an initialiser`);
    return node;
  }
  const init = parseInitializer(c, d.type, d.name);
  sym.type = init.type;
  return { ...node, init: { items: init.items, string: init.bytes ? c.string(init.bytes) : null } };
}
