// Source text -> tokens. Also handles #include (ignored) and #define of simple constants.
import { readChar, readString } from './literals.js';

const KEYWORDS = new Set(`auto break case char const continue default do double else enum extern float for goto if
  inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void
  volatile while _Bool`.split(/\s+/));

const OPERATORS = ['...', '<<=', '>>=', '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=',
  '*=', '/=', '%=', '&=', '|=', '^=', ...'+-*/%&|^~!<>=?:;,.(){}[]'];

const PREDEFINED = {
  NULL: '((void*)0)',
  INT_MAX: '2147483647',
  INT_MIN: '(-2147483647-1)',
  UINT_MAX: '4294967295u',
  EXIT_SUCCESS: '0',
  EXIT_FAILURE: '1',
};

export function tokenize(source, diag) {
  const macros = new Map(Object.entries(PREDEFINED).map(([name, body]) => [name, scan(body, 1, diag, null)]));
  const tokens = scan(source, 1, diag, macros);
  const last = tokens.at(-1);
  const at = last ? { line: last.line, col: last.col + last.length } : { line: 1, col: 1 };
  return [...tokens, { kind: 'eof', text: 'end of file', ...at, length: 1 }];
}

/** Scans text; when macros is null (a macro body) directives and expansion are left alone. */
function scan(source, firstLine, diag, macros) {
  const s = { source, pos: 0, line: firstLine, lineStart: 0, diag };
  const out = [];
  for (;;) {
    skipBlank(s);
    if (s.pos >= source.length) return out;
    if (macros && source[s.pos] === '#') {
      directive(s, macros);
      continue;
    }
    const token = next(s);
    if (!token) continue;
    if (token.kind === 'id' && macros?.has(token.text)) out.push(...expand(token, macros, new Set()));
    else out.push(token);
  }
}

function expand(use, macros, active) {
  const inner = new Set(active).add(use.text);
  const at = { line: use.line, col: use.col, length: use.length };
  return macros.get(use.text).flatMap((t) =>
    t.kind === 'id' && macros.has(t.text) && !inner.has(t.text)
      ? expand({ ...t, ...at }, macros, inner)
      : [{ ...t, ...at }]);
}

function skipBlank(s) {
  const { source } = s;
  while (s.pos < source.length) {
    const c = source[s.pos];
    if (c === '\n') newline(s);
    else if (/\s/.test(c)) s.pos++;
    else if (c === '\\' && /^\\\r?\n/.test(source.slice(s.pos, s.pos + 3))) s.pos++;
    else if (source.startsWith('//', s.pos)) while (s.pos < source.length && source[s.pos] !== '\n') s.pos++;
    else if (source.startsWith('/*', s.pos)) blockComment(s);
    else return;
  }
}

function newline(s) {
  s.pos++;
  s.line++;
  s.lineStart = s.pos;
}

function blockComment(s) {
  const at = here(s, 2);
  const end = s.source.indexOf('*/', s.pos + 2);
  if (end < 0) s.diag.error(at, 'this comment is never closed; add */');
  const stop = end < 0 ? s.source.length : end + 2;
  while (s.pos < stop) s.source[s.pos] === '\n' ? newline(s) : s.pos++;
}

const here = (s, length) => ({ line: s.line, col: s.pos - s.lineStart + 1, length });

function directive(s, macros) {
  const at = here(s, 1);
  const match = /^#[ \t]*([a-z]*)((?:\\\r?\n|[^\n])*)/.exec(s.source.slice(s.pos));
  const [whole, name, rest] = match;
  const line = s.line;
  const stop = s.pos + whole.length;
  while (s.pos < stop) s.source[s.pos] === '\n' ? newline(s) : s.pos++;
  if (name === 'include' || name === 'pragma') return;
  if (name === 'define') define(rest, line, { ...at, length: whole.trimEnd().length }, macros, s.diag);
  else s.diag.error({ ...at, length: name.length + 1 }, `#${name} is not supported here; only #include and #define NAME value`);
}

function define(rest, line, at, macros, diag) {
  const match = /^[ \t]+([A-Za-z_]\w*)(\(?)([\s\S]*)$/.exec(rest);
  if (!match) return diag.error(at, '#define needs a name, as in #define SIZE 10');
  if (match[2]) return diag.error(at, `macros with parameters are not supported; write '${match[1]}' as a function`);
  macros.set(match[1], scan(match[3], line, diag, null));
}

function next(s) {
  const c = s.source[s.pos];
  if (/[A-Za-z_]/.test(c)) return word(s);
  if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s.source[s.pos + 1] ?? ''))) return number(s);
  if (c === '"') return readString(s, here(s, 1));
  if (c === "'") return readChar(s, here(s, 1));
  const op = OPERATORS.find((o) => s.source.startsWith(o, s.pos));
  if (op) return take(s, 'op', op);
  s.diag.error(here(s, 1), `unexpected character '${c}'`);
  s.pos++;
  return null;
}

function take(s, kind, text, extra = {}) {
  const at = here(s, text.length);
  s.pos += text.length;
  return { kind, text, ...at, ...extra };
}

function word(s) {
  const text = /^\w+/.exec(s.source.slice(s.pos, s.pos + 256))[0];
  return take(s, KEYWORDS.has(text) ? 'kw' : 'id', text);
}

function number(s) {
  const text = /^(0[xX][\w.]*|[\d.]\w*(\.\w*)?([eE][+-]?\d+\w*)?)/.exec(s.source.slice(s.pos, s.pos + 128))[0];
  const at = here(s, text.length);
  const parts = /^(0[xX][\da-fA-F]+|0[bB][01]+|0[0-7]*|[1-9]\d*)([uUlL]*)$/.exec(text);
  if (!parts) {
    const float = !/^0[xXbB]/.test(text) && /[.eE]/.test(text);
    s.diag.error(at, float ? 'floating point numbers are not supported; use int' : `'${text}' is not a valid number`);
    return take(s, 'num', text, { value: 0, unsigned: false });
  }
  const digits = /^0[0-7]+$/.test(parts[1]) ? `0o${parts[1].slice(1)}` : parts[1];
  const value = Number(digits);
  if (value > 0xffffffff) s.diag.error(at, `${text} does not fit in 32 bits`);
  return take(s, 'num', text, { value, unsigned: /u/i.test(parts[2]) || value > 0x7fffffff });
}
