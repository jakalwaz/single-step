// Behaviour pinned by hand from the C standard and the documented choices for undefined behaviour.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build, inMain, prints } from './support/helpers.js';

const show = (format, ...values) => inMain(`printf("${format}", ${values.join(', ')});`);
const MIN = '(-2147483647 - 1)';

test('INT_MIN and wrapping arithmetic', () => {
  prints(`int m = ${MIN}; int one = 1; int minus = -1;\n${show('%d %d %d %d %d %d', 'm', '-m', 'm - one', 'm / minus', 'm % minus', 'm / 2')}`, '-2147483648 -2147483648 2147483647 -2147483648 0 -1073741824');
  prints(show('%d %d %d', `${MIN} / -1`, `${MIN} % -1`, '2147483647 + 1'), '-2147483648 0 -2147483648');
});

test('signed and unsigned comparison, division, shifts and conversion', () => {
  prints(`int a = -1; unsigned b = 1; int s = 40;\n${show('%d %d %u %d %d %d', 'a < (int)b', 'a < b', 'a / b', '-7 / 2', '-7 % 2', '-9 >> 1')}`, '1 0 4294967295 -3 -1 -5');
  prints(`int s = 40; int a = -1; unsigned u = 5;\n${show('%d %d %u', '1 << s', 'a >> s', 'u >> s')}`, '0 -1 0');
  prints(show('%d %d %d', '(char)300', '(char)-1', `(char)200 > 0`), '44 255 1');
});

test('printf edge cases', () => {
  prints(show('%d%%|%c|%5d|%-5d|%05d|%x|%X|%s|%u', 100, 65, -42, -42, -42, 48879, 48879, '"hi"', -1), '100%|A|  -42|-42  |-0042|beef|BEEF|hi|4294967295');
  prints(inMain('int *p = NULL; printf("%p %p", p, (void *)0x1234); putchar(10); puts("");'), '(nil) 0x1234\n\n');
  prints(inMain('int n = printf("abc\\n"); printf("%d", n);'), 'abc\n4');
});

test('struct layout, alignment and sizeof', () => {
  const { symbols } = build(`struct A { char c; int i; char d; }; struct B { char x[3]; }; struct C { char c; struct A a; struct B b; int *p; };
int main(void) { struct C c; return sizeof(c); }`);
  const layout = symbols.structs.map((s) => [s.name, s.size, s.align, s.fields.map((f) => f.offset)]);
  assert.deepEqual(layout, [['struct A', 12, 4, [0, 4, 8]], ['struct B', 3, 1, [0]], ['struct C', 24, 4, [0, 4, 16, 20]]]);
  prints(`struct A { char c; int i; char d; };\n${show('%d %d %d', '(int)sizeof(struct A)', '(int)sizeof(struct A[3])', '(int)sizeof(char *)')}`, '12 36 4');
});

test('short circuit, comma, conditional and evaluation order', () => {
  prints('int n; int f(int v) { n = n * 10 + v; return v; }\nint main(void) { f(0) && f(1); f(2) || f(3); f(4), f(5); f(0) ? f(6) : f(7); printf("%d", n); return 0; }', '245' + '07');
});

test('more than one screen of code still reaches its literals', () => {
  const lines = Array.from({ length: 1500 }, (_, i) => `x = x * ${100003 + i * 7919} + ${70001 + i};`).join('\n');
  const expected = Array.from({ length: 1500 }).reduce((x, _, i) => (Math.imul(x, 100003 + i * 7919) + 70001 + i) | 0, 1);
  prints(inMain(`int x = 1;\n${lines}\nprintf("%d", x);`), String(expected));
});

test('deep expressions run out of registers without going wrong', () => {
  const nest = (n) => (n === 0 ? 'one' : `(${nest(n - 1)} + (${n} - ${nest(Math.min(n - 1, 1))}))`);
  prints(`int one = 1; int id(int x) { return x; }\n${show('%d', nest(12))}`, String(evaluate(12)));
  function evaluate(n) { return n === 0 ? 1 : evaluate(n - 1) + (n - evaluate(Math.min(n - 1, 1))); }
  const right = (n) => (n === 0 ? 'id(1)' : `(id(${n}) - ${right(n - 1)})`);
  const value = (n) => (n === 0 ? 1 : n - value(n - 1));
  prints(`int id(int x) { return x; }\n${show('%d', right(30))}`, String(value(30)));
});
