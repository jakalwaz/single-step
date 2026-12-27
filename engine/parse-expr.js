// Expressions: precedence climbing over the token cursor, building typed nodes as it goes.
import {
  assign, binary, comma, compoundAssign, condition, conditional, convert, errNode, explicitCast, fail, isErr, member, num,
  postIncrement, rvalue, unary, varRef,
} from './build.js';
import { UNAVAILABLE, checkPrintf } from './builtins.js';
import { ERR, INT, UINT, isComplete, isStruct, typeName } from './types.js';
import { parseTypeName, startsType } from './parse-type.js';

const PRECEDENCE = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8,
  '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
};
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);

export function parseExpr(c) {
  let e = parseAssign(c);
  while (c.accept(',')) e = comma(e, parseAssign(c));
  return e;
}

export function parseAssign(c) {
  const left = parseConditional(c);
  if (c.tok.kind !== 'op' || !ASSIGN_OPS.has(c.tok.text)) return left;
  const op = c.advance();
  const right = parseAssign(c);
  if (op.text === '=') return assign(c.diag, left, right, op);
  return compoundAssign(c.diag, op.text.slice(0, -1), left, right, op);
}

export function parseConditional(c) {
  const e = parseBinary(c, 1);
  const question = c.accept('?');
  if (!question) return e;
  const test = condition(c.diag, e, question);
  const a = parseExpr(c);
  c.expect(':', "between the two results of '?:'");
  return conditional(c.diag, test, a, parseConditional(c), question);
}

function parseBinary(c, min) {
  let left = parseUnary(c);
  for (;;) {
    const prec = c.tok.kind === 'op' ? PRECEDENCE[c.tok.text] : undefined;
    if (!prec || prec < min) return left;
    const op = c.advance();
    left = binary(c.diag, op.text, left, parseBinary(c, prec + 1), op);
  }
}

function parseUnary(c) {
  const at = c.tok;
  if (at.kind === 'op') {
    if (at.text === '++' || at.text === '--') {
      c.advance();
      return compoundAssign(c.diag, at.text[0], parseUnary(c), num(1), at);
    }
    if ('+-*&!~'.includes(at.text)) {
      c.advance();
      return unary(c.diag, at.text, parseUnary(c), at);
    }
    if (at.text === '(' && startsType(c, c.peek())) return parseCast(c);
  }
  if (c.is('sizeof')) return parseSizeof(c);
  return parsePostfix(c, parsePrimary(c));
}

function parseCast(c) {
  const at = c.expect('(', 'before the type');
  const type = parseTypeName(c);
  c.expect(')', 'after the type');
  if (c.is('{')) c.diag.fatal(c.tok, 'compound literals are not supported; declare a variable instead');
  return explicitCast(c.diag, parseUnary(c), type, at);
}

function parseSizeof(c) {
  const at = c.advance();
  let type;
  if (c.is('(') && startsType(c, c.peek())) {
    c.advance();
    type = parseTypeName(c);
    c.expect(')', 'after the type');
  } else type = parseUnary(c).type;
  if (type === ERR) return errNode();
  if (!isComplete(type)) return fail(c.diag, at, `sizeof: the size of '${typeName(type)}' is unknown`);
  return num(type.size, UINT);
}

function parsePostfix(c, first) {
  let e = first;
  for (;;) {
    const at = c.tok;
    if (c.accept('[')) {
      const index = parseExpr(c);
      c.expect(']', 'after the index');
      e = subscript(c, e, index, at);
    } else if (c.accept('.') || c.accept('->')) {
      if (c.tok.kind !== 'id') c.diag.fatal(c.tok, `expected a member name after '${at.text}'`);
      const name = c.advance();
      e = member(c.diag, e, name.text, at.text === '->', name);
    } else if (c.accept('++') || c.accept('--')) e = postIncrement(c.diag, at.text[0], e, at);
    else if (c.is('(')) c.diag.fatal(at, 'only a plain function name can be called; function pointers are not supported');
    else return e;
  }
}

function subscript(c, base, index, at) {
  const sum = binary(c.diag, '+', base, index, at);
  if (isErr(sum)) return sum;
  if (sum.type.kind !== 'ptr') return fail(c.diag, at, `'[ ]' needs an array or pointer, not '${typeName(base.type)}'`);
  return unary(c.diag, '*', sum, at);
}

function parsePrimary(c) {
  const at = c.tok;
  if (at.kind === 'num') {
    c.advance();
    return num(at.value, at.unsigned ? UINT : INT);
  }
  if (at.kind === 'str') return parseString(c);
  if (at.kind === 'id') return c.peek().text === '(' && c.peek().kind === 'op' ? parseCall(c) : parseName(c);
  if (c.accept('(')) {
    const e = parseExpr(c);
    c.expect(')', "to close '('");
    return e;
  }
  if (at.kind === 'eof') return c.diag.fatal(at, 'the program ends in the middle of an expression');
  return c.diag.fatal(at, `expected a value here but found '${at.text}'`);
}

export function parseString(c) {
  const bytes = [];
  while (c.tok.kind === 'str') bytes.push(...c.advance().bytes);
  return varRef(c.string(bytes));
}

function parseName(c) {
  const at = c.advance();
  const entry = c.lookup(at.text);
  if (!entry) {
    const e = fail(c.diag, at, `'${at.text}' is not declared${c.suggest(at.text)}`);
    c.scopes.at(-1).names.set(at.text, { kind: 'local', name: at.text, type: ERR });
    return e;
  }
  if (entry.kind === 'const') return num(entry.value);
  if (entry.kind === 'typedef') return fail(c.diag, at, `'${at.text}' is a type, not a value`);
  if (entry.kind === 'func') return fail(c.diag, at, `'${at.text}' is a function; call it with ( ). Function pointers are not supported`);
  return entry.type === ERR ? errNode() : varRef(entry);
}

function parseCall(c) {
  const at = c.advance();
  c.expect('(', 'after the function name');
  const args = [];
  const spans = [];
  if (!c.is(')')) {
    do {
      spans.push(c.tok);
      args.push(rvalue(parseAssign(c)));
    } while (c.accept(','));
  }
  c.expect(')', `to finish the call to '${at.text}'`);
  const sym = c.lookup(at.text);
  if (!sym) return undeclaredFunction(c, at);
  if (sym.type === ERR) return errNode();
  if (sym.kind !== 'func') return fail(c.diag, at, `'${at.text}' is not a function`);
  return buildCall(c, sym, args, spans, at);
}

function undeclaredFunction(c, at) {
  if (UNAVAILABLE[at.text]) return fail(c.diag, at, `'${at.text}' is not available: ${UNAVAILABLE[at.text]}`);
  if (definedLater(c, at.text)) {
    return fail(c.diag, at, `'${at.text}' is used before it is declared; move it above this function or add a prototype`);
  }
  return fail(c.diag, at, `there is no function called '${at.text}'${c.suggest(at.text)}`);
}

function definedLater(c, name) {
  let depth = 0;
  return c.tokens.some((t, i) => {
    if (t.kind !== 'op' && t.kind !== 'id') return false;
    if (t.text === '{') depth++;
    if (t.text === '}') depth--;
    return i > c.pos && depth === 0 && t.kind === 'id' && t.text === name && c.tokens[i + 1].text === '(';
  });
}

function buildCall(c, sym, args, spans, at) {
  const { params, variadic, ret, unspecified } = sym.type;
  const enough = variadic ? args.length >= params.length : args.length === params.length;
  if (!enough && !unspecified) {
    const need = `${params.length} argument${params.length === 1 ? '' : 's'}`;
    return fail(c.diag, at, `'${sym.name}' takes ${variadic ? 'at least ' : ''}${need} but got ${args.length}`);
  }
  const converted = args.map((a, i) => {
    if (params[i]) return convert(c.diag, a, params[i].type, spans[i], `argument ${i + 1} of '${sym.name}'`);
    if (a.type.kind === 'void' || (variadic && isStruct(a.type))) return fail(c.diag, spans[i], `'${typeName(a.type)}' cannot be passed to '${sym.name}'`);
    return a.type.kind === 'char' ? { k: 'cast', e: a, type: INT } : a;
  });
  if (sym.name === 'printf' && sym.builtin) {
    const format = args[0].k === 'addr' && args[0].e.sym?.bytes;
    if (format) checkPrintf(c.diag, format.slice(0, -1), args.slice(1), spans.slice(1), spans[0]);
  }
  if (isErr(...converted)) return errNode();
  if (isStruct(ret) && !ret.complete) return fail(c.diag, at, `'${typeName(ret)}' has no definition`);
  c.calls.push({ sym, at, count: args.length });
  return { k: 'call', sym, args: converted, type: ret, site: { type: null } };
}
