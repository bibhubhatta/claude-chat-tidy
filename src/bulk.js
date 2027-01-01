// What can be done to several chats, threads or artifacts at once.

import { PINS_ENTRY, WRITE_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, fileStamp, isGone, plural } from './util.js';
import { allPinned, allUnread, current, isPinned, isResolved, nounFor, picksOf, resolvable, threadPin, title } from './lookup.js';
import { api, changeSettings } from './api.js';
import { begin } from './actions.js';
import { deleteArtifacts, pinArtifacts } from './artifacts.js';
import { askName, forGood, leavingHtml, onlyShown, onScreen, showDialog } from './dialogs.js';
import { buildZip, download } from './export.js';
import { addProblem, expect, later, whyHtml } from './line.js';
import { loadSidebar, readAgain } from './load.js';
import { fileJob } from './move.js';
import { fetchConversations, report, runSteps, summaryHtml } from './run.js';

export async function renameOne(c) {
  assert(c, 'rename needs something to rename');
  const name = await askName(`Rename ${nounFor([c])}`, c.name);
  if (name && name !== c.name) later(renameJob(c, name));
}

function renameJob(c, name) {
  const old = c.name;
  return changeJob([c], {
    doing: 'Renaming',
    did: () => `renamed to “${name}”`,
    work: x => (x.thread ? api.renameThread(S.org, x, name) : x.artifact ? api.renameArtifact(S.org, x.uuid, name) : api.rename(S.org, x.uuid, name)),
    holds: x => x.name === name,
    apply: x => { x.name = name; },
    undo: old ? ([x]) => ((current(x) || x).name === name ? renameJob(x, old)
      : { run: async () => ({ text: 'It has another title by now, so it was left alone.', quiet: true }) }) : null,
    keep: true,
    cant: 'It had no title before, so there’s nothing to change it back to.',
  });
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
  await begin();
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
// says. Pinning takes a chat out of its section, as in claude.ai.
function pinChats(chats) {
  const pin = !allPinned(chats);
  const word = pin ? 'pinned' : 'unpinned';
  later(fileJob('sidebar', chats.filter(c => isPinned(c) !== pin).map(c => ({ c, to: pin ? 'pinned' : null })), { doing: pin ? 'Pinning' : 'Unpinning', did: () => word }), chats);
}

// Pins threads at the top of their Cowork project in claude.ai, or unpins
// them when all of them are pinned.
function pinThreads(threads) {
  const pin = !allPinned(threads);
  later(pinThreadsJob(threads.filter(t => isPinned(t) !== pin), pin), threads);
}

// One change to the settings covers them all.
function pinThreadsJob(threads, pin) {
  return {
    doing: `${pin ? 'Pinning' : 'Unpinning'} ${plural(threads.length, 'thread')}`,
    items: threads,
    kind: 'Pinning',
    to: pin ? 'Pinning…' : 'Unpinning…',
    run: async () => {
      const saved = await changeSettings(PINS_ENTRY, state => {
        const ids = new Set(state.starredIds);
        for (const t of threads) pin ? ids.add(threadPin(t)) : ids.delete(threadPin(t));
        return { ...state, starredIds: [...ids] };
      }, { state: { starredIds: [] }, version: 0 });
      await loadSidebar(saved);
      if (threads.some(t => isPinned(t) !== pin)) throw new Error("claude.ai's sidebar doesn't show the change. Reload the organizer to see where things stand.");
      return { text: `${plural(threads.length, 'thread')} ${pin ? 'pinned' : 'unpinned'}.`, undo: { job: () => pinThreadsJob(threads, !pin) } };
    },
  };
}

// Marks chats or threads unread, or read when all of them are unread
// already, as the menu says.
export function markItems(items) {
  const unread = !allUnread(items);
  later(markJob(items.filter(c => c.markable && c.unread !== unread), unread), items);
}

function markJob(items, unread) {
  return changeJob(items, {
    doing: 'Marking',
    did: () => `marked as ${unread ? 'unread' : 'read'}`,
    work: async c => {
      const res = await (c.thread ? api.markThread(S.org, c, unread) : api.markChat(S.org, c.uuid, unread));
      const refused = c.thread ? res?.thread_has_unread === !unread : res?.written === false;
      if (refused) throw new Error(`claude.ai didn't mark this ${nounFor([c])}. It may have no replies.`);
    },
    holds: c => c.unread === unread,
    apply: c => { c.unread = unread; },
    undo: done => markJob(done, !unread),
  });
}

// Marks the threads that aren't yet resolved, or reopens the ones that are. Claude finishes work it has under way.
export function resolveThreads(threads, resolved) {
  later(resolveJob(threads.filter(resolved ? resolvable : isResolved), resolved), threads);
}

function resolveJob(threads, resolved) {
  return changeJob(threads, {
    doing: resolved ? 'Resolving' : 'Reopening',
    did: () => (resolved ? 'resolved' : 'reopened'),
    work: t => api.resolveThread(S.org, t, resolved),
    holds: t => isResolved(t) === resolved,
    apply: t => { t.status = resolved ? 'resolved' : 'idle'; },
    check: true, // claude.ai can have put it in another state
    undo: done => resolveJob(done, !resolved),
  });
}

// The organizer doesn't list archived chats, so the dialog says where to find them.
export async function archiveChats(chats) {
  const shown = onScreen(chats); // as the dialog says it, whatever moves meanwhile
  const part = onlyShown('Archive', chats);
  const chosen = await showDialog({
    title: `Archive ${plural(chats.length, 'chat')}?`,
    html: leavingHtml(chats)
      + `<p class="muted">${chats.length === 1 ? 'It leaves' : 'They leave'} your chat list and ${chats.length === 1 ? 'isn’t' : 'aren’t'} deleted. To bring one back, open <b>Your library</b> in claude.ai and change <b>Active</b> to <b>Archived</b>.</p>`,
    confirmLabel: `Archive ${part ? 'all ' : ''}${plural(chats.length, 'chat')}`,
    alt: part,
    wire: () => byAlt => (byAlt ? shown : chats),
  });
  if (!chosen) return;
  later(changeJob(chosen, {
    doing: 'Archiving',
    did: () => 'archived',
    work: c => api.archive(S.org, c.uuid),
    gone: true,
    cant: 'Archiving isn’t undone from here. In claude.ai, open Your library and change Active to Archived.',
  }));
}

// What's gone from claude.ai's list leaves the organizer's too.
function drop(c) {
  const list = { chat: 'chats', thread: 'threads', artifact: 'artifacts' }[nounFor([c])];
  S[list] = S[list].filter(x => x.uuid !== c.uuid);
  picksOf([c]).delete(c.uuid);
  if (c.thread && S.threadCounts.has(c.channel)) S.threadCounts.set(c.channel, S.threadCounts.get(c.channel) - 1);
}

// The job that makes one call per item. `holds` tells whether an item has the
// change, or `gone` says that items with it leave the list. `apply` makes the
// change to a loaded item. For chats, claude.ai's next list of them has to
// agree. Threads and artifacts are read again at once, except for a change to
// a single one that leaves nothing to `check`. `undo` makes the job that puts
// back the items it gets, and `cant` says why there's none. With `keep` the
// items stay selected. `first` runs before anything else, and `reread` reads
// what `holds` goes by where that isn't the items themselves. `where` ends what
// the line says while it runs, and `kind`, `to` and `cell` are as in line.js.
export function changeJob(items, how) {
  const {
    doing, where = '', did, work, gone = false, holds = () => !gone, apply = gone ? drop : () => {}, check = gone, undo = null, cant = '', note = '',
    first = null, reread = null, kind = doing, to = `${doing}…`, cell = '', keep = false,
  } = how;
  assert(items.length > 0, 'a change needs something to change');
  const noun = nounFor(items);
  return {
    doing: `${doing} ${plural(items.length, noun)}${where}`,
    items,
    kind,
    to,
    cell,
    keep,
    run: async progress => {
      await first?.();
      const todo = items.map(current).filter(c => c && !holds(c));
      if (!todo.length) return { text: `There was nothing left to change. ${note}`.trim(), quiet: true };
      const run = await runSteps({ ui: progress, steps: todo, label: title, gap: WRITE_GAP_MS, work });
      const sent = run.ok.map(r => r.step);
      for (const c of sent) apply(c);
      const checked = check || items.length > 1; // what one chat's title or mark says isn't worth reading the whole list for
      if (noun === 'chat') expect(doing, sent, c => !c || holds(c), gone ? 'still show in claude.ai’s list' : 'still show as before in claude.ai’s list', checked);
      const fresh = noun !== 'chat' && checked && sent.length ? await readAgain(todo, reread) : null;
      const done = fresh ? sent.filter(c => !fresh.has(c.uuid) || holds(fresh.get(c.uuid))) : sent;
      for (const c of todo) Object.assign(c, fresh?.get(c.uuid)); // a thread of a project that isn't open has no other copy
      return report({
        items: todo, done, run, did, note,
        failures: [
          ...run.failed.map(f => ({ item: f.step, error: f.error })),
          ...sent.filter(c => !done.includes(c)).map(item => ({ item, error: new Error(`It still shows ${gone ? '' : 'as before '}in claude.ai’s list.`) })),
        ],
        again: left => changeJob(left, { ...how, note: '' }),
        undo: undo ? { job: () => undo(done) } : cant ? { cant } : null,
      });
    },
  };
}

export function deleteItems(items) {
  assert(items.length > 0, 'delete needs a selection');
  return items[0].artifact ? deleteArtifacts(items) : deleteChats(items);
}

async function deleteChats(chats) {
  const noun = nounFor(chats);
  const ch = noun === 'thread' ? S.channels.find(x => x.id === chats[0].channel) : null;
  const working = chats.filter(c => c.status === 'working').length;
  const shown = onScreen(chats); // as the dialog says it, whatever moves meanwhile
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
    wire: d => byAlt => ({ backup: d.querySelector('[data-f=backup]').checked, only: byAlt ? shown : chats }),
  });
  if (!choice) return;
  chats = choice.only;
  let toDelete = chats;
  let note = '';
  if (choice.backup) {
    await begin();
    const backup = await fetchConversations(chats, `Backing up ${plural(chats.length, noun)}`);
    const saved = new Set(backup.ok.map(r => r.step.uuid));
    toDelete = chats.filter(c => saved.has(c.uuid));
    const { failed } = backup;
    if (backup.cancelled || backup.stopReason || !toDelete.length) {
      await backup.ui.finish(summaryHtml(['Nothing was deleted.'], backup));
      return;
    }
    download(buildZip(backup.ok, 'both', failed), `claude-${noun}s-backup-${fileStamp()}.zip`);
    backup.ui.close();
    note = 'The backup is in your downloads.';
    if (failed.length) {
      addProblem({
        text: `${plural(failed.length, noun)} couldn’t be backed up, so ${failed.length === 1 ? 'it was' : 'they were'} left alone.`,
        html: whyHtml(failed.map(f => ({ item: f.step, error: f.error }))),
      });
    }
  }
  later(changeJob(toDelete, {
    doing: 'Deleting',
    did: () => 'deleted',
    work: async c => {
      try {
        await (c.thread ? api.removeThread(S.org, c) : api.remove(S.org, c.uuid));
      } catch (e) {
        if (!isGone(e)) throw e; // already gone counts as deleted
      }
    },
    gone: true,
    note,
    cant: `Deleted ${noun}s can’t be brought back.`,
  }));
}
