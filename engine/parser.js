import { Cursor } from './parser-core.js';
import { tokenize } from './lexer.js';
import { parseProgram } from './parse-decl.js';

/** Source -> {globals, functions, strings, structs}; problems are collected in diag. */
export function parse(source, diag) {
  const c = new Cursor(tokenize(source, diag), diag);
  parseProgram(c);
  const strings = [...c.strings.values()];
  return { globals: c.globals, functions: c.functions, strings, structs: c.structs };
}
