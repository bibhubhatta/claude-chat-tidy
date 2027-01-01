// Moving chats to projects and sections, and artifacts to folders.

import { MOVE_BATCH, SIDEBAR_ENTRY, WRITE_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, chunk, esc, plural, sleep } from './util.js';
import { chatById, openFolders, sectionOf, title, unhidden } from './lookup.js';
import { api, changeSettings, fileInState, normalizeProject } from './api.js';
import { begin } from './actions.js';
import { createFolder } from './artifacts.js';
import { changeEach } from './bulk.js';
import { progressDialog, showDialog, titleList } from './dialogs.js';
import { renderAll, renderSelection, renderSide } from './list.js';
import { loadChats, loadSidebar } from './load.js';
import { runSteps, summaryHtml } from './run.js';

export async function moveChats(chats) {
  assert(chats.length > 0, 'move needs a selection');
  const choice = await showDialog({
    title: `Move ${plural(chats.length, 'chat')} to a project`,
    html: movePickerHtml(),
    confirmLabel: 'Move',
    wire: wireMovePicker,
  });
  if (!choice) return;
  begin();
  let target = S.projects.find(p => p.uuid === choice.target);
  if (choice.target === '__new') {
    const created = await api.createProject(S.org, choice.name, choice.isPrivate);
    if (!created?.uuid) throw new Error('claude.ai did not return the new project.');
    target = normalizeProject({ ...created, name: created.name || choice.name, is_private: created.is_private ?? choice.isPrivate });
    S.projects.push(target);
    renderSide();
  }
  assert(target, 'move target must exist');
  const todo = chats.filter(c => c.project_uuid !== target.uuid);
  await runMove(todo, target, chats.length - todo.length);
}

export async function unprojectChats(chats) {
  assert(chats.length > 0, 'remove-from-project needs chats in projects');
  const ok = await showDialog({
    title: `Remove ${plural(chats.length, 'chat')} from ${chats.length === 1 ? 'its project' : 'their projects'}`,
    html: `<p>They stay in your chat list, under “No project”.</p>${titleList(chats)}`,
    confirmLabel: 'Remove from project',
  });
  if (!ok) return;
  begin();
  await runMove(chats, null, 0);
}

// Moves chats with move_many (target null = no project), then re-reads the
// chat list and reports any chat that didn't end up where it was sent.
export async function runMove(chats, target, alreadyThere) {
  const targetId = target ? target.uuid : null;
  const where = target ? `“${target.name}”` : 'no project';
  if (!chats.length) {
    await progressDialog('Nothing to move', 0).finish(`<p>All selected chats are already in ${esc(where)}.</p>`);
    return;
  }
  const steps = chunk(chats, MOVE_BATCH);
  const run = await runSteps({
    title: target ? `Moving to ${target.name}` : 'Removing from projects',
    steps,
    size: s => s.length,
    label: s => plural(s.length, 'chat'),
    gap: WRITE_GAP_MS,
    work: batch => moveBatch(batch, targetId),
  });
  run.ui.note('Checking the result with claude.ai…');
  await loadChats();
  renderAll();
  const sent = run.ok.flatMap(r => r.step);
  const wrong = sent.filter(c => {
    const now = chatById(c.uuid);
    return now && (now.project_uuid || null) !== targetId;
  });
  const movedCount = sent.length - wrong.length;
  for (const c of sent) if (!wrong.includes(c)) S.selected.delete(c.uuid);
  renderSelection();
  await run.ui.finish(summaryHtml([
    target
      ? `${plural(movedCount, 'chat')} moved to ${esc(where)}.`
      : `${plural(movedCount, 'chat')} removed from ${movedCount === 1 ? 'its project' : 'their projects'}.`,
    alreadyThere ? `${plural(alreadyThere, 'chat')} ${alreadyThere === 1 ? 'was' : 'were'} already there.` : '',
  ], run, wrong.length ? `${plural(wrong.length, 'chat')} didn't move, according to claude.ai's list:` : '', wrong));
}

// One move_many call. Chats it reports as failed are caught by the re-read
// that follows every move; only a batch that failed entirely counts as failed.
export async function moveBatch(batch, targetId) {
  const res = await api.move(S.org, batch.map(c => c.uuid), targetId);
  const failed = Array.isArray(res?.failed) ? res.failed.map(x => (typeof x === 'string' ? x : x?.uuid)).filter(Boolean) : [];
  if (failed.length === batch.length) throw new Error(`claude.ai refused to move ${plural(failed.length, 'chat')}.`);
  return res;
}

// Asks for a section of claude.ai's sidebar, or the name of a new one.
export async function moveToSection(chats) {
  const section = await askGroup({
    title: `Move ${plural(chats.length, 'chat')} to a section`,
    intro: "Sections group chats in claude.ai's own sidebar. A chat is in one section or pinned, not both.",
    noun: 'section',
    groups: S.sidebar.sections,
  });
  if (section) await fileChats(chats, section.id ? section : { id: `cg-${crypto.randomUUID()}`, name: section.name });
}

// Asks for one of the groups, or a name for a new one: { name }, without an
// id. As in claude.ai, a name that's taken means that group.
function askGroup({ title: heading, intro, noun, groups }) {
  return showDialog({
    title: heading,
    html: `<p>${esc(intro)}</p>
      <div class="plist">${groups.map((g, i) => `<label class="pick"><input type="radio" name="group" value="${esc(g.id)}"${i ? '' : ' autofocus'}><span class="pn">${esc(g.path || g.name)}</span></label>`).join('')}
      <label class="pick"><input type="radio" name="group" value="__new"${groups.length ? '' : ' checked'}><span class="pn">New ${noun}…</span></label></div>
      <div class="newp"><input class="full" data-f="newname" maxlength="200" placeholder="${noun === 'folder' ? 'Folder' : 'Section'} name" aria-label="New ${noun} name"${groups.length ? '' : ' autofocus'}></div>`,
    confirmLabel: 'Move',
    wire: (d, ok) => {
      const name = d.querySelector('[data-f=newname]');
      const chosen = () => {
        const id = d.querySelector('input[name=group]:checked')?.value;
        if (id !== '__new') return groups.find(g => g.id === id);
        return groups.find(g => (g.path || g.name) === name.value.trim()) || (name.value.trim() && { name: name.value.trim() });
      };
      const update = () => {
        d.querySelector('.newp').hidden = d.querySelector('input[name=group]:checked')?.value !== '__new';
        ok.disabled = !chosen();
      };
      d.addEventListener('change', update);
      name.addEventListener('input', update);
      name.addEventListener('keydown', e => { if (e.key === 'Enter' && !ok.disabled) ok.click(); });
      update();
      return () => chosen() || null;
    },
  });
}

// Puts chats in a section of claude.ai's sidebar, or takes them out (null).
// As claude.ai does it, a chat in a section is starred, which keeps it in the
// sidebar however old it is, and one taken out is unstarred.
export async function fileChats(chats, section) {
  const id = section ? section.id : undefined;
  const todo = chats.filter(c => sectionOf(c)?.id !== id);
  assert(todo.length > 0 || section, 'only chats in a section can be taken out');
  begin();
  if (!todo.length) {
    await progressDialog('Nothing to move', 0).finish(`<p>All selected chats are already in “${esc(section.name)}”.</p>`);
    return;
  }
  const starred = [];
  const run = await runSteps({
    title: section ? `Moving to ${section.name}` : 'Removing from sections',
    steps: todo,
    label: c => title(c),
    gap: 0,
    work: async c => {
      if (c.is_starred === !!section) return;
      await api.star(S.org, c.uuid, !!section);
      starred.push(c);
      await sleep(WRITE_GAP_MS);
    },
  });
  const sent = run.ok.map(r => r.step);
  run.ui.note('Saving the sidebar and checking the result with claude.ai…');
  if (sent.length) {
    try {
      await changeSettings(SIDEBAR_ENTRY, state => fileInState(state, sent, section, starred));
    } catch (e) {
      // The chats didn't move, so their stars go back to what they were.
      for (const c of starred) await api.star(S.org, c.uuid, !section).catch(() => {});
      throw e;
    }
  }
  await loadSidebar();
  await loadChats();
  const still = sent.filter(c => chatById(c.uuid) && sectionOf(c)?.id !== id);
  for (const c of sent) if (!still.includes(c)) S.selected.delete(c.uuid);
  renderAll();
  const n = sent.length - still.length;
  const there = chats.length - todo.length;
  await run.ui.finish(summaryHtml([
    section ? `${plural(n, 'chat')} moved to “${esc(section.name)}”.` : `${plural(n, 'chat')} removed from ${n === 1 ? 'its section' : 'their sections'}.`,
    there ? `${plural(there, 'chat')} ${there === 1 ? 'was' : 'were'} already there.` : '',
  ], run, still.length ? `${plural(still.length, 'chat')} didn't move, according to claude.ai's sidebar:` : '', still));
}

export async function moveToFolder(artifacts) {
  const folder = await askGroup({
    title: `Move ${plural(artifacts.length, 'artifact')} to a folder`,
    intro: 'An artifact is in one folder at a time.' + (S.folders.some(f => f.shared) ? ' Shared folders aren’t listed: moving something there shares it, which claude.ai asks about first.' : ''),
    noun: 'folder',
    groups: openFolders(),
  });
  if (!folder) return;
  begin();
  await fileArtifacts(artifacts, folder.id ? folder : await createFolder(folder.name));
}

// Puts artifacts in a folder, or takes them out of theirs (null).
export async function fileArtifacts(artifacts, folder) {
  const to = folder ? folder.id : null;
  const todo = artifacts.filter(a => a.folder !== to);
  begin();
  if (!todo.length) {
    await progressDialog('Nothing to move', 0).finish(`<p>All selected artifacts are already in “${esc(folder.path)}”.</p>`);
    return;
  }
  await changeEach(todo, {
    doing: folder ? 'Moving' : 'Removing',
    did: folder ? `moved to “${esc(folder.path)}”` : 'removed from folders',
    work: a => api.fileArtifact(S.org, a, to),
    holds: a => !a || a.folder === to,
    apply: a => { a.folder = to; },
  });
}

function movePickerHtml() {
  const projects = unhidden(S.projects).filter(p => !p.archived).sort((a, b) => a.name.localeCompare(b.name));
  return `<input type="search" class="full" data-f="find" placeholder="Find a project" autofocus aria-label="Find a project">
    <div class="plist">${projects.map(p => `<label class="pick" data-name="${esc(p.name.toLowerCase())}">`
      + `<input type="radio" name="target" value="${esc(p.uuid)}"><span class="pn">${esc(p.name)}</span>`
      + `${p.is_private === false ? '<span class="tag shared">Shared</span>' : p.is_private === true ? '<span class="tag">Private</span>' : ''}</label>`).join('')}
      <label class="pick" data-name=""><input type="radio" name="target" value="__new"><span class="pn">New project…</span></label></div>
    <div class="newp" hidden>
      <input class="full" data-f="newname" maxlength="200" placeholder="Project name" aria-label="New project name">
      <label class="check"><input type="checkbox" data-f="newprivate" checked> Private (only you can see it)</label>
    </div>
    <p class="warn" data-f="sharedwarn" hidden>This project is shared with others in your organization. They may be able to see chats you move into it.</p>`;
}

function wireMovePicker(d, ok) {
  const find = d.querySelector('[data-f=find]');
  const newp = d.querySelector('.newp');
  const newName = d.querySelector('[data-f=newname]');
  const newPrivate = d.querySelector('[data-f=newprivate]');
  const warn = d.querySelector('[data-f=sharedwarn]');
  const selected = () => d.querySelector('input[name=target]:checked')?.value;
  const update = () => {
    const target = selected();
    const isNew = target === '__new';
    newp.hidden = !isNew;
    const shared = isNew ? !newPrivate.checked : S.projects.find(p => p.uuid === target)?.is_private === false;
    warn.hidden = !shared;
    ok.textContent = shared ? 'Move to shared project' : 'Move';
    ok.disabled = !target || (isNew && !newName.value.trim());
  };
  find.addEventListener('input', () => {
    const q = find.value.trim().toLowerCase();
    for (const label of d.querySelectorAll('.pick')) label.hidden = !!q && !label.dataset.name.includes(q) && label.dataset.name !== '';
  });
  d.addEventListener('change', update);
  newName.addEventListener('input', update);
  update();
  return () => {
    const target = selected();
    if (!target) return null;
    return target === '__new'
      ? { target, name: newName.value.trim(), isPrivate: newPrivate.checked }
      : { target };
  };
}
