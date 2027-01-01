// Creating, renaming, archiving and deleting Cowork projects.

import { S } from './state.js';
import { assert, esc, fileStamp, isGone, plural } from './util.js';
import { api, fetchChannels, fetchThreads, normalizeChannel } from './api.js';
import { begin } from './actions.js';
import { askName, showDialog, titleList } from './dialogs.js';
import { buildZip, download } from './export.js';
import { noUndo } from './line.js';
import { renderAll, renderSide } from './list.js';
import { noteThreads, openView } from './load.js';
import { fetchConversations, runSteps, summaryHtml } from './run.js';

export async function newChannel() {
  const name = await showDialog({
    title: 'New Cowork project',
    html: '<input class="full" data-f="name" maxlength="200" placeholder="Project name" autofocus aria-label="Project name"><p class="muted">Private: only you can see it.</p>',
    confirmLabel: 'Create',
    wire: (d, ok) => {
      const input = d.querySelector('[data-f=name]');
      const check = () => { ok.disabled = !input.value.trim(); };
      input.addEventListener('input', check);
      check();
      return () => input.value.trim();
    },
  });
  if (!name) return;
  await begin();
  await createChannel(name);
  noUndo('A new Cowork project isn’t undone from here. Delete it instead.');
  renderSide();
}

// Makes a private Cowork project, and answers it as the list has it.
export async function createChannel(name) {
  const res = await api.createChannel(S.org, name);
  if (!res?.channel?.id) throw new Error('claude.ai did not return the new Cowork project.');
  const ch = normalizeChannel(res.channel);
  S.channels.push(ch);
  noteThreads(ch.id, []);
  S.fileArtifacts.set(ch.id, new Map());
  return ch;
}

export async function renameChannel(ch) {
  assert(ch?.owned, 'rename needs a Cowork project the person owns');
  const name = await askName('Rename Cowork project', ch.name);
  if (!name || name === ch.name) return;
  await begin();
  await api.renameChannel(S.org, ch.id, name);
  noUndo('A Cowork project’s new name isn’t undone from here. Rename it again instead.');
  ch.name = name;
  renderAll();
}

export async function archiveChannel(ch) {
  assert(ch?.owned, 'archive needs a Cowork project the person owns');
  if (!ch.archived) {
    const ok = await showDialog({
      title: `Archive “${ch.name}”?`,
      html: '<p>Its threads are kept. It takes no new messages or imports until you restore it.</p>'
        + (ch.shared ? '<p class="warn">This Cowork project has other members. It is archived for them too.</p>' : ''),
      confirmLabel: 'Archive',
    });
    if (!ok) return;
  }
  await begin();
  await (ch.archived ? api.restoreChannel(S.org, ch.id) : api.archiveChannel(S.org, ch.id));
  noUndo(`${ch.archived ? 'Restoring' : 'Archiving'} a Cowork project isn’t undone from here. Use its menu instead.`);
  ch.archived = !ch.archived;
  renderAll();
}

// claude.ai deletes a Cowork project together with its threads. So the
// threads are read before asking, and again right before the delete, which
// goes ahead only if every thread is one the person was shown (and, with
// backup on, one that is in the backup).
export async function deleteChannel(ch) {
  assert(ch?.owned, 'delete needs a Cowork project the person owns');
  await begin();
  const threads = await fetchThreads(S.org, ch.id);
  const n = threads.length;
  const choice = await showDialog({
    title: `Delete Cowork project “${ch.name}”?`,
    html: `<p>claude.ai deletes everything in it: its threads, its own chat with Claude, its files, instructions and memory. This can't be undone.${ch.archived ? '' : ' To keep it out of the way instead, archive it.'}</p>`
      + (ch.shared ? '<p class="warn" data-f="sharedwarn">This Cowork project has other members. Deleting it deletes it for everyone.</p>' : '')
      + (n ? `<p>It has ${plural(n, 'thread')}:</p>${titleList(threads)}
        <label class="check"><input type="checkbox" data-f="backup" checked> Download a backup of the threads' messages first (Markdown and JSON). If any thread can't be backed up, nothing is deleted. The project's own chat, files, instructions and memory aren't in the backup.</label>`
        : '<p>It has no threads.</p>'),
    confirmLabel: n ? `Delete project and ${plural(n, 'thread')}` : 'Delete project',
    danger: true,
    wire: d => () => ({ backup: !!d.querySelector('[data-f=backup]')?.checked }),
  });
  if (!choice) return;
  await begin();
  const notes = [];
  if (choice.backup) {
    const backup = await fetchConversations(threads, `Backing up ${plural(n, 'thread')}`);
    if (backup.cancelled || backup.stopReason || backup.failed.length) {
      const why = backup.failed.length ? `, because ${plural(backup.failed.length, 'thread')} couldn't be backed up` : '';
      await backup.ui.finish(summaryHtml([`The Cowork project wasn't deleted${why}. Nothing was deleted.`], backup));
      return;
    }
    download(buildZip(backup.ok, 'both'), `claude-threads-backup-${fileStamp()}.zip`);
    notes.push(`Backup of ${plural(n, 'thread')} downloaded.`);
  }
  const agreed = new Map(threads.map(t => [t.uuid, t.updated_at]));
  let blocked = [];
  const run = await runSteps({
    title: `Deleting ${ch.name}`,
    steps: [ch],
    label: x => x.name,
    work: async () => {
      try {
        const now = await fetchThreads(S.org, ch.id);
        blocked = now.filter(t => agreed.get(t.uuid) !== t.updated_at);
        if (blocked.length) throw new Error(`${plural(blocked.length, 'thread')} changed since you confirmed, so it wasn't deleted.`);
        await api.deleteChannel(S.org, ch.id);
      } catch (e) {
        if (!isGone(e)) throw e; // already gone counts as deleted
      }
      noUndo('A deleted Cowork project can’t be brought back.');
    },
  });
  run.ui.note('Checking the result with claude.ai…');
  S.channels = await fetchChannels(S.org);
  const gone = !S.channels.some(x => x.id === ch.id);
  if (gone && S.view === ch.id) openView('all');
  renderAll();
  notes.unshift(!run.ok.length ? "The Cowork project wasn't deleted."
    : gone ? `Cowork project “${esc(ch.name)}” deleted.`
    : `claude.ai accepted the delete, but “${esc(ch.name)}” is still in its project list.`);
  await run.ui.finish(summaryHtml(notes, run, 'New or changed threads:', blocked));
}
