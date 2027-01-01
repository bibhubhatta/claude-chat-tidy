// The claude.ai calls, and turning their answers into the shapes the rest uses.

import {
  ARTIFACT_REFUSALS, CODE_HEADERS, FILES_PAGE, MAX_RETRIES, MAX_WAIT_MS, NO_SIDEBAR, PAGE_SIZE, PINS_ENTRY,
  SETTINGS_TRIES, SIDEBAR_ENTRY, THREAD_PAGE, THREAD_STATUS,
} from './constants.js';
import { S } from './state.js';
import { clip, dedupe, sleep, taggedId, untagged } from './util.js';
import { artifactId } from './lookup.js';

// The claude.ai calls this script makes, as the web app makes them.
export const api = {
  chat: (org, id) => request('GET', `/api/organizations/${org}/chat_conversations/${id}?tree=True&rendering_mode=messages`),
  rename: (org, id, name) => request('PUT', `/api/organizations/${org}/chat_conversations/${id}`, { name }),
  star: (org, id, starred) => request('PUT', `/api/organizations/${org}/chat_conversations/${id}`, { is_starred: starred }),
  // Archived chats leave the list this script reads (archived=false).
  archive: (org, id) => request('PUT', `/api/organizations/${org}/chat_conversations/${id}`, { is_archived: true }),
  markChat: (org, id, unread) => request('POST', `/api/organizations/${org}/chat_conversations/${id}/read_state`, { state: unread ? 'unread' : 'read' }),
  remove: (org, id) => request('DELETE', `/api/organizations/${org}/chat_conversations/${id}`),
  settings: org => request('GET', `/api/claude_code/organizations/${org}/user_settings`),
  // Entries left out stay as they are. With the checksum of the settings as
  // read, claude.ai refuses the change (412) if they changed since.
  saveSettings: (org, entries, checksum) => request('PUT', `/api/claude_code/organizations/${org}/user_settings`, { entries }, checksum ? { 'if-match': checksum } : {}),
  move: (org, ids, projectId) => request('POST', `/api/organizations/${org}/chat_conversations/move_many`, { conversation_uuids: ids, project_uuid: projectId }),
  createProject: (org, name, isPrivate) => request('POST', `/api/organizations/${org}/projects`, { name, description: '', is_private: isPrivate, is_starred: false }),
  // claude.ai deletes the project's chats, instructions and knowledge with it.
  deleteProject: (org, id) => request('DELETE', `/api/organizations/${org}/projects/${id}`),
  channels: org => code(org, 'GET', '/v1/code/channels?scope=joined&include_members=true&include_archived=true&limit=200'),
  createChannel: (org, name) => code(org, 'POST', '/v1/code/channels', { name, visibility: 'private' }),
  renameChannel: (org, id, name) => code(org, 'PATCH', channelApi(id), { name }),
  archiveChannel: (org, id) => code(org, 'POST', `${channelApi(id)}/archive`, {}),
  restoreChannel: (org, id) => code(org, 'POST', `${channelApi(id)}/unarchive`, {}),
  // claude.ai deletes the Cowork project's threads and files with it.
  deleteChannel: (org, id) => code(org, 'DELETE', channelApi(id)),
  channelFiles: (org, id, cursor) => code(org, 'POST', `${channelApi(id)}/files:list`, { recursive: true, limit: FILES_PAGE, ...(cursor && { cursor }) }),
  openFile: (org, id, path) => code(org, 'POST', `${channelApi(id)}/files:open`, { path }),
  writeFile: (org, id, path, text) => code(org, 'POST', `${channelApi(id)}/files:write`, { files: [{ path, overwrite: false, content: btoa(text) }] }),
  deleteFile: (org, id, path) => code(org, 'POST', `${channelApi(id)}/files:delete`, { path }),
  // Without a status, the first threads of every status at once.
  threads: (org, channelId, status, cursor) =>
    code(org, 'GET', `${channelApi(channelId)}/threads?limit=${PAGE_SIZE}${status ? `&status=${status}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  thread: (org, t, cursor) =>
    code(org, 'GET', `${threadApi(t)}?limit=${THREAD_PAGE}&newest_first=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  renameThread: (org, t, name) => code(org, 'PATCH', threadApi(t), { display_name: name }),
  resolveThread: (org, t, resolved) => code(org, 'PATCH', threadApi(t), { resolved }),
  // Unread means read only up to the message that started the thread.
  markThread: (org, t, unread) => code(org, 'POST', `${channelApi(t.channel)}/mark_read`,
    { thread_id: t.uuid, ...(unread && { last_read_message_id: t.uuid, allow_rewind: true }) }),
  removeThread: (org, t) => code(org, 'DELETE', threadApi(t)),
  importCheck: (org, id) => code(org, 'POST', '/v1/code/channels/thread_import_check', { source: { type: 'chat', conversation_id: id } }),
  // claude.ai turns the chat into a thread, archives the original at once and
  // deletes it after the days its import check gave, which go in the request.
  // blocked_files and waits_longer are sent as claude.ai's own import sends them.
  importChat: (org, channelId, id, days) => code(org, 'POST', `/v1/code/channels/${encodeURIComponent(channelId)}/threads:import`,
    { conversation_id: id, original_delete_days_shown: days, blocked_files: 'ask', waits_longer: true }),
  // A dry run: what converting the project would carry over, or why claude.ai won't.
  convertCheck: (org, projectId) => code(org, 'POST', '/v1/code/project-conversions', {
    source: { chat_project_id: taggedId('claude_proj', projectId) }, validate_only: true, include_availability: true, options: { shows_paused_tasks: true },
  }),
  // claude.ai makes a Cowork project from the project, attaches its chats and
  // archives it. The answer is the conversion, often already finished.
  convertProject: (org, projectId) => code(org, 'POST', '/v1/code/project-conversions', {
    source: { chat_project_id: taggedId('claude_proj', projectId) }, validate_only: false, options: { shows_paused_tasks: true },
  }),
  conversion: (org, id) => code(org, 'GET', `/v1/code/project-conversions/${encodeURIComponent(id)}`),
  names: (org, uuids) => request('GET', `/api/organizations/${org}/members/display_info?${new URLSearchParams(uuids.map(id => ['account_uuids[]', id]))}`),
  // `rel` is 'mine', or 'shared' for what others shared with the person.
  artifacts: (org, rel, token) => frame(org, 'GET', 'artifacts', undefined,
    { rel, kind: 'page,document', with_last_viewed: 'true', ...(rel === 'mine' && { with_folder: 'true' }), limit: PAGE_SIZE, ...(token && { page_token: token }) }),
  artifactTypes: org => frame(org, 'GET', 'types'),
  createArtifact: (org, type, name) => frame(org, 'POST', `types/${type}/create`, { title: name }),
  renameArtifact: (org, id, name) => frame(org, 'POST', `retitle/${id}`, { title: name }),
  pinArtifact: (org, id, pinned) => frame(org, pinned ? 'POST' : 'DELETE', `favorite/${id}`),
  duplicateArtifact: (org, id) => frame(org, 'POST', `duplicate/${id}`),
  trash: org => frame(org, 'GET', 'trash', undefined, { rows: 0 }),
  // Where Trash is on, this puts an artifact there, and removeArtifact would
  // skip it and delete the artifact for good.
  trashArtifact: (org, id) => frame(org, 'POST', `trash/artifacts/${id}`),
  removeArtifact: (org, id) => frame(org, 'DELETE', id),
  // Who can open an artifact, and the id by which that answer names the Claude of a Cowork project.
  artifactAccess: (org, id) => frame(org, 'GET', `perm/${id}`),
  projectClaude: (org, id, channelId) => frame(org, 'GET', `agent-space-resolve/${id}/${encodeURIComponent(channelId)}`),
  shareArtifact: (org, id, claude, role) => frame(org, 'PUT', `agent-space/${id}/${claude}`, { role }),
  unshareArtifact: (org, id, claude) => frame(org, 'DELETE', `agent-space/${id}/${claude}`),
  folders: org => frame(org, 'GET', 'folders'),
  createFolder: (org, name) => frame(org, 'POST', 'folders', { name }),
  renameFolder: (org, f, name) => frame(org, 'PATCH', `folders/${f.id}`, { name }, {}, { 'if-match': f.etag }),
  // What's in the folder moves to the folder around it, or out of all folders.
  removeFolder: (org, f) => frame(org, 'DELETE', `folders/${f.id}`, undefined, { contents: 'up' }, { 'if-match': f.etag }),
  fileArtifact: (org, a, to) => frame(org, 'POST', 'folders/moves', { kind: 'frame', id: a.uuid, to, from: a.folder }),
};

export class ApiError extends Error {
  constructor(status, message, reason = '') {
    super(message);
    this.status = status;
    this.auth = status === 401 || status === 403;
    this.reason = reason; // the code claude.ai gave for refusing, when it gave one
  }
}

export async function fetchChats(org, progress) {
  const out = [];
  for (let offset = 0; offset < 100000;) {
    const page = await request('GET', `/api/organizations/${org}/chat_conversations_v2?limit=${PAGE_SIZE}&offset=${offset}&archived=false`);
    if (!page || !Array.isArray(page.data)) throw new ApiError(200, 'The chat list came back in an unexpected shape.');
    for (const c of page.data) out.push(normalizeChat(c));
    progress?.(out.length);
    if (!page.has_more || page.data.length === 0) break;
    offset += page.data.length;
  }
  return dedupe(out);
}

export async function fetchProjects(org) {
  const out = [];
  for (let offset = 0; offset < 20000;) {
    const page = await request('GET', `/api/organizations/${org}/projects?limit=${PAGE_SIZE}&offset=${offset}`);
    if (!Array.isArray(page)) throw new ApiError(200, 'The project list came back in an unexpected shape.');
    for (const p of page) out.push(normalizeProject(p));
    if (page.length < PAGE_SIZE) break;
    offset += page.length;
  }
  return dedupe(out);
}

export function normalizeProject(p) {
  return {
    uuid: p.uuid,
    name: p.name || 'Untitled project',
    is_private: p.is_private,
    archived: !!p.archived_at,
    // claude.ai lists what the signed-in person may do with each project. If
    // an answer leaves the list out, the button stays on and claude.ai decides.
    can_delete: !Array.isArray(p.permissions) || p.permissions.includes('chat_project:delete'),
    knowledge: typeof p.docs_count === 'number' ? p.docs_count + (Number(p.files_count) || 0) : null,
    // The Cowork project it was converted into, if it was.
    moved_to: typeof p.moved_to?.channel_tagged_id === 'string' && p.moved_to.channel_tagged_id || null,
  };
}

// One page of up to 200 is all the web app asks for, and the answer carries
// no paging fields.
export async function fetchChannels(org) {
  const page = await api.channels(org);
  if (!page || !Array.isArray(page.data)) throw new ApiError(200, 'The Cowork project list came back in an unexpected shape.');
  return page.data.filter(ch => ch && typeof ch.id === 'string' && ch.id).map(normalizeChannel);
}

export function normalizeChannel(ch) {
  return {
    id: ch.id,
    name: ch.name || 'Untitled Cowork project',
    archived: !!ch.archived_at,
    disabled: !!ch.disabled_at,
    // Other people can see it if it's open beyond its members or has more than one.
    shared: (!!ch.visibility && ch.visibility !== 'private') || (Array.isArray(ch.members) && ch.members.length > 1),
    // If an answer leaves the caller's roles out, the buttons stay on and claude.ai decides.
    owned: !Array.isArray(ch.caller_relations) || ch.caller_relations.includes('owner'),
    me: ch.membership?.account_id || null,
  };
}

export async function fetchSettings(org) {
  let page;
  try {
    page = await api.settings(org);
  } catch (e) {
    if (e.status === 404) return { entries: {}, checksum: '' }; // nothing saved for this account yet
    throw e;
  }
  if (typeof page?.checksum !== 'string' || !page.content?.entries) throw new ApiError(200, 'The sidebar settings came back in an unexpected shape.');
  return { entries: page.content.entries, checksum: page.checksum };
}

// One settings entry: { state, version, updatedAt }, or null if it isn't there.
function readEntry(entries, key) {
  if (entries[key] === undefined) return null;
  let entry;
  try { entry = JSON.parse(entries[key]); } catch { /* reported below */ }
  if (!entry?.state || typeof entry.state !== 'object') throw new ApiError(200, 'The sidebar settings came back in an unexpected shape.');
  return entry;
}

export function readSidebar(entries) {
  const state = readEntry(entries, SIDEBAR_ENTRY)?.state;
  // Sections of claude.ai's Code sidebar hold sessions, not chats.
  const sections = (state?.customGroups || []).filter(g => g?.id && g.mode !== 'code').map(g => ({ id: g.id, name: g.name || 'Untitled section' }));
  const ids = new Set(sections.map(s => s.id));
  return {
    saved: !!state,
    sections,
    sectionOf: new Map(Object.entries(state?.customGroupAssignments || {})
      .filter(([key, id]) => key.startsWith('chat:') && ids.has(id)).map(([key, id]) => [key.slice(5), id])),
    pins: new Set(readEntry(entries, PINS_ENTRY)?.state.starredIds || []),
  };
}

// Changes one settings entry. `change` gets its state as claude.ai has it now
// and returns the new one; everything it doesn't touch goes back as it was.
// If the settings change between the read and the write, both happen again.
// `blank` is the entry to start from when claude.ai has none. Answers the
// entries as they are then.
export async function changeSettings(key, change, blank = null) {
  for (let tries = 1; ; tries++) {
    const { entries, checksum } = await fetchSettings(S.org);
    const entry = readEntry(entries, key) || blank;
    if (!entry) throw new Error(NO_SIDEBAR);
    try {
      const changed = { [key]: JSON.stringify({ ...entry, state: change(entry.state), updatedAt: Date.now() }) };
      await api.saveSettings(S.org, changed, checksum);
      return { ...entries, ...changed };
    } catch (e) {
      if (![409, 412].includes(e.status) || tries === SETTINGS_TRIES) throw e;
    }
  }
}

// The sidebar's state with chats in a section, or in none (null). `starred`
// holds the chats starred only because they went in; claude.ai notes those.
export function fileInState(state, chats, section, starred = []) {
  const keys = new Set(chats.map(c => `chat:${c.uuid}`));
  const others = list => (list || []).filter(k => !keys.has(k));
  const groups = state.customGroups || [];
  const assignments = Object.fromEntries(Object.entries(state.customGroupAssignments || {}).filter(([k]) => !keys.has(k)));
  const order = Object.fromEntries(Object.entries(state.customGroupOrder || {}).map(([id, list]) => [id, others(list)]).filter(([, list]) => list.length));
  const noted = section ? new Set([...(state.customGroupFilingStars || []), ...starred.map(c => `chat:${c.uuid}`)]) : others(state.customGroupFilingStars);
  if (section) {
    for (const k of keys) assignments[k] = section.id;
    order[section.id] = [...(order[section.id] || []), ...keys];
  }
  return {
    ...state,
    customGroups: !section || groups.some(g => g.id === section.id) ? groups : [...groups, { id: section.id, name: section.name, mode: 'cowork' }],
    customGroupAssignments: assignments,
    customGroupOrder: order,
    customGroupFilingStars: [...noted],
    ...(!section && state.customGroupFiledApart && { customGroupFiledApart: others(state.customGroupFiledApart) }),
  };
}

// Every thread of a Cowork project, resolved and archived ones included. One
// read covers most projects; where it leaves threads out, each status is
// read page by page.
export async function fetchThreads(org, channelId) {
  const sectionsOf = page => {
    if (!page || !Array.isArray(page.sections) || page.sections.some(s => !Array.isArray(s?.data))) {
      throw new ApiError(200, 'The thread list came back in an unexpected shape.');
    }
    return page.sections;
  };
  const first = await api.threads(org, channelId);
  let sections = sectionsOf(first);
  if (first.truncated || sections.some(s => s.next_cursor || Number(s.count) > s.data.length)) {
    sections = [];
    for (const status of Object.keys(THREAD_STATUS)) {
      let cursor = '';
      do {
        const [section] = sectionsOf(await api.threads(org, channelId, status, cursor));
        if (section) sections.push({ ...section, status });
        cursor = nextCursor(section, cursor);
      } while (cursor);
    }
  }
  return dedupe(sections.flatMap(s => s.data.filter(t => typeof t?.id === 'string').map(t => normalizeThread(t, s.status, channelId))));
}

// A thread in the shape the list uses for chats, so both share one list.
function normalizeThread(t, status, channelId) {
  const named = t.display_name || (Array.isArray(t.bound_sessions) && t.bound_sessions.find(s => s?.title)?.title);
  return {
    uuid: t.id,
    thread: true,
    channel: channelId,
    status: status || '',
    author: t.author_account_id || '', // '' for a thread Claude started
    name: named || clip(threadText(t.body).trim().split('\n')[0], 120) || 'Untitled thread',
    created_at: t.created_at || '',
    updated_at: t.last_reply_at || t.created_at || '',
    markable: true,
    unread: !!t.has_unread,
    // What Claude made in the thread is listed with the message that started it.
    artifacts: (Array.isArray(t.attached_outputs) ? t.attached_outputs : []).map(o => artifactId(o?.frame_slug)).filter(Boolean),
    raw: t,
  };
}

// The names of members of the account, by their ids in the Cowork API.
export async function fetchNames(org, ids) {
  const byUuid = new Map(ids.map(id => [untagged('user', id), id]));
  byUuid.delete('');
  if (!byUuid.size) return new Map();
  const res = await api.names(org, [...byUuid.keys()]);
  if (!Array.isArray(res?.data)) throw new ApiError(200, 'The names came back in an unexpected shape.');
  return new Map(res.data.filter(p => byUuid.has(p?.account_uuid) && p.display_name).map(p => [byUuid.get(p.account_uuid), p.display_name]));
}

// The artifacts among a Cowork project's files, each with the paths of its
// links there: small files whose names end in ".<artifact id>.link".
export async function fetchFileArtifacts(org, channelId) {
  const links = new Map();
  let cursor = '';
  do {
    const page = await api.channelFiles(org, channelId, cursor);
    if (!page || !Array.isArray(page.entries)) throw new ApiError(200, 'The project files came back in an unexpected shape.');
    for (const f of page.entries) {
      const id = artifactId(/\.([a-z0-9-]+)\.link$/i.exec(f?.path)?.[1]);
      if (id) links.set(id, [...(links.get(id) || []), f.path]);
    }
    cursor = nextCursor({ next_cursor: page.cursor }, cursor);
  } while (cursor);
  return links;
}

// A thread with all of its messages, oldest first, as claude.ai returns them.
export async function fetchThread(t) {
  const messages = new Map();
  const earlier = [];
  let cursor = '';
  do {
    const page = await api.thread(S.org, t, cursor);
    if (!page || !Array.isArray(page.data)) throw new ApiError(200, 'The thread came back in an unexpected shape.');
    for (const m of page.data) messages.set(m.id, m);
    if (Array.isArray(page.earlier_turns)) earlier.push(...page.earlier_turns);
    cursor = nextCursor(page, cursor);
  } while (cursor);
  return {
    thread: t.raw,
    messages: [...messages.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))),
    ...(earlier.length && { earlier_turns: earlier }),
  };
}

// Every artifact the person owns ('mine') or that others shared with them
// ('shared'), and whether they can be in folders. claude.ai's code calls artifacts frames.
export async function fetchArtifacts(org, rel) {
  const out = [];
  let hasFolders = false;
  let token = '';
  do {
    const page = await api.artifacts(org, rel, token);
    if (!page || !Array.isArray(page.artifacts)) throw new ApiError(200, 'The artifact list came back in an unexpected shape.');
    out.push(...page.artifacts.filter(a => typeof a?.id === 'string').map(a => normalizeArtifact(a, rel === 'shared')));
    hasFolders = page.folders_enabled === true;
    token = nextCursor({ next_cursor: page.next_page_token }, token);
  } while (token);
  return { artifacts: dedupe(out), hasFolders };
}

// The folders of the artifact library, each named with the folders around it.
export async function fetchFolders(org) {
  const res = await api.folders(org);
  if (!Array.isArray(res?.folders)) throw new ApiError(200, 'The folder list came back in an unexpected shape.');
  const byId = new Map(res.folders.filter(f => typeof f?.id === 'string').map(f => [f.id, f]));
  return [...byId.values()].map(f => {
    const chain = []; // the outermost folder first
    for (let at = f; at && !chain.includes(at); at = byId.get(at.parent_id)) chain.unshift(at);
    return {
      id: f.id,
      name: f.name || 'Untitled folder',
      path: chain.map(x => x.name || 'Untitled folder').join(' / '),
      parent: byId.has(f.parent_id) ? f.parent_id : null,
      // As claude.ai reads it: shared unless it says otherwise, and so is everything inside.
      shared: chain.some(x => x.shared !== false || !['none', '', null, undefined, false].includes(x.organization)),
      etag: String(f.etag ?? ''),
      can: new Set(Array.isArray(f.can) ? f.can : []),
    };
  }).sort((a, b) => a.path.localeCompare(b.path));
}

// An artifact in the shape the list uses for chats, so all share one list.
function normalizeArtifact(a, shared) {
  const changed = a.updated_at || a.created_at || '';
  const opened = a.last_viewed_at || '';
  return {
    uuid: artifactId(a.id),
    artifact: true,
    owner: shared ? { id: a.owner_account || '', name: a.owner_display_name || '' } : null, // null for the person's own
    name: a.title || 'Untitled artifact',
    created_at: a.created_at || '',
    updated_at: opened > changed ? opened : changed, // last used, as with chats: opened or changed
    // Docs, Sheets and so on are types. Pages Claude made on its own have none.
    starred: !!a.starred,
    type: a.type_slug || 'page',
    typeName: a.type_title || (a.type_slug ? 'Other' : 'Pages'),
    folder: a.folder_id || null,
    audience: a.audience || (shared ? 'unknown' : 'owner'), // who can open it: 'owner', 'users', 'org' or 'public'
    description: a.description || '',
    picture: a.thumbnail_url || '',
    path: a.open_url ? new URL(a.open_url, location.origin).pathname : `/artifact/${a.id}`,
  };
}

// The cursor of the page after this one, or '' after the last.
function nextCursor(page, cursor) {
  const next = page?.next_cursor || '';
  if (next && next === cursor) throw new ApiError(200, 'claude.ai sent the same page twice.');
  return next;
}

// A thread in the shape of a chat, for the preview and the Markdown export.
export function threadAsChat({ messages }, t) {
  const me = S.channels.find(ch => ch.id === t.channel)?.me;
  return {
    name: t.name, created_at: t.created_at, updated_at: t.updated_at,
    chat_messages: messages.map(m => ({
      uuid: m.id,
      sender: m.author_account_id ? 'human' : 'assistant',
      other: !!me && !!m.author_account_id && m.author_account_id !== me,
      created_at: m.created_at,
      text: threadText(m.body),
      files: [m.attachments, m.attached_outputs].flatMap(list => (Array.isArray(list) ? list : [])).map(f => ({ file_name: f?.filename || f?.file_name })),
    })),
  };
}

// Claude's progress and activity notes ("Resolved this thread") arrive as
// JSON with the text inside.
function threadText(body) {
  if (typeof body !== 'string') return '';
  if (!body.startsWith('{')) return body;
  try {
    const { kind, text } = JSON.parse(body);
    return (kind === 'status' || kind === 'activity') && typeof text === 'string' ? text : body;
  } catch {
    return body;
  }
}

function channelApi(id) {
  return `/v1/code/channels/${encodeURIComponent(id)}`;
}

function threadApi(t) {
  return `${channelApi(t.channel)}/threads/${encodeURIComponent(t.uuid)}`;
}

// A call to claude.ai's Claude Code API, which serves Cowork projects.
function code(org, method, path, body) {
  return request(method, path, body, { ...CODE_HEADERS, 'x-organization-uuid': org });
}

// A call to the API behind claude.ai's artifact library. Without this header
// it answers 404.
async function frame(org, method, path, body, query = {}, headers = {}) {
  try {
    return await request(method, `/api/frame/${path}?${new URLSearchParams({ org, ...query })}`, body, { 'x-frame-cp': 'go', ...headers });
  } catch (e) {
    if (!e.reason || e.status === 401) throw e;
    const refused = new ApiError(e.status, `claude.ai refused: ${ARTIFACT_REFUSALS[e.reason] || e.reason}.`, e.reason);
    refused.auth = false; // a 403 with a reason is about this artifact, not about being signed out
    throw refused;
  }
}

export async function request(method, path, body, extraHeaders = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      const headers = { accept: 'application/json', 'anthropic-client-platform': 'web_claude_ai', ...extraHeaders };
      if (body !== undefined) headers['content-type'] = 'application/json';
      res = await fetch(new URL(path, location.origin), { method, credentials: 'include', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new ApiError(0, `Couldn't reach claude.ai (${e.message}).`);
    }
    if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
      const asked = Number(res.headers.get('retry-after')) * 1000;
      const ms = Math.min(asked > 0 ? asked : 2000 * 2 ** attempt, MAX_WAIT_MS);
      S.onWait?.(ms);
      await sleep(ms);
      continue;
    }
    if (!res.ok) throw await failure(res);
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(res.status, `claude.ai sent a response that isn't JSON (${method} ${path.split('?')[0]}).`);
    }
  }
}

// The error for a failed answer, with claude.ai's message and, when the
// Claude Code or artifact API names one, the reason, read where the web app
// reads it.
async function failure(res) {
  let detail = res.statusText || '';
  let reason = '';
  try {
    const j = JSON.parse(await res.text());
    detail = j?.error?.message || j?.message || detail;
    const named = j?.error?.details?.error_code || j?.error?.reason || j?.reason;
    if (typeof named === 'string') reason = named;
  } catch { /* not JSON: keep the status text */ }
  const message = res.status === 401 || res.status === 403
    ? `claude.ai refused the request (${res.status}${detail ? ': ' + detail : ''}). Reload claude.ai and make sure you're signed in.`
    : `claude.ai answered ${res.status}${detail ? ': ' + detail : ''}.`;
  return new ApiError(res.status, message, reason);
}

function normalizeChat(c) {
  return {
    uuid: c.uuid,
    name: c.name || '',
    created_at: c.created_at || '',
    updated_at: c.updated_at || c.created_at || '',
    project_uuid: c.project_uuid || c.project?.uuid || null,
    project_name: c.project?.name || '',
    started_with: artifactId(c.settings?.started_with_artifact?.artifact_uuid), // the artifact the chat was started with, if any
    is_starred: !!c.is_starred,
    // claude.ai compares when Claude last finished replying with when the chat
    // was last read. A chat it has no reply time for can't be marked.
    markable: !!c.last_settled_at,
    unread: !!c.last_read_at && Date.parse(c.last_settled_at) > Date.parse(c.last_read_at),
    model: c.model || '',
  };
}
