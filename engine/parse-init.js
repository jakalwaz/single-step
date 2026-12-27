// Initialisers. An initialiser becomes a flat list of {offset, type, e} stores; gaps are filled with zero.
import { convert, isErr } from './build.js';
import { array, isStruct, typeName } from './types.js';
import { parseAssign } from './parse-expr.js';
import { parseConstant } from './parse-type.js';

/** Returns {type, items, bytes} with an unsized array type completed. bytes is set for char arrays from a string. */
export function parseInitializer(c, type, name) {
  if (type.kind === 'array' && type.of.kind === 'char') {
    const text = charArrayInit(c, type, name);
    if (text) return text;
  }
  if (type.kind === 'array' && !c.is('{')) c.diag.fatal(c.tok, `array '${name}' needs a list in { }`);
  const items = [];
  if (!c.is('{')) {
    const e = scalarItem(c, type, `'${name}'`);
    return { type, items: [{ offset: 0, type, e, name }] };
  }
  const count = initAggregate(c, type, 0, items, name);
  const full = type.kind === 'array' && type.len === null ? array(type.of, Math.max(1, count)) : type;
  return { type: full, items: lastWins(items) };
}

function charArrayInit(c, type, name) {
  const braced = c.is('{') && c.peek().kind === 'str';
  if (c.tok.kind !== 'str' && !braced) return null;
  if (braced) c.advance();
  const at = c.tok;
  const bytes = stringBytes(c);
  if (braced) c.expect('}', 'after the string');
  if (type.len !== null && bytes.length > type.len) {
    c.diag.error(at, `this string has ${bytes.length} characters but '${name}' holds ${type.len}`);
  }
  const len = type.len ?? bytes.length + 1;
  const padded = Array.from({ length: len }, (_, i) => bytes[i] ?? 0);
  return { type: array(type.of, len), items: [], bytes: padded };
}

function stringBytes(c) {
  const bytes = [];
  while (c.tok.kind === 'str') bytes.push(...c.advance().bytes);
  return bytes;
}

function scalarItem(c, type, what) {
  const at = c.tok;
  return convert(c.diag, parseAssign(c), type, at, `initialiser of ${what}`);
}

/** A braced list for an array, struct or (redundantly) a scalar. Returns the element count for arrays. */
function initAggregate(c, type, offset, items, name) {
  c.expect('{', 'to start the list');
  let count = 0;
  if (type.kind === 'array') count = arrayList(c, type, offset, items, name, '}');
  else if (isStruct(type)) structList(c, type, offset, items, name, '}');
  else items.push({ offset, type, e: scalarItem(c, type, `'${name}'`), name });
  c.accept(',');
  if (!c.is('}') && c.tok.text !== ';') c.diag.error(c.tok, `too many values for '${typeName(type)}'`);
  while (!c.is('}') && c.tok.kind !== 'eof' && !c.is(';')) c.advance();
  c.expect('}', 'to end the list');
  return count;
}

const moreItems = (c) => c.is(',') && c.peek().text !== '}';

function arrayList(c, type, offset, items, name, closer) {
  let index = 0;
  let count = 0;
  let first = true;
  while (!(first && c.is('}')) && (first || moreItems(c))) {
    if (type.len !== null && index >= type.len && !(closer && c.peek(first ? 0 : 1).text === '[')) break;
    if (!first) c.advance();
    first = false;
    if (closer && c.is('[')) index = designatedIndex(c, type);
    initItem(c, type.of, offset + index * type.of.size, items, `${name}[${index}]`);
    index++;
    count = Math.max(count, index);
  }
  return count;
}

function designatedIndex(c, type) {
  const at = c.advance();
  const index = parseConstant(c, 'the index');
  c.expect(']', 'after the index');
  c.expect('=', 'after the index');
  if (index >= 0 && (type.len === null || index < type.len)) return index;
  c.diag.error(at, `index ${index} is outside the array`);
  return 0;
}

function structList(c, type, offset, items, name, closer) {
  let index = 0;
  let first = true;
  while (!(first && c.is('}')) && (first || moreItems(c))) {
    const designated = closer && c.peek(first ? 0 : 1).text === '.';
    if (index >= type.fields.length && !designated) break;
    if (!first) c.advance();
    first = false;
    if (designated) index = designatedField(c, type);
    const f = type.fields[index];
    initItem(c, f.type, offset + f.offset, items, `${name}.${f.name}`);
    index++;
  }
}

function designatedField(c, type) {
  c.advance();
  const name = c.advance();
  c.expect('=', 'after the member name');
  const index = type.fields.findIndex((f) => f.name === name.text);
  if (index < 0) c.diag.fatal(name, `'${typeName(type)}' has no member called '${name.text}'`);
  return index;
}

/** One element: nested braces, a string for a char array, a flat (brace-less) aggregate, or a value. */
function initItem(c, type, offset, items, name) {
  if (type.kind === 'array' && type.of.kind === 'char' && c.tok.kind === 'str') {
    const { bytes } = charArrayInit(c, type, name);
    bytes.forEach((b, i) => items.push({ offset: offset + i, type: type.of, e: { k: 'num', value: b, type: type.of }, name: `${name}[${i}]` }));
  } else if (c.is('{')) initAggregate(c, type, offset, items, name);
  else if (type.kind === 'array') arrayList(c, type, offset, items, name, null);
  else if (isStruct(type)) flatStruct(c, type, offset, items, name);
  else {
    const e = scalarItem(c, type, `'${name}'`);
    if (!isErr(e)) items.push({ offset, type, e, name });
  }
}

/** Without braces a struct element is either a struct expression or its members listed in order. */
function flatStruct(c, type, offset, items, name) {
  const start = c.pos;
  const at = c.tok;
  const e = parseAssign(c);
  if (isStruct(e.type)) {
    items.push({ offset, type, e: convert(c.diag, e, type, at, `'${name}'`), name });
    return;
  }
  c.pos = start;
  structList(c, type, offset, items, name, null);
}

/** A designator may set the same place twice; C keeps the last one. */
function lastWins(items) {
  const byOffset = new Map();
  for (const item of items) {
    byOffset.delete(item.offset);
    byOffset.set(item.offset, item);
  }
  return [...byOffset.values()].sort((a, b) => a.offset - b.offset);
}
