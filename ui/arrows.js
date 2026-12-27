const SVG = 'http://www.w3.org/2000/svg';

function route(a, b, { sameColumn, fromStack }) {
  if (sameColumn) { // stack to stack: out to the right and back in
    const bulge = 22 + Math.min(26, Math.abs(a.y - b.cy) / 8);
    return [`M${a.x} ${a.y}C${b.right + bulge} ${a.y} ${b.right + bulge} ${b.cy} ${b.right + 3} ${b.cy}`, [b.right + 3, b.cy, 180]];
  }
  const sides = [
    [b.left - 2, b.cy, 0, -1, 0], [b.cx, b.top - 2, 90, 0, -1],
    [b.right + 2, b.cy, 180, 1, 0], [b.cx, b.bottom + 2, 270, 0, 1],
  ];
  const [x, y, angle, nx, ny] = (fromStack ? sides.slice(0, 1) : sides).map((s) => [Math.hypot(s[0] + s[3] * 24 - a.x, s[1] + s[4] * 24 - a.y), s]).sort((p, q) => p[0] - q[0])[0][1];
  const pull = Math.max(16, Math.min(70, Math.hypot(x - a.x, y - a.y) * 0.4));
  const start = x > a.x + 6 ? [a.x + pull, a.y] : [a.x, a.y + (y > a.y + 6 ? pull : -pull)];
  return [`M${a.x} ${a.y}C${start} ${x + nx * pull} ${y + ny * pull} ${x} ${y}`, [x, y, angle]];
}

/** Draws one arrow for each [data-to] element whose target is on screen. */
export function drawArrows(canvas, svg) {
  const origin = canvas.getBoundingClientRect();
  const at = (el) => { const r = el.getBoundingClientRect(); return { left: r.left - origin.left, right: r.right - origin.left, top: r.top - origin.top, bottom: r.bottom - origin.top, cx: r.left + r.width / 2 - origin.left, cy: r.top + r.height / 2 - origin.top }; };
  const byAddress = new Map();
  for (const el of canvas.querySelectorAll('[data-a]')) {
    const key = Number(el.dataset.a);
    byAddress.set(key, [...(byAddress.get(key) ?? []), el]);
  }
  const blocks = [...canvas.querySelectorAll('[data-size]')];
  const target = (addr, whole) => {
    const found = byAddress.get(addr);
    if (found) return whole ? found[0] : found.at(-1);
    return blocks.find((b) => addr >= Number(b.dataset.a) && addr < Number(b.dataset.a) + Number(b.dataset.size));
  };
  const parts = [...canvas.querySelectorAll('[data-to]')].flatMap((from) => {
    const to = target(Number(from.dataset.to), from.dataset.whole === '1');
    if (!to) return [];
    const a = at(from);
    const b = at(to);
    const same = Boolean(from.closest('.stack')) && Boolean(to.closest('.stack')) && Math.abs(a.right - b.right) < 60;
    const [d, [x, y, angle]] = route({ x: a.cx, y: a.cy }, b, { sameColumn: same, fromStack: Boolean(from.closest('.stack')) && !to.closest('.stack') });
    const kind = [from.closest('.new') && 'new', from.classList.contains('bad') && 'bad'].filter(Boolean).join(' ');
    return [`<g class="${kind}"><path d="${d}"/><path class="tip" d="M0 0l-8-4.5v9z" transform="translate(${x} ${y}) rotate(${angle})"/></g>`];
  });
  const [w, height] = [canvas.scrollWidth, canvas.scrollHeight];
  svg.setAttribute('width', w);
  svg.setAttribute('height', height);
  svg.innerHTML = parts.join('');
}

export function arrowLayer() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.classList.add('arrows');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}
