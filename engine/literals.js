// Character and string literals, including escapes. Strings become UTF-8 bytes.
const ESCAPES = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };
const encoder = new TextEncoder();

export function readString(s, at) {
  const start = s.pos;
  const bytes = readBody(s, '"', { ...at, length: 1 }, 'string');
  return { kind: 'str', text: 'string', bytes, ...at, length: s.pos - start };
}

export function readChar(s, at) {
  const start = s.pos;
  const bytes = readBody(s, "'", { ...at, length: 1 }, 'character');
  const span = { ...at, length: s.pos - start };
  if (bytes.length !== 1) {
    s.diag.error(span, bytes.length === 0
      ? 'empty character literal'
      : "a character literal holds one character; use double quotes for a string");
  }
  return { kind: 'num', text: s.source.slice(start, s.pos), value: bytes[0] ?? 0, unsigned: false, ...span };
}

function readBody(s, quote, at, what) {
  const bytes = [];
  s.pos++;
  for (;;) {
    const c = s.source[s.pos];
    if (c === undefined || c === '\n') {
      s.diag.error(at, `this ${what} literal is never closed; add ${quote}`);
      return bytes;
    }
    if (c === quote) {
      s.pos++;
      return bytes;
    }
    if (c === '\\') bytes.push(escape(s, at));
    else {
      const char = String.fromCodePoint(s.source.codePointAt(s.pos));
      bytes.push(...encoder.encode(char));
      s.pos += char.length;
    }
  }
}

function escape(s, at) {
  const rest = s.source.slice(s.pos + 1, s.pos + 12);
  const numeric = /^(?:x([\da-fA-F]+)|([0-7]{1,3}))/.exec(rest);
  if (numeric) {
    s.pos += 1 + numeric[0].length;
    return (numeric[1] ? parseInt(numeric[1], 16) : parseInt(numeric[2], 8)) & 255;
  }
  s.pos += 2;
  if (rest[0] in ESCAPES) return ESCAPES[rest[0]];
  s.diag.error(at, `unknown escape \\${rest[0] ?? ''}`);
  return 0;
}
