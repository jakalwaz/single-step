// Library functions provided by the runtime through SVC calls.
import { CHAR_PTR, INT, UINT, VOID, VOID_PTR, func, isInteger, isPointer, typeName } from './types.js';
import { parseFormat } from './printf.js';

export const SVC = { exit: 0, putchar: 1, puts: 2, printf: 3, malloc: 4, free: 5 };
export const SVC_NAMES = Object.fromEntries(Object.entries(SVC).map(([name, n]) => [n, name]));

const param = (type) => ({ name: null, type });
const builtin = (name, type) => ({
  kind: 'func', name, type, builtin: true, svc: SVC[name], defined: true,
});

export const BUILTINS = [
  builtin('putchar', func(INT, [param(INT)])),
  builtin('puts', func(INT, [param(CHAR_PTR)])),
  builtin('printf', func(INT, [param(CHAR_PTR)], { variadic: true })),
  builtin('malloc', func(VOID_PTR, [param(UINT)])),
  builtin('free', func(VOID, [param(VOID_PTR)])),
];

export const UNAVAILABLE = {
  scanf: 'there is no keyboard input here; set the value in the code instead',
  getchar: 'there is no keyboard input here; set the value in the code instead',
  calloc: 'use malloc and set the memory to zero with a loop',
  realloc: 'use malloc for a new block, copy, then free the old one',
  strlen: 'write a small loop that counts until \'\\0\'',
  strcpy: 'write a small loop that copies until \'\\0\'',
  strcmp: 'write a small loop that compares characters',
  memset: 'use a loop',
  memcpy: 'use a loop or a struct assignment',
  exit: 'return from main instead',
  assert: 'use an if and printf',
  rand: 'write a small generator such as x = x * 1103515245 + 12345',
};

/** Checks printf arguments against a literal format string. */
export function checkPrintf(diag, format, args, spans, at) {
  const specs = parseFormat(format).filter((p) => !p.bytes && p.conv !== '%');
  let next = 0;
  for (const spec of specs) {
    if (!spec.known) {
      diag.error(at, 'fFeEgGaA'.includes(spec.conv) && spec.conv
        ? `printf ${spec.text}: floating point is not supported`
        : `printf does not know '${spec.text}'; use %d %u %x %c %s %p or %%`);
      return;
    }
    const stars = [spec.width, spec.precision].filter((v) => v === '*').length;
    for (let k = 0; k < stars; k++) checkArg(diag, 'd', '*', args[next], spans[next++]);
    checkArg(diag, spec.conv, spec.text, args[next], spans[next++]);
  }
  if (next > args.length) diag.error(at, `printf format needs ${count(next)} but got ${args.length}`);
  if (next < args.length) diag.warn(spans[next], `printf format uses ${count(next)} but got ${args.length}`);
}

const count = (n) => `${n} value${n === 1 ? '' : 's'}`;

function checkArg(diag, conv, text, arg, at) {
  if (!arg || arg.type.kind === 'err') return;
  const { type } = arg;
  if (conv === 's') {
    if (!(isPointer(type) && type.to.kind === 'char')) {
      diag.error(at, `printf ${text} needs a string (char *), not '${typeName(type)}'`);
    }
  } else if (conv === 'p') {
    if (!isPointer(type)) diag.warn(at, `printf ${text} expects a pointer, not '${typeName(type)}'`);
  } else if (isPointer(type)) {
    diag.warn(at, `printf ${text} expects a number, not '${typeName(type)}'; use %p for an address`);
  } else if (!isInteger(type)) {
    diag.error(at, `printf ${text} needs a number, not '${typeName(type)}'`);
  }
}
