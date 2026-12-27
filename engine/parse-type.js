// Type specifiers, struct and enum definitions, and declarators.
import { CHAR, ERR, INT, UINT, VOID, array, completeStruct, func, isComplete, newStruct, ptr, typeName } from './types.js';
import { constValue } from './constants.js';
import { parseConditional } from './parse-expr.js';

const QUALIFIERS = new Set(['const', 'volatile', 'register', 'inline', 'restrict', 'auto']);
const STORAGE = new Set(['typedef', 'static', 'extern']);
const BASIC = new Set(['int', 'char', 'void', 'unsigned', 'signed', 'long', 'short', 'float', 'double', '_Bool']);
const TAGGED = new Set(['struct', 'union', 'enum']);

export function startsType(c, token) {
  if (token.kind === 'kw') {
    return QUALIFIERS.has(token.text) || STORAGE.has(token.text) || BASIC.has(token.text) || TAGGED.has(token.text);
  }
  return token.kind === 'id' && c.lookup(token.text)?.kind === 'typedef';
}

/** Parses e.g. "static unsigned int" and returns {type, storage, at}. */
export function parseSpecifiers(c) {
  const at = c.tok;
  const words = [];
  let storage = null;
  let type = null;
  for (;;) {
    const t = c.tok;
    if (t.kind === 'kw' && QUALIFIERS.has(t.text)) c.advance();
    else if (t.kind === 'kw' && STORAGE.has(t.text)) storage = c.advance().text;
    else if (t.kind === 'kw' && BASIC.has(t.text)) words.push(c.advance());
    else if (t.kind === 'kw' && TAGGED.has(t.text) && !type) type = parseTagged(c);
    else if (t.kind === 'id' && !type && !words.length && c.lookup(t.text)?.kind === 'typedef') type = c.lookup(c.advance().text).type;
    else break;
  }
  if (type && words.length) c.diag.fatal(words[0], `'${words[0].text}' cannot be combined with '${typeName(type)}'`);
  if (!type && !words.length) c.diag.fatal(at, unknownType(c, at));
  return { type: type ?? basicType(c, words), storage, at };
}

function unknownType(c, at) {
  if (at.kind !== 'id') return `expected a type such as 'int' but found '${at.text}'`;
  if (c.lookup(at.text, 'tags')) return `'${at.text}' needs the word struct in front: 'struct ${at.text}'`;
  if (at.text === 'main') return "'main' needs a return type: write int main(void)";
  return `'${at.text}' is not a known type${c.suggest(at.text)}`;
}

function basicType(c, words) {
  const has = (w) => words.filter((t) => t.text === w).length;
  const reject = (w, why) => c.diag.error(words.find((t) => t.text === w), why);
  if (has('float') || has('double')) reject(has('float') ? 'float' : 'double', 'floating point is not supported; use int');
  else if (has('short')) reject('short', "'short' is not supported; use int (32 bits) or char (8 bits)");
  else if (has('long') > 1) reject('long', "'long long' (64 bits) is not supported; int and long are 32 bits here");
  else if (has('signed') && has('char')) reject('signed', "'signed char' is not supported; char is unsigned (0 to 255), as on ARM");
  if (has('void')) return VOID;
  if (has('char')) return CHAR;
  return has('unsigned') ? UINT : INT;
}

function parseTagged(c) {
  const keyword = c.advance();
  if (keyword.text === 'union') c.diag.fatal(keyword, 'unions are not supported; use a struct');
  const tag = c.tok.kind === 'id' ? c.advance() : null;
  if (!tag && !c.is('{')) c.diag.fatal(c.tok, `expected a name or '{' after '${keyword.text}'`);
  return keyword.text === 'enum' ? parseEnum(c, tag) : parseStruct(c, tag);
}

function parseEnum(c, tag) {
  if (!c.accept('{')) return INT;
  if (tag) c.scopes.at(-1).tags.set(tag.text, INT);
  let value = 0;
  while (!c.is('}')) {
    if (c.tok.kind !== 'id') c.diag.fatal(c.tok, 'expected a name in the enum list');
    const name = c.advance();
    if (c.accept('=')) value = parseConstant(c, 'an enum value');
    c.declare({ kind: 'const', name: name.text, value, line: name.line }, name);
    value = (value + 1) | 0;
    if (!c.accept(',')) break;
  }
  c.expect('}', 'to end the enum');
  return INT;
}

export function parseConstant(c, what) {
  const at = c.tok;
  const e = parseConditional(c);
  const value = constValue(e);
  if (value === null) c.diag.error(at, `${what} must be a constant`);
  return value ?? 0;
}

function parseStruct(c, tag) {
  const { tags } = c.scopes.at(-1);
  let struct = tag && (c.is('{') || c.is(';') ? tags.get(tag.text) : c.lookup(tag.text, 'tags'));
  if (!struct) {
    struct = newStruct(tag?.text ?? null);
    if (tag) tags.set(tag.text, struct);
  }
  if (!c.is('{')) return struct;
  if (struct.complete) c.diag.fatal(tag, `'struct ${tag.text}' is already defined`);
  c.advance();
  const members = [];
  while (!c.is('}') && c.tok.kind !== 'eof') parseMembers(c, struct, members);
  c.expect('}', 'to end the struct');
  if (!members.length) c.diag.error(tag ?? c.tok, 'a struct needs at least one member');
  completeStruct(struct, members);
  c.structs.push(struct);
  return struct;
}

function parseMembers(c, struct, members) {
  const { type: base } = parseSpecifiers(c);
  do {
    const d = parseDeclarator(c, base);
    if (!d.name) c.diag.fatal(c.tok, 'expected a member name');
    if (c.is(':')) c.diag.fatal(c.tok, 'bit-fields are not supported');
    if (d.type === struct) c.diag.error(d.at, `a struct cannot contain itself; use a pointer: 'struct ${struct.tag} *${d.name}'`);
    else if (!isComplete(d.type)) c.diag.error(d.at, `member '${d.name}' has incomplete type '${typeName(d.type)}'`);
    else if (members.some((m) => m.name === d.name)) c.diag.error(d.at, `duplicate member '${d.name}'`);
    else members.push(d);
  } while (c.accept(','));
  c.expectSemicolon('the struct member');
}

/** Parses pointers, a name and array or parameter suffixes. Returns {name, type, at}. */
export function parseDeclarator(c, base) {
  let type = base;
  while (c.accept('*')) {
    type = ptr(type);
    while (c.tok.kind === 'kw' && QUALIFIERS.has(c.tok.text)) c.advance();
  }
  if (c.is('(') && isNested(c)) return parseNested(c, type);
  const at = c.tok;
  const name = c.tok.kind === 'id' ? c.advance().text : null;
  return { name, type: parseSuffix(c, type, at), at };
}

const isNested = (c) => c.peek().text === '*' || c.peek().text === '(' || (c.peek().kind === 'id' && !startsType(c, c.peek()));

/** "(*p)[4]": the suffix after the parentheses applies first, so skip ahead, then come back. */
function parseNested(c, type) {
  const at = c.tok;
  const start = c.pos;
  let depth = 0;
  do {
    if (c.is('(')) depth++;
    if (c.is(')')) depth--;
    if (c.tok.kind === 'eof') c.diag.fatal(at, "this '(' is never closed");
    c.advance();
  } while (depth > 0);
  const outer = parseSuffix(c, type, at);
  const end = c.pos;
  c.pos = start + 1;
  const inner = parseDeclarator(c, outer);
  c.expect(')', "to close '('");
  c.pos = end;
  if (pointsToFunction(inner.type)) c.diag.fatal(at, 'function pointers are not supported');
  return inner;
}

function pointsToFunction(t) {
  if (t.kind === 'ptr') return t.to.kind === 'func' || pointsToFunction(t.to);
  return t.kind === 'array' && pointsToFunction(t.of);
}

function parseSuffix(c, type, at) {
  if (c.is('(')) return parseParams(c, type);
  if (!c.accept('[')) return type;
  let length = null;
  if (!c.is(']')) {
    const where = c.tok;
    const e = parseConditional(c);
    length = constValue(e);
    if (length === null && e.type !== ERR) c.diag.error(where, 'an array size must be a constant; use #define, enum or a number (or malloc)');
    if (length !== null && length <= 0) c.diag.error(where, `an array needs a positive size, not ${length}`);
    length = Math.max(1, length ?? 1);
  }
  c.expect(']', 'after the array size');
  const of = parseSuffix(c, type, at);
  if (!isComplete(of)) c.diag.fatal(at, `an array cannot hold elements of type '${typeName(of)}'`);
  return array(of, length);
}

function parseParams(c, ret) {
  const open = c.advance();
  if (ret.kind === 'array' || ret.kind === 'func') c.diag.fatal(open, 'a function cannot return an array; return a pointer or a struct');
  if (c.accept(')')) return func(ret, [], { unspecified: true });
  if (c.is('void') && c.peek().text === ')') {
    c.advance();
    c.advance();
    return func(ret, []);
  }
  const params = [];
  do {
    if (c.is('...')) c.diag.fatal(c.tok, 'functions with a variable number of arguments are not supported');
    const spec = parseSpecifiers(c);
    const d = parseDeclarator(c, spec.type);
    params.push({ ...d, type: paramType(c, d, spec.at) });
  } while (c.accept(','));
  c.expect(')', 'after the parameters');
  return func(ret, params);
}

function paramType(c, d, at) {
  if (d.type.kind === 'array') return ptr(d.type.of);
  if (d.type.kind === 'func') c.diag.fatal(at, 'function pointers are not supported');
  if (!isComplete(d.type)) c.diag.error(at, `parameter ${d.name ? `'${d.name}' ` : ''}cannot have type '${typeName(d.type)}'`);
  return d.type;
}

export function parseTypeName(c) {
  const { type } = parseSpecifiers(c);
  const d = parseDeclarator(c, type);
  if (d.name) c.diag.error(d.at, 'expected only a type here, without a name');
  return d.type;
}
