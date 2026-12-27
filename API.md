# Single Step engine API

Field changes since first publication: none.

```js
import { compile, createMachine, examples, DEFAULT_CACHE, REG_NAMES } from './engine/index.js';
```

All addresses are plain unsigned numbers. Lines and columns are 1-based. All views return fresh plain objects.
Samples below are real output from the linked-list example, paused in `push` at step 60.

## compile(source, { opt: 0 | 1 })

Returns `{ ok, errors, warnings, asm, symbols, program }`. Never throws. When `ok` is false, `asm` is `[]` and `program` is `null`.

```js
errors / warnings: [{ line: 3, col: 3, length: 5, message: "'cuont' is not declared; did you mean 'count'?" }]
```

`asm` rows, in address order:

```js
{ addr: 32876, word: 167772170, text: 'BEQ .Lendwhile2', line: 18, label: '', comment: '', stmt: false, target: 32924 }
{ addr: 32776, word: 3912058880, text: 'PUSH {fp, lr}', line: 9, label: 'push', comment: 'save caller state', stmt: false }
{ addr: 33012, word: 524288, text: '.word 0x00080000', line: 0, label: '', comment: 'address of "%d -> "', stmt: false, data: true }
```

- `line` is 0 for startup code and literal-pool words. `label` is `''` when there is none.
- `stmt` is true on the first instruction of a C statement; those lines can hold a breakpoint.
- `target` is present on branches and on literal loads (`LDR r0, [pc, #40]`). `data` is present only on pool words.

`symbols`:

```js
globals:   [{ name: 'table', type: 'struct Entry *[5]', addr: 1048576, size: 20, owner: null }]   // owner: function name for static locals
functions: [{ name: 'push', addr: 32776, end: 32844, line: 9, endLine: 14, returnType: 'struct Node *',
              params: [{ name: 'head', type: 'struct Node *', where: '[fp, #-4]' }],
              locals: [{ name: 'node', type: 'struct Node *', where: '[fp, #-12]', line: 10 }] }]   // where is e.g. 'r4' for O1 register variables
structs:   [{ name: 'struct Node', size: 8, align: 4, fields: [{ name: 'next', type: 'struct Node *', offset: 4, size: 4 }] }]
```

`program` is opaque; pass it to `createMachine`.

## createMachine(program, { cache, pipeline })

- `cache`: `{ size, line, ways }` in bytes, powers of two (default 1024, 16, 2), or `false`. Bad values throw `RangeError`.
- `pipeline`: `{ forwarding: true | false }` (default true), or `false`.
- To change either, create a new machine and `seek(old.index)`. Results never depend on them.

### Position (properties)

| name | meaning |
|---|---|
| `index` | instructions executed so far |
| `length` | highest index reached so far |
| `done` | at the final state (exited or trapped) |
| `trap` | `null`, or `{ kind, message, addr, line, pc }` |
| `exitCode` | result of `main` when it has exited, else `null` |
| `regs` | `Uint32Array(16)` copy; `regs[15]` is the next instruction's address |
| `flags` | `{ n, z, c, v }`, each 0 or 1 |
| `pc`, `line`, `callDepth` | `line` is `null` in startup code; depth is 1 in `main` |
| `output` | all stdout text as of this step |
| `segments` | `[{ name, start, end, size, access, used? }]` for text, rodata, data, heap, stack |

Trap sample. The trapping instruction does not count as a step, so `index` and `pc` stay on it:

```js
{ kind: 'use-after-free', message: 'Use after free: tried to read 4 bytes at 0x00400014, but that block has already been freed.', addr: 4194324, line: 17, pc: 32872 }
```

Kinds: `null-pointer`, `out-of-segment`, `read-only`, `unaligned`, `stack-overflow`, `heap-out-of-bounds`, `use-after-free`,
`double-free`, `bad-free`, `divide-by-zero`, `bad-jump`, `output-limit`, `bad-instruction`, `step-limit`.
A trap is known only once its step has been tried: a fresh machine that seeks exactly to that index shows `trap: null` until the next forward move.
`step-limit` is only a pause: `done` stays false, and the next move clears it.

### Moving

| call | returns | meaning |
|---|---|---|
| `step()` / `back()` | boolean moved | one instruction |
| `seek(n)` | index reached | any index, in either direction; stops at the end of the program. No step limit, so keep n within `length` for endless loops |
| `runToEnd({ maxSteps })` | `{ index, done, trap }` | default 5,000,000 more steps |
| `nextLine()` / `prevLine()` | boolean | next or previous statement on another line, entering calls |
| `stepOver()` / `stepBackOver()` | boolean | same, but calls are one move |
| `stepOut()` | boolean | to just after the return into the caller |
| `runToLine(lines)` | boolean hit | **forward run-until-line**; a number or an iterable of numbers (all breakpoints) |
| `runBackToLine(lines)` | boolean hit | **reverse run-until-line**; goes to step 0 when there is none |

Forward moves return false when the program ended first; check `trap`. They accept `{ maxSteps }` as the last argument.

### Last step

```js
lastWrites: { registers: [{ reg: 'r0', index: 0, before: 0, after: 8 }],
              memory: [{ addr: 4194340, size: 4, before: 0, after: 4194320 }],
              flags: null }                       // or { before: {n,z,c,v}, after: {n,z,c,v} } when they changed
lastAccess: [{ addr: 4194340, size: 4, write: true, value: 4194320, hit: true }]   // ARRAY: PUSH and POP make several
```

`pc` is not listed in `registers`. `memory` includes allocator headers written by malloc and free. `hit` is `null` without a cache.

### Memory

`readByte(addr)`, `readWord(addr)`: number, or `null` when unmapped. They never trap.

### frames(), globals()

`frames()` is the call stack, innermost first. It is `[]` in startup code.

```js
{ fn: 'push', fp: 2147418080, sp: 2147418064, pc: 32832, line: 13, settled: true, vars: [
  { name: 'node',  type: 'struct Node *', addr: 2147418068, value: 4194336, display: '0x00400020', target: 4194336 },
  { name: 'value', type: 'int', addr: 2147418072, value: 20, display: '20' } ] }
```

- For outer frames, `line` and `pc` are those of the pending call.
- `settled` is false during the prologue; `vars` then holds just the parameters, read from r0-r3 or the caller's stack.
- A variable has `addr`, or `reg: 'r4'` instead when it lives in a register.
- Pointers: `target` is the address, or `null` for NULL and for addresses outside every segment. A readable `char *` also has `text: '"hello"'`.
- Structs: `value: null`, `fields: [same shape]`. Arrays: `value: null`, `elements: [same shape]` (first 64), `truncated`.
- char `display`: `'a' (97)`. char array `display`: `"hello"` with quotes.

`globals()` returns the same variable shape plus `owner` (function name for static locals, else `null`).

### heap()

```js
[{ addr: 4194320, size: 8, capacity: 8, free: false, type: 'struct Node', line: 10 }]
```

Blocks in address order, 8 header bytes before each `addr`. `size` is what was requested (for free blocks, the capacity).
`type` and `line` describe the malloc call, and are `null` when free (or type unknown).

### graph()

`{ nodes, edges, truncated }`. Roots are variables that are pointers, structs, or arrays of those; other objects appear when pointed to.

```js
node: { id: 'm400020', addr: 4194336, kind: 'struct', type: 'struct Node', region: 'heap', name: null, fn: null, size: 8, freed: false,
        fields: [{ name: 'value', type: 'int', offset: 0, display: '20', pointsTo: null },
                 { name: 'next', type: 'struct Node *', offset: 4, display: '0x00400010', pointsTo: 'm400010', pointer: 'ok' }] }
edge: { from: 'm400020', to: 'm400010', field: 'next', offset: 0, dangling: false }
```

- `region`: `stack`, `heap`, `data`, `rodata` or `register` (then `addr` is `null`). Ids are stable while an object exists.
- `name` and `fn` are set for variables. A plain pointer variable is `kind: 'scalar'` with one field named `''`.
- Nested members are flattened: `pos.x`, `[2].next`. A char array is one field showing its string.
- `pointer` (pointer fields only): `ok`, `null`, `dangling` (into freed memory) or `invalid`.
- `edge.offset` is the byte offset into the target, for pointers into the middle of an object.

### cacheState()

`null` when disabled.

```js
{ config: { size: 1024, line: 16, ways: 2, sets: 32 }, hits: 33, misses: 5, accesses: 38, hitRate: 0.868, writebacks: 0,
  byRegion: { stack: { hits: 31, misses: 3 }, heap: { hits: 2, misses: 2 }, data: {...}, rodata: {...}, text: {...} },
  sets: [[{ way: 0, valid: true, dirty: false, tag: 131072, addr: 4194304, age: 0 }, { way: 1, ... }], ...],   // age 0 = most recent; null if invalid
  last: [{ addr: 4194340, write: true, hit: true, set: 2, way: 0, evicted: null }] }                          // accesses of the last step
```

`addr` in a line is the first address it holds. Literal-pool loads count under `text`. Memory touched inside printf, malloc and free is not counted.

### pipelineWindow(n = 16), pipelineTotals()

`null` when disabled. Rows cover about `n` instructions, half before and half after the next one to run.

```js
{ forwarding: true, instructions: 60, cycles: 86, cpi: 1.433, stalls: { data: 7, flush: 11, memory: 4 },
  firstCycle: 80, lastCycle: 88,
  rows: [{ index: 59, addr: 32828, text: 'STR r0, [r1, #4]', line: 12, current: false, flushed: false,
           stages: { IF: 81, ID: 82, EX: 84, MEM: 85, WB: 86 },
           cells: ['', 'IF', 'ID', 'ID', 'EX', 'MEM', 'WB', '', ''],
           stalls: { data: 1, flush: 0, memory: 0 }, waitingFor: 'r1' }] }
```

- `cells[i]` is cycle `firstCycle + i`. A repeated stage name means the instruction is waiting there.
- `current` marks the next instruction to run. The totals count only instructions already executed.
- `flushed: true` rows are wrong-path fetches thrown away after a taken branch; their `index`, `stages`, `stalls` and `waitingFor` are `null`.
- `cycles = instructions + 4 + stalls.data + stalls.flush + stalls.memory`. `memory` is PUSH/POP moving one word per cycle.
- `pipelineTotals()` returns just the first line (cheap; use it while playing).

## examples

`[{ id, title, blurb, source }]`: swap, recursion, bubble-sort, linked-list, bst, matrix-cache, string-reverse, overrun, use-after-free, hash-table.
