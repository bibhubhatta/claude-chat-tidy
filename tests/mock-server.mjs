// A stand-in for the claude.ai endpoints Claude Chat Tidy calls, for tests and
// for trying the UI without touching a real account.
//
//   pnpm dev            serves it on PORT (default 8790)
//   startMockServer()   starts a fresh one on a free port (used by the tests)
//
// The page at / sets the lastActiveOrg cookie and loads the userscript, the
// way a userscript manager would on claude.ai.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_FILE = fileURLToPath(new URL('../claude-chat-tidy.user.js', import.meta.url));
const ROOT_PARENT = '00000000-0000-4000-8000-000000000000';
const DAY = 86_400_000;
const BASE_TIME = Date.UTC(2026, 11, 15, 12, 0, 0);
const TOPICS = [
  'Cognito auth flow', 'Vim find and replace', 'Docker build cache', 'Invoice approval rules',
  'Rust sum types', 'Elixir message passing', 'Terraform state', 'Project schedule review',
];

export const TEAM_ORG = '7e4a0000-0000-4000-8000-000000000001';
export const PERSONAL_ORG = '7e4a0000-0000-4000-8000-000000000002';
export const PROJECT = {
  private: 'b0000000-0000-4000-8000-000000000001', // "Field Management app", private, 2 docs and 1 file of knowledge
  shared: 'b0000000-0000-4000-8000-000000000002',  // "Contracts", shared with the org by someone else: view-only
  archived: 'b0000000-0000-4000-8000-000000000003', // "Old archived project"
};
// What claude.ai lists in a project's `permissions` for its owner.
const OWNER_PERMISSIONS = [
  'chat_project:view', 'chat_project:chat:view', 'chat_project:chat:create', 'chat_project:knowledge:view',
  'chat_project:knowledge:edit', 'chat_project:settings:edit', 'chat_project:members:manage',
  'chat_project:owner:manage', 'chat_project:delete',
];
const VIEWER_PERMISSIONS = ['chat_project:view', 'chat_project:chat:view', 'chat_project:knowledge:view'];
// Cowork projects, which claude.ai's Claude Code API calls channels.
export const CHANNEL = {
  research: 'chan_01TestResearchNotes00000', // "Research notes", private, only you
  team: 'chan_01TestTeamLaunch00000000',     // "Team launch", private but with 3 members
  archived: 'chan_01TestOldCowork000000000', // "Old Cowork project", archived
};
// Headers the Claude Code API needs, beyond the session cookie.
const CODE_HEADERS = { 'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01', 'anthropic-client-feature': 'ccr' };
export const TEAM_CHAT_COUNT = 230;
export const BRANCHED_CHAT = 2;   // chat number whose messages branch (an edited reply)
export const UNTITLED_CHAT = 5;   // chat number with an empty name
export const DUPLICATE_TITLE_CHATS = [6, 7];
export const FILES_LEFT_OUT_CHAT = 4;  // chat number whose import check says 2 files would be left out
export const ROUTINES_CHAT = 8;        // chat number whose import check says its routines would be turned off
export const DELETE_DAYS = 14;         // days until claude.ai deletes an imported chat's original

export function chatId(n, org = TEAM_ORG) {
  const prefix = org === TEAM_ORG ? 0xc0000000 : 0xd0000000;
  return `${(prefix + n).toString(16)}-1111-4111-8111-${String(n).padStart(12, '0')}`;
}

async function main() {
  const mock = await startMockServer({ port: Number(process.env.PORT || 8790) });
  console.log(`Mock claude.ai at ${mock.url}`);
  console.log('Open it in a browser, then click "Organize chats" or press Alt+Shift+O. Ctrl+C stops it.');
}

export async function startMockServer({ port = 0 } = {}) {
  const orgs = createOrgs();
  const log = [];
  const faults = [];
  const delays = [];
  let projectCounter = 100;

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => send(res, 500, { error: { message: String(err?.stack || err) } }));
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  async function handle(req, res) {
    const u = new URL(req.url, url);
    const raw = await readBody(req);
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    const entry = { method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body, status: 0 };
    if (u.pathname.startsWith('/v1/')) entry.headers = pick(req.headers, [...Object.keys(CODE_HEADERS), 'x-organization-uuid']);
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/v1/')) log.push(entry);
    const reply = (status, payload, headers) => { entry.status = status; send(res, status, payload, headers); };

    const fault = faults.find(f => f.times > 0 && matches(f, req.method, u.pathname));
    if (fault) {
      fault.times--;
      return reply(fault.status, fault.body ?? { type: 'error', error: { type: 'injected', message: `Injected ${fault.status}` } },
        fault.retryAfter !== undefined ? { 'retry-after': String(fault.retryAfter) } : {});
    }
    const slow = delays.find(d => matches(d, req.method, u.pathname));
    if (slow) await new Promise(r => setTimeout(r, slow.ms));

    if (req.method === 'GET' && u.pathname === '/') return sendHtml(res, pageHtml());
    if (req.method === 'GET' && u.pathname === '/claude-chat-tidy.user.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(await readFile(SCRIPT_FILE));
    }
    if (req.method === 'GET' && u.pathname.startsWith('/chat/')) return sendHtml(res, '<!doctype html><title>Mock chat</title><h1>Mock chat page</h1>');
    if (req.method === 'GET' && u.pathname.startsWith('/project/')) return sendHtml(res, '<!doctype html><title>Mock project</title><h1>Mock project page</h1>');
    if (req.method === 'GET' && u.pathname.startsWith('/code/project/')) return sendHtml(res, '<!doctype html><title>Mock Cowork project</title><h1>Mock Cowork project page</h1>');

    if (u.pathname.startsWith('/v1/code/')) {
      for (const [name, value] of Object.entries(CODE_HEADERS)) {
        if (req.headers[name] !== value) return reply(400, badRequest(`${name} header must be ${value}`));
      }
      const org = orgs.get(req.headers['x-organization-uuid']);
      if (!org) return reply(403, { type: 'error', error: { type: 'permission_error', message: 'Invalid organization' } });
      if (u.pathname === '/v1/code/channels' && req.method === 'GET') {
        const archived = u.searchParams.get('include_archived') === 'true';
        const members = u.searchParams.get('include_members') === 'true';
        const list = [...org.channels.values()].filter(ch => archived || !ch.archived_at);
        return reply(200, { data: list.map(ch => channelItem(ch, members)), offered_runtimes: [] });
      }
      if (u.pathname === '/v1/code/channels/thread_import_check' && req.method === 'POST') {
        if (body?.source?.type !== 'chat' || typeof body.source.conversation_id !== 'string') return reply(400, badRequest('source must be a chat'));
        return reply(200, importCheck(org.chats.get(body.source.conversation_id)));
      }
      const imp = u.pathname.match(/^\/v1\/code\/channels\/([^/]+)\/threads:import$/);
      if (imp && req.method === 'POST') {
        const channel = org.channels.get(imp[1]);
        if (!channel) return reply(404, notFound('Channel not found'));
        if (channel.archived_at) return reply(400, badRequest('Channel is archived'));
        const chat = org.chats.get(body?.conversation_id);
        const check = importCheck(chat);
        if (check.refusal) return reply(check.refusal === 'chat_not_found' ? 404 : 409, badRequest(check.refusal));
        if (body.original_delete_days_shown !== check.original_delete_days) return reply(400, badRequest('original_delete_days_shown does not match'));
        // As on claude.ai: the chat becomes a thread, and the original is archived.
        chat.archived = true;
        chat.moved_to = channel.id;
        const thread = { id: `cmsg_test${String(channel.threads.length + 1).padStart(4, '0')}`, conversation_id: chat.uuid };
        channel.threads.push(thread);
        return reply(200, { thread_id: thread.id, channel_id: channel.id });
      }
      return reply(404, notFound('Not found'));
    }

    if (u.pathname === '/api/organizations' && req.method === 'GET') {
      return reply(200, [...orgs.values()].map(o => ({ uuid: o.uuid, name: o.name, capabilities: o.capabilities })));
    }
    const m = u.pathname.match(/^\/api\/organizations\/([^/]+)\/(.+)$/);
    if (!m) return reply(404, notFound('Not found'));
    const org = orgs.get(m[1]);
    if (!org) return reply(403, { type: 'error', error: { type: 'permission_error', message: 'Invalid organization' } });
    const rest = m[2];

    if (rest === 'chat_conversations_v2' && req.method === 'GET') {
      const limit = Math.min(Number(u.searchParams.get('limit') || 30), 100);
      const offset = Number(u.searchParams.get('offset') || 0);
      const archived = u.searchParams.get('archived');
      const all = [...org.chats.values()].filter(c => archived === null || String(!!c.archived) === archived)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return reply(200, { data: all.slice(offset, offset + limit).map(c => listItem(org, c)), has_more: offset + limit < all.length, next_cursor: null });
    }
    if (rest === 'projects' && req.method === 'GET') {
      const limit = Math.min(Number(u.searchParams.get('limit') || 30), 100);
      const offset = Number(u.searchParams.get('offset') || 0);
      return reply(200, [...org.projects.values()].slice(offset, offset + limit));
    }
    if (rest === 'projects' && req.method === 'POST') {
      if (!body || typeof body.name !== 'string' || !body.name.trim()) return reply(400, badRequest('name is required'));
      const uuid = `b0000000-0000-4000-8000-${String(++projectCounter).padStart(12, '0')}`;
      const project = makeProject(uuid, body.name, body.is_private !== false);
      org.projects.set(uuid, project);
      return reply(201, project);
    }
    const p = rest.match(/^projects\/([^/]+)$/);
    if (p && req.method === 'DELETE') {
      const project = org.projects.get(p[1]);
      if (!project) return reply(404, notFound('Project not found'));
      if (!project.permissions.includes('chat_project:delete')) {
        return reply(403, { type: 'error', error: { type: 'permission_error', message: 'You do not have permission to delete this project' } });
      }
      // As on claude.ai, the project's chats go with it.
      for (const chat of [...org.chats.values()]) if (chat.project_uuid === project.uuid) org.chats.delete(chat.uuid);
      org.projects.delete(project.uuid);
      entry.status = 204;
      res.writeHead(204);
      return res.end();
    }
    if (rest === 'chat_conversations/move_many' && req.method === 'POST') {
      if (!body || !Array.isArray(body.conversation_uuids)) return reply(400, badRequest('conversation_uuids must be a list'));
      const target = body.project_uuid;
      if (target !== null && !org.projects.has(target)) return reply(400, badRequest('Unknown project'));
      const moved = [];
      const failed = [];
      const reasons = {};
      for (const id of body.conversation_uuids) {
        const chat = org.chats.get(id);
        if (!chat) { failed.push(id); reasons[id] = 'not_found'; continue; }
        chat.project_uuid = target;
        chat.updated_at = new Date().toISOString();
        moved.push(id);
      }
      return reply(200, { moved, failed, failed_reasons: reasons });
    }
    const c = rest.match(/^chat_conversations\/([^/]+)$/);
    if (c) {
      const chat = org.chats.get(c[1]);
      if (!chat) return reply(404, notFound('This conversation could not be found.'));
      if (req.method === 'GET') return reply(200, conversation(org, chat, u.searchParams.get('tree') === 'True'));
      if (req.method === 'PUT') {
        if (body && typeof body.name === 'string') chat.name = body.name;
        return reply(202, conversation(org, chat, false));
      }
      if (req.method === 'DELETE') {
        org.chats.delete(chat.uuid);
        entry.status = 204;
        res.writeHead(204);
        return res.end();
      }
    }
    return reply(404, notFound('Not found'));
  }

  return {
    url,
    log,
    org: uuid => orgs.get(uuid),
    // Make the next `times` requests matching method and path fail with `status`.
    fail({ method, path, status, times = 1, retryAfter, body }) {
      faults.push({ method, path, status, times, retryAfter, body });
    },
    // Delay every request matching method and path by `ms`.
    delay({ method, path, ms }) {
      delays.push({ method, path, ms });
    },
    writes: () => log.filter(e => e.method !== 'GET'),
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

function createOrgs() {
  const team = {
    uuid: TEAM_ORG, name: 'Team workspace', capabilities: ['chat', 'claude_pro'],
    projects: new Map([
      [PROJECT.private, makeProject(PROJECT.private, 'Field Management app', true, { docs: 2, files: 1 })],
      [PROJECT.shared, makeProject(PROJECT.shared, 'Contracts', false, { owner: false })],
      [PROJECT.archived, { ...makeProject(PROJECT.archived, 'Old archived project', true), archived_at: '2026-06-01T00:00:00Z' }],
    ]),
    chats: new Map(),
    channels: new Map([
      [CHANNEL.research, makeChannel(CHANNEL.research, 'Research notes')],
      [CHANNEL.team, makeChannel(CHANNEL.team, 'Team launch', { members: 3 })],
      [CHANNEL.archived, makeChannel(CHANNEL.archived, 'Old Cowork project', { archived: true })],
    ]),
  };
  for (let n = 1; n <= TEAM_CHAT_COUNT; n++) {
    const project = n % 10 === 0 ? PROJECT.private : n % 10 === 1 ? PROJECT.shared : n % 37 === 3 ? PROJECT.archived : null;
    addChat(team, n, project);
  }
  const personal = {
    uuid: PERSONAL_ORG, name: 'Personal', capabilities: ['chat'],
    projects: new Map([['b1000000-0000-4000-8000-000000000001', makeProject('b1000000-0000-4000-8000-000000000001', 'Home projects', true)]]),
    chats: new Map(),
    channels: new Map(),
  };
  for (let n = 1; n <= 3; n++) addChat(personal, n, null);
  return new Map([[team.uuid, team], [personal.uuid, personal]]);
}

function addChat(org, n, project) {
  const created = BASE_TIME - n * 1.5 * DAY;
  const name = n === UNTITLED_CHAT ? '' : DUPLICATE_TITLE_CHATS.includes(n) ? 'Duplicate title'
    : `${TOPICS[n % TOPICS.length]} ${String(n).padStart(3, '0')}`;
  const uuid = chatId(n, org.uuid);
  org.chats.set(uuid, {
    uuid, n, name, model: 'claude-opus-4-7',
    created_at: new Date(created).toISOString(),
    updated_at: new Date(created + 3_600_000 + (n % 3) * DAY).toISOString(),
    is_starred: n % 25 === 0,
    project_uuid: project,
  });
}

function makeProject(uuid, name, isPrivate, { owner = true, docs = 0, files = 0 } = {}) {
  return {
    uuid, name, description: '', is_private: isPrivate, is_starred: false, archived_at: null,
    creator: owner ? { uuid: 'user-1', full_name: 'Test User' } : { uuid: 'user-2', full_name: 'Another Person' },
    permissions: owner ? OWNER_PERMISSIONS : VIEWER_PERMISSIONS,
    docs_count: docs, files_count: files,
  };
}

function makeChannel(id, name, { members = 1, archived = false } = {}) {
  return {
    id, name, members, threads: [],
    archived_at: archived ? '2026-09-01T00:00:00Z' : null,
    created_at: new Date(BASE_TIME - 30 * DAY).toISOString(),
  };
}

// What claude.ai's thread_import_check answers for a chat.
function importCheck(chat) {
  const check = {
    attaches: false, files_left_out: 0, memory_off: false, original_delete_days: DELETE_DAYS,
    protected_project_required: false, turns_off_routines: false, unpushed_work_left_behind: false,
  };
  if (!chat) return { refusal: 'chat_not_found' };
  const { original_delete_days, ...refused } = check;
  if (chat.moved_to) return { ...refused, refusal: 'chat_already_moved' };
  if (chat.project_uuid) return { ...refused, refusal: 'chat_in_classic_project' };
  if (chat.n === FILES_LEFT_OUT_CHAT) check.files_left_out = 2;
  if (chat.n === ROUTINES_CHAT) check.turns_off_routines = true;
  return check;
}

// The fields of a channel the organizer reads, plus a few it ignores.
function channelItem(ch, withMembers) {
  const member = i => ({ account_id: `acct-${i}`, role: i === 0 ? 'owner' : 'member', joined_at: ch.created_at });
  return {
    id: ch.id, name: ch.name, icon: null, color: null, visibility: 'private', topic: '',
    archived_at: ch.archived_at, disabled_at: null, created_at: ch.created_at, updated_at: ch.created_at,
    caller_relations: ['owner', 'member'], caller_own_project: true, unavailable_actions: [],
    thread_count: '0', // claude.ai sends it as a string, and it lags behind imports
    ...(withMembers && { members: Array.from({ length: ch.members }, (_, i) => member(i)) }),
  };
}

function listItem(org, c) {
  const p = c.project_uuid ? org.projects.get(c.project_uuid) : null;
  return {
    uuid: c.uuid, name: c.name, summary: '', model: c.model, created_at: c.created_at, updated_at: c.updated_at,
    is_starred: c.is_starred, is_archived: !!c.archived, is_temporary: false, current_leaf_message_uuid: leafOf(c),
    project_uuid: c.project_uuid, project: p ? { uuid: p.uuid, name: p.name } : null, settings: {},
  };
}

function conversation(org, c, tree) {
  const messages = messagesFor(c);
  const leaf = leafOf(c);
  const branch = [];
  for (let m = messages.find(x => x.uuid === leaf); m; m = messages.find(x => x.uuid === m.parent_message_uuid)) branch.unshift(m);
  const p = c.project_uuid ? org.projects.get(c.project_uuid) : null;
  return {
    uuid: c.uuid, name: c.name, summary: '', model: c.model, created_at: c.created_at, updated_at: c.updated_at,
    settings: {}, is_starred: c.is_starred, is_archived: !!c.archived, current_leaf_message_uuid: leaf,
    project_uuid: c.project_uuid, project: p ? { uuid: p.uuid, name: p.name } : null,
    chat_messages: tree ? messages : branch,
  };
}

function leafOf(c) {
  return c.n === BRANCHED_CHAT ? `${c.uuid}-m4` : `${c.uuid}-m2`;
}

function messagesFor(c) {
  const at = i => new Date(Date.parse(c.created_at) + i * 60_000).toISOString();
  const msg = (suffix, sender, index, parent, content, extra = {}) => ({
    uuid: `${c.uuid}-${suffix}`, sender, index, created_at: at(index), updated_at: at(index), text: '',
    content, parent_message_uuid: parent, attachments: [], files: [], files_v2: [], ...extra,
  });
  const m1 = msg('m1', 'human', 0, ROOT_PARENT, [{ type: 'text', text: `Question for chat ${c.n}: ${c.name || 'untitled'}` }]);
  if (c.n !== BRANCHED_CHAT) {
    return [m1, msg('m2', 'assistant', 1, m1.uuid, [{ type: 'text', text: `Answer for chat ${c.n}.` }])];
  }
  return [
    m1,
    msg('m2old', 'assistant', 1, m1.uuid, [{ type: 'text', text: 'OLD BRANCH reply that was retried.' }]),
    msg('m2', 'assistant', 1, m1.uuid, [{ type: 'text', text: 'CURRENT BRANCH reply.' }]),
    msg('m3', 'human', 2, `${c.uuid}-m2`, [{ type: 'text', text: 'Follow-up with a file.' }], { attachments: [{ file_name: 'notes.txt', extracted_content: 'hello' }] }),
    msg('m4', 'assistant', 3, `${c.uuid}-m3`, [
      { type: 'thinking', thinking: 'Considering the file.' },
      { type: 'text', text: 'Here is the code:' },
      { type: 'tool_use', name: 'artifacts', input: { title: 'Example artifact', language: 'js', content: 'console.log("```fenced```");' } },
      { type: 'tool_result', name: 'web_search', content: [{ type: 'text', text: 'Search result text.' }] },
    ]),
  ];
}

function pageHtml() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mock claude.ai</title></head>
<body><main style="font-family:sans-serif;padding:40px"><h1>Mock claude.ai</h1>
<p>A stand-in for claude.ai. Click “Organize chats” (bottom right) or press Alt+Shift+O.</p></main>
<script>document.cookie = 'lastActiveOrg=${TEAM_ORG}; path=/';</script>
<script src="/claude-chat-tidy.user.js"></script></body></html>`;
}

function matches(rule, method, path) {
  if (rule.method && rule.method !== method) return false;
  return rule.path instanceof RegExp ? rule.path.test(path) : path.includes(rule.path);
}

function pick(obj, keys) {
  return Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res, status, payload, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(payload));
}

function sendHtml(res, html) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}

function notFound(message) {
  return { type: 'error', error: { type: 'not_found_error', message } };
}

function badRequest(message) {
  return { type: 'error', error: { type: 'invalid_request_error', message } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
