// Where heap boxes go. Trees hang from their root, chains run along rows,
// and everything else stays where it was allocated, so only arrows move.
// Single lists stand in a column beside the stack, which keeps arrows off the boxes.
export const CELL = 46;
export const SOCKET = 34;
const GAP = 30;
const ROW = 74;
const STEP = 66;
const TALL = 6; // boxes in one column of a list

export const widthOf = (node) => 4 + node.fields.reduce((w, f) => w + (f.pointer ? SOCKET : Math.max(CELL, 14 + f.display.length * 9)), 0);

const childrenOf = (node, byId) => node.fields.filter((f) => f.pointer).map((f) => byId.get(f.pointsTo));

function isTree(group, byId) {
  if (!group.some((n) => n.fields.filter((f) => f.pointer && f.type === `${n.type} *`).length === 2)) return false;
  const parents = group.flatMap((n) => childrenOf(n, byId)).filter(Boolean).map((n) => n.id);
  return new Set(parents).size === parents.length; // a shared child or a loop is not a tree
}

/** Left to right in sorted order, down by depth. */
function tree(group, byId, top) {
  const kids = new Set(group.flatMap((n) => childrenOf(n, byId)).filter(Boolean).map((n) => n.id));
  const spots = [];
  const pace = Math.max(...group.map(widthOf)) / 2 + 9;
  let slot = 0;
  const walk = (node, depth) => {
    if (!node || spots.some((s) => s.id === node.id)) return;
    const [left, right] = childrenOf(node, byId);
    walk(left, depth + 1);
    spots.push({ id: node.id, x: slot++ * pace, y: top + depth * ROW });
    walk(right, depth + 1);
  };
  group.filter((n) => !kids.has(n.id)).forEach((root) => { walk(root, 0); slot++; }); // a free slot keeps separate roots apart
  return spots;
}

function chains(root, byId, top) {
  const seen = new Set();
  return root.fields.flatMap((field, row) => {
    const spots = [];
    for (let node = byId.get(field.pointsTo), x = 0; node && !seen.has(node.id); node = childrenOf(node, byId)[0]) {
      seen.add(node.id);
      spots.push({ id: node.id, x, y: top + row * (ROW - 8) });
      x += widthOf(node) + GAP;
    }
    return spots;
  });
}

function shelf(nodes, width, top) {
  let [x, y] = [0, top];
  return nodes.map((node) => {
    const w = widthOf(node);
    if (x > 0 && x + w > width) { x = 0; y += ROW; }
    const spot = { id: node.id, x, y };
    x += w + GAP;
    return spot;
  });
}

function column(nodes, top) {
  const wide = Math.max(0, ...nodes.map(widthOf)) + 64;
  return nodes.map((node, i) => ({ id: node.id, x: 18 + Math.floor(i / TALL) * wide, y: top + (i % TALL) * STEP }));
}

/** nodes: heap nodes in address order; roots: nodes outside the heap. Returns Map of id to {x, y}. */
export function layoutHeap(nodes, roots, width) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const placed = new Map();
  let top = 0;
  const place = (spots) => {
    for (const s of spots) if (!placed.has(s.id)) placed.set(s.id, { x: s.x, y: s.y });
    if (spots.length) top = Math.max(...spots.map((s) => s.y)) + ROW;
  };
  for (const type of new Set(nodes.map((n) => n.type))) {
    const group = nodes.filter((n) => n.type === type && !n.lost);
    const table = roots.find((r) => r.kind === 'array' && r.fields.filter((f) => byId.get(f.pointsTo)?.type === type).length > 1);
    if (group.length && isTree(group, byId)) place(tree(group, byId, top));
    else if (table) place(chains(table, byId, top));
    const rest = group.filter((n) => !placed.has(n.id));
    place(rest.some((n) => n.fields.some((f) => f.type === `${type} *`)) ? column(rest, top) : shelf(rest, width, top));
  }
  place(shelf(nodes.filter((n) => !placed.has(n.id)), width, top));
  return placed;
}
