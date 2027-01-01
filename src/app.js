// The organizer’s elements and their events.

import { icon } from './icons.js';
import { S, ui } from './state.js';
import { assert } from './util.js';
import { itemById, picked, pickedItems, selectable } from './lookup.js';
import { action, guard } from './actions.js';
import { renameOne } from './bulk.js';
import { dropMove, dropTarget, endDrag, markDrop, onDragStart } from './drag.js';
import { importChats } from './import.js';
import { renderList, renderSelection } from './list.js';
import { openTab, openView, reload, setGrouping, setHideShared, toggleAllGroups, toggleGroup } from './load.js';
import {
  closeMenu, itemMenu, menuRuns, onMenuKey, openMenu, openMenuAt, openPlaceMenu, openSelectionMenu, placeMenu,
} from './menu.js';
import { fileArtifacts, fileChats } from './move.js';
import { closePreview, openPreview, refocus } from './preview.js';

export function buildApp(root) {
  const app = document.createElement('div');
  app.className = 'app';
  app.hidden = true;
  app.tabIndex = -1; // keeps keyboard focus inside the organizer when a focused control goes away
  app.innerHTML = `
    <header>
      <strong class="brand">Chat Tidy</strong>
      <div class="tabs" id="tabs" role="group" aria-label="What to organize"></div>
      <span class="grow"></span>
      <label class="opt" title="Leave shared projects, folders and artifacts out of the sidebar, lists and pickers"><input type="checkbox" id="hideshared"> Hide shared</label>
      <select id="org" aria-label="Account" hidden></select>
      <span id="status" class="muted"></span>
      <button type="button" id="reload">Reload</button>
      <button type="button" id="close" aria-label="Close" title="Close (Esc)">${icon('close')}</button>
    </header>
    <div id="banner" class="banner" role="alert" hidden></div>
    <div class="body">
      <nav id="side" aria-label="Places"></nav>
      <section class="main" id="main">
        <div class="tools">
          <label class="find">${icon('search')}<input id="q" type="search" aria-label="Search titles"><kbd>/</kbd></label>
          <span class="filter"><select id="age" aria-label="Last used"></select><button type="button" id="noage" aria-label="Clear this filter" title="Clear this filter">${icon('close')}</button></span>
          <span class="filter"><select id="sort" aria-label="Sort">
            <option value="updated">Recently used first</option>
            <option value="created">Newest first</option>
            <option value="oldest">Least recently used first</option>
            <option value="title">By title</option>
          </select></span>
          <span class="filter"><select id="group" aria-label="Group"></select></span>
        </div>
        <div class="selbar" id="selbar">
          <label class="tick"><input type="checkbox" id="all" aria-label="Select all shown"></label>
          <label class="all" id="allLabel" for="all"></label>
          <strong id="count"></strong>
          <span id="total" class="muted"></span>
          <button type="button" class="link" id="showall">Show all</button>
          <button type="button" class="link" id="clear">Clear</button>
          <button type="button" class="link" id="back"></button>
          <button type="button" class="link" id="foldall"></button>
          <button type="button" class="link" id="placeacts" aria-haspopup="menu"></button>
          <button type="button" class="verb primary" data-act="move">Move to project…</button>
          <button type="button" class="verb primary" data-act="folder">Move to folder…</button>
          <button type="button" class="verb" data-act="resolve">Resolve</button>
          <button type="button" class="verb" data-act="reopen">Reopen</button>
          <button type="button" class="verb" data-act="archive"></button>
          <button type="button" class="verb fold2" data-act="duplicate">Duplicate</button>
          <button type="button" class="verb danger-text fold3" data-act="delete"></button>
          <button type="button" class="verb fold1" data-act="pin"></button>
          <button type="button" class="verb fold1" data-act="rename">Rename</button>
          <button type="button" class="verb fold1" data-act="export">Export</button>
          <button type="button" class="verb" data-act="more" aria-haspopup="menu">More ${icon('down')}</button>
          <span class="cols" id="cols"></span>
        </div>
        <div id="list"></div>
      </section>
      <aside id="preview" aria-label="Preview" hidden></aside>
    </div>
    <div id="modal" class="modal" hidden><div class="dialog" role="dialog" aria-modal="true"></div></div>
    <div id="menu" class="menu" role="menu" hidden></div>
    <div id="ghost" class="ghost" aria-hidden="true"></div>`;
  root.appendChild(app);
  const refs = { app, dialog: app.querySelector('.dialog') };
  for (const el of app.querySelectorAll('[id]')) refs[el.id] = el;

  refs.tabs.addEventListener('click', e => {
    const tab = e.target.closest('[data-tab]');
    if (tab) openTab(tab.dataset.tab);
  });
  refs.hideshared.checked = S.hideShared;
  refs.hideshared.addEventListener('change', () => setHideShared(refs.hideshared.checked));
  refs.close.addEventListener('click', () => S.close());
  refs.reload.addEventListener('click', () => guard(reload));
  refs.org.addEventListener('change', () => {
    S.org = refs.org.value;
    S.selected.clear();
    S.before = null;
    S.tabs = {};
    S.view = 'all';
    closePreview();
    guard(reload);
  });

  refs.q.addEventListener('input', () => { S.query = refs.q.value; renderList(); });
  refs.age.addEventListener('change', () => { S.ageDays = Number(refs.age.value); renderList(); });
  refs.sort.addEventListener('change', () => { S.sort = refs.sort.value; renderList(); });
  refs.group.addEventListener('change', () => setGrouping(refs.group.value));
  refs.noage.addEventListener('click', () => { S.ageDays = 0; renderList(); refs.age.focus(); });
  refs.showall.addEventListener('click', () => {
    S.ageDays = 0;
    S.query = refs.q.value = '';
    renderList();
    refocus();
  });

  refs.all.addEventListener('change', () => pickAll(S.visible, refs.all.checked));
  refs.clear.addEventListener('click', () => pickAll([...picked()], false));
  refs.back.addEventListener('click', () => {
    picked().clear();
    for (const id of S.before) picked().add(id);
    S.before = null;
    renderSelection();
    refocus();
  });
  refs.foldall.addEventListener('click', toggleAllGroups);
  refs.placeacts.addEventListener('click', () => openPlaceMenu(S.view, refs.placeacts));
  refs.selbar.addEventListener('click', e => {
    const btn = e.target.closest('.verb');
    if (!btn) return;
    if (btn.dataset.act === 'more') openSelectionMenu(btn);
    else action(btn.dataset.act);
  });

  refs.side.addEventListener('click', e => {
    const act = e.target.closest('[data-act]');
    if (act?.dataset.act === 'placemenu') return openPlaceMenu(act.previousElementSibling.dataset.view, act);
    if (act) return void action(act.dataset.act);
    const nav = e.target.closest('[data-view]');
    if (nav) openView(nav.dataset.view);
  });
  refs.list.addEventListener('click', onListClick);
  refs.list.addEventListener('dragstart', onDragStart);
  refs.list.addEventListener('dragend', endDrag);
  refs.side.addEventListener('dragover', e => {
    const drop = dropTarget(e);
    markDrop(drop?.nav);
    if (!drop) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  refs.side.addEventListener('dragleave', e => {
    if (!refs.side.contains(e.relatedTarget)) markDrop(null);
  });
  refs.side.addEventListener('drop', e => {
    const drop = dropTarget(e);
    endDrag();
    if (!drop) return;
    e.preventDefault();
    guard(() => (drop.artifacts ? fileArtifacts(drop.artifacts, drop.folder)
      : drop.channelId ? importChats(drop.chats, drop.channelId)
      : drop.section ? fileChats(drop.chats, drop.section)
      : dropMove(drop.chats, drop.targetId)));
  });
  refs.list.addEventListener('contextmenu', e => {
    const row = e.target.closest('.row');
    if (!row || e.target.closest('a') || S.busy) return; // the ↗ link keeps the browser's own menu
    e.preventDefault();
    openMenu(e.clientX, e.clientY, itemMenu(gestureChats(row.dataset.id)), row);
  });
  refs.side.addEventListener('contextmenu', e => {
    const nav = e.target.closest('.nav[data-view]');
    const items = nav && !S.busy && placeMenu(nav.dataset.view);
    if (!items) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, items, nav);
  });
  refs.menu.addEventListener('click', e => {
    if (e.target.closest('a')) return void closeMenu(); // the browser opens the link
    const btn = e.target.closest('button[data-i]');
    if (!btn || btn.disabled) return;
    const run = menuRuns[Number(btn.dataset.i)];
    assert(run, 'menu item must have an action');
    closeMenu();
    guard(run);
  });
  refs.menu.addEventListener('keydown', onMenuKey);
  app.addEventListener('pointerdown', e => { if (!refs.menu.contains(e.target)) closeMenu(); }, true);
  app.addEventListener('scroll', e => { if (!refs.menu.contains(e.target)) closeMenu(); }, true);
  for (const type of ['blur', 'resize']) window.addEventListener(type, closeMenu);
  refs.preview.addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'close-preview') closePreview();
    else if (btn.dataset.act === 'rename-preview') guard(() => renameOne(itemById(S.previewId)));
  });
  app.addEventListener('keydown', e => {
    e.stopPropagation(); // keep claude.ai's own shortcuts from reacting while the organizer is open
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!refs.menu.hidden) { closeMenu(); refocus(); }
      else if (!refs.modal.hidden) S.closeModal?.();
      else if (!refs.preview.hidden) closePreview();
      else S.close();
    } else if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
      e.preventDefault();
      refs.q.focus();
    }
  });
  return refs;
}

function onListClick(e) {
  const box = e.target.closest('[data-pick=group]');
  if (box) return pickAll(S.groups.find(g => g.id === box.closest('.group').dataset.group).items.map(c => c.uuid), box.checked);
  const heading = e.target.closest('.ghead button');
  if (heading) return toggleGroup(heading.closest('.group').dataset.group);
  const row = e.target.closest('.row');
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.matches('[data-pick]')) return toggle(row, e.target.checked, e.shiftKey);
  if (e.target.closest('a, .tick')) return; // the open-in-new-tab link, or the label whose box gets a click of its own
  const more = e.target.closest('[data-act=rowmenu]');
  if (more) return openMenuAt(more, itemMenu(gestureChats(id)), row);
  if (itemById(id).owner) return openPreview(id);
  if (e.ctrlKey || e.metaKey) return toggle(row, !picked().has(id), false);
  if (e.shiftKey) return toggle(row, true, true);
  openPreview(id);
}

function toggle(row, on, range) {
  const at = [...ui.list.querySelectorAll('.row')].indexOf(row);
  const id = S.visible[at];
  assert(id === row.dataset.id, 'clicked row must be where S.visible has it');
  const from = range ? anchorAt() : -1;
  pick(from < 0 ? [id] : S.visible.slice(Math.min(from, at), Math.max(from, at) + 1), on);
  S.anchor = { id, at };
  S.before = null;
  renderSelection();
}

// Ticks or clears a whole list or group. That can replace a selection made by
// hand, so the one before it can be brought back.
function pickAll(ids, on) {
  const before = new Set(picked());
  pick(ids, on);
  S.before = before.size > 0 && before.size !== picked().size ? before : null;
  renderSelection();
}

// Selects these items or takes them out of the selection. What others shared can't be selected.
function pick(ids, on) {
  for (const id of selectable(ids)) on ? picked().add(id) : picked().delete(id);
}

// Where the last clicked row is now, or -1. The list may have changed since.
function anchorAt() {
  if (!S.anchor) return -1;
  const { id, at } = S.anchor;
  return S.visible[at] === id ? at : S.visible.indexOf(id);
}

// A gesture on a selected chat acts on the whole selection, as the toolbar
// does. On any other chat it acts on that chat alone and leaves the
// selection as it is.
export function gestureChats(id) {
  if (!picked().has(id)) {
    const c = itemById(id);
    assert(c, 'a chat in the list must be loaded');
    return [c];
  }
  return pickedItems();
}
