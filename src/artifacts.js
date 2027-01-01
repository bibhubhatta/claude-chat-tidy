// Making, filing and deleting artifacts and their folders.

import { S } from './state.js';
import { assert, esc, isGone, plural } from './util.js';
import { allPinned, audienceName, isPinned, itemById, noFolderDelete, title, typeView } from './lookup.js';
import { api, ApiError, fetchFolders } from './api.js';
import { begin } from './actions.js';
import { changeJob } from './bulk.js';
import { askName, forGood, leavingHtml, showDialog } from './dialogs.js';
import { later, noUndo } from './line.js';
import { renderAll, renderSide } from './list.js';
import { openView, readArtifacts } from './load.js';
import { openPreview } from './preview.js';

// Pins artifacts in claude.ai's artifact library, or unpins them when all of
// them are pinned. Its API calls a pinned artifact a favorite.
export function pinArtifacts(artifacts) {
  const pin = !allPinned(artifacts);
  later(pinJob(artifacts.filter(a => isPinned(a) !== pin), pin), artifacts);
}

function pinJob(artifacts, pin) {
  return changeJob(artifacts, {
    doing: pin ? 'Pinning' : 'Unpinning',
    did: () => (pin ? 'pinned' : 'unpinned'),
    work: a => api.pinArtifact(S.org, a.uuid, pin),
    holds: a => isPinned(a) === pin,
    apply: a => { a.starred = pin; },
    undo: done => pinJob(done, !pin),
  });
}

// claude.ai names each copy after the original, and only its owner can open it.
export function duplicateArtifacts(artifacts) {
  const copies = new Map();
  later(changeJob(artifacts, {
    doing: 'Duplicating',
    did: () => 'duplicated',
    work: async a => {
      const copy = await api.duplicateArtifact(S.org, a.uuid);
      if (typeof copy?.slug !== 'string') throw new Error('claude.ai did not return the copy.');
      copies.set(a.uuid, copy.slug);
    },
    holds: a => S.artifacts.some(x => x.uuid === copies.get(a.uuid)),
    check: true, // the copies have to be listed
    cant: 'Copies aren’t undone from here. Delete them instead.',
  }));
}

// Makes an empty doc, sheet, whiteboard or other artifact, and shows it.
export async function newArtifact() {
  await begin();
  const types = await fetchArtifactTypes(S.org);
  if (!types.length) throw new Error('claude.ai offers no kinds of artifact to make in this account.');
  const choice = await showDialog({
    title: 'New artifact',
    html: `<input class="full" data-f="name" maxlength="200" placeholder="Name" autofocus aria-label="Artifact name">
      <div class="plist">${types.map(t => `<label class="pick" title="${esc(t.description)}"><input type="radio" name="type" value="${esc(t.id)}"${S.view === typeView({ type: t.id }) ? ' checked' : ''}><span class="pn">${esc(t.name)}</span></label>`).join('')}</div>
      <p class="muted">Private: only you can open it.</p>`,
    confirmLabel: 'Create',
    wire: (d, ok) => {
      const chosen = () => ({ name: d.querySelector('[data-f=name]').value.trim(), type: d.querySelector('input[name=type]:checked')?.value });
      const check = () => { ok.disabled = !chosen().name || !chosen().type; };
      d.addEventListener('input', check);
      check();
      return chosen;
    },
  });
  if (!choice) return;
  await begin();
  const made = await api.createArtifact(S.org, choice.type, choice.name);
  noUndo('A new artifact isn’t undone from here. Delete it instead.');
  if (typeof made?.slug !== 'string') throw new Error('claude.ai did not return the new artifact.');
  await readArtifacts();
  openView('artifacts');
  if (itemById(made.slug)) openPreview(made.slug);
}

export async function newFolder() {
  const name = await askName('New folder', '', 'Create');
  if (!name) return;
  await begin();
  await createFolder(name);
  noUndo('A new folder isn’t undone from here. Delete it instead.');
  renderSide();
}

// Makes a folder outside any other, and answers it as the list has it.
export async function createFolder(name) {
  const made = await api.createFolder(S.org, name);
  S.folders = await fetchFolders(S.org);
  const folder = S.folders.find(f => f.id === made?.folder?.id);
  if (!folder) throw new Error('claude.ai did not return the new folder.');
  return folder;
}

export async function renameFolder(f) {
  assert(f?.can.has('rename'), 'rename needs a folder the person can rename');
  const name = await askName('Rename folder', f.name);
  if (!name || name === f.name) return;
  await begin();
  await api.renameFolder(S.org, f, name);
  noUndo('A folder’s new name isn’t undone from here. Rename it again instead.');
  await readArtifacts(); // the names of the folders inside it change too
  renderAll();
}

// Deletes a folder, never what's in it.
export async function deleteFolder(f) {
  assert(f && !noFolderDelete(f), 'delete needs a folder the person can delete');
  const parent = S.folders.find(x => x.id === f.parent);
  const artifacts = S.artifacts.filter(a => a.folder === f.id);
  const folders = S.folders.filter(x => x.parent === f.id);
  const inside = [artifacts.length && plural(artifacts.length, 'artifact'), folders.length && plural(folders.length, 'folder')].filter(Boolean).join(' and ');
  const ok = await showDialog({
    title: `Delete folder “${f.path}”?`,
    html: (inside ? `<p>Nothing in it is deleted: claude.ai moves its ${inside} ${parent ? `to “${esc(parent.path)}”` : 'out of the folder'}.</p>` : '<p>It’s empty.</p>')
      + '<p>Deleting the folder can’t be undone.</p>',
    confirmLabel: 'Delete folder',
    danger: true,
  });
  if (!ok) return;
  await begin();
  await api.removeFolder(S.org, f);
  noUndo('A deleted folder can’t be brought back.');
  await readArtifacts();
  renderAll();
  if (S.folders?.some(x => x.id === f.id)) throw new Error(`“${f.path}” still shows in claude.ai's list of folders.`);
  const gone = artifacts.filter(a => !S.artifacts.some(x => x.uuid === a.uuid));
  if (gone.length) throw new Error(`The folder was deleted, but claude.ai no longer lists ${plural(gone.length, 'artifact')} that ${gone.length === 1 ? 'was' : 'were'} in it: ${gone.map(title).join(', ')}.`);
}

// The kinds of artifact claude.ai's own New menu offers.
async function fetchArtifactTypes(org) {
  const res = await api.artifactTypes(org);
  if (!Array.isArray(res?.types)) throw new ApiError(200, 'The kinds of artifact came back in an unexpected shape.');
  return res.types.filter(t => t.show_in_create_menus && typeof t.slug === 'string')
    .map(t => ({ id: t.slug, name: t.title || 'Other', description: t.description || '' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// An artifact can't be backed up from here: its content is on a site of its
// own that this page can't read. So the dialog says to save a copy first.
export async function deleteArtifacts(artifacts) {
  const trash = await fetchTrash(S.org);
  const n = artifacts.length;
  const it = n === 1 ? 'it' : 'them';
  const shared = artifacts.filter(audienceName).length;
  const ok = await showDialog({
    title: `Delete ${plural(n, 'artifact')}?`,
    html: (trash.on
      ? `<p>claude.ai moves ${it} to its Trash and deletes ${it} for good after ${esc(plural(trash.days, 'day'))}. Until then you can restore ${it} from Trash in claude.ai.</p>`
      : forGood('The organizer can’t back artifacts up. To keep a copy, open the artifact in claude.ai and save a copy first.'))
      + (shared ? `<p class="warn" data-f="sharedwarn">${shared === n ? (n === 1 ? 'This artifact is' : 'These artifacts are') : `${shared} of these artifacts ${shared === 1 ? 'is' : 'are'}`} shared. Links to ${shared === 1 ? 'it' : 'them'} stop working for everyone.</p>` : '')
      + leavingHtml(artifacts),
    confirmLabel: trash.on ? `Move ${plural(n, 'artifact')} to Trash` : `Delete ${plural(n, 'artifact')}`,
    danger: true,
  });
  if (!ok) return;
  later(changeJob(artifacts, {
    doing: 'Deleting',
    did: () => (trash.on ? 'moved to claude.ai’s Trash' : 'deleted'),
    work: async a => {
      try {
        await (trash.on ? api.trashArtifact(S.org, a.uuid) : api.removeArtifact(S.org, a.uuid));
      } catch (e) {
        if (!isGone(e)) throw e; // already gone counts as deleted
      }
    },
    gone: true,
    cant: trash.on ? 'Moving to Trash isn’t undone from here. Restore it from Trash in claude.ai.' : 'Deleted artifacts can’t be brought back.',
  }));
}

// Whether deleted artifacts go to claude.ai's Trash, and for how many days.
async function fetchTrash(org) {
  const trash = await api.trash(org);
  if (typeof trash?.enabled !== 'boolean' || (trash.enabled && !Number.isInteger(trash.days))) throw new ApiError(200, 'The Trash settings came back in an unexpected shape.');
  return { on: trash.enabled, days: trash.days };
}
