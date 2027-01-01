// Starting an action, one at a time.

import { S, ui } from './state.js';
import { assert } from './util.js';
import { isResolved, pickedItems, resolvable } from './lookup.js';
import { duplicateArtifacts, newArtifact, newFolder } from './artifacts.js';
import { archiveChats, deleteItems, exportChats, pinItems, renameOne, resolveThreads } from './bulk.js';
import { newChannel } from './channels.js';
import { renderSelection, showBanner } from './list.js';
import { moveChats, moveToFolder } from './move.js';
import { refocus } from './preview.js';
import { newProject } from './projects.js';

// What the buttons above the list and in the sidebar do.
export function action(act) {
  const chats = pickedItems(); // or threads or artifacts, whichever the list shows
  switch (act) {
    case 'move': return guard(() => moveChats(chats));
    case 'rename': return guard(() => renameOne(chats[0]));
    case 'pin': return guard(() => pinItems(chats));
    case 'duplicate': return guard(() => duplicateArtifacts(chats));
    case 'resolve': return guard(() => resolveThreads(chats.filter(resolvable), true));
    case 'reopen': return guard(() => resolveThreads(chats.filter(isResolved), false));
    case 'export': return guard(() => exportChats(chats));
    case 'archive': return guard(() => archiveChats(chats));
    case 'delete': return guard(() => deleteItems(chats));
    case 'folder': return guard(() => moveToFolder(chats));
    case 'newfolder': return guard(() => newFolder());
    case 'newartifact': return guard(() => newArtifact());
    case 'newchannel': return guard(() => newChannel());
    case 'newproject': return guard(() => newProject());
    default: assert(false, `unknown action ${act}`);
  }
}

// Runs one user action at a time and reports unexpected errors in the banner.
export async function guard(fn) {
  if (S.busy) return;
  try {
    await fn();
  } catch (e) {
    // A progress window the failed action left open has no way to close: its
    // Stop button only acts while steps are running.
    if (!ui.modal.hidden) {
      S.closeModal = null;
      ui.modal.hidden = true;
      ui.dialog.innerHTML = '';
      refocus();
    }
    showBanner(e.message);
  } finally {
    S.busy = false;
    renderSelection();
    // Disabling the clicked control while busy (Reload, the account list) drops focus out of the organizer.
    if (ui.modal.hidden && !ui.app.getRootNode().activeElement) refocus();
  }
}

export function begin() {
  S.busy = true;
  renderSelection();
}
