// C types with ARM (AAPCS) sizes. Plain char is unsigned, as on real ARM.
export const INT = { kind: 'int', size: 4, align: 4 };
export const UINT = { kind: 'uint', size: 4, align: 4 };
export const CHAR = { kind: 'char', size: 1, align: 1 };
export const VOID = { kind: 'void', size: 0, align: 1 };
/** Stands in for the type of an expression that already produced an error. */
export const ERR = { kind: 'err', size: 4, align: 4 };

export const ptr = (to) => ({ kind: 'ptr', to, size: 4, align: 4 });
export const VOID_PTR = ptr(VOID);
export const CHAR_PTR = ptr(CHAR);

export const array = (of, len) => ({
  kind: 'array', of, len, size: len === null ? 0 : of.size * len, align: of.align,
});

export const func = (ret, params, flags = {}) => ({ kind: 'func', ret, params, size: 0, align: 1, ...flags });

/** Struct types are identified by object, so a struct can refer to itself before it is complete. */
export const newStruct = (tag) => ({
  kind: 'struct', tag, alias: null, fields: [], size: 0, align: 1, complete: false,
});

export function completeStruct(struct, members) {
  let offset = 0;
  let align = 1;
  for (const m of members) {
    offset = alignUp(offset, m.type.align);
    struct.fields.push({ name: m.name, type: m.type, offset });
    offset += m.type.size;
    align = Math.max(align, m.type.align);
  }
  struct.align = align;
  struct.size = alignUp(offset, align);
  struct.complete = true;
}

export const alignUp = (n, a) => Math.ceil(n / a) * a;

export const isInteger = (t) => t.kind === 'int' || t.kind === 'uint' || t.kind === 'char';
export const isPointer = (t) => t.kind === 'ptr';
export const isScalar = (t) => isInteger(t) || isPointer(t);
export const isStruct = (t) => t.kind === 'struct';

export function isComplete(t) {
  if (t.kind === 'void' || t.kind === 'func') return false;
  if (t.kind === 'struct') return t.complete;
  if (t.kind === 'array') return t.len !== null && isComplete(t.of);
  return true;
}

export function sameType(a, b) {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'ptr') return sameType(a.to, b.to);
  if (a.kind === 'array') return sameType(a.of, b.of) && (a.len === b.len || a.len === null || b.len === null);
  if (a.kind === 'func') return sameFunction(a, b);
  return a.kind !== 'struct';
}

function sameFunction(a, b) {
  if (!sameType(a.ret, b.ret)) return false;
  if (a.unspecified || b.unspecified) return true;
  return a.params.length === b.params.length && a.params.every((p, i) => sameType(p.type, b.params[i].type));
}

/** C spelling of a type, e.g. "struct Node *", "int [3][4]", "int (*)[4]". */
export function typeName(t, inner = '') {
  switch (t.kind) {
    case 'uint': return join('unsigned', inner);
    case 'struct': return join(t.tag ? `struct ${t.tag}` : t.alias ?? 'struct (unnamed)', inner);
    case 'ptr': {
      const wrap = t.to.kind === 'array' || t.to.kind === 'func';
      return typeName(t.to, wrap ? `(*${inner})` : `*${inner}`);
    }
    case 'array': return typeName(t.of, `${inner}[${t.len ?? ''}]`);
    case 'func': return typeName(t.ret, `${inner}(${t.params.map((p) => typeName(p.type)).join(', ')})`);
    case 'err': return join('?', inner);
    default: return join(t.kind, inner);
  }
}

const join = (base, inner) => (inner ? `${base} ${inner}` : base);
