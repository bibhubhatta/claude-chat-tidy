// Drag and drop onto the sidebar.

import { CLAUDE_URL } from './constants.js';
import { S, ui } from './state.js';
import { assert, plural } from './util.js';
import {
  chatById, closed, folderView, itemById, itemPath, nounFor, openFolders, sectionById, sectionOf, title,
  viewsArtifacts,
} from './lookup.js';
import { gestureChats } from './app.js';
import { showDialog, titleList } from './dialogs.js';
import { later } from './line.js';
import { renderSide } from './list.js';
import { fileJob } from './move.js';

export function onDragStart(e) {
  const row = e.target.closest('.row');
  if (!row || S.held) return void e.preventDefault();
  const chats = gestureChats(row.dataset.id);
  S.drag = chats.map(c => c.uuid);
  e.dataTransfer.effectAllowed = 'copyMove';
  // Dropped outside the organizer, they arrive as links.
  e.dataTransfer.setData('text/plain', chats.map(c => CLAUDE_URL + itemPath(c)).join('\n'));
  ui.ghost.textContent = chats.length === 1 ? title(chats[0]) : plural(chats.length, nounFor(chats));
  e.dataTransfer.setDragImage(ui.ghost, 14, 14);
  const ids = new Set(S.drag);
  for (const r of ui.list.querySelectorAll('.row')) r.classList.toggle('dragging', ids.has(r.dataset.id));
  // The sidebar says what a drop there does, and fades the entries that take none.
  ui.app.classList.add('dragging');
  for (const nav of ui.side.querySelectorAll('.nav')) nav.classList.toggle('no', !dropOn(nav.dataset.view));
  for (const head of ui.side.querySelectorAll('[data-dragged]')) head.textContent = head.dataset.dragged;
}

export function endDrag() {
  if (!S.drag) return;
  S.drag = null;
  ui.app.classList.remove('dragging');
  renderSide();
  for (const r of ui.list.querySelectorAll('.row.dragging')) r.classList.remove('dragging');
}

// The sidebar entry under a drag, if dropping there would do something:
// No project, or a project the move picker offers (one that isn't archived),
// or a section, as long as not every dragged chat is already there; or a
// Cowork project that isn't archived, which starts an import. For artifacts,
// No folder, or a folder they can go to and aren't all in.
export function dropTarget(e) {
  if (!S.drag || S.held) return null;
  const nav = e.target.closest('.nav[data-view]');
  const drop = nav && dropOn(nav.dataset.view);
  return drop ? { nav, ...drop } : null;
}

// What dropping what's being dragged on a sidebar entry does, or null for nothing.
function dropOn(view) {
  if (viewsArtifacts()) {
    const artifacts = S.drag.map(itemById).filter(Boolean);
    const folder = view === 'artifacts:none' ? null : openFolders().find(f => folderView(f) === view);
    return folder !== undefined && artifacts.some(a => a.folder !== (folder?.id ?? null)) ? { folder, artifacts } : null;
  }
  const chats = S.drag.map(chatById).filter(Boolean);
  const ch = S.channels.find(x => x.id === view);
  if (ch) return closed(ch) || !chats.length ? null : { channelId: ch.id, chats };
  const section = sectionById(view);
  if (section) return chats.some(c => sectionOf(c) !== section) ? { section, chats } : null;
  const targetId = view === 'none' ? null : S.projects.find(p => p.uuid === view && !p.archived)?.uuid;
  if (targetId === undefined) return null; // All chats, Pinned, an archived project
  if (!chats.some(c => (c.project_uuid || null) !== targetId)) return null;
  return { targetId, chats };
}

// Marks the entry under the drag, and has it say how many land there.
export function markDrop(nav) {
  for (const n of ui.side.querySelectorAll('.nav.drop')) {
    if (n === nav) return;
    n.classList.remove('drop');
    n.querySelector('.nc').textContent = n.dataset.count;
  }
  if (!nav) return;
  const count = nav.querySelector('.nc');
  nav.dataset.count = count.textContent;
  nav.classList.add('drop');
  count.textContent = S.channels.some(ch => ch.id === nav.dataset.view) ? `Import ${S.drag.length}…` : `Move ${S.drag.length} here`;
}

// Files what was dropped on a sidebar entry. A drop is the confirmation,
// except into a shared project, where people may be able to see the chats.
export async function drop({ artifacts, folder, chats, section, targetId }) {
  if (artifacts) return later(fileJob('folder', artifacts.map(c => ({ c, to: folder?.id ?? null })), { name: folder?.path }));
  if (section) return later(fileJob('sidebar', chats.map(c => ({ c, to: section.id })), { name: section.name }));
  const target = targetId === null ? null : S.projects.find(p => p.uuid === targetId);
  assert(targetId === null || target, 'drop target must be a loaded project');
  if (target?.is_private === false) {
    const todo = chats.filter(c => c.project_uuid !== targetId);
    const ok = await showDialog({
      title: `Move ${plural(todo.length, 'chat')} to “${target.name}”?`,
      html: '<p class="warn" data-f="sharedwarn">This project is shared with others in your organization. They may be able to see chats you move into it.</p>'
        + titleList(todo),
      confirmLabel: 'Move to shared project',
    });
    if (!ok) return;
  }
  later(fileJob('project', chats.map(c => ({ c, to: targetId })), { name: target?.name }));
}
