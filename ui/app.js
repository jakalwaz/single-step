import { compile, createMachine, examples, DEFAULT_CACHE } from '../engine/index.js';
import { $, count, h, put } from './html.js';
import { createAsm } from './asm.js';
import { createEditor } from './editor.js';
import { createMemory } from './memory.js';
import { drawCache } from './cache.js';
import { drawPipeline } from './pipeline.js';
import { drawRegisters } from './registers.js';
import { LIMIT, drawSkyline, profileRun } from './timeline.js';
import { pack, unpack } from './share.js';

const SAVED = 'single-step';
const PAUSE = '<svg viewBox="0 0 20 20"><path d="M5 4h4v12H5zM11 4h4v12h-4z"/></svg>';
const PLAY = '<svg viewBox="0 0 20 20"><path d="M6 3l11 7-11 7z"/></svg>';
// How far into each example to open, so the first thing you see is the interesting part.
const OPEN_AT = { swap: 0.75, recursion: 0.12, 'bubble-sort': 0.45, 'linked-list': 0.62, bst: 0.55, 'matrix-cache': 0.3, 'string-reverse': 0.45, overrun: 0.86, 'use-after-free': 1, 'hash-table': 0.7 };

let state = { source: '', opt: 0, example: '', compiled: null, machine: null, profile: null, breaks: new Set(), cache: { ...DEFAULT_CACHE }, pipeline: { forwarding: true }, playing: false, unit: 'line', lower: 'registers' };
const set = (change) => { state = { ...state, ...change }; };
const memory = createMemory();
const asm = createAsm({ onPick: runToAddress });
const editor = createEditor({ onEdit: edited, onBreak: toggleBreak });
let stopProfile = () => {};
let timer = 0;

// ---- compiling ----

function load({ source, opt = state.opt, example = '', at = null }) {
  editor.set(source);
  $('example').value = example;
  document.querySelector(`[name=opt][value="${opt}"]`).checked = true;
  build({ source, opt, example, breaks: new Set() }, at);
}

/** at: null for the start, a step number, or a fraction of the run below or equal to 1 as {part}. */
function build(change, at) {
  stopProfile();
  pause();
  set({ ...change, profile: null });
  const compiled = compile(state.source, { opt: state.opt });
  set({ compiled, machine: compiled.ok ? createMachine(compiled.program, state) : null });
  memory.forget();
  document.body.classList.toggle('broken', !compiled.ok);
  if (!compiled.ok) { drawSkyline(null); draw(); return; }
  asm.load(compiled.asm);
  state.machine.nextLine();
  if (Number.isInteger(at)) state.machine.seek(Math.min(at, LIMIT));
  draw();
  stopProfile = profileRun(compiled, state.cache, (profile) => {
    set({ profile });
    if (at?.part) { state.machine.seek(Math.round(profile.total * at.part)); if (at.part < 1) settle(); memory.forget(); }
    drawSkyline(profile);
    draw();
  });
}

/** Moves on to the next whole C line whose variables are all in place. */
function settle() {
  for (let i = 0; i < 6 && state.machine.nextLine(); i++) if (state.machine.frames()[0]?.settled) return;
}

function edited(source) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try { localStorage.setItem(SAVED, source); } catch { /* storage full or blocked: the link still works */ }
    $('example').value = '';
    build({ source, example: '' }, null);
  }, 350);
}

/** New cache or pipeline settings: same program, same place. */
function rebuild(change) {
  const at = state.machine.index;
  set(change);
  set({ machine: createMachine(state.compiled.program, state) });
  state.machine.seek(at);
  draw();
  stopProfile();
  stopProfile = profileRun(state.compiled, state.cache, (profile) => { set({ profile }); drawSkyline(profile); draw(); });
}

// ---- moving ----

const total = () => state.profile?.total ?? LIMIT;
const forward = () => (state.unit === 'line' ? state.machine.nextLine({ maxSteps: LIMIT }) : state.machine.step());
const backward = () => (state.unit === 'line' ? state.machine.prevLine() : state.machine.back());

function move(action) {
  if (!state.machine) return;
  pause();
  action(state.machine);
  draw({ smooth: true });
}
const jump = {
  first: (m) => (state.breaks.size ? m.runBackToLine(state.breaks) : m.seek(0)),
  last: (m) => (state.breaks.size ? m.runToLine(state.breaks, { maxSteps: LIMIT }) : m.seek(total())),
};

function runToAddress(addr) {
  move((m) => {
    const from = m.index;
    do { if (!m.step()) break; } while (m.pc !== addr && m.index < total());
    if (m.pc !== addr) m.seek(from); // it never runs again: stay put
  });
}

function toggleBreak(line) {
  const breaks = new Set(state.breaks);
  if (!breaks.delete(line)) breaks.add(line);
  set({ breaks });
  draw();
}

const perSecond = () => 0.5 * 10 ** ($('speed').value / 25);
let [owed, then] = [0, 0];

function tick(now) {
  if (!state.playing) return;
  owed = Math.min(owed + ((now - then) / 1000) * perSecond(), 5000);
  then = now;
  const until = now + 14;
  let moved = 0;
  while (owed >= 1) {
    owed--;
    moved++;
    if (!forward() || state.machine.done) { pause(); break; }
    if (state.breaks.size && state.breaks.has(state.machine.line) && state.machine.atStatement) { pause(); break; }
    if (moved % 32 === 0 && performance.now() > until) { owed = 0; break; }
  }
  if (moved) draw({ smooth: perSecond() < 6 });
  requestAnimationFrame(tick);
}
function pause() { set({ playing: false }); $('play').innerHTML = PLAY; name('play', 'Play'); }
function play() {
  if (!state.machine) return;
  if (state.playing) { pause(); return; }
  if (state.machine.done) { state.machine.seek(0); state.machine.nextLine(); }
  set({ playing: true });
  $('play').innerHTML = PAUSE;
  name('play', 'Pause');
  [owed, then] = [1, performance.now()];
  requestAnimationFrame(tick);
}

// ---- drawing ----

const name = (id, text) => { $(id).setAttribute('aria-label', text); $(id).title = text; };

function problem() {
  const { compiled, machine, profile } = state;
  if (!compiled.ok) return h`${compiled.errors.slice(0, 4).map((e) => h`<button type="button" data-go="${e.line}:${e.col}"><b>Line ${e.line}</b> ${e.message}</button>`)}`;
  if (machine.trap && machine.trap.kind !== 'step-limit') return h`<p><b>Stopped at line ${machine.trap.line}.</b> ${machine.trap.message}</p>`;
  if (profile && !profile.ended) return h`<p>Still running after ${count(LIMIT)} instructions, so the picture stops there. Is a loop missing its end?</p>`;
  return '';
}

function draw({ smooth = false } = {}) {
  const { compiled, machine, breaks, profile } = state;
  const stops = new Set(compiled.asm.filter((r) => r.stmt).map((r) => r.line));
  editor.mark({ line: machine?.trap?.line ?? machine?.line ?? null, breaks, stops, errors: compiled.errors });
  const message = problem();
  $('problem').hidden = !message;
  put($('problem'), message);
  if (!machine) { $('where').textContent = 'Fix the code to run it'; return; }
  asm.draw(machine);
  if (visible('memory')) memory.draw(machine, { smooth });
  if (visible('registers')) drawRegisters(machine);
  if (visible('cache')) drawCache(machine, profile);
  if (visible('pipeline')) drawPipeline(machine);
  if (put($('output'), machine.output || h`<span class="none">Nothing printed yet</span>`)) $('output').scrollTop = 1e6;
  $('scrub').max = profile?.total ?? Math.max(1, machine.length);
  $('scrub').value = machine.index;
  document.querySelector('.time').style.setProperty('--at', profile?.total ? machine.index / profile.total : 0);
  const where = machine.trap && machine.done ? 'stopped' : machine.done ? 'finished' : machine.frames()[0]?.fn ?? 'starting';
  $('where').textContent = `${count(machine.index)} of ${profile ? count(profile.total) : '…'}, ${where}`;
  $('scrub').setAttribute('aria-valuetext', `Instruction ${machine.index}, ${where}`);
  name('first', breaks.size ? 'Back to a stop' : 'Start');
  name('last', breaks.size ? 'On to the next stop' : 'End');
}
const visible = (panel) => document.querySelector(`[data-panel=${panel}]`).offsetParent !== null;

function show(tab) {
  document.body.dataset.tab = tab;
  if (['registers', 'cache', 'pipeline'].includes(tab)) set({ lower: tab });
  document.body.dataset.lower = state.lower;
  const small = matchMedia('(max-width: 860px)').matches;
  for (const b of document.querySelectorAll('[data-to]')) b.setAttribute('aria-selected', b.dataset.to === (small ? tab : state.lower));
  if (state.compiled) draw();
}

// ---- wiring ----

function wire() {
  put($('example'), [h`<option value="" hidden>Your program</option>`, ...examples.map((e) => h`<option value="${e.id}" title="${e.blurb}">${e.title}</option>`)]);
  $('example').onchange = (e) => openExample(e.target.value);
  $('opt').onchange = (e) => build({ opt: Number(e.target.value) }, state.profile ? { part: (state.machine?.index ?? 0) / Math.max(1, state.profile.total) } : null);
  $('unit').onchange = (e) => { set({ unit: e.target.value }); names(); };
  for (const id of ['first', 'last']) $(id).onclick = () => move(jump[id]);
  $('back').onclick = () => move(backward);
  $('forward').onclick = () => move(forward);
  $('play').onclick = play;
  $('scrub').oninput = (e) => move((m) => m.seek(Number(e.target.value)));
  $('addresses').onchange = (e) => { $('memory').classList.toggle('addresses', e.target.checked); memory.redraw(); };
  document.querySelector('.tabs').onclick = (e) => { const b = e.target.closest('[data-to]'); if (b) show(b.dataset.to); };
  $('cache').onchange = (e) => {
    const cache = { ...state.cache, [e.target.dataset.cache]: Number(e.target.value) };
    rebuild({ cache: { ...cache, size: Math.max(cache.size, cache.line * cache.ways) } });
  };
  $('pipeline').onchange = (e) => rebuild({ pipeline: { forwarding: e.target.checked } });
  $('problem').onclick = (e) => { const b = e.target.closest('[data-go]'); if (b) goTo(...b.dataset.go.split(':').map(Number)); };
  $('share').onclick = share;
  addEventListener('keydown', keys);
  new ResizeObserver(() => { drawSkyline(state.profile); show(document.body.dataset.tab); }).observe(document.querySelector('main'));
}

function names() {
  const unit = state.unit === 'line' ? 'line' : 'instruction';
  name('back', `Back one ${unit} (left arrow)`);
  name('forward', `Forward one ${unit} (right arrow)`);
}

function keys(e) {
  if (e.target.closest('textarea, select, input:not(#scrub)') || e.ctrlKey || e.metaKey || e.altKey) return;
  const act = { ArrowLeft: () => move(backward), ArrowRight: () => move(forward), Home: () => move((m) => m.seek(0)), End: () => move((m) => m.seek(total())), ' ': play }[e.key];
  if (!act || (e.key === ' ' && e.target.closest('button'))) return;
  e.preventDefault();
  act();
}

function goTo(line, col) {
  const at = state.source.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0) + col - 1;
  $('source').focus();
  $('source').setSelectionRange(at, at);
}

async function share() {
  const link = `${location.href.split('#')[0]}#${await pack({ source: state.source, opt: state.opt, at: state.machine?.index ?? 0 })}`;
  history.replaceState(null, '', link);
  const done = await navigator.clipboard?.writeText(link).then(() => true, () => false);
  $('share').textContent = done ? 'Link copied' : 'Link is in the address bar';
  setTimeout(() => { $('share').textContent = 'Copy link'; }, 2200);
}

function openExample(id) {
  const e = examples.find((x) => x.id === id);
  if (e) load({ source: e.source, example: e.id, at: { part: OPEN_AT[e.id] ?? 0.5 } });
}

wire();
names();
show(matchMedia('(max-width: 860px)').matches ? 'memory' : 'registers');
document.fonts.ready.then(() => { drawSkyline(state.profile); memory.redraw(); });
const linked = await unpack(location.hash.slice(1));
let saved = null;
try { saved = localStorage.getItem(SAVED); } catch { /* private window */ }
if (linked) load(linked);
else if (saved) load({ source: saved });
else openExample('linked-list');
