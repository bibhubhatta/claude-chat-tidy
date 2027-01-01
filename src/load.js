// Reading everything from claude.ai, and opening sidebar entries.

import { GROUP_KEY, HIDE_SHARED_KEY, READ_GAP_MS } from './constants.js';
import { S, ui } from './state.js';
import { dedupe, esc, saveSetting, sleep } from './util.js';
import {
  chatById, folderView, grouping, groupKey, groupSelector, itemById, showsProjectGroups, typeView, unhidden,
  unreadChannels, viewChannel, viewKind, viewsArtifacts,
} from './lookup.js';
import {
  ApiError, fetchArtifacts, fetchChannels, fetchChats, fetchFileArtifacts, fetchFolders, fetchNames,
  fetchProjects, fetchSettings, fetchThreads, readSidebar, request,
} from './api.js';
import { begin, guard } from './actions.js';
import { addProblem, checkChanges, renderLine } from './line.js';
import { hideBanner, renderAll, renderList, renderSide, setStatus, showProjects } from './list.js';
import { closePreview, factsHtml } from './preview.js';

export function start() {
  guard(reload);
}

export async function reload() {
  await begin();
  if (!S.org) {
    setStatus('Finding your account…');
    await loadOrgs();
  }
  await loadAll();
}

async function loadOrgs() {
  const cookieOrg = (document.cookie.match(/(?:^|; )lastActiveOrg=([^;]+)/) || [])[1];
  const active = cookieOrg && decodeURIComponent(cookieOrg);
  let orgs = [];
  try {
    const list = await request('GET', '/api/organizations');
    if (!Array.isArray(list)) throw new ApiError(200, 'The account list came back in an unexpected shape.');
    const all = list.filter(o => o && o.uuid);
    const withChat = all.filter(o => Array.isArray(o.capabilities) && o.capabilities.includes('chat'));
    orgs = (withChat.length ? withChat : all).map(o => ({ uuid: o.uuid, name: o.name || o.uuid }));
  } catch (e) {
    if (!active) throw e;
  }
  if (!orgs.length && active) orgs = [{ uuid: active, name: 'Current account' }];
  if (!orgs.length) throw new Error('No claude.ai account found. Are you signed in?');
  S.orgs = orgs;
  S.org = (orgs.find(o => o.uuid === active) || orgs[0]).uuid;
  ui.org.innerHTML = orgs.map(o => `<option value="${esc(o.uuid)}">${esc(o.name)}</option>`).join('');
  ui.org.value = S.org;
  ui.org.hidden = orgs.length < 2;
}

async function loadAll() {
  hideBanner();
  S.loading = true;
  S.countSeq++; // counts still being read are for the old list
  S.threadCounts.clear();
  S.threadArtifacts.clear();
  S.fileArtifacts.clear();
  S.channelsRead = false;
  S.people.clear();
  S.problems = S.problems.filter(p => !p.unread);
  renderAll();
  try {
    setStatus('Loading projects…');
    S.projects = await fetchProjects(S.org);
    await loadChannels();
    await loadSidebar();
    await loadArtifacts();
    leaveGoneView();
    if (viewChannel()) await loadThreads(viewChannel());
    await loadChats();
    readChannels();
  } catch (e) {
    setStatus('');
    throw e;
  } finally {
    S.loading = false;
    renderAll();
  }
}

export async function loadChats() {
  useChats(await fetchChats(S.org, n => setStatus(`Loading chats… ${n}`)));
}

// Takes on a list of chats as claude.ai has just given it.
export function useChats(chats) {
  S.chats = chats;
  const ids = new Set(S.chats.map(c => c.uuid));
  S.selected = new Set([...S.selected].filter(id => ids.has(id)));
  if (S.previewId && !itemById(S.previewId)) closePreview();
  const time = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  setStatus(`Loaded ${time}`, true);
  checkChanges();
}

// Cowork projects come from a separate, beta API. If it fails, the sidebar
// says so and the rest of the organizer works as before.
export async function loadChannels() {
  setStatus('Loading Cowork projects…');
  try {
    S.channels = await fetchChannels(S.org);
    S.channelsError = '';
  } catch (e) {
    S.channels = [];
    S.channelsError = e.message;
  }
}

// claude.ai's sidebar settings: sections and pinned threads. As with Cowork projects, a failure
// shows in the sidebar and leaves the rest working. After a change, `saved` has them as claude.ai
// took them, which is good enough when they can't be read.
export async function loadSidebar(saved = null) {
  try {
    S.sidebar = readSidebar((await fetchSettings(S.org)).entries);
    S.sidebarError = '';
  } catch (e) {
    S.sidebar = readSidebar(saved || {});
    S.sidebarError = saved ? '' : e.message;
  }
}

// Artifacts also come from an API of their own, so a failure shows in the
// sidebar and leaves the rest working.
async function loadArtifacts() {
  setStatus('Loading artifacts…');
  try {
    await readArtifacts(true);
    S.artifactsError = '';
  } catch (e) {
    S.artifacts = [];
    S.sharedArtifacts = [];
    S.folders = null;
    S.pickedArtifacts.clear();
    S.artifactsError = e.message;
  }
}

// What others shared is read only on loading: nothing done here changes it.
export async function readArtifacts(withShared = false) {
  const { artifacts, hasFolders } = await fetchArtifacts(S.org, 'mine');
  S.folders = hasFolders ? await fetchFolders(S.org) : null;
  if (withShared) await readShared();
  S.artifacts = dedupe([...artifacts, ...S.sharedArtifacts]);
  const ids = new Set(artifacts.map(a => a.uuid));
  S.pickedArtifacts = new Set([...S.pickedArtifacts].filter(id => ids.has(id)));
  leaveGoneView();
  if (S.previewId && !itemById(S.previewId)) closePreview();
}

// Reads the list these threads or artifacts are in again, after a change to
// them that claude.ai accepted. Answers what's in it, by id. When it can't be
// read, the line says so, the answer is null, and the list shows the change
// as it was made here. `more` reads anything else the change was about.
export async function readAgain(items, more = null) {
  const channel = items[0].thread ? items[0].channel : null;
  const list = channel || 'artifacts';
  const forgetOld = () => { S.problems = S.problems.filter(p => p.unread !== list); };
  try {
    const fresh = channel ? await rereadThreads(channel) : await readArtifacts().then(() => S.artifacts);
    await more?.();
    forgetOld();
    return new Map(fresh.map(c => [c.uuid, c]));
  } catch (e) {
    forgetOld();
    const what = channel ? 'threads' : 'artifacts';
    addProblem({
      text: `The change is made, but the ${what} couldn’t be read again to check it. ${e.message}`,
      again: () => ({ doing: `Reading the ${what} again`, items: [], run: async () => { await readAgain(items, more); return {}; } }),
      unread: list,
    });
    return null;
  }
}

// By now another Cowork project can be open. Its threads stay where they are then.
async function rereadThreads(channel) {
  const threads = await fetchThreads(S.org, channel);
  if (S.threadsOf === channel) showThreads(channel, threads);
  else noteThreads(channel, threads);
  return threads;
}

async function readShared() {
  try {
    S.sharedArtifacts = (await fetchArtifacts(S.org, 'shared')).artifacts;
    S.sharedError = '';
  } catch (e) {
    S.sharedArtifacts = [];
    S.sharedError = e.message;
  }
}

// Shows the full list when the open sidebar entry isn't there any more, or is hidden.
function leaveGoneView() {
  const views = [
    'all', 'none', 'pinned', 'artifacts', 'artifacts:pinned', ...(S.folders ? ['artifacts:none'] : []),
    ...S.sidebar.sections.map(s => s.id), ...unhidden(S.projects).map(p => p.uuid), ...unhidden(S.channels).map(ch => ch.id),
    ...unhidden(S.artifacts).map(typeView), ...(unhidden(S.artifacts).some(a => a.owner) ? ['artifacts:shared'] : []), ...unhidden(S.folders || []).map(folderView),
  ];
  if (!views.includes(S.view)) S.view = viewsArtifacts() ? 'artifacts' : 'all';
}

export function setHideShared(on) {
  S.hideShared = on;
  saveSetting(HIDE_SHARED_KEY, on ? '1' : '');
  const view = S.view;
  leaveGoneView();
  if (S.view === view) renderAll();
  else openView(S.view);
}

export function setGrouping(by) {
  S.groupBy[viewKind()] = by;
  saveSetting(GROUP_KEY + viewKind(), by);
  renderList();
  loadPeople();
}

// Switches between chats and artifacts. Each keeps its own place, search, filter and order.
export function openTab(tab) {
  if ((tab === 'artifacts') === viewsArtifacts()) return;
  const { view, query, ageDays, sort } = S;
  const next = { view: tab === 'artifacts' ? 'artifacts' : 'all', query: '', ageDays: 0, sort: 'updated', ...S.tabs[tab] };
  S.tabs[tab === 'artifacts' ? 'chats' : 'artifacts'] = { view, query, ageDays, sort };
  Object.assign(S, { query: next.query, ageDays: next.ageDays, sort: next.sort });
  ui.q.value = S.query;
  closePreview();
  S.view = next.view;
  leaveGoneView();
  openView(S.view);
}

// Opens a sidebar entry. A Cowork project's threads are read each time it's opened.
export function openView(view) {
  S.view = view;
  S.before = null;
  if (S.previewId && !chatById(S.previewId)) closePreview(); // a thread's preview belongs to its project
  const ch = viewChannel();
  if (ch) loadThreads(ch);
  renderAll();
  renderLine(); // what it offers depends on the list
}

// Reads a Cowork project's threads. A failure shows in the list, and the
// rest of the organizer works as before.
async function loadThreads(ch) {
  if (S.threadsOf !== ch.id) {
    S.threads = [];
    S.pickedThreads.clear();
  }
  S.threadsOf = ch.id;
  S.threadsLoading = true;
  S.threadsError = '';
  const seq = ++S.threadsSeq;
  let threads = [];
  let error = '';
  try {
    threads = await fetchThreads(S.org, ch.id);
  } catch (e) {
    error = e.message;
  }
  if (seq !== S.threadsSeq) return; // another read started since
  showThreads(ch.id, threads, error);
}

// Fills in what claude.ai's lists leave out: how many threads each Cowork
// project has, and which artifacts are in it. The count claude.ai lists with
// each project can be wrong, so this reads the threads. It makes one read at a
// time and never during a bulk run. A count that can't be read stays blank.
export async function readChannels() {
  const seq = ++S.countSeq;
  S.channelsRead = false;
  const reads = [
    ...S.channels.map(({ id }) => ({ id, known: S.threadCounts, read: fetchThreads, show: showCount })),
    ...S.channels.map(({ id }) => ({ id, known: S.fileArtifacts, read: fetchFileArtifacts, show: showFiles })),
  ];
  for (const { id, known, read, show } of reads) {
    while (S.busy || S.held) await sleep(READ_GAP_MS);
    if (seq !== S.countSeq) return;
    if (known.has(id)) continue; // opened since
    try {
      const answer = await read(S.org, id);
      while (S.drag && showsProjectGroups()) await sleep(READ_GAP_MS); // showing it can move rows
      if (seq !== S.countSeq) return;
      if (!known.has(id)) show(id, answer); // or a change has read it since
    } catch (e) {
      if (e.status === 401) return; // signed out, so the rest would fail too
    }
    await sleep(READ_GAP_MS);
  }
  while (S.busy || S.held || S.drag) await sleep(READ_GAP_MS);
  if (seq !== S.countSeq) return;
  S.channelsRead = true;
  if (unreadChannels().length) renderSide();
}

// This, showFiles and markArtifacts change only what's new, so a drag isn't
// interrupted. Only artifacts grouped by project are listed again.
function showCount(channelId, threads) {
  noteThreads(channelId, threads);
  const el = ui.side.querySelector(`.nav[data-view="${CSS.escape(channelId)}"] .nc`);
  if (el) el.textContent = threads.length;
  markArtifacts(S.threadArtifacts.get(channelId));
}

function showFiles(channelId, ids) {
  S.fileArtifacts.set(channelId, ids);
  markArtifacts(ids);
}

export function noteThreads(channelId, threads) {
  S.threadCounts.set(channelId, threads.length);
  S.threadArtifacts.set(channelId, new Set(threads.flatMap(t => t.artifacts)));
}

// Shows the projects of these artifacts where the list or preview has them.
function markArtifacts(ids) {
  const found = S.artifacts.filter(a => ids.has(a.uuid));
  if (found.length && showsProjectGroups()) renderList();
  for (const a of found) {
    const cell = ui.list.querySelector(`.row[data-id="${CSS.escape(a.uuid)}"] .c-proj`);
    if (cell) showProjects(cell, a);
    if (S.previewId === a.uuid) ui.preview.querySelector('.facts').innerHTML = factsHtml(a);
  }
}

// Opens or closes a group. One closed from further down would leave its
// heading out of view, so the list scrolls up to it.
export function toggleGroup(id) {
  const key = groupKey(id);
  if (!S.collapsed.delete(key)) S.collapsed.add(key);
  renderList();
  const above = ui.list.querySelector(groupSelector(id)).getBoundingClientRect().top - ui.list.getBoundingClientRect().top;
  if (above < 0) ui.list.scrollTop += above;
}

// Closes every group in the list, or opens them all when none is open.
export function toggleAllGroups() {
  const keys = S.groups.map(g => groupKey(g.id));
  const close = keys.some(key => !S.collapsed.has(key));
  for (const key of keys) close ? S.collapsed.add(key) : S.collapsed.delete(key);
  renderList();
}

// Reads the names of the people who started the threads showing, when the
// threads are grouped by them. One that can't be read shows as another member.
async function loadPeople() {
  if (viewKind() !== 'thread' || grouping() !== 'person') return;
  const me = viewChannel().me;
  const ids = [...new Set(S.threads.map(t => t.author))].filter(id => id && id !== me && !S.people.has(id));
  if (!ids.length) return;
  for (const id of ids) S.people.set(id, ''); // asks once
  try {
    for (const [id, name] of await fetchNames(S.org, ids)) S.people.set(id, name);
  } catch { /* no names */ }
  if (viewKind() === 'thread' && grouping() === 'person') renderList();
}

export function showThreads(channelId, threads, error = '') {
  S.threadsSeq++; // a read still under way is out of date
  const ids = new Set(threads.map(t => t.uuid));
  S.threads = threads;
  S.threadsOf = channelId;
  S.threadsLoading = false;
  S.threadsError = error;
  if (!error) noteThreads(channelId, threads);
  S.pickedThreads = new Set([...S.pickedThreads].filter(id => ids.has(id)));
  if (S.previewId && !itemById(S.previewId)) closePreview();
  renderAll();
  loadPeople();
}
