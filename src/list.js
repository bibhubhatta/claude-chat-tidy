// Drawing the sidebar, the list and the line above it.

import { GROUPINGS, MONTH, THREAD_STATUS } from './constants.js';
import { icon } from './icons.js';
import { S, SORTS, ui } from './state.js';
import { assert, esc, fmtDate, fmtDay, plural } from './util.js';
import {
  accessText, addable, closed, folderOf, folderView, grouping, groupKey, groupSelector, isPinned, isResolved, isShared, itemPath, listItems,
  movable, picked, pickedItems, pinLabel, placeText, projectName, projectsOf, resolvable, sectionById, sectionOf,
  selectable, threadStatus, title, typeView, unhidden, unreadChannels, viewChannel, viewFolder, viewKind, viewProject,
  viewsArtifacts,
} from './lookup.js';
import { holdLine, onTheWay } from './line.js';
import { passable, renderPass } from './pass.js';
import { groupOf } from './preview.js';

// The buttons for each kind of item the list shows. What a narrow window leaves out is under More.
const TOOLBAR = {
  chat: ['move', 'archive', 'delete', 'pin', 'rename', 'export', 'pass', 'more'],
  thread: ['resolve', 'reopen', 'delete', 'pin', 'rename', 'export', 'more'],
  artifact: ['move', 'project', 'duplicate', 'delete', 'pin', 'rename', 'pass', 'more'],
};

// The choices for "not used in", as days and words.
const AGES = { 30: '30 days', 90: '90 days', 180: '6 months', 365: 'a year' };

export function renderAll() {
  renderSide();
  renderList();
}

const REST_MS = 600; // how long the pointer has to rest in the list before its rows may move
let touched = 0;      // when it last did something there
let waiting = 0;      // the timer, while changes wait for that
const kept = new Map(); // the jobs that are over but whose rows aren't drawn again yet, by id

export function touchList() {
  touched = Date.now();
}

// Draws everything again after a change in the background. The list waits
// until the pointer rests, so that no row moves away under a click. Until
// then the rows of the job that's over stay as they were.
export function renderLater(job = null) {
  for (const c of job?.items || []) if (job.to) kept.set(c.uuid, job);
  clearTimeout(waiting);
  const wait = touched + REST_MS - Date.now();
  if (S.pass || wait <= 0) return renderAll();
  renderSide();
  renderSelection();
  waiting = setTimeout(renderLater, wait);
}

// The ones of these that can be selected now. What a change is on the way for
// would go along with the next one, mostly unnoticed.
export function tickable(ids) {
  const going = onTheWay();
  return selectable(ids).filter(id => !going.has(id) && !kept.has(id));
}

// The sidebar has the places for what the open tab shows: chats and threads, or artifacts.
export function renderSide() {
  const arts = viewsArtifacts();
  ui.tabs.innerHTML = [
    ['chats', 'Chats', !arts, S.loading && !S.chats.length ? '' : S.chats.length],
    ['artifacts', 'Artifacts', arts, S.artifactsError || (S.loading && !S.artifacts.length) ? '' : unhidden(S.artifacts).length],
  ].map(([tab, name, on, n]) => `<button type="button" data-tab="${tab}" aria-pressed="${on}">${name} <span class="muted small">${n}</span></button>`).join('');
  const held = ui.side.contains(focused()) && focused().closest('.navrow')?.querySelector('.nav').dataset.view;
  ui.side.innerHTML = arts ? artifactPlaces() : chatPlaces();
  if (held) (ui.side.querySelector(`.nav[data-view="${CSS.escape(held)}"]`) || ui.app).focus({ preventScroll: true });
}

function focused() {
  return ui.app.getRootNode().activeElement;
}

function chatPlaces() {
  const count = test => S.chats.filter(test).length;
  const byName = shut => (a, b) => (shut(a) - shut(b)) || a.name.localeCompare(b.name);
  const perProject = new Map();
  for (const c of S.chats) perProject.set(c.project_uuid, (perProject.get(c.project_uuid) || 0) + 1);
  const channels = S.channels.length || S.channelsError
    ? navHead('Cowork projects', 'Import into Cowork, asks first', S.channels.length && ['newchannel', 'New Cowork project'])
      + unhidden([...S.channels]).sort(byName(closed)).map(ch => navItem(ch.id, ch.name, S.threadCounts.get(ch.id) ?? '', {
        menu: true, shut: closed(ch), marks: (ch.shared ? icon('shared', 'Shared') : '') + (ch.archived ? icon('archived', 'Archived') : ch.disabled ? icon('alert', 'Unavailable') : ''),
      })).join('')
      + navNote(S.channelsError && `Couldn't load Cowork projects. ${S.channelsError}`)
    : '';
  return navItem('all', 'All chats', S.chats.length) + navItem('none', 'No project', count(c => !c.project_uuid)) + navItem('pinned', 'Pinned', count(isPinned))
    + (S.sidebar.sections.length || S.sidebarError ? navHead('Sections', 'Move to section') : '')
    + S.sidebar.sections.map(s => navItem(s.id, s.name, count(c => sectionOf(c)?.id === s.id))).join('')
    + navNote(S.sidebarError && `Couldn't load the sections of claude.ai's sidebar. ${S.sidebarError}`)
    + navHead('Projects', 'Move to project', ['newproject', 'New project'])
    + unhidden([...S.projects]).sort(byName(p => p.archived)).map(p => navItem(p.uuid, p.name, perProject.get(p.uuid) || 0, {
      menu: true, shut: p.archived,
      marks: (p.is_private === false ? icon('shared', 'Shared') : '') + (p.moved_to ? icon('archived', 'Moved to Cowork') : p.archived ? icon('archived', 'Archived') : ''),
    })).join('')
    + channels;
}

function artifactPlaces() {
  if (S.artifactsError) return navHead('Artifacts') + navNote(`Couldn't load artifacts. ${S.artifactsError}`);
  const all = unhidden(S.artifacts);
  const count = test => all.filter(test).length;
  const types = new Map(all.map(a => [typeView(a), a.typeName]));
  const theirs = count(a => a.owner);
  return navHead('Artifacts', 'Artifacts', ['newartifact', 'New artifact'])
    + navItem('artifacts', 'All artifacts', all.length)
    + (S.folders ? navItem('artifacts:none', 'No folder', count(a => !a.folder && !a.owner)) : '')
    + navItem('artifacts:pinned', 'Pinned', count(isPinned))
    + (theirs ? navItem('artifacts:shared', 'Shared with you', theirs) : '')
    + navNote(S.sharedError && `Couldn't load the artifacts others shared with you. ${S.sharedError}`)
    + navNote(S.channelsRead && unreadChannels().length && `Couldn't read all of ${plural(unreadChannels().length, 'Cowork project')}, so some artifacts may not show their project.`)
    + (S.folders ? navHead('Folders', 'Move to folder', ['newfolder', 'New folder'])
      + unhidden(S.folders).map(f => navItem(folderView(f), f.path, count(a => a.folder === f.id), { menu: true, marks: f.shared ? icon('shared', 'Shared') : '' })).join('') : '')
    + (types.size ? navHead('Types') + [...types].sort((a, b) => a[1].localeCompare(b[1])).map(([view, name]) => navItem(view, name, count(a => typeView(a) === view))).join('') : '');
}

// A sidebar entry. One with a menu has a button for it, next to the count.
function navItem(view, label, n, { menu = false, shut = false, marks = '' } = {}) {
  return `<div class="navrow"><button type="button" class="nav${S.view === view ? ' on' : ''}${shut ? ' closed' : ''}" data-view="${esc(view)}" title="${esc(label)}">`
    + `<span class="nl">${esc(label)}</span>${marks}<span class="nc">${n}</span></button>`
    + (menu ? `<button type="button" class="dots" data-act="placemenu" aria-haspopup="menu" aria-label="Actions for ${esc(label)}" title="Actions">${icon('more')}</button>` : '') + '</div>';
}

// A heading, what it says while something is dragged, and its New button: [action, label].
function navHead(name, dragged = name, add = null) {
  return `<div class="navhead"><span data-dragged="${esc(dragged)}">${name}</span>`
    + `${add ? `<button type="button" data-act="${add[0]}" aria-label="${add[1]}">${icon('plus')}New</button>` : ''}</div>`;
}

function navNote(text) {
  return text ? `<p class="navnote">${esc(text)}</p>` : '';
}

export function renderList() {
  clearTimeout(waiting);
  kept.clear();
  if (S.pass) return renderPass();
  const keepFocus = heldFocus();
  const ch = viewChannel();
  const kind = viewKind();
  const here = unhidden(listItems()).filter(inView);
  const q = S.query.trim().toLowerCase();
  const older = days => { const cutoff = Date.now() - days * 864e5; return c => Date.parse(c.updated_at) < cutoff; };
  const found = here.filter(c => !q || title(c).toLowerCase().includes(q));
  const rows = S.ageDays ? found.filter(older(S.ageDays)) : found;
  const sorter = SORTS[S.sort];
  assert(sorter, `unknown sort ${S.sort}`);
  rows.sort(sorter);
  const by = grouping();
  S.groups = by ? intoGroups(rows, by) : [];
  S.visible = (by ? S.groups.filter(g => g.open).flatMap(g => g.items) : rows).map(c => c.uuid);
  S.total = here.length;
  S.filtered = rows.length < here.length;

  ui.q.placeholder = `Search titles${placeName() ? ` in ${placeName()}` : ''}`;
  ui.age.innerHTML = '<option value="0">Used any time</option>'
    + Object.entries(AGES).map(([days, words]) => `<option value="${days}">Not used in ${words} (${found.filter(older(days)).length})</option>`).join('');
  ui.age.value = String(S.ageDays);
  ui.age.parentElement.classList.toggle('set', S.ageDays > 0);
  ui.noage.hidden = !S.ageDays;
  ui.sort.value = S.sort;
  if (ui.group.dataset.kind !== kind) {
    ui.group.dataset.kind = kind;
    ui.group.innerHTML = Object.entries({ '': 'No groups', ...GROUPINGS[kind] }).map(([way, name]) => `<option value="${way}">${name}</option>`).join('');
  }
  ui.group.value = by;

  // Under a project's own heading or entry, a column for the project says nothing.
  const plain = kind === 'chat' && (by === 'project' || !!viewProject());
  ui.main.dataset.list = plain ? 'plain' : kind;
  const empty = S.loading || (ch && S.threadsLoading) ? 'Loading…'
    : S.filtered ? `No ${kind}s match. Search looks at titles, not at what’s in them.`
    : S.view === 'none' ? 'Every chat is in a project.'
    : S.view === 'artifacts:none' ? 'Every artifact of yours is in a folder.'
    : !ch ? `No ${kind}s here.`
    : S.threadsError ? `Couldn't load its threads. ${S.threadsError}`
    : 'This Cowork project has no threads.' + (closed(ch) ? '' : ' To import chats into it, drag them onto it in the sidebar, or right-click them.');
  const draw = plain ? c => rowHtml(c, false) : c => rowHtml(c, true);
  ui.list.innerHTML = rows.length ? (by ? S.groups.map(g => groupHtml(g, draw)) : rows.map(draw)).join('') : `<p class="empty">${esc(empty)}</p>`;
  renderSelection();
  keepFocus();
}

// What puts the keyboard back where it is in the list once that's drawn
// again: on the same row or heading, or on the row that took its place. An
// item that's in several groups has a row in each.
function heldFocus() {
  const el = ui.list.contains(focused()) && focused();
  const row = el && el.closest('.row');
  const group = el && groupOf(el);
  if (!row && !group) return () => {};
  const rows = () => [...ui.list.querySelectorAll('.row')];
  const key = r => JSON.stringify([groupOf(r), r.dataset.id]);
  const keys = rows().map(key);
  const at = row && rows().indexOf(row);
  const control = el === row || !row ? '' : el.matches('[data-pick]') ? '[data-pick]' : el.matches('.open') ? '.open' : `[data-act=${el.dataset.act}]`;
  return () => {
    const there = new Map(rows().map(r => [key(r), r]));
    const nearest = () => there.get([...keys.slice(at), ...keys.slice(0, at).reverse()].find(k => there.has(k)));
    const now = row ? there.get(keys[at]) || rows().find(r => r.dataset.id === row.dataset.id) || nearest()
      : ui.list.querySelector(`${groupSelector(group)} .ghead button`);
    (control && now?.querySelector(control) || now || ui.app).focus({ preventScroll: true });
  };
}

// Whether an item belongs in the open sidebar entry.
function inView(c) {
  if (viewChannel()) return true; // S.threads holds only the open Cowork project's threads
  switch (S.view) {
    case 'all': case 'artifacts': return true;
    case 'none': return !c.project_uuid;
    case 'pinned': case 'artifacts:pinned': return isPinned(c);
    case 'artifacts:none': return !c.folder && !c.owner;
    case 'artifacts:shared': return !!c.owner;
    default:
      if (viewFolder()) return c.folder === viewFolder().id;
      if (c.artifact) return typeView(c) === S.view;
      if (sectionById(S.view)) return sectionOf(c)?.id === S.view;
      return c.project_uuid === S.view;
  }
}

// The name of the open project, Cowork project, folder or section.
function placeName() {
  return (viewProject() || viewChannel() || sectionById(S.view))?.name || viewFolder()?.path || '';
}

// The rows in their groups, which go by rank and then by name. An artifact
// that's in several projects is in the group of each.
function intoGroups(rows, by) {
  const groups = new Map();
  for (const c of rows) {
    for (const g of groupsOf(c, by)) {
      if (!groups.has(g.id)) groups.set(g.id, { rank: 0, ...g, open: !S.collapsed.has(groupKey(g.id)), items: [] });
      groups.get(g.id).items.push(c);
    }
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

// The groups an item is in, each { id, name, rank, tag }. The last two are optional.
function groupsOf(c, by) {
  const none = name => [{ id: 'none', name, rank: Infinity }];
  switch (by) {
    case 'used': return [timeGroup(c.updated_at)];
    case 'created': return [timeGroup(c.created_at)];
    case 'project': {
      if (!c.artifact) return c.project_uuid ? [{ id: c.project_uuid, name: projectName(c) }] : none('No project');
      const projects = projectsOf(c).map(p => ({ id: p.id, name: p.name, tag: p.kind === 'Cowork project' ? 'Cowork' : '' }));
      return projects.length ? projects : none('No project found');
    }
    case 'section': {
      const section = sectionOf(c);
      return section ? [{ ...section, rank: S.sidebar.sections.indexOf(section) }] : none('No section');
    }
    case 'status': {
      const known = Object.keys(THREAD_STATUS).indexOf(c.status);
      return [{ id: c.status, name: threadStatus(c) || 'Idle', rank: known < 0 ? Infinity : known }];
    }
    case 'type': return [{ id: c.type, name: c.typeName }];
    case 'folder': return folderOf(c) ? [{ id: c.folder, name: folderOf(c).path, tag: folderOf(c).shared ? 'Shared' : '' }] : none('No folder');
    case 'person': return [c.thread ? starterGroup(c) : sharerGroup(c)];
    case 'access': return [accessGroup(c)];
    default: return assert(false, `unknown grouping ${by}`);
  }
}

// Today, yesterday, the 7 or 30 days before today, or else the month. The
// newest comes first, except with the least recently used sorted first.
function timeGroup(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { id: 'none', name: 'No date', rank: Infinity };
  const now = new Date();
  const daysAgo = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  const recent = [[0, 'Today'], [1, 'Yesterday'], [7, 'Previous 7 days'], [30, 'Previous 30 days']].find(([n]) => date >= daysAgo(n));
  const start = recent ? daysAgo(recent[0]) : new Date(date.getFullYear(), date.getMonth(), 1);
  return {
    id: recent ? `days-${recent[0]}` : `month-${date.getFullYear()}-${date.getMonth() + 1}`,
    name: recent ? recent[1] : MONTH.format(date),
    rank: S.sort === 'oldest' ? start.getTime() : -start.getTime(),
  };
}

function starterGroup(t) {
  if (!t.author) return { id: 'claude', name: 'Claude', rank: 2 };
  if (t.author === viewChannel().me) return { id: 'me', name: 'You', rank: -1 };
  const name = S.people.get(t.author);
  return name ? { id: t.author, name } : { id: 'other', name: 'Another member', rank: 1 };
}

function sharerGroup(a) {
  if (a.owner) return a.owner.name ? { id: a.owner.id, name: a.owner.name } : { id: 'other', name: 'Someone else', rank: 1 };
  return isShared(a) ? { id: 'me', name: 'You', rank: 2 } : { id: 'none', name: 'Not shared', rank: 3 };
}

function accessGroup(a) {
  if (a.audience === 'owner') {
    return folderOf(a)?.shared ? { id: 'folder', name: 'People who can open its folder', rank: 3 } : { id: 'owner', name: 'Only you', rank: 4 };
  }
  const names = { public: 'Anyone with the link', org: 'Your organization', users: 'Specific people' };
  const known = Object.keys(names).indexOf(a.audience);
  return known < 0 ? { id: 'shared', name: 'Shared', rank: 3 } : { id: a.audience, name: names[a.audience], rank: known };
}

// A closed group shows when its newest item was used and a few titles, so it
// says what's in it. Its box selects all of it, open or closed.
function groupHtml(g, draw) {
  const newest = g.items.reduce((a, b) => (a.updated_at > b.updated_at ? a : b));
  return `<div class="group" data-group="${esc(g.id)}"><h3 class="ghead">`
    + `<label class="tick"><input type="checkbox" data-pick="group" aria-label="Select all in ${esc(g.name)}"${selectable(g.items.map(c => c.uuid)).length ? '' : ' disabled'}></label>`
    + `<button type="button" aria-expanded="${g.open}">${icon('down')}<span class="gname">${esc(g.name)}</span>`
    + `${g.tag === 'Shared' ? icon('shared', 'Shared') : g.tag ? `<span class="tag">${esc(g.tag)}</span>` : ''}<span class="nc">${g.items.length}</span>`
    + `<span class="peek muted small cut">${g.open ? '' : g.items.slice(0, 3).map(c => esc(title(c))).join(' · ')}</span>`
    + `${g.open ? '' : `<span class="muted small">${esc(fmtDay(newest.updated_at))}</span>`}</button></h3>`
    + `${g.open ? g.items.map(draw).join('') : ''}</div>`;
}

function rowHtml(c, withPlace) {
  const t = title(c);
  const date = S.sort === 'created' ? c.created_at : c.updated_at;
  const section = sectionOf(c) && grouping() !== 'section' ? `<span class="sec" title="Section">${esc(sectionOf(c).name)}</span>` : '';
  const where = esc(placeText(c));
  const mover = (cls, label) => `<button type="button" class="${cls}" data-act="place" aria-haspopup="dialog" title="${where || 'Move to…'}" aria-label="${where ? `${where}. ` : ''}Move ${esc(t)} to…">${label}</button>`;
  const place = !withPlace ? '' : movable(c) ? mover('cell pull place', `<span class="pl cut">${where}</span><span class="hint cut">Move to…</span>${icon('down')}`)
    : `<span class="cell pull place" title="${where}"><span class="pl cut">${where}</span></span>`;
  const access = c.artifact && accessText(c);
  // Threads and other people's artifacts can't be moved, so they don't drag.
  return `<div class="row${S.previewId === c.uuid ? ' cur' : ''}${c.unread ? ' unread' : ''}" data-id="${esc(c.uuid)}" tabindex="-1" draggable="${!c.thread && !c.owner}">`
    + (c.owner ? '<span class="tick" title="Only its owner can change it"></span>' : `<label class="tick"><input type="checkbox" data-pick="row" aria-label="Select ${esc(t)}"></label>`)
    + `<span class="mark">${c.unread ? icon('dot', 'Unread', 'dot') : isPinned(c) ? icon('star', 'Pinned', 'star') : ''}</span>`
    + `<span class="title"><span class="t" title="${esc(t)}">${esc(t)}</span>${section}</span>`
    + (c.artifact ? `<span class="cell cut c-type">${esc(c.typeName)}</span>${place}${projectsHtml(c)}`
      + `<span class="cell cut c-open${c.audience === 'public' && !c.owner ? ' open-to-all' : ''}" title="${esc(access)}">${esc(access)}</span>` : place)
    + `<span class="cell cut date" title="${esc(fmtDate(date))}">${esc(fmtDay(date))}</span>`
    + `<span class="acts">${withPlace ? '' : mover('mv', 'Move to…')}<a class="btn open" href="${esc(itemPath(c))}" target="_blank" rel="noopener" draggable="false" title="Open in a new tab" aria-label="Open ${esc(t)} in a new tab">${icon('out')}</a>`
    + `<button type="button" data-act="rowmenu" aria-haspopup="menu" title="Actions" aria-label="Actions for ${esc(t)}">${icon('more')}</button></span></div>`;
}

// The projects an artifact is in, as its row shows them. It's also the button to add it to others.
function projectsHtml(a) {
  const projects = projectsOf(a);
  const names = `<span class="pl cut">${projects.map(p => `<span title="${p.kind}">${esc(p.name)}</span>`).join(', ')}</span>`;
  const all = esc(projects.map(p => p.name).join(', '));
  if (!addable(a)) return `<span class="cell pull c-proj" title="${all}">${names}</span>`;
  return `<button type="button" class="cell pull c-proj" data-act="project" aria-haspopup="dialog" title="${all || 'Add to project…'}" aria-label="${all ? `In ${all}. ` : ''}Add ${esc(title(a))} to a project…">`
    + `${names}<span class="hint cut">Add to…</span>${icon('down')}</button>`;
}

// Shows them in a row that's drawn already.
export function showProjects(cell, a) {
  const focus = cell === focused();
  cell.outerHTML = projectsHtml(a);
  if (focus) ui.list.querySelector(`.row[data-id="${CSS.escape(a.uuid)}"] .c-proj`).focus({ preventScroll: true });
}

// What depends on the selection: the ticks, and the line above the list.
export function renderSelection() {
  const going = new Map([...kept, ...onTheWay()]);
  for (const row of ui.list.querySelectorAll('.row')) {
    const on = picked().has(row.dataset.id);
    row.classList.toggle('sel', on);
    const job = going.get(row.dataset.id);
    row.classList.toggle('going', !!job);
    for (const cell of row.querySelectorAll('[data-to]')) cell.removeAttribute('data-to');
    if (job) row.querySelector(job.cell || '.place, .mv')?.setAttribute('data-to', job.to);
    const box = row.querySelector('[data-pick]');
    if (box) Object.assign(box, { checked: on, disabled: !!job && !on });
  }
  const setBox = (box, ids) => {
    const on = ids.filter(id => picked().has(id)).length;
    box.checked = on > 0 && on === ids.length;
    box.indeterminate = on > 0 && on < ids.length;
    return on;
  };
  for (const box of ui.list.querySelectorAll('[data-pick=group]')) {
    const g = S.groups.find(x => x.id === box.closest('.group').dataset.group);
    setBox(box, tickable(g.items.map(c => c.uuid)));
  }
  const n = picked().size;
  const kind = viewKind();
  const visible = new Set(S.visible);
  const mine = selectable([...visible]).length;
  const shown = tickable([...visible]);
  const hidden = [...picked()].filter(id => !visible.has(id)).length;
  setBox(ui.all, shown);
  if (n && !ui.all.checked) ui.all.indeterminate = true;
  const theirs = mine < visible.size;
  ui.allLabel.textContent = theirs && !mine ? 'View only' : `Select all ${shown.length}${theirs ? ' of yours' : ''}`;
  ui.count.textContent = n ? `${n} selected${hidden ? ` (${hidden} not shown)` : ''}` : '';
  ui.total.textContent = `of ${S.total}`;
  ui.foldall.textContent = S.groups.some(g => g.open) ? 'Close all groups' : 'Open all groups';
  const place = viewProject() || viewChannel() ? 'Project' : viewFolder() ? 'Folder' : '';
  ui.placeacts.textContent = `${place} actions`;
  ui.back.textContent = S.before ? `Back to ${S.before.size}` : '';
  const through = n ? [] : passable();
  const begun = through.filter(c => S.passed.has(c.uuid)).length;
  ui.onebyone.textContent = `${begun && begun < through.length ? 'Continue' : 'Go through'} one by one`;
  ui.cols.innerHTML = columns().map(([name, cls]) => `<span${cls ? ` class="${cls}"` : ''}>${name}</span>`).join('');

  const items = pickedItems();
  const acts = n ? TOOLBAR[kind].filter(act => (act === 'project' ? items.every(addable) : !['move', 'pass'].includes(act) || items.every(movable))) : [];
  const off = {
    resolve: !items.some(resolvable), reopen: !items.some(isResolved), rename: n !== 1, pass: n < 2,
    pin: kind === 'thread' && !!S.sidebarError,
  };
  const many = n > 1 ? ` ${n}` : '';
  const words = { pin: n ? pinLabel(items) : 'Pin', archive: `Archive${many}…`, delete: `Delete${many}…` };
  for (const btn of ui.selbar.querySelectorAll('.verb')) {
    const { act } = btn.dataset;
    btn.hidden = !acts.includes(act);
    btn.disabled = S.held || !!off[act];
    if (words[act]) btn.textContent = words[act];
  }
  const show = {
    allLabel: !n, count: n, clear: n, total: !n && S.filtered, showall: !n && S.filtered, back: S.before,
    foldall: !n && S.groups.length, onebyone: through.length > 1, placeacts: !n && place, cols: !n,
  };
  for (const [el, on] of Object.entries(show)) ui[el].hidden = !on;
  ui.all.disabled = S.held || !shown.length;
  ui.onebyone.disabled = S.held;
  ui.reload.disabled = ui.org.disabled = S.held || S.busy;
  holdLine();
  fitHeadings();
}

// Leaves the columns without headings where what's beside them takes the room.
export function fitHeadings() {
  ui.cols.classList.remove('off');
  ui.cols.classList.toggle('off', ui.selbar.scrollWidth > ui.selbar.clientWidth + 1);
}

// The headings of the list's columns, each with the class that folds it away.
function columns() {
  const date = [S.sort === 'created' ? 'Created' : 'Last used'];
  const kind = viewKind();
  if (kind === 'artifact') return [['Type', 'c-type'], ['Folder'], ['Project', 'c-proj'], ['Can open it', 'c-open'], date, ['']];
  if (kind === 'thread') return [['Status'], date, ['']];
  return ui.main.dataset.list === 'plain' ? [date, ['']] : [['Project'], date, ['']];
}

// What's being loaded, or when that was done. Only the last is left out of a narrow window.
export function setStatus(text, done = false) {
  ui.status.textContent = text;
  ui.status.classList.toggle('done', done);
}

export function showBanner(text) {
  ui.banner.textContent = text;
  ui.banner.hidden = false;
}

export function hideBanner() {
  ui.banner.hidden = true;
}
