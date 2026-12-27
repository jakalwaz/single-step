// Random C programs whose behaviour is fully defined given wrapping int arithmetic and unsigned char.
// Side effects never race with reads of the same object, so any correct compiler prints the same thing.
// fixtures/random-programs.json holds what clang's builds of these exact programs printed: changing the
// generator changes the programs, so the fixture would have to be recorded again.
import { randomSource } from './random.js';

const STRUCTS = {
  P: [['x', 'int'], ['y', 'int']],
  Q: [['c', 'char'], ['i', 'int'], ['d', 'char'], ['u', 'unsigned']],
  B: [['a', 'char'], ['b', 'char'], ['c', 'char']],
  W: [['v', 'int']],
};
const NAMES = Object.keys(STRUCTS);

const HEADER = `#include <stdio.h>
#include <stdlib.h>
struct P { int x; int y; };
struct Q { char c; int i; char d; unsigned u; };
struct B { char a, b, c; };
struct W { int v; };
struct Big { int n; struct Q q[2]; char name[5]; int m[3][2]; struct P *pp; };
struct Node { int v; struct Node *next; };
enum { E0, E1 = 5, E2 };
int ga[8] = {1, -2, 300, 70000};
int gm[3][4] = {{1, 2}, {3, 4, 5, 6}, {-7}};
char gs[8] = "hello";
struct Big gb = {3, {{1, 2, 3, 4}, {.i = 7, .u = 9}}, "wxyz", {{1, 2}, {3, 4}, {5, 6}}, 0};
int *gp = &ga[3];
struct Node *cons(int v, struct Node *n) {
  struct Node *c = (struct Node *)malloc(sizeof(struct Node));
  c->v = v; c->next = n; return c;
}
int total(struct Node *n) { return n ? n->v * 3 + total(n->next) : 17; }
int compare(const char *a, const char *b) { while (*a && *a == *b) { a++; b++; } return *a - *b; }
${NAMES.map((n) => `struct ${n} mk${n}(${STRUCTS[n].map(([f, t]) => `${t} ${f}`).join(', ')}) { struct ${n} r = {${STRUCTS[n].map((f) => f[0]).join(', ')}}; return r; }`).join('\n')}
`;

/** depth adds nesting to expressions, which exhausts the scratch registers. */
export function randomProgram(seed, depth = 0) {
  return new Generator(seed, depth).program();
}

class Generator {
  constructor(seed, depth) {
    Object.assign(this, randomSource(seed));
    this.depth = depth;
    this.count = 0;
    this.pure = [];
    this.impure = [];
    this.globals = [];
  }

  name(prefix) { return `${prefix}${this.count++}`; }

  type() { return this.pick(['int', 'int', 'int', 'unsigned', 'char']); }

  literal() {
    switch (this.below(7)) {
      case 0: return String(this.below(10));
      case 1: return String(this.below(300));
      case 2: return String(this.below(100000));
      case 3: return `-${1 + this.below(1000)}`;
      case 4: return `0x${this.word().toString(16)}`;
      case 5: return this.pick(["'a'", "'Z'", "'\\n'", "'\\0'", "'\\x7f'"]);
      default: return this.pick(['2147483647', '(-2147483647-1)', '4294967295u', '256', '255', '4095', '4096', '65535', '-1']);
    }
  }

  // env: {scalars: [{text, type, local, fixed}], arrays: [{text, size}], structs: [{text, tag}], calls, loop}

  atom(env) {
    const k = this.below(10);
    if (k < 6 && env.scalars.length) return this.pick(env.scalars).text;
    if (k < 8 && env.arrays.length) {
      const a = this.pick(env.arrays);
      return `${a.text}[${this.below(a.size)}]`;
    }
    return k === 8 ? this.pick(['E1', 'E2', 'sizeof(struct Q)', '(int)sizeof(struct Big)', 'sizeof(int *)']) : this.literal();
  }

  expr(env, d) {
    if (d <= 0) return this.atom(env);
    const x = () => this.expr(env, d - 1);
    const k = this.below(20);
    if (k < 6) return `(${x()} ${this.pick(['+', '-', '*', '&', '|', '^'])} ${x()})`;
    if (k < 8) return `(${x()} ${this.pick(['<<', '>>'])} (${x()} & 31))`;
    if (k === 8) return `(${x()} ${this.pick(['/', '%'])} ((${x()} & 1023) + 1))`;
    if (k === 9) return `((unsigned)${x()} ${this.pick(['/', '%'])} (${x()} | 1u))`;
    if (k < 12) return `(${x()} ${this.pick(['<', '<=', '>', '>=', '==', '!='])} ${x()})`;
    if (k === 12) return `(${x()} ${this.pick(['&&', '||'])} ${x()})`;
    if (k === 13) return `(${x()} ? ${x()} : ${x()})`;
    if (k === 14) return `${this.pick(['-', '~', '!'])}(${x()})`;
    if (k === 15) return `(${this.type()})(${x()})`;
    if (k === 16 && env.arrays.length) return this.element(env, d - 1);
    if (k < 19 && this.pure.length && env.calls > 0) {
      env.calls--;
      return this.call(env, this.pick(this.pure), d - 1);
    }
    return this.atom(env);
  }

  element(env, d) {
    const a = this.pick(env.arrays);
    return `${a.text}[(${this.expr(env, d)}) & ${a.size - 1}]`;
  }

  structValue(env, tag, d) {
    const same = env.structs.filter((s) => s.tag === tag);
    if (same.length && this.chance(0.7)) return this.pick(same).text;
    return `mk${tag}(${STRUCTS[tag].map(() => this.expr(env, Math.min(d, 1))).join(', ')})`;
  }

  call(env, f, d) {
    const args = f.params.map((p) => (p.tag ? this.structValue(env, p.tag, d) : this.expr(env, d)));
    return `${f.name}(${args.join(', ')})${f.tag ? `.${this.pick(STRUCTS[f.tag])[0]}` : ''}`;
  }

  /** An expression with a fresh allowance of calls. */
  fresh(env, d = 2, calls = 2) {
    return this.expr({ ...env, calls: calls && calls + this.depth }, d + this.depth);
  }

  statement(env, d, pad) {
    const target = this.pick(env.scalars.filter((v) => !v.fixed)).text;
    const kind = this.below(24);
    if (d > 0 && kind >= 18) return this.control(env, d, pad);
    switch (kind) {
      case 0: case 1: return `${pad}${target} ${this.pick(['+=', '-=', '*=', '&=', '|=', '^='])} ${this.fresh(env)};\n`;
      case 2: return `${pad}${target} ${this.pick(['<<=', '>>='])} (${this.fresh(env, 1)} & 31);\n`;
      case 3: return `${pad}${target} ${this.pick(['/=', '%='])} ((${this.fresh(env, 1)} & 255) + 1);\n`;
      case 4: return `${pad}${this.pick(['++', '--'])}${target};\n`;
      case 5: return `${pad}${this.element(env, 1)} ${this.pick(['=', '+=', '^='])} ${this.fresh(env)};\n`;
      case 6: return `${pad}${this.element(env, 1)}${this.pick(['++', '--'])};\n`;
      case 7: case 8: return this.sideEffect(env, pad) ?? `${pad}${target}--;\n`;
      case 9: return this.structAssignment(env, pad) ?? `${pad}${target}++;\n`;
      case 10: return this.impureCall(env, pad) ?? `${pad}${target} = ${this.fresh(env)};\n`;
      case 11: if (env.loop) return `${pad}if (${this.fresh(env, 1)}) ${this.pick(['break', 'continue'])};\n`;
      // falls through
      default: return `${pad}${target} = ${this.fresh(env, 3)};\n`;
    }
  }

  /** Nested ++, -- and assignments, with both variables kept out of the rest of the expression. */
  sideEffect(env, pad) {
    const own = env.scalars.filter((v) => !v.fixed && !v.aliased);
    if (own.length < 2) return null;
    const a = this.pick(own);
    const b = this.pick(own.filter((v) => v !== a));
    const rest = { ...env, scalars: env.scalars.filter((v) => v !== a && v !== b), arrays: [], calls: 0 };
    const inner = this.pick([
      `${b.text}${this.pick(['++', '--'])}`, `${this.pick(['++', '--'])}${b.text}`, `(${b.text} = ${this.expr(rest, 2)})`,
      `(${b.text} += ${this.expr(rest, 1)})`, `(${b.text} = ${this.expr(rest, 1)}, ${b.text})`,
    ]);
    return `${pad}${a.text} = ${inner} ${this.pick(['+', '-', '^'])} ${this.expr(rest, 2)};\n`;
  }

  structAssignment(env, pad) {
    if (!env.structs.length) return null;
    const target = this.pick(env.structs);
    return `${pad}${target.text} = ${this.structValue({ ...env, calls: 0 }, target.tag, 1)};\n`;
  }

  impureCall(env, pad) {
    const own = env.scalars.filter((v) => v.local && !v.fixed);
    if (!env.main || !own.length) return null;
    return `${pad}${this.pick(own).text} = ${this.call({ ...env, calls: 0 }, this.pick(this.impure), 1)};\n`;
  }

  control(env, d, pad) {
    const kind = this.below(6);
    const inner = `${pad}  `;
    if (kind < 2) {
      const otherwise = this.chance(0.5) ? ` else {\n${this.block(env, d - 1, inner)}${pad}}` : '';
      return `${pad}if (${this.fresh(env)}) {\n${this.block(env, d - 1, inner)}${pad}}${otherwise}\n`;
    }
    if (kind === 2) return this.switchStatement(env, d, pad);
    const i = this.name('i');
    const n = 1 + this.below(5);
    const body = this.block({ ...env, loop: true, scalars: [...env.scalars, { text: i, type: 'int', fixed: true }] }, d - 1, inner);
    if (kind === 3) return `${pad}for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n${body}${pad}}\n`;
    if (kind === 4) return `${pad}{ int ${i} = ${n}; while (${i}-- > 0) {\n${body}${pad}} }\n`;
    return `${pad}{ int ${i} = 0; do {\n${body}${pad}} while (++${i} < ${n}); }\n`;
  }

  switchStatement(env, d, pad) {
    const cases = [0, 1, 2].map((v) => {
      const stop = this.chance(0.7) ? `${pad}  break;\n` : '';
      return `${pad}case ${v}:\n${this.statement({ ...env, loop: false }, d - 1, `${pad}  `)}${stop}`;
    });
    return `${pad}switch (${this.fresh(env, 1)} & 3) {\n${cases.join('')}${pad}default:\n${this.statement({ ...env, loop: false }, 0, `${pad}  `)}${pad}}\n`;
  }

  block(env, d, pad) {
    let text = '';
    const scalars = [...env.scalars];
    if (this.chance(0.3)) {
      const v = this.name('v');
      const type = this.type();
      text += `${pad}${type} ${v} = ${this.fresh(env)};\n`;
      scalars.push({ text: v, type, local: true });
    }
    for (let n = 1 + this.below(3); n > 0; n--) text += this.statement({ ...env, scalars }, d, pad);
    return text;
  }

  parameters(count) {
    return Array.from({ length: count }, () => (this.chance(0.2)
      ? { name: this.name('s'), tag: this.pick(NAMES) }
      : { name: this.name('p'), type: this.type() }));
  }

  /** Pure functions touch only their own frame; impure ones also use the globals. */
  addFunction(pure, count) {
    const params = this.parameters(count);
    const tag = this.chance(0.2) ? this.pick(NAMES) : null;
    const env = { scalars: [], arrays: [], structs: [], calls: 0 };
    for (const p of params) {
      if (!p.tag) env.scalars.push({ text: p.name, type: p.type, local: true });
      else env.structs.push({ text: p.name, tag: p.tag });
    }
    let body = this.locals(env);
    if (!pure) this.useGlobals(env);
    for (let n = 3 + this.below(4); n > 0; n--) body += this.statement(env, 2, '  ');
    const result = tag ? this.structValue({ ...env, calls: 0 }, tag, 1) : this.fresh(env, 2, 1);
    const list = params.map((p) => (p.tag ? `struct ${p.tag} ${p.name}` : `${p.type} ${p.name}`)).join(', ') || 'void';
    const name = this.name(pure ? 'f' : 'h');
    (pure ? this.pure : this.impure).push({ name, params, tag });
    return `${tag ? `struct ${tag}` : this.type()} ${name}(${list}) {\n${body}  return ${result};\n}\n`;
  }

  locals(env) {
    let text = '';
    for (let n = 2 + this.below(3); n > 0; n--) {
      const v = this.name('v');
      const type = this.type();
      text += `  ${type} ${v} = ${this.fresh(env, 2, 1)};\n`;
      env.scalars.push({ text: v, type, local: true });
    }
    const a = this.name('a');
    text += `  ${this.type()} ${a}[4] = {${this.fresh(env, 1, 0)}, ${this.fresh(env, 1, 0)}};\n`;
    env.arrays.push({ text: a, size: 4 });
    if (this.chance(0.4)) text += this.pointerTo(env);
    if (this.chance(0.3)) {
      const s = this.name('s');
      const q = this.name('q');
      text += `  struct Q ${s} = ${this.structValue({ ...env, calls: 0 }, 'Q', 1)};\n  struct Q *${q} = &${s};\n`;
      for (const [f, type] of STRUCTS.Q) env.scalars.push({ text: `${q}->${f}`, type, local: true });
    }
    return text;
  }

  /** Replaces one variable by access through a pointer to it. */
  pointerTo(env) {
    const v = this.pick(env.scalars.filter((x) => x.local));
    const q = this.name('q');
    env.scalars.splice(env.scalars.indexOf(v), 1, { ...v, text: `(*${q})` });
    return `  ${v.type} *${q} = &${v.text};\n`;
  }

  useGlobals(env) {
    env.scalars.push(...this.globals, { text: 'gb.q[1].i', type: 'int' }, { text: 'gb.m[2][1]', type: 'int' }, { text: 'gp[2]', type: 'int', aliased: true });
    env.arrays.push({ text: 'ga', size: 8 }, { text: 'gs', size: 8 }, { text: `gm[${this.below(3)}]`, size: 4 });
  }

  program() {
    let text = HEADER;
    for (let i = 0; i < 4; i++) {
      const g = { text: this.name('g'), type: this.type() };
      text += `${g.type} ${g.text} = ${this.literal()};\n`;
      this.globals.push(g);
    }
    text += this.addFunction(true, this.below(4));
    text += this.addFunction(true, 5 + this.below(3));
    text += this.addFunction(true, this.below(4));
    text += this.addFunction(false, this.below(4));
    text += this.addFunction(false, 3 + this.below(4));
    return text + this.main();
  }

  main() {
    const env = { scalars: [], arrays: [{ text: 'ga', size: 8 }], structs: [], calls: 0, main: true };
    let text = `int main(void) {\n${this.locals(env)}`;
    text += '  int big[16] = {5, -6};\n  struct Q pair[2] = {{1, 2, 3, 4}, {5}};\n  struct Big copy = gb;\n  int *walk = big + 2;\n  int **pp = &walk;\n';
    env.arrays.push({ text: 'big', size: 16 }, { text: 'walk', size: 8 }, { text: '(*pp)', size: 4 });
    env.structs.push({ text: 'pair[0]', tag: 'Q' }, { text: 'pair[1]', tag: 'Q' }, { text: 'copy.q[1]', tag: 'Q' });
    env.scalars.push({ text: 'copy.n', type: 'int', local: true }, { text: 'pair[1].d', type: 'char', local: true }, { text: '(**pp)', type: 'int', local: true });
    for (let n = 7 + this.below(6); n > 0; n--) {
      text += this.statement(env, 2, '  ');
      if (this.chance(0.4)) text += `  printf("%d %u %x\\n", ${this.pick(env.scalars).text}, ${this.fresh(env)}, ${this.fresh(env, 1, 0)});\n`;
    }
    text += `  struct Node *list = NULL;\n  for (int i = 0; i < ${2 + this.below(6)}; i++) list = cons(${this.fresh(env, 1, 0)} + i, list);\n`;
    const shown = [...env.scalars, ...this.globals].map((v) => `  printf("%d ", ${v.text});\n`).join('');
    return `${text}${shown}${EPILOGUE}  return ${this.fresh(env, 1, 0)} & 127;\n}\n`;
  }
}

const EPILOGUE = `  printf("list %d\\n", total(list));
  while (list) { struct Node *n = list->next; free(list); list = n; }
  char buf[] = "abc";
  char *s = buf;
  while (*s) *s++ += 1;
  printf("%s %d %d\\n", buf, (int)(s - buf), compare(buf, "bcd") > 0);
  copy.q[0] = pair[1];
  printf("%d %d %d %u %s|\\n", copy.n, copy.q[0].c, copy.q[1].i, copy.q[0].u, copy.name);
  for (int i = 0; i < 16; i++) printf("%d ", big[i]);
  for (int i = 0; i < 8; i++) printf("%d %c,", ga[i], gs[i] & 63 | 64);
  for (int i = 0; i < 3; i++) for (int j = 0; j < 4; j++) printf("%08x%c", gm[i][j], j == 3 ? '\\n' : ' ');
  for (int i = 0; i < 2; i++) printf("%d %d %d %u\\n", pair[i].c, pair[i].i, pair[i].d, pair[i].u);
  printf("%d %d %d\\n", gb.q[1].i, gb.m[2][1], *gp);
`;
