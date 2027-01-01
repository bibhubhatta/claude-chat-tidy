// What can be done to several chats, threads or artifacts at once.

import { PINS_ENTRY, SIDEBAR_ENTRY, WRITE_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, fileStamp, isGone, plural } from './util.js';
import {
  allPinned, allUnread, isPinned, isResolved, itemById, nounFor, picked, resolvable, sectionOf, threadPin, title,
} from './lookup.js';
import { api, changeSettings, fetchThreads, fileInState } from './api.js';
import { begin } from './actions.js';
import { deleteArtifacts, pinArtifacts } from './artifacts.js';
import { askName, forGood, leavingHtml, onlyShown, onScreen, showDialog } from './dialogs.js';
import { buildZip, download } from './export.js';
import { renderAll, renderList, renderSelection } from './list.js';
import { loadChats, loadSidebar, readArtifacts, showThreads } from './load.js';
import { openPreview } from './preview.js';
import { fetchConversations, runSteps, summaryHtml } from './run.js';

export async function renameOne(c) {
  assert(c, 'rename needs something to rename');
  const name = await askName(`Rename ${nounFor([c])}`, c.name);
  if (!name || name === c.name) return;
  begin();
  if (c.thread) await api.renameThread(S.org, c, name);
  else if (c.artifact) await api.renameArtifact(S.org, c.uuid, name);
  else await api.rename(S.org, c.uuid, name);
  c.name = name;
  renderList();
  if (S.previewId === c.uuid) openPreview(c.uuid);
}

export async function exportChats(chats) {
  assert(chats.length > 0, 'export needs a selection');
  const noun = nounFor(chats);
  const format = await showDialog({
    title: `Export ${plural(chats.length, noun)}`,
    html: `<p>Downloads one .zip file.</p>
      <label class="check"><input type="radio" name="fmt" value="both" checked> Markdown and JSON</label>
      <label class="check"><input type="radio" name="fmt" value="md"> Markdown only (easy to read)</label>
      <label class="check"><input type="radio" name="fmt" value="json"> JSON only (everything claude.ai returns)</label>`,
    confirmLabel: 'Export',
    wire: d => () => d.querySelector('input[name=fmt]:checked').value,
  });
  if (!format) return;
  begin();
  const run = await fetchConversations(chats, `Exporting ${plural(chats.length, noun)}`);
  if (run.ok.length) download(buildZip(run.ok, format, run.failed), `claude-${noun}s-${fileStamp()}.zip`);
  await run.ui.finish(summaryHtml([
    run.ok.length ? `Exported ${plural(run.ok.length, noun)}. Check your downloads.` : 'Nothing was exported.',
  ], run));
}

export function pinItems(items) {
  assert(items.length > 0, 'pin needs something to pin');
  return { chat: pinChats, thread: pinThreads, artifact: pinArtifacts }[nounFor(items)](items);
}

// Pins chats, or unpins them when all of them are pinned, as the button
// says. claude.ai's API calls a pinned chat starred. Pinning takes a chat out
// of its section, as in claude.ai.
async function pinChats(chats) {
  const pin = !allPinned(chats);
  await changeEach(chats.filter(c => isPinned(c) !== pin), {
    doing: pin ? 'Pinning' : 'Unpinning',
    did: pin ? 'pinned' : 'unpinned',
    work: async c => { if (c.is_starred !== pin) await api.star(S.org, c.uuid, pin); },
    after: async done => {
      const filed = done.filter(sectionOf);
      if (!filed.length) return;
      await changeSettings(SIDEBAR_ENTRY, state => fileInState(state, filed, null));
      await loadSidebar();
    },
    holds: c => !c || isPinned(c) === pin,
    apply: c => { c.is_starred = pin; },
  });
}

// Pins threads at the top of their Cowork project in claude.ai, or unpins
// them when all of them are pinned. One change to the settings covers them all.
async function pinThreads(threads) {
  const pin = !allPinned(threads);
  begin();
  await changeSettings(PINS_ENTRY, state => {
    const ids = new Set(state.starredIds);
    for (const t of threads) pin ? ids.add(threadPin(t)) : ids.delete(threadPin(t));
    return { ...state, starredIds: [...ids] };
  }, { state: { starredIds: [] }, version: 0 });
  await loadSidebar();
  for (const t of threads) if (isPinned(t) === pin) picked().delete(t.uuid);
  renderAll();
  if (S.sidebarError || threads.some(t => isPinned(t) !== pin)) throw new Error("claude.ai's sidebar doesn't show the change. Reload the organizer to see where things stand.");
}

// Marks chats or threads unread, or read when all of them are unread
// already, as the menu says.
export async function markItems(items) {
  const unread = !allUnread(items);
  await changeEach(items.filter(c => c.markable && c.unread !== unread), {
    doing: 'Marking',
    did: `marked as ${unread ? 'unread' : 'read'}`,
    work: async c => {
      const res = await (c.thread ? api.markThread(S.org, c, unread) : api.markChat(S.org, c.uuid, unread));
      const refused = c.thread ? res?.thread_has_unread === !unread : res?.written === false;
      if (refused) throw new Error(`claude.ai didn't mark this ${nounFor([c])}. It may have no replies.`);
    },
    holds: c => !c || c.unread === unread,
    apply: c => { c.unread = unread; },
  });
}

// Marks threads resolved, or reopens them. Either can be undone with the
// other, and Claude finishes work it has under way, so nothing asks first.
export async function resolveThreads(threads, resolved) {
  assert(threads.every(resolved ? resolvable : isResolved), 'only threads this would change');
  await changeEach(threads, {
    doing: resolved ? 'Resolving' : 'Reopening',
    did: resolved ? 'resolved' : 'reopened',
    work: t => api.resolveThread(S.org, t, resolved),
    holds: t => !t || isResolved(t) === resolved,
  });
}

// The organizer doesn't list archived chats, so the dialog says where to find them.
export async function archiveChats(chats) {
  const part = onlyShown('Archive', chats);
  const chosen = await showDialog({
    title: `Archive ${plural(chats.length, 'chat')}?`,
    html: leavingHtml(chats)
      + `<p class="muted">${chats.length === 1 ? 'It leaves' : 'They leave'} your chat list and ${chats.length === 1 ? 'isn’t' : 'aren’t'} deleted. To bring one back, open <b>Your library</b> in claude.ai and change <b>Active</b> to <b>Archived</b>.</p>`,
    confirmLabel: `Archive ${part ? 'all ' : ''}${plural(chats.length, 'chat')}`,
    alt: part,
    wire: () => byAlt => (byAlt ? onScreen(chats) : chats),
  });
  if (!chosen) return;
  await changeEach(chosen, {
    doing: 'Archiving',
    did: 'archived',
    work: c => api.archive(S.org, c.uuid),
    holds: c => !c,
  });
}

// Makes one call per chat or thread, then reads the list again and reports
// any that claude.ai still lists as before. `holds` tells whether an item as
// listed (undefined once it's gone) has the change. With `apply`, which makes
// the change to the loaded item, a single one is changed without a dialog.
// `after` finishes the change for the items whose call worked. `problem`
// words what's wrong with the items that don't have it.
export async function changeEach(items, { doing, did, work, after, holds, apply, problem }) {
  assert(items.length > 0, 'a change needs something to change');
  const noun = nounFor(items);
  begin();
  if (apply && items.length === 1) {
    await work(items[0]);
    await after?.(items);
    apply(items[0]);
    picked().delete(items[0].uuid);
    renderAll();
    if (noun === 'artifact' && S.previewId === items[0].uuid) openPreview(S.previewId);
    return;
  }
  const run = await runSteps({
    title: `${doing} ${plural(items.length, noun)}`,
    steps: items,
    label: c => title(c),
    gap: WRITE_GAP_MS,
    work,
  });
  run.ui.note('Checking the result with claude.ai…');
  const sent = run.ok.map(r => r.step);
  await after?.(sent);
  await rereadItems(items);
  const still = sent.filter(c => !holds(itemById(c.uuid)));
  for (const c of sent) picked().delete(c.uuid);
  renderAll();
  if (noun !== 'chat' && sent.some(c => c.uuid === S.previewId)) openPreview(S.previewId);
  await run.ui.finish(summaryHtml([
    `${plural(sent.length - still.length, noun)} ${did}.`,
  ], run, still.length ? `${plural(still.length, noun)} ${problem || `still ${still.length === 1 ? 'shows' : 'show'} as before in claude.ai's list`}:` : '', still));
}

// Reads the list these items are in again.
async function rereadItems(items) {
  const noun = nounFor(items);
  if (noun === 'thread') showThreads(items[0].channel, await fetchThreads(S.org, items[0].channel));
  else if (noun === 'artifact') await readArtifacts();
  else await loadChats();
}

export function deleteItems(items) {
  assert(items.length > 0, 'delete needs a selection');
  return items[0].artifact ? deleteArtifacts(items) : deleteChats(items);
}

async function deleteChats(chats) {
  const noun = nounFor(chats);
  const ch = noun === 'thread' ? S.channels.find(x => x.id === chats[0].channel) : null;
  const working = chats.filter(c => c.status === 'working').length;
  const part = onlyShown('Delete', chats);
  const choice = await showDialog({
    title: `Delete ${plural(chats.length, noun)}?`,
    html: forGood(`claude.ai can’t recover deleted ${noun}s.`)
      + (ch?.shared ? '<p class="warn" data-f="sharedwarn">This Cowork project has other members. Deleting a thread deletes it for everyone.</p>' : '')
      + (working ? `<p class="warn">Claude is still working in ${plural(working, 'thread')}.</p>` : '')
      + leavingHtml(chats) + `<label class="check"><input type="checkbox" data-f="backup" checked> Download a backup first (Markdown and JSON${ch ? ' of the messages, not of attached files' : ''}). ${ch ? 'Threads' : 'Chats'} that can't be backed up aren't deleted.</label>`,
    confirmLabel: `Delete ${part ? 'all ' : ''}${plural(chats.length, noun)}`,
    alt: part,
    danger: true,
    wire: d => byAlt => ({ backup: d.querySelector('[data-f=backup]').checked, only: byAlt ? onScreen(chats) : chats }),
  });
  if (!choice) return;
  chats = choice.only;
  begin();
  let toDelete = chats;
  const notes = [];
  if (choice.backup) {
    const backup = await fetchConversations(chats, `Backing up ${plural(chats.length, noun)}`);
    if (backup.cancelled || backup.stopReason) {
      await backup.ui.finish(summaryHtml(['Nothing was deleted.'], backup));
      return;
    }
    if (backup.ok.length) download(buildZip(backup.ok, 'both', backup.failed), `claude-${noun}s-backup-${fileStamp()}.zip`);
    const saved = new Set(backup.ok.map(r => r.step.uuid));
    toDelete = chats.filter(c => saved.has(c.uuid));
    notes.push(`Backup of ${plural(toDelete.length, noun)} downloaded.`);
    if (backup.failed.length) notes.push(`${plural(backup.failed.length, noun)} couldn't be backed up, so ${backup.failed.length === 1 ? 'it was' : 'they were'} left alone.`);
  }
  const run = await runSteps({
    title: `Deleting ${plural(toDelete.length, noun)}`,
    steps: toDelete,
    label: c => title(c),
    gap: WRITE_GAP_MS,
    work: async c => {
      try {
        await (c.thread ? api.removeThread(S.org, c) : api.remove(S.org, c.uuid));
      } catch (e) {
        if (!isGone(e)) throw e; // already gone counts as deleted
      }
    },
  });
  run.ui.note('Checking the result with claude.ai…');
  await rereadItems(chats);
  renderAll();
  const attempted = run.ok.map(r => r.step);
  const still = attempted.filter(c => itemById(c.uuid));
  for (const c of attempted) picked().delete(c.uuid);
  renderSelection();
  await run.ui.finish(summaryHtml([
    `${plural(attempted.length - still.length, noun)} deleted.`,
    ...notes,
  ], run, still.length ? `${plural(still.length, noun)} still ${still.length === 1 ? 'shows' : 'show'} in claude.ai's list:` : '', still));
}
