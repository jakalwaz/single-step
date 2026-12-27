// printf format handling, shared by the compile-time argument check and the runtime.
const PERCENT = 37;
const FLAGS = '-+ 0#';
const CONVERSIONS = 'diuxXocsp%';

/** Splits format bytes into {bytes} literals and {conv, flags, width, precision, text} specs. '*' widths stay '*'. */
export function parseFormat(bytes) {
  const parts = [];
  let literal = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] !== PERCENT) {
      literal.push(bytes[i++]);
      continue;
    }
    if (literal.length) parts.push({ bytes: literal });
    literal = [];
    const spec = parseSpec(bytes, i);
    parts.push(spec);
    i = spec.end;
  }
  if (literal.length) parts.push({ bytes: literal });
  return parts;
}

function parseSpec(bytes, start) {
  let i = start + 1;
  const char = () => (i < bytes.length ? String.fromCharCode(bytes[i]) : '');
  let flags = '';
  while (char() && FLAGS.includes(char())) flags += char(), i++;
  const number = () => {
    if (char() === '*') return i++, '*';
    let digits = '';
    while (/[0-9]/.test(char())) digits += char(), i++;
    return digits === '' ? null : Number(digits);
  };
  const width = number() ?? 0;
  let precision = null;
  if (char() === '.') i++, precision = number() ?? 0;
  while (char() && 'lhz'.includes(char())) i++;
  const conv = char();
  const end = Math.min(i + 1, bytes.length);
  const text = String.fromCharCode(...bytes.slice(start, end));
  return { conv, flags, width, precision, text, end, known: conv !== '' && CONVERSIONS.includes(conv) };
}

const MAX_FIELD = 4096;

/** Renders a parsed format. nextArg() yields raw 32-bit words; readString(addr, limit) yields bytes. */
export function renderFormat(parts, nextArg, readString) {
  const out = [];
  for (const part of parts) {
    if (part.bytes) out.push(...part.bytes);
    else out.push(...renderSpec(part, nextArg, readString));
  }
  return out;
}

const toBytes = (text) => Array.from(text, (c) => c.charCodeAt(0));

function renderSpec(spec, nextArg, readString) {
  if (!spec.known) return toBytes(spec.text);
  if (spec.conv === '%') return [PERCENT];
  let { flags, width, precision } = spec;
  if (width === '*') width = nextArg() | 0;
  if (width < 0) [flags, width] = [`${flags}-`, -width];
  if (precision === '*') precision = nextArg() | 0;
  if (precision !== null && precision < 0) precision = null;
  width = Math.min(width, MAX_FIELD);
  if (precision !== null) precision = Math.min(precision, MAX_FIELD);
  const arg = nextArg();
  if (spec.conv === 'c') return pad([arg & 255], width, flags);
  if (spec.conv === 's') return pad(readString(arg, precision ?? Infinity), width, flags);
  if (spec.conv === 'p') return pad(toBytes(arg === 0 ? '(nil)' : `0x${(arg >>> 0).toString(16)}`), width, flags);
  return integer(spec.conv, arg, width, precision, flags);
}

function integer(conv, arg, width, precision, flags) {
  const signed = conv === 'd' || conv === 'i';
  const value = signed ? arg | 0 : arg >>> 0;
  const base = conv === 'o' ? 8 : conv === 'x' || conv === 'X' ? 16 : 10;
  let digits = Math.abs(value).toString(base);
  if (precision !== null) digits = precision === 0 && value === 0 ? '' : digits.padStart(precision, '0');
  if (flags.includes('#') && conv === 'o' && !digits.startsWith('0')) digits = `0${digits}`;
  let sign = '';
  if (signed) sign = value < 0 ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
  if (flags.includes('#') && base === 16 && value !== 0) sign = '0x';
  if (flags.includes('0') && !flags.includes('-') && precision === null) digits = digits.padStart(width - sign.length, '0');
  const text = sign + digits;
  return pad(toBytes(conv === 'X' ? text.toUpperCase() : text), width, flags);
}

function pad(bytes, width, flags) {
  const fill = new Array(Math.max(0, width - bytes.length)).fill(32);
  return flags.includes('-') ? [...bytes, ...fill] : [...fill, ...bytes];
}
