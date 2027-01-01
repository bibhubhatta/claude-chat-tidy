// Starting an action.

import { S, ui } from './state.js';
import { assert, sleep } from './util.js';
import { pickedItems } from './lookup.js';
import { duplicateArtifacts, newArtifact, newFolder } from './artifacts.js';
import { archiveChats, deleteItems, exportChats, pinItems, renameOne, resolveThreads } from './bulk.js';
import { newChannel } from './channels.js';
import { tell } from './dialogs.js';
import { checkSoon, whenIdle } from './line.js';
import { renderSelection, showBanner } from './list.js';
import { refocus } from './preview.js';
import { newProject } from './projects.js';

// What the buttons above the list and in the sidebar do. Move is the picker's.
export function action(act) {
  const chats = pickedItems(); // or threads or artifacts, whichever the list shows
  switch (act) {
    case 'rename': return guard(() => renameOne(chats[0]));
    case 'pin': return guard(() => pinItems(chats));
    case 'duplicate': return guard(() => duplicateArtifacts(chats));
    case 'resolve': return guard(() => resolveThreads(chats, true));
    case 'reopen': return guard(() => resolveThreads(chats, false));
    case 'export': return guard(() => exportChats(chats));
    case 'archive': return guard(() => archiveChats(chats));
    case 'delete': return guard(() => deleteItems(chats));
    case 'newfolder': return guard(() => newFolder());
    case 'newartifact': return guard(() => newArtifact());
    case 'newchannel': return guard(() => newChannel());
    case 'newproject': return guard(() => newProject());
    default: assert(false, `unknown action ${act}`);
  }
}

let turn = null; // once the action has begun: { cant }, as begin() got it

// Runs one action of the person's at a time and reports unexpected errors in
// the banner. An action either hands its change to the line under the list,
// which makes room for the next one, or calls begin() and shows its own
// progress until it's done.
export async function guard(fn) {
  if (S.held) return;
  S.held = true;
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
    if (!(e instanceof Cancelled)) showBanner(e.message);
  } finally {
    S.held = false;
    if (turn?.cant) S.undo.push({ cant: turn.cant });
    if (turn) checkSoon();
    turn = null;
    renderSelection();
    // Disabling the clicked control meanwhile (Reload, the account list) drops focus out of the organizer.
    if (ui.modal.hidden && !ui.app.getRootNode().activeElement) refocus();
  }
}

// Waits until no change is running in the line, and keeps new ones from
// starting until the action is over. An action that only reads at first calls
// it again before its change, with `cant`, what Undo says about that.
export async function begin(cant = '') {
  assert(S.held, 'only an action can begin');
  if (S.busy) await waitForLine();
  turn = { cant };
  S.changes++;
  renderSelection();
}

class Cancelled extends Error {}

async function waitForLine() {
  let state = 'waiting'; // then 'over' or 'cancelled'
  const wait = whenIdle().then(() => {
    if (state === 'cancelled') return;
    state = 'over';
    S.closeModal?.();
  });
  await Promise.race([wait, sleep(400)]); // most changes take less, and then nothing flashes up
  if (state === 'over') return;
  await tell('One moment', '<p>Another change is still running. This starts as soon as it’s done.</p>', 'Cancel');
  if (state === 'over') return;
  state = 'cancelled';
  throw new Cancelled();
}
