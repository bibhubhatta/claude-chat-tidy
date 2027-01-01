// Drag and drop onto the sidebar.

import { CLAUDE_URL } from './constants.js';
import { S, ui } from './state.js';
import { assert, plural } from './util.js';
import {
  chatById, closed, folderView, itemById, itemPath, nounFor, openFolders, sectionById, sectionOf, title,
  viewsArtifacts,
} from './lookup.js';
import { begin } from './actions.js';
import { gestureChats } from './app.js';
import { showDialog, titleList } from './dialogs.js';
import { runMove } from './move.js';

export function onDragStart(e) {
  const row = e.target.closest('.row');
  if (!row || S.busy) return void e.preventDefault();
  const chats = gestureChats(row.dataset.id);
  S.drag = chats.map(c => c.uuid);
  e.dataTransfer.effectAllowed = 'copyMove';
  // Dropped outside the organizer, they arrive as links.
  e.dataTransfer.setData('text/plain', chats.map(c => CLAUDE_URL + itemPath(c)).join('\n'));
  ui.ghost.textContent = chats.length === 1 ? title(chats[0]) : plural(chats.length, nounFor(chats));
  e.dataTransfer.setDragImage(ui.ghost, 14, 14);
  const ids = new Set(S.drag);
  for (const r of ui.list.querySelectorAll('.row')) r.classList.toggle('dragging', ids.has(r.dataset.id));
}

export function endDrag() {
  S.drag = null;
  markDrop(null);
  for (const r of ui.list.querySelectorAll('.row.dragging')) r.classList.remove('dragging');
}

// The sidebar entry under a drag, if dropping there would do something:
// No project, or a project the move picker offers (one that isn't archived),
// or a section, as long as not every dragged chat is already there; or a
// Cowork project that isn't archived, which starts an import. For artifacts,
// a folder they can go to and aren't all in.
export function dropTarget(e) {
  if (!S.drag || S.busy) return null;
  const nav = e.target.closest('.nav[data-view]');
  if (!nav) return null;
  const view = nav.dataset.view;
  if (viewsArtifacts()) {
    const artifacts = S.drag.map(itemById).filter(Boolean);
    const folder = openFolders().find(f => folderView(f) === view);
    return folder && artifacts.some(a => a.folder !== folder.id) ? { nav, folder, artifacts } : null;
  }
  const chats = S.drag.map(chatById).filter(Boolean);
  const ch = S.channels.find(x => x.id === view);
  if (ch) return closed(ch) || !chats.length ? null : { nav, channelId: ch.id, chats };
  const section = sectionById(view);
  if (section) return chats.some(c => sectionOf(c) !== section) ? { nav, section, chats } : null;
  const targetId = view === 'none' ? null : S.projects.find(p => p.uuid === view && !p.archived)?.uuid;
  if (targetId === undefined) return null; // All chats, Pinned, an archived project
  if (!chats.some(c => (c.project_uuid || null) !== targetId)) return null;
  return { nav, targetId, chats };
}

export function markDrop(nav) {
  for (const n of ui.side.querySelectorAll('.nav.drop')) if (n !== nav) n.classList.remove('drop');
  nav?.classList.add('drop');
}

// A drop is the confirmation, except into a shared project, where people
// may be able to see the chats.
export async function dropMove(chats, targetId) {
  const target = targetId === null ? null : S.projects.find(p => p.uuid === targetId);
  assert(targetId === null || target, 'drop target must be a loaded project');
  const todo = chats.filter(c => (c.project_uuid || null) !== targetId);
  assert(todo.length > 0, 'a drop target must move something');
  if (target?.is_private === false) {
    const ok = await showDialog({
      title: `Move ${plural(todo.length, 'chat')} to “${target.name}”?`,
      html: '<p class="warn" data-f="sharedwarn">This project is shared with others in your organization. They may be able to see chats you move into it.</p>'
        + titleList(todo),
      confirmLabel: 'Move to shared project',
    });
    if (!ok) return;
  }
  begin();
  await runMove(todo, target, chats.length - todo.length);
}
