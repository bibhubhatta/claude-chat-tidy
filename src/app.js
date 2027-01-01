// The organizer’s elements and their events.

import { S, ui } from './state.js';
import { assert } from './util.js';
import { folderView, itemById, picked, pickedItems, selectable } from './lookup.js';
import { action, guard } from './actions.js';
import { renameOne } from './bulk.js';
import { dropMove, dropTarget, endDrag, markDrop, onDragStart } from './drag.js';
import { importChats } from './import.js';
import { renderList, renderSelection } from './list.js';
import { openView, reload, setGrouping, setHideShared, toggleAllGroups, toggleGroup } from './load.js';
import {
  channelMenu, closeMenu, folderMenu, itemMenu, menuRuns, onMenuKey, openMenu, openSelectionMenu, projectMenu,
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
      <select id="org" aria-label="Account" hidden></select>
      <span id="status" class="muted"></span>
      <span class="grow"></span>
      <button type="button" id="reload">Reload</button>
      <button type="button" id="close" aria-label="Close" title="Close (Esc)">✕</button>
    </header>
    <div id="banner" class="banner" role="alert" hidden></div>
    <div class="body">
      <nav id="side" aria-label="Projects"></nav>
      <section class="main">
        <div id="pbar" class="pbar" hidden></div>
        <div class="tools">
          <input id="q" type="search" placeholder="Search titles   ( / )" aria-label="Search titles">
          <select id="age" aria-label="Last used">
            <option value="0">Any time</option>
            <option value="30">Not used in 30 days</option>
            <option value="90">Not used in 90 days</option>
            <option value="180">Not used in 6 months</option>
            <option value="365">Not used in a year</option>
          </select>
          <select id="sort" aria-label="Sort">
            <option value="updated">Recently used</option>
            <option value="oldest">Least recently used</option>
            <option value="created">Newest</option>
            <option value="title">Title</option>
          </select>
          <select id="group" aria-label="Group"></select>
          <span class="opts">
            <button type="button" class="link" id="foldall"></button>
            <label class="opt" title="Leave shared projects, folders and artifacts out of the sidebar, lists and pickers"><input type="checkbox" id="hideshared"> Hide shared</label>
          </span>
        </div>
        <div class="selbar">
          <label class="all"><input type="checkbox" id="all"> <span id="allLabel">Select all</span></label>
          <span id="count" class="muted"></span>
          <span class="grow"></span>
          <button type="button" data-act="move">Move to project</button>
          <button type="button" data-act="unproject">Remove from project</button>
          <button type="button" data-act="import" hidden>Import to Cowork</button>
          <button type="button" data-act="folder" hidden>Move to folder</button>
          <button type="button" data-act="rename">Rename</button>
          <button type="button" data-act="pin">Pin</button>
          <button type="button" data-act="resolve" hidden>Resolve</button>
          <button type="button" data-act="reopen" hidden>Reopen</button>
          <button type="button" data-act="duplicate" hidden>Duplicate</button>
          <button type="button" data-act="export">Export</button>
          <button type="button" data-act="more" aria-haspopup="menu">More ▾</button>
          <button type="button" data-act="archive">Archive</button>
          <button type="button" data-act="delete" class="danger-outline">Delete</button>
          <button type="button" data-act="clear">Clear</button>
        </div>
        <div id="list"></div>
      </section>
      <aside id="preview" hidden></aside>
    </div>
    <div id="modal" class="modal" hidden><div class="dialog" role="dialog" aria-modal="true"></div></div>
    <div id="menu" class="menu" role="menu" hidden></div>
    <div id="ghost" class="ghost" aria-hidden="true"></div>`;
  root.appendChild(app);
  const $ = id => app.querySelector('#' + id);
  const refs = {
    app, org: $('org'), status: $('status'), banner: $('banner'), side: $('side'), pbar: $('pbar'), q: $('q'), age: $('age'),
    sort: $('sort'), all: $('all'), allLabel: $('allLabel'), count: $('count'), list: $('list'),
    preview: $('preview'), modal: $('modal'), dialog: app.querySelector('.dialog'), reload: $('reload'), ghost: $('ghost'),
    menu: $('menu'), group: $('group'), foldall: $('foldall'),
  };
  refs.group.addEventListener('change', () => setGrouping(refs.group.value));
  refs.foldall.addEventListener('click', toggleAllGroups);
  $('hideshared').checked = S.hideShared;
  $('hideshared').addEventListener('change', e => setHideShared(e.target.checked));

  $('close').addEventListener('click', () => S.close());
  refs.reload.addEventListener('click', () => guard(reload));
  refs.org.addEventListener('change', () => {
    S.org = refs.org.value;
    S.selected.clear();
    S.view = 'all';
    closePreview();
    guard(reload);
  });
  refs.q.addEventListener('input', () => { S.query = refs.q.value; renderList(); });
  refs.age.addEventListener('change', () => { S.ageDays = Number(refs.age.value); renderList(); });
  refs.sort.addEventListener('change', () => { S.sort = refs.sort.value; renderList(); });
  refs.all.addEventListener('change', () => {
    pick(S.visible, refs.all.checked);
    renderSelection();
  });
  refs.side.addEventListener('click', e => {
    const act = e.target.closest('[data-act]');
    if (act) return void action(act.dataset.act);
    const nav = e.target.closest('[data-view]');
    if (nav) openView(nav.dataset.view);
  });
  for (const bar of [app.querySelector('.selbar'), refs.pbar]) {
    bar.addEventListener('click', e => {
      const btn = e.target.closest('button[data-act]');
      if (!btn || btn.disabled) return;
      if (btn.dataset.act === 'more') openSelectionMenu(btn);
      else action(btn.dataset.act);
    });
  }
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
    guard(() => (drop.folder ? fileArtifacts(drop.artifacts, drop.folder)
      : drop.channelId ? importChats(drop.chats, drop.channelId)
      : drop.section ? fileChats(drop.chats, drop.section)
      : dropMove(drop.chats, drop.targetId)));
  });
  refs.list.addEventListener('contextmenu', e => {
    const row = e.target.closest('.row');
    if (!row || e.target.closest('a') || S.busy) return; // the ↗ link keeps the browser's own menu
    const items = gestureChats(row.dataset.id);
    e.preventDefault();
    openMenu(e.clientX, e.clientY, itemMenu(items), row);
  });
  refs.side.addEventListener('contextmenu', e => {
    const nav = e.target.closest('.nav[data-view]');
    if (!nav || S.busy) return;
    const p = S.projects.find(x => x.uuid === nav.dataset.view);
    const ch = S.channels.find(x => x.id === nav.dataset.view);
    const folder = S.folders?.find(f => folderView(f) === nav.dataset.view);
    if (!p && !ch && !folder) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, p ? projectMenu(p) : ch ? channelMenu(ch) : folderMenu(folder), nav);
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
  const heading = e.target.closest('.ghead button');
  if (heading) return toggleGroup(heading.closest('.group').dataset.group);
  const row = e.target.closest('.row');
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.matches('input[type=checkbox]')) return toggle(row, e.target.checked, e.shiftKey);
  if (e.target.closest('a')) return; // the open-in-new-tab link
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
