// Creating and deleting projects.

import { MOVE_BATCH, WRITE_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, chunk, esc, fileStamp, plural } from './util.js';
import { chatById, current, unhidden } from './lookup.js';
import { api, fetchProjects, normalizeProject } from './api.js';
import { begin } from './actions.js';
import { showDialog, titleList } from './dialogs.js';
import { buildZip, download } from './export.js';
import { expect, noUndo } from './line.js';
import { renderAll, renderSide, setStatus } from './list.js';
import { loadChats } from './load.js';
import { moveBatch } from './move.js';
import { fetchConversations, runSteps, summaryHtml } from './run.js';

export async function newProject() {
  const choice = await showDialog({
    title: 'New project',
    html: `<input class="full" data-f="name" maxlength="200" placeholder="Project name" autofocus aria-label="Project name">
      <label class="check"><input type="checkbox" data-f="private" checked> Private (only you can see it)</label>`,
    confirmLabel: 'Create',
    wire: (d, ok) => {
      const input = d.querySelector('[data-f=name]');
      const check = () => { ok.disabled = !input.value.trim(); };
      input.addEventListener('input', check);
      check();
      return () => ({ name: input.value.trim(), isPrivate: d.querySelector('[data-f=private]').checked });
    },
  });
  if (!choice) return;
  await begin();
  const made = await createProject(choice.name, choice.isPrivate);
  noUndo('A new project isn’t undone from here. Delete it instead.');
  renderSide();
  if (!unhidden([made]).length) setStatus(`Created “${made.name}”. It’s shared, so “Hide shared” leaves it out.`);
}

// Makes a project, and answers it as the list has it.
export async function createProject(name, isPrivate) {
  const created = await api.createProject(S.org, name, isPrivate);
  if (!created?.uuid) throw new Error('claude.ai did not return the new project.');
  const made = normalizeProject({ ...created, name: created.name || name, is_private: created.is_private ?? isPrivate });
  S.projects.push(made);
  return made;
}

// claude.ai deletes a project together with every chat in it at that moment.
// So the project is deleted only after a fresh read of the chat list shows
// that every chat still in it is one the person agreed to delete (and, with
// backup on, one that is in the backup). Chats they chose to keep are moved
// out first.
export async function deleteProject(p) {
  assert(p, 'delete-project needs an open project');
  let chats = S.chats.filter(c => c.project_uuid === p.uuid);
  let n = chats.length;
  const knowledge = p.knowledge === null ? 'Its instructions and knowledge files are deleted with it.'
    : p.knowledge ? `Its instructions and its ${plural(p.knowledge, 'knowledge file')} are deleted with it. Download any you need from the project page in claude.ai first.`
    : 'Its instructions, if it has any, are deleted with it.';
  const choice = await showDialog({
    title: `Delete project “${p.name}”?`,
    html: `<p>Deleted projects can't be recovered from claude.ai. ${knowledge}</p>`
      + (p.is_private === false ? '<p class="warn" data-f="sharedwarn">This project is shared with your organization. Deleting it deletes it for everyone, including any chats other people started in it.</p>' : '')
      + (n ? `<p>It has ${plural(n, 'chat')}:</p>${titleList(chats, false)}
        <label class="check"><input type="radio" name="chats" value="keep" checked> Keep ${n === 1 ? 'it' : 'them'}: move ${n === 1 ? 'it' : 'them'} to “No project” first</label>
        <label class="check"><input type="radio" name="chats" value="delete"> Delete ${n === 1 ? 'it' : 'them'} with the project</label>
        <label class="check sub" data-f="backuprow"><input type="checkbox" data-f="backup" checked> Download a backup first (Markdown and JSON). If any chat can't be backed up, nothing is deleted.</label>`
        : '<p>It has no chats.</p>'),
    confirmLabel: 'Delete project',
    danger: true,
    wire: (d, ok) => {
      const mode = () => d.querySelector('input[name=chats]:checked')?.value || 'keep';
      const update = () => {
        const del = mode() === 'delete';
        const row = d.querySelector('[data-f=backuprow]');
        if (row) row.hidden = !del;
        ok.textContent = del ? `Delete project and ${plural(n, 'chat')}` : 'Delete project';
      };
      d.addEventListener('change', update);
      update();
      return () => ({ keep: mode() === 'keep', backup: !!d.querySelector('[data-f=backup]')?.checked });
    },
  });
  if (!choice) return;
  await begin();
  // The ones that went elsewhere meanwhile stay there.
  chats = chats.filter(c => current(c)?.project_uuid === p.uuid);
  n = chats.length;
  const notes = [];
  let saved = null; // uuids in the downloaded backup

  if (choice.keep && n) {
    const move = await runSteps({
      title: `Moving ${plural(n, 'chat')} out of ${p.name}`,
      steps: chunk(chats, MOVE_BATCH),
      size: s => s.length,
      label: s => plural(s.length, 'chat'),
      gap: WRITE_GAP_MS,
      work: batch => moveBatch(batch, null),
    });
    if (move.ok.length) {
      noUndo('Moving chats out of a project to delete it isn’t undone from here. Move them back instead.');
      expect('project', move.ok.flatMap(r => r.step), now => !now?.project_uuid, 'didn’t move, according to claude.ai’s list', false);
    }
    if (move.cancelled || move.stopReason || move.failed.length) {
      await loadChats();
      renderAll();
      await move.ui.finish(summaryHtml(["The project wasn't deleted."], move));
      return;
    }
    notes.push(`${plural(n, 'chat')} moved to “No project”.`);
  } else if (!choice.keep && choice.backup) {
    const backup = await fetchConversations(chats, `Backing up ${plural(n, 'chat')}`);
    if (backup.cancelled || backup.stopReason || backup.failed.length) {
      const why = backup.failed.length ? `, because ${plural(backup.failed.length, 'chat')} couldn't be backed up` : '';
      await backup.ui.finish(summaryHtml([`The project wasn't deleted${why}. Nothing was deleted.`], backup));
      return;
    }
    download(buildZip(backup.ok, 'both'), `claude-chats-backup-${fileStamp()}.zip`);
    saved = new Set(backup.ok.map(r => r.step.uuid));
    notes.push(`Backup of ${plural(saved.size, 'chat')} downloaded.`);
  }

  const allowed = choice.keep ? new Set() : saved || new Set(chats.map(c => c.uuid));
  let blocked = [];
  const run = await runSteps({
    title: `Deleting ${p.name}`,
    steps: [p],
    label: x => x.name,
    work: async () => {
      await loadChats();
      blocked = S.chats.filter(c => c.project_uuid === p.uuid && !allowed.has(c.uuid));
      if (blocked.length) {
        const are = blocked.length === 1 ? 'is' : 'are';
        throw new Error(choice.keep
          ? `${plural(blocked.length, 'chat')} ${are} still in the project, so it wasn't deleted.`
          : `${plural(blocked.length, 'chat')} in the project ${are} not ${saved ? 'in the backup' : 'among the ones you confirmed'}, so it wasn't deleted.`);
      }
      try {
        await api.deleteProject(S.org, p.uuid);
      } catch (e) {
        if (e.status !== 404) throw e; // already gone counts as deleted
      }
      noUndo('A deleted project can’t be brought back.');
    },
  });

  run.ui.note('Checking the result with claude.ai…');
  S.projects = await fetchProjects(S.org);
  await loadChats();
  const gone = !S.projects.some(x => x.uuid === p.uuid);
  if (gone && S.view === p.uuid) S.view = 'all';
  renderAll();
  let problem = '';
  let problemChats = [];
  if (!run.ok.length) {
    notes.unshift("The project wasn't deleted.");
    if (blocked.length) [problem, problemChats] = ['Chats still in the project:', blocked];
  } else if (!gone) {
    notes.unshift(`claude.ai accepted the delete, but “${esc(p.name)}” is still in its project list.`);
  } else {
    notes.unshift(`Project “${esc(p.name)}” deleted.`);
    if (choice.keep) {
      const lost = chats.filter(c => !chatById(c.uuid) || chatById(c.uuid).project_uuid);
      if (lost.length) [problem, problemChats] = [`${plural(lost.length, 'chat')} you kept ${lost.length === 1 ? "isn't" : "aren't"} under “No project” in claude.ai's list:`, lost];
    } else {
      const left = chats.filter(c => chatById(c.uuid));
      notes.push(`${plural(n - left.length, 'chat')} deleted with it.`);
      if (left.length) [problem, problemChats] = [`${plural(left.length, 'chat')} from the project still ${left.length === 1 ? 'shows' : 'show'} in claude.ai's list:`, left];
    }
  }
  await run.ui.finish(summaryHtml(notes, run, problem, problemChats));
}
