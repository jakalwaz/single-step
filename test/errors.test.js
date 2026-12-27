import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, examples } from '../engine/index.js';
import { build, inMain } from './support/helpers.js';
import { randomProgram } from './support/random-c.js';
import { randomSource } from './support/random.js';

/** [source, line, col, message] for the first error. */
const CASES = [
  ['', 1, 1, /no 'main' function/],
  ['int main(void) {', 1, 16, /never closed/],
  ['main() { return 0; }', 1, 1, /write int main\(void\)/],
  [inMain('int x = 5\nx = 6;'), 2, 10, /missing ';'/],
  [inMain('return 0'), 2, 9, /missing ';'/],
  [inMain('int count = 1; cuont = 2;'), 2, 16, /'cuont' is not declared; did you mean 'count'\?/],
  [inMain('float f;'), 2, 1, /floating point is not supported/],
  [inMain('int x = 1.5;'), 2, 9, /floating point/],
  [inMain('int (*fp)(int);'), 2, 5, /function pointers are not supported/],
  [inMain('goto end;'), 2, 1, /goto is not supported/],
  [inMain('long long x;'), 2, 1, /64 bits/],
  ['union U { int a; };', 1, 1, /unions are not supported/],
  ['#define F(x) x', 1, 1, /macros with parameters/],
  ['int f(int a) { return a; }\nint main(void) { return f(1, 2); }', 2, 25, /takes 1 argument but got 2/],
  ['int f(int a);\nint main(void) { return f(1); }', 2, 25, /declared but never defined/],
  [inMain('int x; int *p = x;'), 2, 17, /maybe you forgot &/],
  [inMain('int x; int *p = &x; x = p;'), 2, 23, /maybe you forgot \*/],
  [inMain('char *s = "a"; int *p = s;'), 2, 25, /got 'char \*' where 'int \*' is needed/],
  [inMain('int a[3]; a = 0;'), 2, 13, /arrays cannot be assigned/],
  [inMain('5 = 3;'), 2, 3, /left side of an assignment/],
  [inMain('int x; x();'), 2, 8, /not a function/],
  [inMain('struct Q q;'), 2, 10, /'struct Q' has no definition/],
  ['struct S { int a; };\nint main(void) { struct S s; s->a = 1; }', 2, 33, /use '\.'/],
  ['struct S { int a; };\nint main(void) { struct S s; s.b = 1; }', 2, 32, /no member called 'b'/],
  ['struct N { struct N n; };', 1, 21, /cannot contain itself/],
  [inMain('break;'), 2, 1, /only allowed inside a loop/],
  [inMain('int n = 5; int a[n];'), 2, 18, /must be a constant/],
  [inMain('printf("%d %d", 1);'), 2, 8, /needs 2 values but got 1/],
  [inMain('printf("%s", 5);'), 2, 14, /needs a string/],
  [inMain('scanf("%d");'), 2, 1, /not available/],
  [inMain('char *s = "abc;'), 2, 11, /never closed/],
  ['/* open', 1, 1, /comment is never closed/],
  [inMain('int x; int x;'), 2, 12, /already declared/],
  [`int main(void) { return ${'('.repeat(20000)}1${')'.repeat(20000)}; }`, 1, 1, /nested too deeply/],
  ['int a[3000000];\nint main(void) { return 0; }', 1, 1, /too big/],
  [inMain('int a[3000000];'), 1, 1, /too big/],
];

test('mistakes are reported at the right place with a specific message', () => {
  for (const [source, line, col, message] of CASES) {
    const { ok, errors, program, asm } = compile(source);
    assert.equal(ok, false, source.slice(0, 80));
    const hit = errors.find((e) => message.test(e.message));
    assert.ok(hit, `${source.slice(0, 80)}: ${JSON.stringify(errors.slice(0, 3))}`);
    assert.deepEqual([hit.line, hit.col], [line, col], hit.message);
    assert.ok(hit.length >= 1);
    assert.deepEqual([program, asm], [null, []]);
  }
});

test('several mistakes are reported together, in order', () => {
  const { errors } = compile('int f(int a) { return b; }\nint main(void) {\n  int x = y;\n  f();\n  x.z = 1;\n  return 0;\n}');
  assert.deepEqual(errors.map((e) => e.line), [1, 3, 4, 5]);
});

test('likely slips give warnings but still compile', () => {
  const { warnings } = build('int f(int x) { if (x = 2) return 1; }\nint *g(void) { int v = 1; return &v; }\nint main(void) { f(1); g(); return 0; }');
  assert.match(warnings.map((w) => w.message).join('\n'), /did you mean '=='[^]*without returning a value[^]*stops existing/);
});

test('damaged source never throws and never blames the compiler', () => {
  const sources = [...examples.map((e) => e.source), randomProgram(1), randomProgram(2)];
  const { below, pick } = randomSource(2027);
  const scraps = ['(', ')', '{', '}', ';', '*', '&', '"', "'", '[', ']', 'int', 'struct', '#', '0x', '->', ',', '=', '\\', '\0', '/*', 'case', 'sizeof', '%', '\u00e9'];
  for (let i = 0; i < 4000; i++) {
    let text = pick(sources);
    for (let n = 1 + below(4); n > 0; n--) {
      const at = below(text.length);
      const cut = below(3) ? below(8) : below(200);
      text = text.slice(0, at) + (below(2) ? pick(scraps) : '') + text.slice(at + cut);
    }
    const result = compile(text, { opt: i & 1 });
    assert.equal(result.ok, result.errors.length === 0);
    for (const e of result.errors) {
      assert.doesNotMatch(e.message, /problem of its own|undefined|NaN|\[object/, `${e.message}\n${text}`);
      assert.ok(e.line >= 1 && e.col >= 1);
    }
  }
});

test('anything that is not a string is handled too', () => {
  for (const source of [null, undefined, 42, {}]) assert.equal(compile(source).ok, false);
});
