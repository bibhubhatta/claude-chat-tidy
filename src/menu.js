// The right-click menus.

import { NO_SHARED_CONVERT, NOT_ALLOWED, OWNER_ONLY } from './constants.js';
import { S, ui } from './state.js';
import { assert, esc, plural } from './util.js';
import {
  addable, channelPath, convertible, folderPath, folderView, isResolved, itemPath, markLabel, noFolderDelete, noSections, nounFor,
  openChannels, pickedItems, pinLabel, resolvable, sectionOf, title,
} from './lookup.js';
import { guard } from './actions.js';
import { deleteFolder, duplicateArtifacts, renameFolder } from './artifacts.js';
import { archiveChats, deleteItems, exportChats, markItems, pinItems, renameOne, resolveThreads } from './bulk.js';
import { archiveChannel, deleteChannel, renameChannel } from './channels.js';
import { convertProject } from './convert.js';
import { importChats } from './import.js';
import { later } from './line.js';
import { fileJob } from './move.js';
import { startPass } from './pass.js';
import { fileIn, openPicker, placesFor } from './picker.js';
import { refocus } from './preview.js';
import { deleteProject } from './projects.js';

let menuRuns = []; // what each item of the open context menu does
let menuMark = null; // the row or sidebar entry the open context menu is for

// The toolbar's More button: everything the selection's own menu offers.
export function openSelectionMenu(btn) {
  openMenuAt(btn, itemMenu(pickedItems()), btn);
}

// The menu of a project, Cowork project or folder, under the button for it.
export function openPlaceMenu(view, btn) {
  const nav = btn.previousElementSibling;
  openMenuAt(btn, placeMenu(view), nav?.matches('.nav') ? nav : btn);
}

// The menu for a sidebar entry, or null for one that has none.
export function placeMenu(view) {
  const p = S.projects.find(x => x.uuid === view);
  const ch = S.channels.find(x => x.id === view);
  const f = S.folders?.find(x => folderView(x) === view);
  return p ? projectMenu(p) : ch ? channelMenu(ch) : f ? folderMenu(f) : null;
}

export function openMenuAt(btn, items, mark) {
  const { left, bottom } = btn.getBoundingClientRect();
  openMenu(left, bottom + 4, items, mark);
}

export function itemMenu(items) {
  assert(items.length > 0, 'a menu needs something to act on');
  return { chat: chatMenu, thread: threadMenu, artifact: artifactMenu }[nounFor(items)](items);
}

// Menu items: { label, run, disabled?, danger?, why? } runs an action,
// { label, href } opens a link in a new tab, { head } is a heading and
// 'sep' a divider. Falsy entries are skipped.
function chatMenu(chats) {
  const one = chats.length === 1;
  const inProject = chats.filter(c => c.project_uuid);
  const inSection = chats.filter(sectionOf);
  const hidden = chats.filter(c => !S.visible.includes(c.uuid)).length;
  return [
    { head: one ? title(chats[0]) : `${plural(chats.length, 'selected chat')}${hidden ? ` (${hidden} not shown)` : ''}` },
    one && { label: 'Open in new tab ↗', href: `/chat/${chats[0].uuid}` },
    { label: 'Move to…', run: (at, row) => openPicker(at, chats, row) },
    !one && { label: 'Go through one by one', run: () => startPass(chats, true) },
    inProject.length && { label: 'Remove from project', run: () => takeOut('project', inProject, chats) },
    inSection.length && { label: 'Remove from section', run: () => takeOut('sidebar', inSection, chats) },
    openChannels().length && { label: 'Import into Cowork project…', run: () => importChats(chats, null) },
    { label: 'Rename…', run: () => renameOne(chats[0]), disabled: !one },
    { label: pinLabel(chats), run: () => pinItems(chats) },
    { label: markLabel(chats), run: () => markItems(chats), disabled: !chats.some(c => c.markable), why: 'claude.ai can mark only chats Claude has replied in.' },
    { label: 'Export…', run: () => exportChats(chats) },
    'sep',
    { label: one ? 'Archive…' : `Archive ${plural(chats.length, 'chat')}…`, run: () => archiveChats(chats) },
    { label: one ? 'Delete…' : `Delete ${plural(chats.length, 'chat')}…`, run: () => deleteItems(chats), danger: true },
  ];
}

function takeOut(way, items, asked) {
  later(fileJob(way, items.map(c => ({ c, to: null }))), asked);
}

function projectMenu(p) {
  return [
    { head: p.name },
    { label: 'Open in claude.ai ↗', href: `/project/${p.uuid}` },
    p.moved_to && { label: 'Open its Cowork project ↗', href: channelPath(p.moved_to) },
    convertible(p) && { label: 'Convert to Cowork project…', run: () => convertProject(p), disabled: p.is_private === false, why: NO_SHARED_CONVERT },
    'sep',
    { label: 'Delete project…', run: () => deleteProject(p), danger: true, disabled: !p.can_delete, why: 'Only the project’s owner can delete it.' },
  ];
}

function channelMenu(ch) {
  const owner = { disabled: !ch.owned, why: OWNER_ONLY };
  return [
    { head: ch.name },
    { label: 'Open in claude.ai ↗', href: channelPath(ch.id) },
    { label: 'Rename…', run: () => renameChannel(ch), ...owner },
    { label: ch.archived ? 'Restore' : 'Archive…', run: () => archiveChannel(ch), ...owner },
    'sep',
    { label: 'Delete Cowork project…', run: () => deleteChannel(ch), danger: true, ...owner },
  ];
}

function folderMenu(f) {
  const why = noFolderDelete(f);
  return [
    { head: f.path },
    { label: 'Open in claude.ai ↗', href: folderPath(f) },
    { label: 'Rename…', run: () => renameFolder(f), disabled: !f.can.has('rename'), why: NOT_ALLOWED },
    'sep',
    { label: 'Delete folder…', run: () => deleteFolder(f), danger: true, disabled: !!why, why },
  ];
}

// claude.ai has no released way to move a thread to another Cowork project,
// so the menu has no move.
function threadMenu(threads) {
  const one = threads.length === 1;
  const hidden = threads.filter(t => !S.visible.includes(t.uuid)).length;
  const open = threads.filter(resolvable);
  const resolved = threads.filter(isResolved);
  return [
    { head: one ? title(threads[0]) : `${plural(threads.length, 'selected thread')}${hidden ? ` (${hidden} not shown)` : ''}` },
    one && { label: 'Open in new tab ↗', href: itemPath(threads[0]) },
    { label: 'Rename…', run: () => renameOne(threads[0]), disabled: !one },
    { label: pinLabel(threads), run: () => pinItems(threads), disabled: !!S.sidebarError, why: noSections() },
    { label: markLabel(threads), run: () => markItems(threads) },
    open.length && { label: one ? 'Resolve' : `Resolve ${plural(open.length, 'thread')}`, run: () => resolveThreads(threads, true) },
    resolved.length && { label: one ? 'Reopen' : `Reopen ${plural(resolved.length, 'thread')}`, run: () => resolveThreads(threads, false) },
    { label: 'Export…', run: () => exportChats(threads) },
    'sep',
    { label: one ? 'Delete…' : `Delete ${plural(threads.length, 'thread')}…`, run: () => deleteItems(threads), danger: true },
  ];
}

function artifactMenu(artifacts) {
  const one = artifacts.length === 1;
  if (artifacts[0].owner) return [{ head: title(artifacts[0]) }, { label: 'Open in new tab ↗', href: itemPath(artifacts[0]) }];
  const inFolder = artifacts.filter(a => a.folder);
  const inProjects = placesFor(artifacts, true).filter(p => p.out);
  const hidden = artifacts.filter(a => !S.visible.includes(a.uuid)).length;
  return [
    { head: one ? title(artifacts[0]) : `${plural(artifacts.length, 'selected artifact')}${hidden ? ` (${hidden} not shown)` : ''}` },
    one && { label: 'Open in new tab ↗', href: itemPath(artifacts[0]) },
    S.folders && { label: 'Move to…', run: (at, row) => openPicker(at, artifacts, row) },
    S.folders && !one && { label: 'Go through one by one', run: () => startPass(artifacts, true) },
    inFolder.length && { label: 'Remove from folder', run: () => takeOut('folder', inFolder, artifacts) },
    addable(artifacts[0]) && { label: 'Add to project…', run: (at, row) => openPicker(at, artifacts, row, true) },
    inProjects.length === 1 && { label: `Remove from “${inProjects[0].name}”`, run: () => later(fileIn(inProjects[0], artifacts), artifacts) },
    inProjects.length > 1 && { label: 'Remove from project…', run: (at, row) => openPicker(at, artifacts, row, true) },
    { label: 'Rename…', run: () => renameOne(artifacts[0]), disabled: !one },
    { label: pinLabel(artifacts), run: () => pinItems(artifacts) },
    { label: 'Duplicate', run: () => duplicateArtifacts(artifacts) },
    'sep',
    { label: one ? 'Delete…' : `Delete ${plural(artifacts.length, 'artifact')}…`, run: () => deleteItems(artifacts), danger: true },
  ];
}

// Opens a menu with these items, and marks what it's for.
export function openMenu(left, top, items, mark) {
  closeMenu();
  const m = ui.menu;
  menuRuns = [];
  m.innerHTML = items.filter(Boolean).map(it => {
    if (it === 'sep') return '<hr>';
    if (it.head) return `<div class="mhead" title="${esc(it.head)}">${esc(it.head)}</div>`;
    if (it.href) return `<a role="menuitem" href="${esc(it.href)}" target="_blank" rel="noopener">${esc(it.label)}</a>`;
    assert(typeof it.run === 'function', `menu item ${it.label} needs an action`);
    menuRuns.push(it.run);
    return `<button type="button" role="menuitem" data-i="${menuRuns.length - 1}"${it.danger ? ' class="danger-text"' : ''}`
      + `${it.disabled ? ` disabled${it.why ? ` title="${esc(it.why)}"` : ''}` : ''}>${esc(it.label)}</button>`;
  }).join('');
  menuMark = mark;
  mark.classList.add('ctx');
  // Measured at the corner first, so the right edge doesn't squeeze it. Near
  // an edge it opens up or to the left of the pointer, as the browser's own
  // menu does, so the pointer never lands on an item.
  m.style.left = m.style.top = '0px';
  m.hidden = false;
  const { width, height } = m.getBoundingClientRect();
  const x = left + width + 4 <= innerWidth ? left : left - width;
  const y = top + height + 4 <= innerHeight ? top : top - height;
  m.style.left = `${Math.max(4, x)}px`;
  m.style.top = `${Math.max(4, y)}px`;
  menuItems()[0]?.focus({ preventScroll: true });
}

// Does what an item of the open menu says. It gets the menu's place, and the id of the row it was for.
export function runMenuItem(i) {
  const run = menuRuns[i];
  assert(run, 'menu item must have an action');
  const { left, top } = ui.menu.getBoundingClientRect();
  const row = menuMark?.dataset.id;
  closeMenu();
  guard(() => run({ left, top, bottom: top - 4 }, row));
}

// Hides the menu but keeps its items, so a link that was just clicked
// still opens.
export function closeMenu() {
  if (!ui.app || ui.menu.hidden) return;
  ui.menu.hidden = true;
  menuMark?.classList.remove('ctx');
  menuMark = null;
}

function menuItems() {
  return [...ui.menu.querySelectorAll('[role=menuitem]:not(:disabled)')];
}

export function onMenuKey(e) {
  const items = menuItems();
  const i = items.indexOf(ui.menu.getRootNode().activeElement);
  const go = n => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
  if (e.key === 'ArrowDown') go(i + 1);
  else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(-1);
  else if (e.key === 'Tab') { e.preventDefault(); closeMenu(); refocus(); }
}
