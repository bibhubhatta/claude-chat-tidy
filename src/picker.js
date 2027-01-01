// The picker for where things go: a project, a section or a folder, or the
// Cowork projects an artifact is in. A click or Enter does it at once; only a
// shared project asks first.

import { icon } from './icons.js';
import { S, ui } from './state.js';
import { assert, esc, plural } from './util.js';
import { filedIn, inChannel, noSections, nounFor, openChannels, openFolders, sectionOf, unhidden } from './lookup.js';
import { later } from './line.js';
import { projectJob } from './artifact-projects.js';
import { createFolder } from './artifacts.js';
import { fileJob, WAYS } from './move.js';
import { createProject } from './projects.js';
import { focusRow } from './preview.js';

let open = null; // the picker while it's open: { items, projects, row, q, at, shown, ask }

// Opens it at a place on the screen: { left, top, bottom }. `row` is the id of
// the row it was opened from, which gets the keyboard back. With `projects`
// it's for the Cowork projects of artifacts, and otherwise for their folder.
export function openPicker(at, items, row = null, projects = false) {
  assert(items.length > 0, 'a move needs something to move');
  closePicker();
  open = { items, projects, row, q: '', at: -1, shown: [], ask: null };
  const noun = nounFor(items);
  const many = plural(items.length, noun);
  const [name, heading, what] = projects ? ['Add to project', `Cowork projects of ${many}`, 'Cowork project']
    : ['Move to', `Move ${many} to`, noun === 'artifact' ? 'folder' : 'project or section'];
  ui.picker.setAttribute('aria-label', name);
  ui.picker.innerHTML = `<p class="ttl">${heading}</p>
    <input type="text" class="full" role="combobox" aria-expanded="true" aria-controls="ops" autocomplete="off" maxlength="200" aria-label="${name}"
      placeholder="Find or name a ${what}">
    <div class="ops" id="ops" role="listbox" aria-label="Places"></div><div class="ask" hidden></div>`;
  ui.picker.hidden = false;
  draw();
  const below = innerHeight - at.bottom - 12;
  const above = at.top - 12;
  const down = below >= Math.min(360, ui.picker.scrollHeight) || below >= above;
  Object.assign(ui.picker.style, {
    left: `${Math.max(8, Math.min(at.left, innerWidth - ui.picker.offsetWidth - 8))}px`,
    top: down ? `${at.bottom + 4}px` : 'auto',
    bottom: down ? 'auto' : `${innerHeight - at.top + 4}px`,
    maxHeight: `${Math.min(560, down ? below : above)}px`,
  });
  ui.list.querySelector(`.row[data-id="${CSS.escape(row || '')}"]`)?.classList.add('ctx');
  field().focus({ preventScroll: true });
}

export function closePicker() {
  if (!open) return;
  open = null;
  ui.picker.hidden = true;
  ui.picker.innerHTML = '';
  for (const row of ui.list.querySelectorAll('.row.ctx')) row.classList.remove('ctx');
}

export function onPickerInput() {
  open.q = field().value.trim();
  // Enter picks the first match, but never makes something new out of a typo, or takes anything out.
  const first = found(open.items, open.q, open.projects)[0];
  open.at = open.q && first && !first.make && !first.here && !first.out ? 0 : -1;
  draw();
}

export function onPickerClick(e) {
  if (e.detail > 1) return; // the second half of a double click
  const op = e.target.closest('.op');
  if (op) return choose(open.shown[Number(op.dataset.n)]);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'back') back();
  else if (act === 'yes') choose(open.ask, true);
}

export function onPickerKey(e) {
  e.stopPropagation(); // the keys of the list, and claude.ai's own, stay out of it
  const go = by => {
    e.preventDefault();
    const n = open.shown.length;
    for (let i = 0, at = open.at; i < n; i++) {
      at = at < 0 && by < 0 ? n - 1 : (at + by + n) % n;
      if (!open.shown[at].here) { open.at = at; break; }
    }
    draw();
    ui.picker.querySelector('.op.hi')?.scrollIntoView({ block: 'nearest' });
  };
  if (e.key === 'Escape') {
    e.preventDefault();
    if (open.ask) back();
    else if (open.q) { field().value = ''; onPickerInput(); }
    else leave();
  } else if (e.key === 'Tab' && !open.ask) {
    e.preventDefault();
    leave();
  } else if (open.ask) { /* its two buttons have keys of their own */
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
  } else if (e.key === 'ArrowDown') go(1);
  else if (e.key === 'ArrowUp') go(-1);
  else if (e.key === 'Enter') {
    e.preventDefault();
    if (!e.repeat && open.at >= 0) choose(open.shown[open.at]);
  }
}

// Where these can go, each { way, id, name, head, here, shared }. An id of
// null takes them out. `here` is for a place all of them are in already.
export function placesFor(items, projects = false) {
  if (projects) return projectPlaces(items);
  const arts = nounFor(items) === 'artifact';
  const place = (head, way, id, name, shared = false) => ({ head, way, id, name, shared, here: items.every(c => WAYS[way].at(c) === id) });
  const byName = (a, b) => a.name.localeCompare(b.name);
  if (arts) {
    return [
      ...(items.some(a => a.folder) ? [place('Take out', 'folder', null, 'No folder')] : []),
      ...openFolders().map(f => place('Folders', 'folder', f.id, f.path)),
    ];
  }
  return [
    ...(items.some(c => c.project_uuid) ? [place('Take out', 'project', null, 'No project')] : []),
    ...(items.some(sectionOf) ? [place('Take out', 'sidebar', null, 'No section')] : []),
    ...unhidden(S.projects).filter(p => !p.archived).sort(byName).map(p => place('Projects', 'project', p.uuid, p.name, p.is_private === false)),
    ...(noSections() ? [] : S.sidebar.sections.map(s => place('Sections', 'sidebar', s.id, s.name))),
  ];
}

// The Cowork projects that artifacts can be taken out of, each with `out`, and
// the ones they can be added to.
function projectPlaces(items) {
  const places = openChannels().sort((a, b) => a.name.localeCompare(b.name)).map(ch => ({
    place: { way: 'cowork', id: ch.id, name: ch.name },
    shared: ch.shared,
    out: items.some(a => filedIn(a, ch)),
    here: items.every(a => inChannel(a, ch)),
  }));
  return [
    ...places.filter(p => p.out).map(({ place }) => ({ ...place, head: 'Take out of', out: true })),
    ...places.filter(p => !p.here || !p.out).map(({ place, shared, here }) => ({ ...place, head: 'Add to', shared, here })),
  ];
}

// The places a search finds, best first, and then what can be made with that name.
export function found(items, q, projects = false) {
  const places = placesFor(items, projects);
  if (!q) return places;
  const low = q.toLowerCase();
  const rank = ({ name }) => {
    const n = name.toLowerCase();
    return n.startsWith(low) ? 0 : n.split(/[\s/]+/).some(word => word.startsWith(low)) ? 1 : n.includes(low) ? 2 : 3;
  };
  const hits = places.filter(p => rank(p) < 3).sort((a, b) => rank(a) - rank(b));
  if (places.some(p => p.name.toLowerCase() === low)) return hits;
  const make = (way, what) => ({ make: true, way, name: q, what });
  return [...hits, ...(projects ? [make('cowork', 'Cowork project')] : nounFor(items) === 'artifact' ? [make('folder', 'folder')]
    : [make('project', 'project'), ...(noSections() ? [] : [make('sidebar', 'section')])])];
}

// One place as the picker lists it. `tagged` says so of a section, and `key` is the key that picks it.
export function opHtml(p, n, { on = false, tagged = false, key = '' } = {}) {
  return `<button type="button" class="op${on ? ' hi' : ''}" role="option" id="op-${n}" data-n="${n}" tabindex="-1" aria-selected="${on}"${p.here ? ' disabled' : ''}>`
    + `${key ? `<kbd>${key}</kbd>` : ''}${p.make ? icon('plus') : ''}<span class="cut">${p.make ? `New ${p.what} “${esc(p.name)}”` : esc(p.name)}</span>`
    + `${p.here ? '<span class="muted small">Already there</span>' : p.out ? '<span class="muted small">Take out</span>' : p.make && ['project', 'cowork'].includes(p.way) ? '<span class="muted small">Private</span>' : tagged && !p.make && p.way === 'sidebar' ? '<span class="muted small">Section</span>' : ''}`
    + `${p.shared ? icon('shared', 'Shared, asks first') : ''}${on ? '<kbd>Enter</kbd>' : ''}</button>`;
}

export function askHtml(p, items) {
  const n = items.length;
  const noun = nounFor(items);
  return `<b>“${esc(p.name)}” is shared</b><p class="warn" data-f="sharedwarn">Others in your organization may be able to see ${n === 1 ? `this ${noun}` : `these ${n} ${noun}s`} once ${n === 1 ? 'it’s' : 'they’re'} in it.</p>`
    + `<div><button type="button" class="soft" data-act="back">Back</button><button type="button" class="primary" data-act="yes">${p.way === 'cowork' ? 'Add' : 'Move'} to shared project</button></div>`;
}

// Files these in a place the picker lists, or makes it first. A change before
// this one may have made it by then, and a second one with the name is no use.
export function fileIn(p, items) {
  assert(p && !p.here, 'a move needs a place to go');
  if (p.way === 'cowork') return projectJob(p, items);
  const chosen = p.way === 'sidebar' && p.id === null ? items.filter(sectionOf) : items;
  const made = () => placesFor(items).find(x => x.way === p.way && x.id !== null && x.name.toLowerCase() === p.name.toLowerCase())?.id;
  const create = {
    project: async () => (await createProject(p.name, true)).uuid,
    folder: async () => (await createFolder(p.name)).id,
    sidebar: async () => `cg-${crypto.randomUUID()}`, // claude.ai has it once something is in it
  }[p.way];
  const make = p.make && (async () => made() || create());
  return fileJob(p.way, chosen.map(c => ({ c, to: p.make ? undefined : p.id })), { name: p.name, make });
}

function choose(p, sure = false) {
  if (p.shared && !sure) {
    open.ask = p;
    return draw();
  }
  const { items } = open;
  leave();
  later(fileIn(p, items), items);
}

function back() {
  open.ask = null;
  draw();
  field().focus({ preventScroll: true });
}

function leave() {
  const { row } = open;
  closePicker();
  focusRow(row);
}

function field() {
  return ui.picker.querySelector('input');
}

function draw() {
  const { items, projects, q, at, ask } = open;
  const places = open.shown = found(items, q, projects);
  const ops = ui.picker.querySelector('.ops');
  const askBox = ui.picker.querySelector('.ask');
  for (const el of ui.picker.children) el.hidden = (el === askBox) !== !!ask;
  if (ask) {
    askBox.innerHTML = askHtml(ask, items);
    return void askBox.querySelector('[data-act=back]').focus();
  }
  const before = (p, i) => {
    const last = places[i - 1];
    if (!q) return p.head === last?.head ? '' : `<div class="oh">${p.head}</div>`;
    return p.make && last && !last.make ? '<hr>' : '';
  };
  const notes = projects ? 'The project’s Claude gets access too, as when you add one in claude.ai.' + (S.projects.some(p => !p.archived) ? ' Other projects can’t hold artifacts: one shows there when a chat in the project was started with it.' : '')
    : nounFor(items) === 'chat' ? noSections() && `Sections can’t be picked. ${noSections()}`
    : S.folders.some(f => f.shared) && 'Shared folders aren’t listed: moving something there shares it, which claude.ai asks about first.';
  ops.innerHTML = places.map((p, i) => before(p, i) + opHtml(p, i, { on: i === at, tagged: !!q })).join('')
    + (notes && !q ? `<p class="muted small">${esc(notes)}</p>` : '');
  field().setAttribute('aria-activedescendant', at < 0 ? '' : `op-${at}`);
}
