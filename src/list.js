// Drawing the sidebar, the list and the toolbar.

import { GROUPINGS, MONTH, NO_SHARED_CONVERT, NOT_ALLOWED, OWNER_ONLY, THREAD_STATUS } from './constants.js';
import { S, SORTS, ui } from './state.js';
import { assert, esc, fmtDate, plural } from './util.js';
import {
  audienceName, channelPath, chatById, closed, convertible, folderOf, folderPath, folderView, grouping, groupKey,
  isPinned, isResolved, isShared, itemPath, listItems, noFolderDelete, openChannels, picked, pickedItems,
  pinLabel, projectName, projectsOf, resolvable, sectionById, sectionOf, selectable, threadStatus, title,
  typeView, unhidden, unreadChannels, viewChannel, viewFolder, viewKind,
} from './lookup.js';
import { TOOLBAR } from './menu.js';

export function renderAll() {
  renderSide();
  renderList();
}

export function renderSide() {
  const counts = new Map();
  let none = 0;
  let pinned = 0;
  for (const c of S.chats) {
    if (c.project_uuid) counts.set(c.project_uuid, (counts.get(c.project_uuid) || 0) + 1);
    else none++;
    if (isPinned(c)) pinned++;
  }
  const item = (view, label, n, tags = '') =>
    `<button type="button" class="nav${S.view === view ? ' on' : ''}" data-view="${esc(view)}" title="${esc(label)}"><span class="nl">${esc(label)}</span>${tags}<span class="nc">${n}</span></button>`;
  const inSection = id => S.chats.filter(c => sectionOf(c)?.id === id).length;
  const sections = S.sidebar.sections.length || S.sidebarError
    ? '<div class="navhead"><span>Sections</span></div>'
      + S.sidebar.sections.map(s => item(s.id, s.name, inSection(s.id))).join('')
      + (S.sidebarError ? `<p class="navnote">Couldn't load the sections of claude.ai's sidebar. ${esc(S.sidebarError)}</p>` : '')
    : '';
  const projects = unhidden([...S.projects]).sort((a, b) => (a.archived - b.archived) || a.name.localeCompare(b.name));
  const channels = unhidden([...S.channels]).sort((a, b) => (closed(a) - closed(b)) || a.name.localeCompare(b.name));
  const cowork = S.channels.length || S.channelsError
    ? `<div class="navhead"><span>Cowork projects</span>${S.channels.length ? '<button type="button" class="link" data-act="newchannel" aria-label="New Cowork project">+ New</button>' : ''}</div>`
      + channels.map(ch => item(ch.id, ch.name, S.threadCounts.get(ch.id) ?? '', channelTags(ch))).join('')
      + (S.channelsError ? `<p class="navnote">Couldn't load Cowork projects. ${esc(S.channelsError)}</p>` : '')
    : '';
  const mine = unhidden(S.artifacts);
  const theirs = mine.filter(a => a.owner).length;
  const types = new Map(mine.map(a => [typeView(a), a.typeName]));
  const artifacts = S.artifactsError
    ? `<div class="navhead"><span>Artifacts</span></div><p class="navnote">Couldn't load artifacts. ${esc(S.artifactsError)}</p>`
    : '<div class="navhead"><span>Artifacts</span><button type="button" class="link" data-act="newartifact" aria-label="New artifact">+ New</button></div>'
      + item('artifacts', 'All artifacts', mine.length) + item('artifacts:pinned', 'Pinned artifacts', mine.filter(isPinned).length)
      + (theirs ? item('artifacts:shared', 'Shared with you', theirs) : '')
      + [...types].sort((a, b) => a[1].localeCompare(b[1])).map(([view, name]) => item(view, name, mine.filter(a => typeView(a) === view).length)).join('')
      + (S.sharedError ? `<p class="navnote">Couldn't load the artifacts others shared with you. ${esc(S.sharedError)}</p>` : '')
      + (S.channelsRead && unreadChannels().length ? `<p class="navnote">Couldn't read all of ${plural(unreadChannels().length, 'Cowork project')}, so some artifacts may not show their project.</p>` : '')
      + (S.folders ? '<div class="navhead"><span>Artifact folders</span><button type="button" class="link" data-act="newfolder" aria-label="New folder">+ New</button></div>'
        + unhidden(S.folders).map(f => item(folderView(f), f.path, mine.filter(a => a.folder === f.id).length, f.shared ? '<span class="tag shared">Shared</span>' : '')).join('') : '');
  ui.side.innerHTML = item('all', 'All chats', S.chats.length) + item('none', 'No project', none) + item('pinned', 'Pinned', pinned)
    + sections
    + `<div class="navhead"><span>Projects</span><button type="button" class="link" data-act="newproject">+ New</button></div>`
    + projects.map(p => item(p.uuid, p.name, counts.get(p.uuid) || 0, projectTags(p))).join('')
    + cowork
    + artifacts;
  renderProjectBar(counts.get(S.view) || 0);
}

// Shown above the list while a project, Cowork project or folder is open.
function renderProjectBar(chatCount) {
  const ch = viewChannel();
  if (ch) {
    ui.pbar.hidden = false;
    const owner = ch.owned ? '' : ` disabled title="${esc(OWNER_ONLY)}"`;
    const read = S.threadsOf === ch.id && !S.threadsLoading && !S.threadsError;
    ui.pbar.innerHTML = `<strong class="pname">${esc(ch.name)}</strong><span class="tag">Cowork</span>${channelTags(ch)}`
      + `${read ? `<span class="muted">${plural(S.threads.length, 'thread')}</span>` : ''}<span class="grow"></span>`
      + `<a href="${esc(channelPath(ch.id))}" target="_blank" rel="noopener">Open in claude.ai ↗</a>`
      + `<button type="button" data-act="renamechannel"${owner}>Rename project</button>`
      + `<button type="button" data-act="archivechannel"${owner}>${ch.archived ? 'Restore' : 'Archive'}</button>`
      + `<button type="button" data-act="deletechannel" class="danger-outline"${owner}>Delete project</button>`;
    return;
  }
  const f = viewFolder();
  if (f) {
    const why = noFolderDelete(f);
    ui.pbar.hidden = false;
    ui.pbar.innerHTML = `<strong class="pname">${esc(f.path)}</strong><span class="tag">Folder</span>${f.shared ? '<span class="tag shared">Shared</span>' : ''}`
      + `<span class="muted">${plural(unhidden(S.artifacts).filter(a => a.folder === f.id).length, 'artifact')}</span><span class="grow"></span>`
      + `<a href="${esc(folderPath(f))}" target="_blank" rel="noopener">Open in claude.ai ↗</a>`
      + `<button type="button" data-act="renamefolder"${f.can.has('rename') ? '' : ` disabled title="${esc(NOT_ALLOWED)}"`}>Rename folder</button>`
      + `<button type="button" data-act="deletefolder" class="danger-outline"${why ? ` disabled title="${esc(why)}"` : ''}>Delete folder</button>`;
    return;
  }
  const p = S.projects.find(x => x.uuid === S.view);
  ui.pbar.hidden = !p;
  if (!p) return void (ui.pbar.innerHTML = '');
  ui.pbar.innerHTML = `<strong class="pname">${esc(p.name)}</strong>${projectTags(p)}`
    + `<span class="muted">${plural(chatCount, 'chat')}</span><span class="grow"></span>`
    + `<a href="/project/${esc(p.uuid)}" target="_blank" rel="noopener">Open in claude.ai ↗</a>`
    + (p.moved_to ? `<a href="${esc(channelPath(p.moved_to))}" target="_blank" rel="noopener">Open its Cowork project ↗</a>` : '')
    + (convertible(p) ? `<button type="button" data-act="convertproject"${p.is_private === false ? ` disabled title="${esc(NO_SHARED_CONVERT)}"` : ''}>Convert to Cowork</button>` : '')
    + `<button type="button" data-act="deleteproject" class="danger-outline"${p.can_delete ? '' : ' disabled title="Only the project’s owner can delete it."'}>Delete project</button>`;
}

function projectTags(p) {
  return (p.is_private === false ? '<span class="tag shared">Shared</span>' : '')
    + (p.moved_to ? '<span class="tag">Moved to Cowork</span>' : p.archived ? '<span class="tag">Archived</span>' : '');
}

function channelTags(ch) {
  return (ch.shared ? '<span class="tag shared">Shared</span>' : '') + (ch.archived ? '<span class="tag">Archived</span>' : '')
    + (ch.disabled ? '<span class="tag">Unavailable</span>' : '');
}

export function renderList() {
  const q = S.query.trim().toLowerCase();
  const cutoff = S.ageDays ? Date.now() - S.ageDays * 864e5 : 0;
  const ch = viewChannel();
  const kind = viewKind();
  let rows = unhidden(listItems()).filter(c => {
    if (ch) return true; // S.threads holds only the open Cowork project's threads
    if (S.view === 'artifacts') return true;
    if (S.view === 'artifacts:pinned') return isPinned(c);
    if (S.view === 'artifacts:shared') return !!c.owner;
    if (viewFolder()) return c.folder === viewFolder().id;
    if (kind === 'artifact') return typeView(c) === S.view;
    if (S.view === 'none') return !c.project_uuid;
    if (S.view === 'pinned') return isPinned(c);
    if (sectionById(S.view)) return sectionOf(c)?.id === S.view;
    if (S.view !== 'all') return c.project_uuid === S.view;
    return true;
  });
  if (q) rows = rows.filter(c => title(c).toLowerCase().includes(q));
  if (cutoff) rows = rows.filter(c => Date.parse(c.updated_at) < cutoff);
  const sorter = SORTS[S.sort];
  assert(sorter, `unknown sort ${S.sort}`);
  rows.sort(sorter);
  const by = grouping();
  const groups = by ? intoGroups(rows, by) : [];
  S.visible = (by ? groups.filter(g => g.open).flatMap(g => g.items) : rows).map(c => c.uuid);
  if (ui.group.dataset.kind !== kind) {
    ui.group.dataset.kind = kind;
    ui.group.innerHTML = Object.entries({ '': 'No groups', ...GROUPINGS[kind] }).map(([way, name]) => `<option value="${way}">${name}</option>`).join('');
  }
  ui.group.value = by;
  ui.foldall.hidden = !groups.length;
  ui.foldall.textContent = groups.some(g => g.open) ? 'Collapse all' : 'Expand all';
  const empty = S.loading || (ch && S.threadsLoading) ? 'Loading…'
    : !ch ? `No ${kind}s match.`
    : S.threadsError ? `Couldn't load its threads. ${S.threadsError}`
    : S.threads.length ? 'No threads match.'
    : 'This Cowork project has no threads.' + (closed(ch) ? '' : ' To import chats into it, drag them onto it in the sidebar, or right-click them.');
  ui.list.innerHTML = rows.length ? (by ? groups.map(groupHtml) : rows.map(rowHtml)).join('') : `<p class="empty">${esc(empty)}</p>`;
  renderSelection();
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

function groupHtml(g) {
  return `<div class="group" data-group="${esc(g.id)}"><h3 class="ghead"><button type="button" aria-expanded="${g.open}">`
    + `<span class="gname">${esc(g.name)}</span>${g.tag ? `<span class="tag${g.tag === 'Shared' ? ' shared' : ''}">${esc(g.tag)}</span>` : ''}<span class="nc">${g.items.length}</span></button></h3>`
    + `${g.open ? g.items.map(rowHtml).join('') : ''}</div>`;
}

function rowHtml(c) {
  const t = title(c);
  // Threads and other people's artifacts can't be moved, so they don't drag.
  return `<div class="row${S.previewId === c.uuid ? ' cur' : ''}" data-id="${esc(c.uuid)}" draggable="${!c.thread && !c.owner}">`
    + `<input type="checkbox" aria-label="Select ${esc(t)}"${c.owner ? ' disabled title="Only its owner can change it"' : ''}>`
    + `<div class="cell"><div class="t">${c.unread ? '<span class="dot" title="Unread">●</span>' : ''}${isPinned(c) ? '<span class="star" title="Pinned">★</span>' : ''}${esc(t)}</div>`
    + `<div class="m">${rowMeta(c)}</div></div>`
    + `<a class="open" href="${esc(itemPath(c))}" target="_blank" rel="noopener" draggable="false" title="Open in a new tab" aria-label="Open ${esc(t)} in a new tab">↗</a></div>`;
}

// The line under a row's title: its tags and date.
export function rowMeta(c) {
  const status = c.thread && threadStatus(c);
  const project = c.project_uuid ? `<span class="ptag">${esc(projectName(c))}</span>` : status ? `<span class="tag">${esc(status)}</span>` : c.artifact ? artifactTags(c) : '';
  const section = sectionOf(c) ? `<span class="tag" title="Section">${esc(sectionOf(c).name)}</span>` : '';
  return `${project}${section}<span>${esc(fmtDate(c.updated_at))}</span>`;
}

function artifactTags(a) {
  const audience = audienceName(a);
  return `<span class="tag">${esc(a.typeName)}</span>${audience ? `<span class="tag shared">${esc(audience)}</span>` : ''}`
    + (a.owner ? `<span class="ptag" title="Shared by">by ${esc(a.owner.name || 'someone else')}</span>` : '')
    + projectsOf(a).map(p => `<span class="ptag" title="${p.kind}">${esc(p.name)}</span>`).join('')
    + (folderOf(a) ? `<span class="tag" title="Folder">${esc(folderOf(a).path)}</span>` : '');
}

export function renderSelection() {
  for (const row of ui.list.querySelectorAll('.row')) {
    const on = picked().has(row.dataset.id);
    row.classList.toggle('sel', on);
    row.firstElementChild.checked = on;
  }
  const n = picked().size;
  const shown = new Set(selectable(S.visible));
  const shownSelected = [...shown].filter(id => picked().has(id)).length;
  ui.all.checked = shown.size > 0 && shownSelected === shown.size;
  ui.all.indeterminate = shownSelected > 0 && shownSelected < shown.size;
  ui.allLabel.textContent = `Select all ${shown.size} shown${S.visible.some(id => !shown.has(id)) ? ' that are yours' : ''}`;
  const hidden = n - shownSelected;
  ui.count.textContent = n ? `${n} selected${hidden ? ` (${hidden} not shown)` : ''}` : '';
  const anyInProject = n > 0 && [...picked()].some(id => chatById(id)?.project_uuid);
  const items = pickedItems();
  const enabled = {
    resolve: items.some(resolvable), reopen: items.some(isResolved),
    move: n > 0, unproject: anyInProject, import: n > 0, rename: n === 1, pin: n > 0 && !(viewChannel() && S.sidebarError), duplicate: n > 0, folder: n > 0, export: n > 0, more: n > 0, archive: n > 0, delete: n > 0, clear: n > 0,
  };
  for (const btn of ui.app.querySelectorAll('.selbar button[data-act]')) btn.disabled = S.busy || !enabled[btn.dataset.act];
  const acts = TOOLBAR[viewKind()].filter(act => (act === 'import' ? openChannels().length : act !== 'folder' || S.folders));
  for (const btn of ui.app.querySelectorAll('.selbar button[data-act]')) btn.hidden = !acts.includes(btn.dataset.act);
  ui.app.querySelector('.selbar [data-act=pin]').textContent = pinLabel(items);
  ui.all.disabled = S.busy;
  ui.reload.disabled = S.busy;
  ui.org.disabled = S.busy;
}

export function setStatus(text) {
  if (ui) ui.status.textContent = text;
}

export function showBanner(text) {
  ui.banner.textContent = text;
  ui.banner.hidden = false;
}

export function hideBanner() {
  ui.banner.hidden = true;
}
