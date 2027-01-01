// Starting an action, one at a time.

import { S, ui } from './state.js';
import { assert } from './util.js';
import { isResolved, picked, pickedItems, resolvable, viewChannel, viewFolder } from './lookup.js';
import { deleteFolder, duplicateArtifacts, newArtifact, newFolder, renameFolder } from './artifacts.js';
import { archiveChats, deleteItems, exportChats, pinItems, renameOne, resolveThreads } from './bulk.js';
import { archiveChannel, deleteChannel, newChannel, renameChannel } from './channels.js';
import { convertProject } from './convert.js';
import { importChats } from './import.js';
import { renderSelection, showBanner } from './list.js';
import { moveChats, moveToFolder, unprojectChats } from './move.js';
import { refocus } from './preview.js';
import { deleteProject, newProject } from './projects.js';

export function action(act) {
  const chats = pickedItems(); // or threads or artifacts, whichever the list shows
  switch (act) {
    case 'move': return guard(() => moveChats(chats));
    case 'unproject': return guard(() => unprojectChats(chats.filter(c => c.project_uuid)));
    case 'import': return guard(() => importChats(chats, null));
    case 'rename': return guard(() => renameOne(chats[0]));
    case 'pin': return guard(() => pinItems(chats));
    case 'duplicate': return guard(() => duplicateArtifacts(chats));
    case 'resolve': return guard(() => resolveThreads(chats.filter(resolvable), true));
    case 'reopen': return guard(() => resolveThreads(chats.filter(isResolved), false));
    case 'export': return guard(() => exportChats(chats));
    case 'archive': return guard(() => archiveChats(chats));
    case 'delete': return guard(() => deleteItems(chats));
    case 'clear': picked().clear(); return renderSelection();
    case 'folder': return guard(() => moveToFolder(chats));
    case 'newfolder': return guard(() => newFolder());
    case 'renamefolder': return guard(() => renameFolder(viewFolder()));
    case 'deletefolder': return guard(() => deleteFolder(viewFolder()));
    case 'newartifact': return guard(() => newArtifact());
    case 'newchannel': return guard(() => newChannel());
    case 'renamechannel': return guard(() => renameChannel(viewChannel()));
    case 'archivechannel': return guard(() => archiveChannel(viewChannel()));
    case 'deletechannel': return guard(() => deleteChannel(viewChannel()));
    case 'newproject': return guard(() => newProject());
    case 'deleteproject': return guard(() => deleteProject(S.projects.find(p => p.uuid === S.view)));
    case 'convertproject': return guard(() => convertProject(S.projects.find(p => p.uuid === S.view)));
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
    if (ui.app && !ui.modal.hidden) {
      S.closeModal = null;
      ui.modal.hidden = true;
      ui.dialog.innerHTML = '';
      refocus();
    }
    showBanner(e.message);
  } finally {
    S.busy = false;
    if (ui) {
      renderSelection();
      // Disabling the clicked control while busy (Reload, the account list) drops focus out of the organizer.
      if (ui.modal.hidden && !ui.app.getRootNode().activeElement) refocus();
    }
  }
}

export function begin() {
  S.busy = true;
  renderSelection();
}
