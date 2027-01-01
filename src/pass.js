// Going through chats or artifacts one by one: each shows beside numbered
// places, and a key files it in one and brings the next.

import { icon } from './icons.js';
import { S, ui } from './state.js';
import { assert, esc, fmtDay, plural } from './util.js';
import { current, listItems, movable, nounFor, picksOf, title } from './lookup.js';
import { later, onTheWay, UNDO_KEYS, undoLast, whenIdle } from './line.js';
import { renderAll, renderList, renderSelection } from './list.js';
import { WAYS } from './move.js';
import { askHtml, fileIn, found, opHtml, placesFor } from './picker.js';
import { closePreview, openPreview, readAhead } from './preview.js';

const SLOTS = 9; // places with a number; 0 marks a chat to archive
const KEY_GAP_MS = 300; // a second press that soon was meant for the item before

// The items of the list showing that one can go through.
export function passable() {
  const shown = new Set(S.visible);
  return listItems().filter(c => shown.has(c.uuid) && movable(c));
}

// Starts at the first of these that hasn't been decided on yet. `ticked` says
// that they're the selection, so the ones left over are selected again.
export function startPass(items, ticked) {
  assert(items.length > 0 && items.every(movable), 'a pass needs things to file');
  const order = new Map(S.visible.map((id, i) => [id, i]));
  const at = c => order.get(c.uuid) ?? order.size;
  items = items.toSorted((a, b) => at(a) - at(b));
  if (items.every(c => S.passed.has(c.uuid))) for (const c of items) S.passed.delete(c.uuid);
  const noun = nounFor(items);
  S.pass = {
    items, noun, ticked,
    i: items.findIndex(c => !S.passed.has(c.uuid)),
    out: new Map(), // id -> what was decided: { kind: 'file', way, from, name, job }, { kind: 'archive' } or { kind: 'leave' }
    steps: [],      // the decisions, for Undo: { i, was }, where `was` is the item's decision before
    slots: fullest(items),
    q: '', at: -1, shown: [], ask: null, drawn: '',
    undoing: false, // whether the line is still putting an item back
    time: 0,        // when the decision that led here was made, if one did
  };
  picksOf(items).clear();
  S.before = null;
  ui.app.classList.add('passing');
  ui.passbar.hidden = ui.file.hidden = false;
  ui.file.innerHTML = `<div class="ask" hidden></div>
    <div><input type="text" class="full" role="combobox" aria-expanded="true" aria-controls="slots" autocomplete="off" maxlength="200" aria-label="Move this ${noun} to" placeholder="Press a number, or type to find a place">
    <div class="slots" id="slots" role="listbox" aria-label="Places"></div>
    <div class="keys"><button type="button" class="soft" data-act="prev"><kbd>←</kbd> Back</button><button type="button" class="soft" data-act="leave">Leave it <kbd>→</kbd></button>
      <span class="grow"></span><button type="button" class="soft" data-act="undo-step">Undo <kbd>${UNDO_KEYS}</kbd></button></div></div>`;
  go(0);
}

// The places that get a number, by name: the ones with the most in them.
// They keep it for the whole pass, so the fingers can learn them.
function fullest(items) {
  const all = items[0].artifact ? S.artifacts : S.chats;
  const size = p => all.filter(c => WAYS[p.way].at(c) === p.id).length;
  return placesFor(items).filter(p => p.id !== null).map(p => ({ ...p, n: size(p) }))
    .sort((a, b) => a.here - b.here || (a.way === 'sidebar') - (b.way === 'sidebar') || b.n - a.n)
    .slice(0, SLOTS).sort((a, b) => a.way.localeCompare(b.way) || a.name.localeCompare(b.name)).map(p => p.id);
}

// Ends it. What was marked to archive is selected, to archive it all at once.
export function finishPass() {
  const p = S.pass;
  S.pass = null;
  ui.app.classList.remove('passing');
  ui.passbar.hidden = ui.file.hidden = true;
  closePreview();
  const decided = kind => p.items.map(current).filter(c => c && p.out.get(c.uuid)?.kind === kind);
  const marked = decided('archive');
  const picks = marked.length || !p.ticked ? marked : p.items.map(current).filter(c => c && !S.passed.has(c.uuid));
  picksOf(p.items).clear();
  for (const c of picks) picksOf(picks).add(c.uuid);
  renderAll();
  if (!p.out.size) return;
  // The line says how it went once the last ones are where they belong.
  later({
    doing: 'Finishing',
    items: [],
    run: async () => {
      const filed = decided('file');
      const failed = filed.filter(c => notMoved(c, p.out.get(c.uuid)));
      for (const c of failed) S.passed.delete(c.uuid); // they come up again
      const n = filed.length - failed.length;
      const one = marked.length === 1;
      return {
        text: [
          n ? `${plural(n, p.noun)} filed.` : marked.length ? '' : 'Nothing was changed.',
          marked.length ? `The ${one ? 'one' : marked.length} you marked ${one ? 'is' : 'are'} ticked: press Archive to archive ${one ? 'it' : 'them'}.` : '',
        ].filter(Boolean).join(' '),
        quiet: !n,
        more: n ? 'Undo the last one' : '',
      };
    },
  });
}

// Draws how far it is, and the list, which is drawn again after every change.
export function renderPass() {
  const p = S.pass;
  if (!item()) return go(0); // it's gone from claude.ai meanwhile
  const n = p.items.length;
  const going = onTheWay();
  const rows = p.items.map(current).map((c, i) => c && { c, i, o: p.out.get(c.uuid), going: going.has(c.uuid) }).filter(Boolean);
  for (const r of rows) r.failed = r.o?.kind === 'file' && !r.going && notMoved(r.c, r.o);
  const count = kind => rows.filter(r => r.o?.kind === kind && !r.failed).length;
  const failed = rows.filter(r => r.failed).length;
  const passed = p.items.filter(c => S.passed.has(c.uuid)).length;
  ui.passbar.innerHTML = `<div><b>One by one</b><span class="muted">${p.i + 1} of ${n}</span><span class="grow"></span><button type="button" class="soft" data-act="finish">Finish <kbd>Esc</kbd></button></div>`
    + `<div class="track" role="progressbar" aria-label="Gone through" aria-valuenow="${passed}" aria-valuemax="${n}"><i style="width:${(100 * passed) / n}%"></i></div>`
    + `<div class="muted small">${[`${count('file')} filed`, p.noun === 'chat' && `${count('archive')} to archive at the end`, `${count('leave')} left as ${count('leave') === 1 ? 'it is' : 'they are'}`, failed && `${failed} not moved`].filter(Boolean).join(', ')}</div>`;
  ui.main.dataset.list = 'pass';
  ui.list.innerHTML = rows.map(rowHtml).join('');
  renderSelection();
  draw();
}

function rowHtml({ c, i, o, going, failed }) {
  const [sign, words] = !o ? ['', fmtDay(c.updated_at)] : failed ? ['alert', 'Not moved']
    : { file: [going ? '' : 'check', going ? `→ ${o.name}` : o.name], archive: ['archived', 'To archive'], leave: ['', 'Left as it is'] }[o.kind];
  return `<div class="row${i === S.pass.i ? ' cur' : S.passed.has(c.uuid) ? ' was' : ''}${failed ? ' failed' : ''}" data-id="${esc(c.uuid)}" tabindex="-1"><span class="tick">${sign && icon(sign)}</span><span></span>`
    + `<span class="title"><span class="t" title="${esc(title(c))}">${esc(title(c))}</span></span><span class="cell cut" title="${esc(words)}">${esc(words)}</span></div>`;
}

// Whether an item that was sent somewhere is still where it was. Nothing may be on the way for it.
function notMoved(c, { way, from }) {
  return WAYS[way].at(c) === from;
}

// Goes to the item `by` places on, over any that are gone. After the last one it's over.
function go(by) {
  const p = S.pass;
  let i = p.i + by;
  while (p.items[i] && !current(p.items[i])) i += by < 0 ? -1 : 1;
  if (i >= p.items.length) return finishPass();
  if (i < 0) return;
  Object.assign(p, { i, q: '', at: -1, ask: null, time: 0 });
  field().value = '';
  renderList();
  ui.list.querySelector('.row.cur').scrollIntoView({ block: 'nearest' });
  openPreview(p.items[i].uuid);
  readAhead(p.items[i + 1]?.uuid);
  field().focus({ preventScroll: true });
}

function field() {
  return ui.file.querySelector('input');
}

function item() {
  return current(S.pass.items[S.pass.i]);
}

// The places under the item: the numbered ones, or what a search finds.
function draw() {
  const p = S.pass;
  const [askBox, main] = ui.file.children;
  askBox.hidden = !p.ask;
  main.hidden = !!p.ask;
  if (p.ask) {
    if (askBox.dataset.id === p.ask.id) return;
    askBox.dataset.id = p.ask.id;
    askBox.innerHTML = askHtml(p.ask, 1);
    return void askBox.querySelector('[data-act=back]').focus();
  }
  delete askBox.dataset.id;
  const places = placesFor([item()]).filter(x => p.q || x.id !== null);
  const fresh = places.map(x => x.id).filter(id => id !== null && !p.slots.includes(id)); // made during the pass
  p.slots.push(...fresh.slice(0, SLOTS - p.slots.length));
  p.shown = p.q ? found([item()], p.q) : p.slots.map(id => places.find(x => x.id === id)).filter(Boolean);
  const html = p.shown.map((x, n) => (p.q && x.make && n && !p.shown[n - 1].make ? '<hr>' : '')
      + opHtml(p.undoing ? { ...x, here: false } : x, n, { on: n === p.at, tagged: true, key: p.q ? '' : p.slots.indexOf(x.id) + 1 })).join('')
    + (p.q || p.noun !== 'chat' ? '' : '<button type="button" class="op" data-act="archive" tabindex="-1"><kbd>0</kbd><span class="cut">Mark to archive</span></button>');
  // Most of the time nothing differs, and then the places under the pointer stay as they are.
  const box = main.querySelector('.slots');
  if (html !== p.drawn || !box.firstChild) box.innerHTML = html;
  p.drawn = html;
  box.classList.toggle('found', !!p.q);
  field().setAttribute('aria-activedescendant', p.at < 0 ? '' : `op-${p.at}`);
  main.querySelector('[data-act=prev]').disabled = p.i === 0;
  main.querySelector('[data-act=undo-step]').disabled = !p.steps.length;
}

export function onPassInput() {
  const p = S.pass;
  p.q = field().value.trim();
  // Enter picks the first match, but never makes something new out of a typo.
  const first = p.q && found([item()], p.q)[0];
  p.at = first && !first.make && !first.here ? 0 : -1;
  draw();
}

const ACTS = {
  finish: finishPass,
  prev: () => go(-1),
  leave,
  archive: () => decide({ kind: 'archive' }),
  'undo-step': undoStep,
  yes: () => choose(S.pass.ask, true),
  back() {
    S.pass.ask = null;
    draw();
    field().focus({ preventScroll: true });
  },
};

export function onPassClick(e) {
  if (e.detail > 1) return; // the second half of a double click
  const op = e.target.closest('.op[data-n]');
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (op) choose(S.pass.shown[Number(op.dataset.n)]);
  else if (act) ACTS[act]();
}

export function onPassRow(id) {
  go(S.pass.items.findIndex(c => c.uuid === id) - S.pass.i);
}

export function onPassKey(e) {
  const p = S.pass;
  const act = run => { e.preventDefault(); run(); };
  const ctrl = e.ctrlKey || e.metaKey;
  const arrow = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (e.key === 'Escape') return act(p.ask ? ACTS.back : p.q ? clear : finishPass);
  if (e.altKey) return;
  if (p.ask) { // its two buttons have keys of their own
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
    return;
  }
  if (ctrl) {
    if (e.key.toLowerCase() === 'z' && !e.shiftKey && !p.q) act(undoStep);
    return;
  }
  if (p.q) {
    if (arrow) return act(() => mark(arrow));
    if (e.key === 'Enter' && e.target === field()) return act(() => { if (!e.repeat && p.at >= 0) choose(p.shown[p.at]); });
  } else {
    if (/^\d$/.test(e.key)) return act(() => { if (!e.repeat) press(Number(e.key)); });
    if (e.key === 'ArrowRight') return act(leave);
    if (e.key === 'ArrowLeft') return act(ACTS.prev);
    if (arrow) return act(() => ui.preview.querySelector('.pbody').scrollBy(0, arrow * 80));
  }
  if (e.key.length === 1 && e.key !== ' ') field().focus(); // typing lands in the field
}

function press(key) {
  const p = S.pass;
  if (Date.now() - p.time < KEY_GAP_MS) return;
  const place = key && p.shown.find(x => x.id === p.slots[key - 1]);
  if (place) choose(place);
  else if (!key && p.noun === 'chat') ACTS.archive();
}

function clear() {
  field().value = '';
  onPassInput();
  field().focus({ preventScroll: true });
}

function mark(by) {
  const p = S.pass;
  const n = p.shown.length;
  for (let k = 0, at = p.at; k < n; k++) {
    at = at < 0 && by < 0 ? n - 1 : (at + by + n) % n;
    if (!p.shown[at].here) { p.at = at; break; }
  }
  draw();
  ui.file.querySelector('.op.hi')?.scrollIntoView({ block: 'nearest' });
}

function choose(place, sure = false) {
  const p = S.pass;
  if (p.undoing) { // the item isn't back where it was yet
    const { i } = p;
    const now = () => placesFor([item()]).find(x => x.way === place.way && x.id === place.id) || place;
    return void whenIdle().then(() => { if (S.pass === p && p.i === i) choose(now(), sure); });
  }
  if (place.here) return leave();
  if (place.shared && !sure) {
    p.ask = place;
    return draw();
  }
  const c = item();
  const from = WAYS[place.way].at(c);
  const job = fileIn(place, [c]);
  later(job);
  decide({ kind: 'file', way: place.way, from, name: place.name, job });
}

// Going on from one that has been decided on leaves that as it is.
function leave() {
  const p = S.pass;
  if (p.out.has(item().uuid)) go(1);
  else decide({ kind: 'leave' });
}

function decide(what) {
  const p = S.pass;
  const id = item().uuid;
  p.steps.push({ i: p.i, was: p.out.get(id) });
  p.out.set(id, what);
  S.passed.add(id);
  go(1);
  p.time = Date.now();
}

// Takes back the last decision, and shows that item again.
function undoStep() {
  const p = S.pass;
  const step = p.steps.pop();
  if (!step) return;
  const id = p.items[step.i].uuid;
  const { job } = p.out.get(id);
  if (step.was) p.out.set(id, step.was);
  else {
    p.out.delete(id);
    S.passed.delete(id);
  }
  if (job) {
    undoLast(job);
    p.undoing = true;
    whenIdle().then(() => {
      p.undoing = false;
      if (S.pass === p) draw();
    });
  }
  p.i = step.i;
  go(0);
}
