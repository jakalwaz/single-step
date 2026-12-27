// Typed views of memory: turns an address (or register) and a C type into a displayable value.
import { hex } from './disasm.js';
import { regionOf } from './memory.js';
import { typeName } from './types.js';

const MAX_ELEMENTS = 64;
const MAX_STRING = 80;
const ESCAPED = { 0: '\\0', 9: '\\t', 10: '\\n', 13: '\\r', 39: "\\'", 92: '\\\\' };

export function charDisplay(code) {
  if (ESCAPED[code]) return `'${ESCAPED[code]}'`;
  return code >= 32 && code < 127 ? `'${String.fromCharCode(code)}'` : `'\\x${code.toString(16).padStart(2, '0')}'`;
}

export function scalarDisplay(type, raw) {
  if (raw === null) return '?';
  if (type.kind === 'char') return `${charDisplay(raw)} (${raw})`;
  if (type.kind === 'ptr') return raw === 0 ? 'NULL' : hex(raw);
  return String(type.kind === 'int' ? raw | 0 : raw);
}

/** read(addr, size) gives raw memory. Returns {name, type, addr, value, display, fields?, elements?, target?}. */
export function describeValue(read, name, type, addr) {
  const base = { name, type: typeName(type), addr };
  if (type.kind === 'struct') {
    const fields = type.fields.map((f) => describeValue(read, f.name, f.type, addr + f.offset));
    return { ...base, value: null, display: `{${fields.map((f) => f.display).join(', ')}}`, fields };
  }
  if (type.kind === 'array') return describeArray(read, base, type, addr);
  return { ...base, ...scalar(read, type, read(addr, type.size)) };
}

export function describeRegister(read, name, type, reg, raw) {
  return { name, type: typeName(type), reg, ...scalar(read, type, type.kind === 'char' ? raw & 255 : raw) };
}

function scalar(read, type, raw) {
  const value = raw !== null && type.kind === 'int' ? raw | 0 : raw;
  const out = { value, display: scalarDisplay(type, raw) };
  if (type.kind !== 'ptr') return out;
  const target = raw && regionOf(raw) ? raw : null;
  const text = target !== null && type.to.kind === 'char' ? stringAt(read, target) : null;
  return text === null ? { ...out, target } : { ...out, target, text };
}

function describeArray(read, base, type, addr) {
  const len = type.len ?? 0;
  const shown = Math.min(len, MAX_ELEMENTS);
  const elements = Array.from({ length: shown }, (_, i) => describeValue(read, `[${i}]`, type.of, addr + i * type.of.size));
  const list = elements.slice(0, 8).map((e) => e.display).join(', ');
  const display = type.of.kind === 'char' ? stringAt(read, addr, len) ?? '?' : `{${list}${len > 8 ? ', ...' : ''}}`;
  return { ...base, value: null, display, elements, truncated: len > shown };
}

/** Quoted C string preview at addr, or null if it is not readable. */
export function stringAt(read, addr, limit = MAX_STRING) {
  let text = '';
  const max = Math.min(limit, MAX_STRING);
  for (let i = 0; i < max; i++) {
    const c = read(addr + i, 1);
    if (c === null) return i === 0 ? null : `"${text}"...`;
    if (c === 0) return `"${text}"`;
    text += c === 34 ? '\\"' : c === 39 ? "'" : charDisplay(c).slice(1, -1);
  }
  return `"${text}"...`;
}
