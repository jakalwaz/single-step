// Token cursor and scopes shared by the parser modules.
import { Diagnostics, closestName } from './diagnostics.js';
import { BUILTINS } from './builtins.js';
import { CHAR, ERR, INT, UINT, array } from './types.js';

const BUILTIN_TYPEDEFS = {
  size_t: UINT, uint32_t: UINT, int32_t: INT, uint8_t: CHAR, bool: INT, uintptr_t: UINT,
};

export class Cursor {
  constructor(tokens, diag = new Diagnostics()) {
    this.tokens = tokens;
    this.pos = 0;
    this.diag = diag;
    this.globals = [];
    this.functions = [];
    this.strings = new Map();
    this.structs = [];
    this.calls = [];
    this.fn = null;
    const outer = new Map(BUILTINS.map((b) => [b.name, { ...b }]));
    for (const [name, type] of Object.entries(BUILTIN_TYPEDEFS)) outer.set(name, { kind: 'typedef', name, type });
    outer.set('true', { kind: 'const', name: 'true', value: 1 });
    outer.set('false', { kind: 'const', name: 'false', value: 0 });
    this.scopes = [{ names: outer, tags: new Map() }];
    this.enterScope();
  }

  get tok() { return this.tokens[this.pos]; }

  peek(n = 1) { return this.tokens[Math.min(this.pos + n, this.tokens.length - 1)]; }

  advance() {
    const token = this.tok;
    if (token.kind !== 'eof') this.pos++;
    return token;
  }

  is(text) { return this.tok.text === text && (this.tok.kind === 'op' || this.tok.kind === 'kw'); }

  accept(text) { return this.is(text) ? this.advance() : null; }

  expect(text, context) {
    const token = this.accept(text);
    if (token) return token;
    const found = this.tok.kind === 'eof' ? 'the end of the file' : `'${this.tok.text}'`;
    return this.diag.fatal(this.tok, `expected '${text}' ${context} but found ${found}`);
  }

  /** A missing semicolon is reported where it belongs: right after the previous token. */
  expectSemicolon(context) {
    if (this.accept(';')) return;
    const prev = this.tokens[Math.max(0, this.pos - 1)];
    const at = { line: prev.line, col: prev.col + prev.length, length: 1 };
    const message = `missing ';' after ${context}`;
    if (this.tok.line !== prev.line || this.is('}')) this.diag.error(at, message);
    else this.diag.fatal(at, message);
  }

  enterScope() { this.scopes.push({ names: new Map(), tags: new Map() }); }

  leaveScope() { return this.scopes.pop(); }

  get atGlobalScope() { return this.scopes.length === 2; }

  lookup(name, space = 'names') {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i][space].get(name);
      if (found) return found;
    }
    return null;
  }

  declare(entry, at) {
    const { names } = this.scopes.at(-1);
    const old = names.get(entry.name);
    if (old && old.type !== ERR) this.diag.error(at, `'${entry.name}' is already declared in this scope${old.line ? ` (line ${old.line})` : ''}`);
    names.set(entry.name, entry);
    return entry;
  }

  suggest(name) {
    const known = this.scopes.flatMap((s) => [...s.names.keys()]);
    const close = closestName(name, known);
    return close ? `; did you mean '${close}'?` : '';
  }

  /** String literals become read-only global char arrays; identical ones are shared. */
  string(bytes) {
    const key = bytes.join();
    const known = this.strings.get(key);
    if (known) return known;
    const sym = {
      kind: 'global', name: null, label: `.LC${this.strings.size}`, type: array(CHAR, bytes.length + 1), bytes: [...bytes, 0], readonly: true,
    };
    this.strings.set(key, sym);
    return sym;
  }

  /** Skips to a likely statement boundary after an error. */
  synchronize() {
    let depth = 0;
    while (this.tok.kind !== 'eof') {
      if (this.is('{')) depth++;
      if (this.is('}')) {
        if (depth === 0) return;
        depth--;
        if (depth === 0) return void this.advance();
      }
      const done = this.is(';') && depth === 0;
      this.advance();
      if (done) return;
    }
  }
}
