// Statements. Each node is {s: kind, line, ...}.
import { condition, convert, isErr, rvalue } from './build.js';
import { Bail } from './diagnostics.js';
import { isInteger, typeName } from './types.js';
import { parseExpr } from './parse-expr.js';
import { parseConstant, startsType } from './parse-type.js';
import { parseLocalDeclaration } from './parse-decl.js';

const KEYWORD_STATEMENTS = {
  if: parseIf, while: parseWhile, do: parseDo, for: parseFor, switch: parseSwitch, return: parseReturn,
  break: parseJump, continue: parseJump, case: parseCase, default: parseCase,
};

/** Parses "{ ... }". The caller may have opened a scope already (function parameters). */
export function parseBlock(c, ownScope = true) {
  const open = c.expect('{', 'to start a block');
  if (ownScope) c.enterScope();
  const body = [];
  while (!c.is('}')) {
    if (c.tok.kind === 'eof') c.diag.fatal(open, "this '{' is never closed; add a matching '}'");
    body.push(...recoverable(c));
  }
  const close = c.advance();
  if (ownScope) c.leaveScope();
  return { s: 'block', line: open.line, body, endLine: close.line };
}

/** One declaration or statement; after an error, skip ahead and carry on so more errors can be found. */
function recoverable(c) {
  const depth = c.scopes.length;
  const start = c.pos;
  try {
    return startsDeclaration(c) ? parseLocalDeclaration(c) : [parseStatement(c)];
  } catch (error) {
    if (!(error instanceof Bail)) throw error;
    c.scopes.length = depth;
    if (c.pos === start && !c.is('{')) c.advance();
    c.synchronize();
    return [];
  }
}

const isId = (t) => t.kind === 'id';

/** "Node *p" with an unknown Node still reads as a declaration, which gives a better message. */
function startsDeclaration(c) {
  if (startsType(c, c.tok)) return !(c.peek().text === ':' && isId(c.tok));
  if (!isId(c.tok) || c.lookup(c.tok.text)) return false;
  return isId(c.peek()) || (c.peek().text === '*' && isId(c.peek(2)) && [';', '=', ','].includes(c.peek(3).text)
    && c.peek().line === c.tok.line && c.lookup(c.tok.text, 'tags') !== null);
}

export function parseStatement(c) {
  const at = c.tok;
  if (c.is('{')) return parseBlock(c);
  if (at.kind === 'kw' && KEYWORD_STATEMENTS[at.text]) return KEYWORD_STATEMENTS[at.text](c);
  if (at.text === 'goto') c.diag.fatal(at, 'goto is not supported; use a loop, break or continue');
  if (at.kind === 'kw' && at.text === 'else') c.diag.fatal(at, "'else' without a matching 'if'");
  if (isId(at) && c.peek().text === ':') c.diag.fatal(at, 'labels are not supported');
  if (startsType(c, at)) c.diag.fatal(at, 'a declaration needs its own { } block here');
  if (c.accept(';')) return { s: 'block', line: at.line, body: [], endLine: at.line };
  const e = rvalue(parseExpr(c));
  c.expectSemicolon('this statement');
  warnUseless(c, e, at);
  return { s: 'expr', line: at.line, e };
}

function warnUseless(c, e, at) {
  if (e.k === 'cmp' && e.op === '==') c.diag.warn(at, "'==' compares and the result is thrown away; use '=' to assign");
}

function parseCondition(c, keyword) {
  c.expect('(', `after '${keyword}'`);
  const at = c.tok;
  const e = condition(c.diag, parseExpr(c), at);
  c.expect(')', `after the ${keyword} condition`);
  if (e.k === 'assign' && c.tokens[c.pos - 2].text !== ')') {
    c.diag.warn(at, "'=' assigns here; did you mean '==' to compare?");
  }
  return e;
}

function parseIf(c) {
  const { line } = c.advance();
  const test = parseCondition(c, 'if');
  const a = parseStatement(c);
  const b = c.accept('else') ? parseStatement(c) : null;
  return { s: 'if', line, c: test, a, b };
}

function parseLoopBody(c) {
  c.fn.loops++;
  const body = parseStatement(c);
  c.fn.loops--;
  return body;
}

function parseWhile(c) {
  const { line } = c.advance();
  const test = parseCondition(c, 'while');
  return { s: 'while', line, c: test, body: parseLoopBody(c) };
}

function parseDo(c) {
  const { line } = c.advance();
  const body = parseLoopBody(c);
  const at = c.expect('while', "after the 'do' body");
  const test = parseCondition(c, 'while');
  c.expectSemicolon('do ... while ( )');
  return { s: 'do', line, body, c: test, testLine: at.line };
}

function parseFor(c) {
  const { line } = c.advance();
  c.expect('(', "after 'for'");
  c.enterScope();
  let init = [];
  if (startsType(c, c.tok)) init = parseLocalDeclaration(c);
  else if (!c.accept(';')) {
    init = [{ s: 'expr', line: c.tok.line, e: rvalue(parseExpr(c)) }];
    c.expect(';', "after the first part of 'for'");
  }
  const at = c.tok;
  const test = c.is(';') ? null : condition(c.diag, parseExpr(c), at);
  c.expect(';', "after the 'for' condition");
  const step = c.is(')') ? null : { s: 'expr', line: c.tok.line, e: rvalue(parseExpr(c)) };
  c.expect(')', "after the 'for' header");
  const body = parseLoopBody(c);
  c.leaveScope();
  return { s: 'for', line, init, c: test, testLine: at.line, step, body };
}

function parseSwitch(c) {
  const { line } = c.advance();
  c.expect('(', "after 'switch'");
  const at = c.tok;
  const e = rvalue(parseExpr(c));
  if (!isErr(e) && !isInteger(e.type)) c.diag.error(at, `switch needs an integer, not '${typeName(e.type)}'`);
  c.expect(')', 'after the switch value');
  const cases = [];
  c.fn.switches.push(cases);
  const body = parseStatement(c);
  c.fn.switches.pop();
  return { s: 'switch', line, e, cases, body };
}

function parseCase(c) {
  const at = c.advance();
  const cases = c.fn.switches.at(-1);
  if (!cases) c.diag.fatal(at, `'${at.text}' belongs inside a switch`);
  const value = at.text === 'case' ? parseConstant(c, 'a case label') : null;
  c.expect(':', `after the ${at.text} label`);
  const node = { s: 'case', line: at.line, value };
  if (cases.some((k) => k.value === value)) c.diag.error(at, value === null ? 'this switch already has a default' : `duplicate case ${value}`);
  cases.push(node);
  return node;
}

function parseJump(c) {
  const at = c.advance();
  const ok = c.fn.loops > 0 || (at.text === 'break' && c.fn.switches.length > 0);
  if (!ok) c.diag.error(at, `'${at.text}' is only allowed inside a loop${at.text === 'break' ? ' or switch' : ''}`);
  c.expectSemicolon(`'${at.text}'`);
  return { s: at.text, line: at.line };
}

function parseReturn(c) {
  const at = c.advance();
  const { ret } = c.fn;
  let e = null;
  if (!c.is(';')) {
    const where = c.tok;
    const value = parseExpr(c);
    if (ret.kind === 'void') c.diag.error(where, `'${c.fn.name}' returns void, so return cannot have a value`);
    else e = convert(c.diag, value, ret, where, 'return value');
    warnLocalAddress(c, value, where);
  } else if (ret.kind !== 'void' && c.tok.line === at.line) {
    c.diag.error(at, `'${c.fn.name}' must return a value of type '${typeName(ret)}'`);
  }
  c.expectSemicolon('return');
  return { s: 'return', line: at.line, e };
}

function warnLocalAddress(c, value, at) {
  const target = value.type.kind === 'array' ? value : value.k === 'addr' ? value.e : null;
  if (target?.k === 'var' && target.sym.kind === 'local') {
    c.diag.warn(at, `this returns the address of '${target.sym.name}', which stops existing when '${c.fn.name}' returns`);
  }
}

/** Whether control can run off the end of a statement (used to warn about a missing return). */
export function fallsThrough(stmt) {
  switch (stmt.s) {
    case 'return': return false;
    case 'block': return stmt.body.every(fallsThrough);
    case 'if': return !stmt.b || fallsThrough(stmt.a) || fallsThrough(stmt.b);
    case 'while': case 'for': return !(alwaysTrue(stmt.c) && !hasBreak(stmt.body));
    case 'do': return fallsThrough(stmt.body) && !(alwaysTrue(stmt.c) && !hasBreak(stmt.body));
    case 'switch': return !stmt.cases.some((k) => k.value === null) || hasBreak(stmt.body) || fallsThrough(stmt.body);
    default: return true;
  }
}

const alwaysTrue = (e) => e === null || (e.k === 'num' && e.value !== 0);

function hasBreak(stmt) {
  if (!stmt) return false;
  if (stmt.s === 'break') return true;
  if (stmt.s === 'block') return stmt.body.some(hasBreak);
  return stmt.s === 'if' && (hasBreak(stmt.a) || hasBreak(stmt.b));
}
