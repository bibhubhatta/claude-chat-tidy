// A stand-in for the claude.ai endpoints Claude Chat Tidy calls, for tests and
// for trying the UI without touching a real account.
//
//   pnpm dev            serves it on PORT (default 8790)
//   startMockServer()   starts a fresh one on a free port (used by the tests)
//
// The page at / sets the lastActiveOrg cookie and loads the userscript, built
// from src/ on each load, the way a userscript manager would on claude.ai.

import { createHash } from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { buildScript } from '../build.mjs';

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
  // "Field Management app", private, 2 docs and 1 file of knowledge. A
  // time-ordered uuid, like claude.ai's newer projects, whose base58 form is
  // short enough to need padding.
  private: '01a2b000-0000-7000-8000-000000000001',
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
// The kinds of artifact claude.ai offers, by the uuid it uses for each.
export const TYPE = {
  docs: 'e0000000-0000-4000-8000-000000000001',
  sheets: 'e0000000-0000-4000-8000-000000000002',
  slides: 'e0000000-0000-4000-8000-000000000003',
  whiteboard: 'e0000000-0000-4000-8000-000000000004',
};
const TYPE_TITLES = { [TYPE.docs]: 'Docs', [TYPE.sheets]: 'Sheets', [TYPE.slides]: 'Slides', [TYPE.whiteboard]: 'Whiteboard' };
export const ARTIFACT = {
  visit: 'a0000000-0000-4000-8000-000000000001',   // "Site visit notes", a doc opened after its last change
  budget: 'a0000000-0000-4000-8000-000000000002',  // "Kitchen budget", a sheet anyone with the link can open
  ideas: 'a0000000-0000-4000-8000-000000000003',   // "Floor plan ideas", a pinned whiteboard; made in Research notes, and chat ARTIFACT_CHAT was started with it
  deck: 'a0000000-0000-4000-8000-000000000004',    // "Launch deck", slides the organization can open, made in Team launch
  paint: 'a0000000-0000-4000-8000-000000000005',   // "Paint colors", a doc among the files of Research notes
  tiles: 'a0000000-0000-4000-8000-000000000006',   // "Tile calculator", a page with no type
  untitled: 'a0000000-0000-4000-8000-000000000007', // a page with no title or picture
};
// Artifacts of other people, there once a test calls shareWithMe.
export const THEIRS = {
  safety: 'a0000000-0000-4000-8000-000000000051',   // "Safety checklist", a doc from Another Person
  crew: 'a0000000-0000-4000-8000-000000000052',     // "Crew schedule", a sheet from Zoe Third
  poster: 'a0000000-0000-4000-8000-000000000053',   // "Open day poster", a public page claude.ai names no owner for
};
export const FOLDER = {
  house: 'f0000000-0000-4000-8000-000000000001',   // "House", holds "Paint colors" and the folder below
  kitchen: 'f0000000-0000-4000-8000-000000000002', // "Kitchen", inside House, holds "Tile calculator"
  team: 'f0000000-0000-4000-8000-000000000003',    // "Team plans", shared
};
const FOLDER_CAN = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];
// Who writes in Cowork projects: the signed-in person, another member, and Claude.
// The Cowork API tags their account ids.
export const PEOPLE = [
  { uuid: 'e0000000-0000-4000-8000-000000000000', name: 'Test User' },
  { uuid: 'e0000000-0000-4000-8000-000000000001', name: 'Another Person' },
  { uuid: 'e0000000-0000-4000-8000-000000000002', name: 'Zoe Third' },
];
const AGENT = 'agent';
const THREAD_STATUSES = ['needs_input', 'failed', 'working', 'idle', 'resolved', 'archived'];
// Headers the Claude Code API needs, beyond the session cookie.
const CODE_HEADERS = { 'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01', 'anthropic-client-feature': 'ccr' };
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const memberId = i => taggedId('user', PEOPLE[i].uuid);
const ME = memberId(0);
const COLLEAGUE = memberId(1);
// The parts of a project conversion, in the order claude.ai reports them.
const CONVERSION_STEPS = [
  'PREFLIGHT', 'CREATE_CHANNEL', 'COPY_CONFIG', 'COPY_FILES', 'COPY_MEMORY', 'ATTACH_SESSIONS', 'ATTACH_CHATS', 'COPY_OUTPUTS', 'FINALIZE',
].map(s => `PROJECT_CONVERSION_STEP_NAME_${s}`);
export const SIDEBAR = 'ccd/dframe-store'; // the settings entry with the sidebar's sections
export const PINS = 'ccd/dframe-pinned-project-outputs'; // the settings entry with the pinned threads
export const TEAM_CHAT_COUNT = 230;
export const BRANCHED_CHAT = 2;   // chat number whose messages branch (an edited reply)
export const UNTITLED_CHAT = 5;   // chat number with an empty name
export const DUPLICATE_TITLE_CHATS = [6, 7];
export const FILES_LEFT_OUT_CHAT = 4;  // chat number whose import check says 2 files would be left out
export const ROUTINES_CHAT = 8;        // chat number whose import check says its routines would be turned off
export const NEVER_ANSWERED = 9;       // chat number Claude never replied in
export const ARTIFACT_CHAT = 20;       // chat number, in PROJECT.private, that was started with "Floor plan ideas"
export const DELETE_DAYS = 14;         // days until claude.ai deletes an imported chat's original

export function chatId(n, org = TEAM_ORG) {
  const prefix = org === TEAM_ORG ? 0xc0000000 : 0xd0000000;
  return `${(prefix + n).toString(16)}-1111-4111-8111-${String(n).padStart(12, '0')}`;
}

async function main() {
  const mock = await startMockServer({ port: Number(process.env.PORT || 8790) });
  shareWithMe(mock.org(TEAM_ORG));
  console.log(`Mock claude.ai at ${mock.url}`);
  console.log('Open it in a browser, then click "Organize chats" or press Alt+Shift+O. Ctrl+C stops it.');
}

export async function startMockServer({ port = 0 } = {}) {
  const orgs = createOrgs();
  const log = [];
  const faults = [];
  const delays = [];
  const pageSize = { threads: 100, messages: 200, artifacts: 100, files: 500 }; // the most a page holds; tests lower these
  let projectCounter = 100;
  let conversionCounter = 0;
  let artifactCounter = 100;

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
      return res.end(await buildScript());
    }
    if (req.method === 'GET' && u.pathname.startsWith('/chat/')) return sendHtml(res, '<!doctype html><title>Mock chat</title><h1>Mock chat page</h1>');
    if (req.method === 'GET' && u.pathname.startsWith('/project/')) return sendHtml(res, '<!doctype html><title>Mock project</title><h1>Mock project page</h1>');
    if (req.method === 'GET' && u.pathname.startsWith('/code/project/')) return sendHtml(res, '<!doctype html><title>Mock Cowork project</title><h1>Mock Cowork project page</h1>');

    if (req.method === 'GET' && u.pathname.startsWith('/artifact/')) return sendHtml(res, '<!doctype html><title>Mock artifact</title><h1>Mock artifact page</h1>');
    if (req.method === 'GET' && u.pathname === '/picture.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#cde"/></svg>');
    }

    if (u.pathname.startsWith('/api/frame/')) {
      if (req.headers['x-frame-cp'] !== 'go') return reply(404, { error: 'not found' });
      const org = orgs.get(u.searchParams.get('org'));
      if (!org) return reply(403, { error: 'forbidden', reason: 'not_member' });
      return frameCall(req, res, entry, reply, u, body, org, u.pathname.slice('/api/frame/'.length));
    }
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
        const thread = makeThread(channel, { title: chat.name, body: `Question for chat ${chat.n}`, replies: [[AGENT, `Answer for chat ${chat.n}.`]], conversation_id: chat.uuid });
        return reply(200, { thread_id: thread.id, channel_id: channel.id });
      }
      if (u.pathname === '/v1/code/channels' && req.method === 'POST') {
        if (typeof body?.name !== 'string' || !body.name.trim()) return reply(400, badRequest('name is required'));
        const channel = makeChannel(`chan_01TestCreated${String(org.channels.size).padStart(10, '0')}`, body.name);
        org.channels.set(channel.id, channel);
        return reply(200, { channel: channelItem(channel, true) });
      }
      const ch = u.pathname.match(/^\/v1\/code\/channels\/([^/:]+)(?:\/(archive|unarchive|mark_read|threads|files:(?:list|open|write|delete))(?:\/([^/]+))?)?$/);
      if (ch) {
        const channel = org.channels.get(ch[1]);
        if (!channel) return reply(404, notFound(`channel ${ch[1]} not found`));
        return channelCall(req, reply, u, body, org, channel, ch[2], ch[3]);
      }
      if (u.pathname === '/v1/code/project-conversions' && req.method === 'POST') {
        if (typeof body?.validate_only !== 'boolean') return reply(400, badRequest('validate_only must be a boolean'));
        const project = org.projects.get(fromTaggedId('claude_proj', body.source?.chat_project_id));
        if (!project) return reply(404, refusal('project_not_found'));
        const plan = org.conversion.get(project.uuid) || {};
        const refused = project.moved_to ? null
          : project.archived_at ? 'project_archived' : !project.is_private ? 'shared_project_unsupported' : plan.refuse;
        if (refused) return reply(409, refusal(refused));
        if (body.validate_only) {
          return reply(200, {
            already_exists: !!project.moved_to,
            availability: { browser_use_available: false, computer_use_available: true },
            conversion: { id: '', state: 'PROJECT_CONVERSION_STATE_VALIDATING', channel_id: project.moved_to?.channel_tagged_id || '', steps: [] },
            preflight_summary: project.moved_to ? null : preflight(project, plan),
          });
        }
        if (plan.reject) return reply(409, refusal(plan.reject));
        const conv = {
          id: `pcnv_01Test${String(++conversionCounter).padStart(6, '0')}`, project: project.uuid, plan: { ...plan },
          pollsLeft: plan.polls || 0, state: 'PROJECT_CONVERSION_STATE_RUNNING', channel_id: '', error_code: undefined,
        };
        org.conversions.set(conv.id, conv);
        if (!conv.pollsLeft) settle(org, conv);
        return reply(200, { already_exists: false, availability: null, conversion: conversionView(conv), preflight_summary: null });
      }
      const pc = u.pathname.match(/^\/v1\/code\/project-conversions\/([^/]+)$/);
      if (pc && req.method === 'GET') {
        const conv = org.conversions.get(pc[1]);
        if (!conv) return reply(404, notFound('Conversion not found'));
        if (conv.pollsLeft > 0 && --conv.pollsLeft === 0) settle(org, conv);
        return reply(200, { conversion: conversionView(conv) });
      }
      return reply(404, notFound('Not found'));
    }

    if (u.pathname === '/api/organizations' && req.method === 'GET') {
      return reply(200, [...orgs.values()].map(o => ({ uuid: o.uuid, name: o.name, capabilities: o.capabilities })));
    }
    const us = u.pathname.match(/^\/api\/claude_code\/organizations\/([^/]+)\/user_settings$/);
    if (us) {
      const org = orgs.get(us[1]);
      if (!org?.settings) return reply(404, notFound('No settings'));
      const checksum = () => `sha256:${org.settings.version}`;
      if (req.method === 'GET') {
        return reply(200, { userId: 'user-1', version: org.settings.version, lastModified: new Date().toISOString(), checksum: checksum(), content: { entries: org.settings.entries } });
      }
      if (req.method === 'PUT') {
        entry.headers = pick(req.headers, ['if-match']);
        if (req.headers['if-match'] !== checksum()) return reply(412, badRequest('Precondition failed: ETag mismatch'));
        Object.assign(org.settings.entries, body.entries); // entries left out stay as they are
        org.settings.version++;
        return reply(200, { checksum: checksum(), lastModified: new Date().toISOString() });
      }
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
    if (rest === 'members/display_info' && req.method === 'GET') {
      const asked = u.searchParams.getAll('account_uuids[]');
      const found = PEOPLE.filter(p => asked.includes(p.uuid));
      return reply(200, { data: found.map(p => ({ account_uuid: p.uuid, display_name: p.name, avatar: null, avatar_image_url: null, display_avatar: null })) });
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
    const rs = rest.match(/^chat_conversations\/([^/]+)\/read_state$/);
    if (rs && req.method === 'POST') {
      const chat = org.chats.get(rs[1]);
      if (!chat) return reply(404, notFound('Not found'));
      if (!['read', 'unread'].includes(body?.state)) return reply(400, badRequest("state: Input should be 'read' or 'unread'"));
      // A chat Claude never replied in can't be marked, and claude.ai says so with a 200.
      if (!chat.last_settled_at) return reply(200, { last_read_at: null, revision: null, written: false });
      const at = Date.parse(chat.last_settled_at) - (body.state === 'unread' ? 1000 : 0);
      chat.last_read_at = new Date(at).toISOString();
      return reply(200, { last_read_at: chat.last_read_at, revision: null, written: true });
    }
    const c = rest.match(/^chat_conversations\/([^/]+)$/);
    if (c) {
      const chat = org.chats.get(c[1]);
      if (!chat) return reply(404, notFound('This conversation could not be found.'));
      if (req.method === 'GET') return reply(200, conversation(org, chat, u.searchParams.get('tree') === 'True'));
      if (req.method === 'PUT') {
        if (body && typeof body.name === 'string') chat.name = body.name;
        if (body && typeof body.is_starred === 'boolean') chat.is_starred = body.is_starred;
        if (body && typeof body.is_archived === 'boolean') chat.archived = body.is_archived;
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

  const newArtifactId = () => `a0000000-0000-4000-8000-${String(++artifactCounter).padStart(12, '0')}`;

  // Calls on the artifact library. Refusals name their reason at the top level.
  function frameCall(req, res, entry, reply, u, body, org, path) {
    const call = `${req.method} ${path}`;
    if (call === 'GET artifacts') {
      const list = { mine: org.artifacts, shared: org.sharedArtifacts }[u.searchParams.get('rel')];
      if (!list) return reply(400, { error: 'bad rel', reason: 'bad_request' });
      const start = Number(u.searchParams.get('page_token') || 0);
      const end = start + Math.min(Number(u.searchParams.get('limit')), pageSize.artifacts);
      const all = [...list.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const viewed = u.searchParams.get('with_last_viewed') === 'true';
      const folders = u.searchParams.get('with_folder') === 'true' && org.folders;
      return reply(200, {
        artifacts: all.slice(start, end).map(a => ({ ...artifactItem(url, a, viewed), ...(folders && a.folder && { folder_id: a.folder, folder_title: folders.get(a.folder).name }) })),
        ...(end < all.length && { next_page_token: String(end) }), ...(folders && { folders_enabled: true }),
      });
    }
    if (path === 'folders' || path.startsWith('folders/')) return folderCall(req, entry, res, reply, u, body, org, path.slice('folders/'.length));
    if (call === 'GET trash') return reply(200, { enabled: org.trash.on, days: org.trash.days, artifacts: [] });
    if (call === 'GET types') {
      const types = Object.entries(TYPE_TITLES).map(([slug, title]) => ({ slug, title, description: `About ${title}`, show_in_create_menus: true }));
      return reply(200, { types: [...types, { slug: 'e0000000-0000-4000-8000-000000000009', title: 'Widgets', description: '', show_in_create_menus: false }] });
    }
    const create = path.match(/^types\/([^/]+)\/create$/);
    if (create && req.method === 'POST') {
      if (!TYPE_TITLES[create[1]]) return reply(404, { error: 'not_found', reason: 'not_found' });
      if (!body?.title?.trim()) return reply(400, { error: 'invalid title', reason: 'title_invalid' });
      const made = { ...makeArtifact(newArtifactId(), body.title.trim(), create[1], { picture: false }), updated_at: new Date().toISOString() };
      org.artifacts.set(made.id, made);
      return reply(200, { slug: made.id, title: made.title });
    }
    const access = path.match(/^(perm|agent-space-resolve|agent-space)\/([^/]+)(?:\/([^/]+))?$/);
    if (access) return accessCall(req, entry, res, reply, body, org, ...access.slice(1));
    const [, act, id] = path.match(/^(?:(retitle|favorite|duplicate|trash\/artifacts)\/)?([^/]+)$/) || [];
    const artifact = org.artifacts.get(id);
    if (!artifact) return reply(404, { error: 'not_found', reason: 'not_found' });
    const done = () => { entry.status = 204; res.writeHead(204); res.end(); };
    switch (`${req.method} ${act || ''}`) {
      case 'POST retitle':
        if (!body?.title?.trim()) return reply(400, { error: 'invalid title', reason: 'title_invalid' });
        artifact.title = body.title.trim();
        artifact.updated_at = new Date().toISOString();
        return reply(200, { slug: id, title: artifact.title });
      case 'POST favorite':
      case 'DELETE favorite':
        artifact.starred = req.method === 'POST';
        return done();
      case 'POST duplicate': {
        const copy = { ...artifact, id: newArtifactId(), title: `${artifact.title} (Copy)`, folder: null, audience: 'owner', starred: false, roles: new Map(), updated_at: new Date().toISOString() };
        org.artifacts.set(copy.id, copy);
        return reply(200, { slug: copy.id, title: copy.title, source_title: artifact.title });
      }
      case 'POST trash/artifacts':
        if (!org.trash.on) return reply(404, { error: 'not_found', reason: 'not_found' });
        org.artifacts.delete(id);
        org.trash.artifacts.push(artifact);
        return reply(200, { already: false });
      case 'DELETE ':
        org.artifacts.delete(id);
        return done();
      default:
        return reply(405, { error: 'method not allowed' });
    }
  }

  // Calls on who can open an artifact: the Claude of each Cowork project has an id of its own there.
  function accessCall(req, entry, res, reply, body, org, call, id, of) {
    const artifact = org.artifacts.get(id);
    if (!artifact) return reply(404, { error: 'not_found', reason: 'not_found' });
    const channels = [...org.channels.values()];
    const maker = channels.find(ch => ch.threads.some(t => t.messages.some(m => m.attached_outputs?.some(o => o.frame_slug === id))));
    if (call === 'perm' && req.method === 'GET') {
      const withRole = (...roles) => [...artifact.roles].filter(([, role]) => roles.includes(role)).map(([claude]) => claude);
      return reply(200, {
        owner_account: PEOPLE[0].uuid, read: { mode: 'owner' }, compartment: null, projectsEnabled: org.sharing.on, spaceEditorsEnabled: org.sharing.editors,
        agent_space_readers: withRole('reader', 'viewer'), agent_space_writers: withRole('writer', 'editor'),
        agent_space_viewers: withRole('viewer'), agent_space_editors: withRole('editor'),
        origin_agent_space: maker?.claude ?? null,
      });
    }
    if (call === 'agent-space-resolve') {
      const channel = org.channels.get(of);
      return reply(200, channel && !org.sharing.denied ? { outcome: 'granted', agent_uuid: channel.claude.toUpperCase() } : { outcome: 'denied' });
    }
    if (call === 'agent-space' && channels.some(ch => ch.claude === of)) {
      if (req.method === 'PUT') {
        if (!['reader', 'editor'].includes(body?.role) || (body.role === 'editor' && !org.sharing.editors)) return reply(409, { error: 'frame_space_level_unavailable' });
        artifact.roles.set(of, body.role);
        return reply(200, { role: body.role });
      }
      if (req.method === 'DELETE') {
        artifact.roles.delete(of);
        entry.status = 204;
        res.writeHead(204);
        return res.end();
      }
    }
    return reply(404, { error: 'not_found', reason: 'not_found' });
  }

  // Calls on the folders of the artifact library, and moves between them.
  function folderCall(req, entry, res, reply, u, body, org, id) {
    if (!org.folders) return reply(404, { error: 'not_found', reason: 'not_found' });
    if (id === 'moves' && req.method === 'POST') {
      const artifact = org.artifacts.get(body?.id);
      if (body?.kind !== 'frame' || !artifact || (body.to !== null && !org.folders.has(body.to))) return reply(404, { error: 'not_found', reason: 'not_found' });
      if ((artifact.folder || null) !== body.from) return reply(409, { error: 'moved', reason: 'moved_elsewhere' });
      if (org.folders.get(body.to)?.shared) return reply(409, { error: 'preview first', reason: 'move_preview_required' });
      artifact.folder = body.to;
      return reply(200, { kind: 'frame', id: artifact.id, folder_id: body.to });
    }
    if (!id && req.method === 'GET') return reply(200, { folders: [...org.folders.values()], limits: { depth: 8, folders: 1000, children: 1000 } });
    if (!id && req.method === 'POST') {
      if (!body?.name?.trim()) return reply(400, { error: 'invalid name', reason: 'folder_name_invalid' });
      const folder = makeFolder(`f0000000-0000-4000-8000-${String(++artifactCounter).padStart(12, '0')}`, body.name.trim(), { parent: body.parent_id || null });
      org.folders.set(folder.id, folder);
      return reply(201, { folder });
    }
    const folder = org.folders.get(id);
    if (!folder) return reply(404, { error: 'not_found', reason: 'not_found' });
    entry.headers = pick(req.headers, ['if-match']);
    if (req.headers['if-match'] !== String(folder.etag)) return reply(428, { error: 'stale', reason: 'folder_stale' });
    if (req.method === 'PATCH') {
      Object.assign(folder, { name: body.name, etag: folder.etag + 1 });
      return reply(200, { folder });
    }
    if (req.method === 'DELETE') {
      const inside = [...org.artifacts.values()].filter(a => a.folder === id);
      const folders = [...org.folders.values()].filter(f => f.parent_id === id);
      if (inside.length + folders.length && u.searchParams.get('contents') !== 'up') return reply(409, { error: 'not empty', reason: 'folder_not_empty' });
      for (const a of inside) a.folder = folder.parent_id;
      for (const f of folders) f.parent_id = folder.parent_id;
      org.folders.delete(id);
      entry.status = 204;
      res.writeHead(204);
      return res.end();
    }
    return reply(405, { error: 'method not allowed' });
  }

  // Calls on one Cowork project, its thread list, or one of its threads.
  function channelCall(req, reply, u, body, org, channel, part, threadId) {
    const call = `${req.method} ${part || ''}${threadId ? '/id' : ''}`;
    const cursor = Number(u.searchParams.get('cursor') || 0);
    if (call === 'PATCH ') {
      channel.name = body.name;
      return reply(200, { channel: channelItem(channel, true) });
    }
    if (call === 'DELETE ') {
      org.channels.delete(channel.id);
      return reply(200, {});
    }
    if (call === 'POST archive' || call === 'POST unarchive') {
      channel.archived_at = part === 'archive' ? new Date().toISOString() : null;
      return reply(200, { channel: channelItem(channel, true) });
    }
    if (call === 'GET threads') {
      const status = u.searchParams.get('status');
      if (status && !THREAD_STATUSES.includes(status)) return reply(400, badRequest(`status: "${status}" is not a valid value`));
      const limit = Math.min(Number(u.searchParams.get('limit')), pageSize.threads);
      const sections = (status ? [status] : THREAD_STATUSES).map(s => {
        const all = channel.threads.filter(t => t.status === s);
        const more = cursor + limit < all.length;
        return { count: String(all.length), data: all.slice(cursor, cursor + limit).map(t => threadRow(channel, t)), status: s, ...(status && more && { next_cursor: String(cursor + limit) }) };
      });
      return reply(200, { sections, truncated: !status && sections.some(s => Number(s.count) > s.data.length) });
    }
    if (call === 'POST files:list') {
      const start = Number(body?.cursor || 0);
      const end = start + Math.min(body?.limit, pageSize.files);
      const entries = channel.files.slice(start, end).map(path => fileEntry(channel, path));
      return reply(200, { cursor: end < channel.files.length ? String(end) : '', entries });
    }
    if (call === 'POST files:write') {
      // One answer per file. It doesn't write over a file unless asked to.
      const results = body.files.map(f => {
        if (channel.files.includes(f.path) && !f.overwrite) return { path: f.path, error_reason: 'project_file_write_rejected' };
        channel.files.push(f.path);
        channel.texts.set(f.path, Buffer.from(f.content, 'base64').toString('utf8'));
        return { path: f.path, entry: fileEntry(channel, f.path) };
      });
      return reply(200, { results });
    }
    if (call === 'POST files:open' || call === 'POST files:delete') {
      if (!channel.files.includes(body?.path)) return reply(404, notFound('file not found'));
      if (part === 'files:open') return reply(200, { content: channel.texts.get(body.path) ?? linkText(channel, body.path) });
      channel.files.splice(channel.files.indexOf(body.path), 1);
      return reply(200, {});
    }
    if (call === 'POST mark_read') {
      const marked = channel.threads.find(t => t.id === body?.thread_id);
      if (!marked) return reply(404, notFound('Thread not found'));
      const rewind = body.last_read_message_id === marked.id && body.allow_rewind === true;
      marked.unread = rewind && marked.messages.length > 1;
      return reply(200, { read_state: { thread_id: marked.id }, thread_has_unread: marked.unread });
    }
    const thread = threadId && channel.threads.find(t => t.id === threadId);
    if (threadId && !thread) {
      return reply(400, { type: 'error', error: { type: 'invalid_request_error', reason: 'message_not_found', message: 'channel message not found' } });
    }
    if (call === 'GET threads/id') {
      // Newest page first, each page oldest message first, always with the message that started it.
      const limit = Math.min(Number(u.searchParams.get('limit')), pageSize.messages);
      const [root, ...replies] = thread.messages;
      const end = replies.length - cursor;
      const page = replies.slice(Math.max(0, end - limit), end);
      return reply(200, { data: [root, ...page], earlier_turns: [], linked_sessions: [], ...(end > limit && { next_cursor: String(cursor + limit) }) });
    }
    if (call === 'PATCH threads/id') {
      if ('display_name' in body) thread.display_name = body.display_name;
      if ('resolved' in body) thread.status = body.resolved ? 'resolved' : 'idle';
      return reply(200, threadRow(channel, thread));
    }
    if (call === 'DELETE threads/id') {
      channel.threads.splice(channel.threads.indexOf(thread), 1);
      return reply(200, {});
    }
    return reply(404, notFound('Not found'));
  }

  return {
    url,
    log,
    pageSize,
    org: uuid => orgs.get(uuid),
    // Make the next `times` requests matching method and path fail with `status`.
    fail({ method, path, status, times = 1, retryAfter, body }) {
      faults.push({ method, path, status, times, retryAfter, body });
    },
    // Delay every request matching method and path by `ms`.
    delay({ method, path, ms }) {
      delays.push({ method, path, ms });
    },
    // Add a thread to a Cowork project, or a reply from Claude to a thread, as if from another tab.
    addThread: (channelId, thread) => makeThread(orgs.get(TEAM_ORG).channels.get(channelId), thread),
    addReply(thread, text) {
      const [root] = thread.messages;
      thread.messages.push({ ...root, id: `${root.id}R${thread.messages.length}`, body: text, created_at: new Date().toISOString(), author_account_id: undefined, author_agent_id: 'cagt_test', attachments: [] });
    },
    // One entry of the synced settings behind claude.ai's sidebar, and a change
    // to it as if from claude.ai in another tab.
    setting: key => JSON.parse(orgs.get(TEAM_ORG).settings.entries[key]),
    changeSetting(key, change) {
      const { settings } = orgs.get(TEAM_ORG);
      const entry = JSON.parse(settings.entries[key]);
      settings.entries[key] = JSON.stringify({ ...entry, state: { ...entry.state, ...change } });
      settings.version++;
    },
    // Listing and opening files are reads, though claude.ai makes them a POST.
    writes: () => log.filter(e => e.method !== 'GET' && !/\/files:(list|open)$/.test(e.path)),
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
    // How converting each project goes; tests change these. All optional:
    //   preflight  fields laid over the dry run's preflight_summary
    //   refuse     a reason the dry run and the conversion refuse with
    //   reject     a reason only the conversion refuses with
    //   polls      how many reads report it running before it settles
    //   state, error_code, failedStep ([name, error_code])  how it settles
    settings: { version: 1, entries: sidebarSettings() },
    sharing: { on: true, editors: true, denied: false }, // whether artifacts can be shared with Cowork projects, and with the right to edit
    artifacts: new Map(),
    sharedArtifacts: new Map(),
    trash: { on: false, days: 14, artifacts: [] },
    folders: new Map([
      [FOLDER.house, makeFolder(FOLDER.house, 'House')],
      [FOLDER.kitchen, makeFolder(FOLDER.kitchen, 'Kitchen', { parent: FOLDER.house })],
      [FOLDER.team, makeFolder(FOLDER.team, 'Team plans', { shared: true })],
    ]),
    conversion: new Map([[PROJECT.private, { preflight: { instructions_bytes: 1200, memory_present: true } }]]),
    conversions: new Map(),
  };
  for (let n = 1; n <= TEAM_CHAT_COUNT; n++) {
    const project = n % 10 === 0 ? PROJECT.private : n % 10 === 1 ? PROJECT.shared : n % 37 === 3 ? PROJECT.archived : null;
    addChat(team, n, project);
  }
  addThreads(team);
  addArtifacts(team);
  const personal = {
    uuid: PERSONAL_ORG, name: 'Personal', capabilities: ['chat'],
    projects: new Map([['b1000000-0000-4000-8000-000000000001', makeProject('b1000000-0000-4000-8000-000000000001', 'Home projects', true)]]),
    chats: new Map(),
    channels: new Map(),
    settings: null, // an account whose sidebar was never changed
    artifacts: new Map(),
    sharedArtifacts: new Map(),
    trash: { on: false, days: 14, artifacts: [] },
    folders: null, // an account whose artifact library has no folders
    conversion: new Map(),
    conversions: new Map(),
  };
  for (let n = 1; n <= 3; n++) addChat(personal, n, null);
  return new Map([[team.uuid, team], [personal.uuid, personal]]);
}

// The settings claude.ai syncs for its sidebar: JSON texts, by name.
function sidebarSettings() {
  const entry = (state, version) => JSON.stringify({ state, version, updatedAt: BASE_TIME });
  return {
    [SIDEBAR]: entry({
      pinnedOrder: [], homeProjectsPinnedOrder: [], groupByByMode: { code: 'custom' }, recentsStatusFilter: 'active',
      sidebarSections: [{ id: 'pinned', kind: 'pinned', order: 0 }, { id: 'sessions', kind: 'sessions', order: 1 }],
      customGroups: [], customGroupAssignments: {}, customGroupOrder: {},
    }, 1),
    'ccd/dframe-starred-code': entry({ starredIds: [] }, 0),
  };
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
    // Chat NEVER_ANSWERED has no reply time, so it can't be marked read or unread.
    last_settled_at: n === NEVER_ANSWERED ? null : new Date(created + 3_600_000).toISOString(),
    last_read_at: n === NEVER_ANSWERED ? null : new Date(created + 3_600_000).toISOString(),
    is_starred: n % 25 === 0,
    project_uuid: project,
  });
}

function addThreads(org) {
  const research = org.channels.get(CHANNEL.research);
  makeThread(research, {
    title: 'Compare floor plans', body: 'Compare these floor plans', status: 'needs_input', age: 1, files: ['plans.pdf'], made: [ARTIFACT.ideas],
    replies: [
      [AGENT, JSON.stringify({ kind: 'status', text: 'Floor plans\n\n✓ Read the PDF' })],
      [AGENT, 'Plan B wastes less space. Should I go on?'],
      [ME, 'Yes, go on.'],
    ],
  });
  makeThread(research, { body: 'Summarize the site visit\nand list open questions', age: 200, replies: [[AGENT, 'Three questions are open.']] });
  makeThread(research, { title: 'Draft the schedule', body: 'Draft it', status: 'working', age: 2 });
  makeThread(research, {
    title: 'Old vendor list', body: 'List vendors', status: 'resolved', age: 40,
    replies: [
      [ME, '{"kind":"other","text":"JSON someone wrote"}'],
      [AGENT, JSON.stringify({ event: 'resolved', kind: 'activity', resolved: true, text: 'Resolved this thread', tool: 'set_thread_resolved' })],
    ],
  });
  makeThread(org.channels.get(CHANNEL.team), { title: 'Launch checklist', body: 'Write a checklist', author: COLLEAGUE, age: 3, made: [ARTIFACT.deck], replies: [[AGENT, 'Done.'], [ME, 'Thanks.']] });
  research.files = ['UPGRADE-NOTES.md', `Colors/Paint colors.${ARTIFACT.paint}.link`];
  research.texts.set('UPGRADE-NOTES.md', '# Notes');
}

function addArtifacts(org) {
  const add = (id, title, type, age, more = {}) => org.artifacts.set(id, makeArtifact(id, title, type, { age, ...more }));
  add(ARTIFACT.visit, 'Site visit notes', TYPE.docs, 300, { openedAge: 1, description: 'What we saw on <site>.' });
  add(ARTIFACT.budget, 'Kitchen budget', TYPE.sheets, 4, { openedAge: 9, audience: 'public' });
  add(ARTIFACT.ideas, 'Floor plan ideas', TYPE.whiteboard, 20, { starred: true });
  add(ARTIFACT.deck, 'Launch deck', TYPE.slides, 30, { audience: 'org' });
  add(ARTIFACT.paint, 'Paint colors', TYPE.docs, 200, { folder: FOLDER.house });
  add(ARTIFACT.tiles, 'Tile calculator', null, 50, { folder: FOLDER.kitchen });
  add(ARTIFACT.untitled, '', null, 60, { picture: false });
  org.artifacts.get(ARTIFACT.paint).roles.set(org.channels.get(CHANNEL.research).claude, 'editor');
}

// Shares other people's artifacts with the signed-in person.
export function shareWithMe(org) {
  const add = (id, title, type, age, more) => org.sharedArtifacts.set(id, makeArtifact(id, title, type, { age, openedAge: age, ...more }));
  add(THEIRS.safety, 'Safety checklist', TYPE.docs, 2, { audience: 'users', owner: PEOPLE[1] });
  add(THEIRS.crew, 'Crew schedule', TYPE.sheets, 6, { audience: 'org', owner: PEOPLE[2] });
  add(THEIRS.poster, 'Open day poster', null, 90, { audience: 'public', owner: { uuid: 'e0000000-0000-4000-8000-000000000003' } });
}

function makeArtifact(id, title, type, { owner = null, age = 0, openedAge, audience = 'owner', starred = false, description = '', picture = true, folder = null } = {}) {
  const at = days => new Date(BASE_TIME - days * DAY).toISOString();
  return {
    id, title, type, owner, audience, starred, description, picture, folder, created_at: at(age + 5), updated_at: at(age),
    last_viewed_at: openedAge === undefined ? undefined : at(openedAge),
    roles: new Map(), // the Claude of a Cowork project -> what it can do with it
  };
}

function makeFolder(id, name, { parent = null, shared = false } = {}) {
  return { id, name, parent_id: parent, owner_account: PEOPLE[0].uuid, shared, etag: 1, can: FOLDER_CAN };
}

// Adds a thread to a Cowork project. Replies are [author, text] pairs, and
// `made` holds the ids of the artifacts Claude made in it.
function makeThread(channel, { title, body, author = ME, status = 'idle', age = 0, files = [], made = [], replies = [], conversation_id }) {
  const id = n => `cmsg_${channel.id.slice(5)}T${String(++channel.messageCount).padStart(4, '0')}M${n}`;
  const start = BASE_TIME - age * DAY;
  const rootId = id(0);
  const messages = [[author, body], ...replies].map(([by, text], i) => ({
    id: i ? id(i) : rootId, thread_root_id: rootId, channel_id: channel.id, body: text,
    created_at: new Date(start + i * 60_000).toISOString(),
    ...(by === AGENT ? { author_agent_id: 'cagt_test' } : { author_account_id: by }),
    attachments: i ? [] : files.map(filename => ({ filename })),
    attached_outputs: i ? [] : made.map(slug => ({ id: `out-${slug}`, kind: 'frame', filename: 'Artifact', frame_slug: slug, href: `https://claude.ai${artifactPath(slug)}` })),
  }));
  const thread = { id: rootId, title, status, messages, conversation_id };
  channel.threads.push(thread);
  return thread;
}

// A thread as claude.ai lists it: the message that started it, plus how it's going.
function threadRow(channel, t) {
  return {
    ...t.messages[0],
    ...(t.display_name && { display_name: t.display_name }),
    bound_sessions: t.title ? [{ id: `cse_${t.id.slice(5)}`, title: t.title, status: 'active' }] : [],
    last_reply_at: t.messages.length > 1 ? t.messages.at(-1).created_at : null,
    reply_count: String(t.messages.length - 1), thread_status: t.status, has_unread: !!t.unread,
    thread_url: `https://claude.ai/code/project/${channel.id}?thread=${t.id}`,
  };
}

function makeProject(uuid, name, isPrivate, { owner = true, docs = 0, files = 0 } = {}) {
  return {
    uuid, name, description: '', is_private: isPrivate, is_starred: false, archived_at: null,
    creator: owner ? { uuid: 'user-1', full_name: 'Test User' } : { uuid: 'user-2', full_name: 'Another Person' },
    permissions: owner ? OWNER_PERMISSIONS : VIEWER_PERMISSIONS,
    docs_count: docs, files_count: files, moved_to: null,
  };
}

// What claude.ai's conversion dry run says it would carry over.
function preflight(project, plan) {
  return {
    github_repos: [], instructions_bytes: 0, instructions_locked: false, instructions_truncated: false,
    knowledge_file_count: project.docs_count + project.files_count, memory_present: false,
    other_source_count: 0, oversize_file_count: 0, paused_tasks: [], ...plan.preflight,
  };
}

// Finishes a conversion the way its plan says. One that finishes makes the
// Cowork project and archives the classic one, pointing it at the new one, as
// claude.ai does; the project's chats stay where they are.
function settle(org, conv) {
  const { state = 'PROJECT_CONVERSION_STATE_DONE', error_code } = conv.plan;
  conv.state = state;
  conv.error_code = error_code;
  if (!state.startsWith('PROJECT_CONVERSION_STATE_DONE')) return;
  const project = org.projects.get(conv.project);
  const channel = makeChannel(`chan_01TestConverted${String(org.channels.size).padStart(8, '0')}`, project.name);
  org.channels.set(channel.id, channel);
  conv.channel_id = channel.id;
  const now = new Date().toISOString();
  Object.assign(project, { archived_at: now, moved_to: { channel_tagged_id: channel.id, moved_at: now } });
}

function conversionView(conv) {
  const settled = conv.state !== 'PROJECT_CONVERSION_STATE_RUNNING';
  const [failedName, failedCode] = conv.plan.failedStep || [];
  const steps = CONVERSION_STEPS.map((name, i) => {
    if (!settled) return { name, state: `PROJECT_CONVERSION_STEP_STATE_${i < 3 ? 'DONE' : i === 3 ? 'RUNNING' : 'PENDING'}` };
    if (name === failedName) return { name, state: 'PROJECT_CONVERSION_STEP_STATE_FAILED', error_code: failedCode };
    if (name.endsWith('COPY_OUTPUTS')) return { name, state: 'PROJECT_CONVERSION_STEP_STATE_SKIPPED', error_code: 'outputs_not_selected' };
    return { name, state: 'PROJECT_CONVERSION_STEP_STATE_DONE' };
  });
  return {
    id: conv.id, state: conv.state, channel_id: conv.channel_id, source: { chat_project_id: taggedId('claude_proj', conv.project) },
    options: { defer_session: false, include_outputs: false, shows_paused_tasks: true }, paused_tasks: [], steps,
    ...(conv.error_code && { error_code: conv.error_code }),
  };
}

// claude.ai's Claude Code API names classic projects "claude_proj_01" plus the
// uuid in base58, always 22 characters.
function taggedId(prefix, uuid) {
  let n = BigInt(`0x${uuid.replace(/-/g, '')}`);
  let s = '';
  for (; n > 0n; n /= 58n) s = BASE58[Number(n % 58n)] + s;
  return `${prefix}_01${s.padStart(22, '1')}`;
}

function fromTaggedId(prefix, id) {
  const digits = typeof id === 'string' && id.startsWith(`${prefix}_01`) ? id.slice(prefix.length + 3) : '';
  if (digits.length !== 22 || [...digits].some(d => !BASE58.includes(d))) return null;
  const hex = [...digits].reduce((n, d) => n * 58n + BigInt(BASE58.indexOf(d)), 0n).toString(16).padStart(32, '0');
  return hex.length === 32 ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` : null;
}

function makeChannel(id, name, { members = 1, archived = false, owner = true } = {}) {
  return {
    id, name, members, owner, threads: [], files: [], texts: new Map(), messageCount: 0,
    claude: `c1a0de00-0000-4000-8000-${createHash('sha1').update(id).digest('hex').slice(0, 12)}`, // its id where it's about who can open an artifact
    archived_at: archived ? '2026-09-01T00:00:00Z' : null,
    created_at: new Date(BASE_TIME - 30 * DAY).toISOString(),
  };
}

function fileEntry(channel, path) {
  return { created_at: channel.created_at, is_directory: false, mounted_path: `/mnt/project-files/${path}`, path, size_bytes: '196' };
}

// The text of the file that puts an artifact in a Cowork project, as claude.ai writes it.
export function linkText(channel, path) {
  const id = path.match(/\.([a-z0-9-]+)\.link$/)[1];
  return `{\n  "type": "claude-artifact-link",\n  "version": 1,\n  "url": "https://claude.ai/code/artifact/${id}",\n  "project": {\n    "id": "${channel.id}"\n  }\n}\n`;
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

// An artifact as claude.ai's library lists it. Pages without a type leave it out.
function artifactItem(url, a, viewed) {
  return {
    kind: 'page', id: a.id, rel: a.owner ? 'shared' : 'mine', title: a.title, description: a.description, created_at: a.created_at,
    open_url: `https://claude.ai${artifactPath(a.id)}`, source: 'chat', audience: a.audience, starred: a.starred,
    duplicable: true, renamable: !a.owner, deletable: !a.owner, owner_account: a.owner ? a.owner.uuid : PEOPLE[0].uuid,
    ...(a.owner ? a.owner.name && { owner_display_name: a.owner.name } : { updated_at: a.updated_at }), // others' rows have no change date
    ...(a.type && { type_slug: a.type, type_title: TYPE_TITLES[a.type] }),
    ...(a.picture && { thumbnail_url: `${url}/picture.svg` }),
    ...(viewed && a.last_viewed_at && { last_viewed_at: a.last_viewed_at }),
  };
}

// claude.ai's artifact pages carry a shorter form of the id.
export function artifactPath(id) {
  return `/artifact/${taggedId('', id).slice(3)}`;
}

// The fields of a channel the organizer reads, plus a few it ignores.
function channelItem(ch, withMembers) {
  const member = i => ({ account_id: memberId(i), role: i === 0 ? 'owner' : 'member', joined_at: ch.created_at });
  return {
    id: ch.id, name: ch.name, icon: null, color: null, visibility: 'private', topic: '',
    archived_at: ch.archived_at, disabled_at: null, created_at: ch.created_at, updated_at: ch.created_at,
    caller_relations: ch.owner ? ['owner', 'member'] : ['member'], caller_own_project: ch.owner, unavailable_actions: [],
    membership: { account_id: ME, role: ch.owner ? 'owner' : 'member' },
    thread_count: '0', // claude.ai sends it as a string, and it lags behind imports
    ...(withMembers && { members: Array.from({ length: ch.members }, (_, i) => member(i)) }),
  };
}

function listItem(org, c) {
  const p = c.project_uuid ? org.projects.get(c.project_uuid) : null;
  return {
    uuid: c.uuid, name: c.name, summary: '', model: c.model, created_at: c.created_at, updated_at: c.updated_at,
    is_starred: c.is_starred, is_archived: !!c.archived, last_settled_at: c.last_settled_at, last_read_at: c.last_read_at,
    is_temporary: false, current_leaf_message_uuid: leafOf(c),
    project_uuid: c.project_uuid, project: p ? { uuid: p.uuid, name: p.name } : null,
    settings: { started_with_artifact: c.n === ARTIFACT_CHAT ? { artifact_uuid: ARTIFACT.ideas } : null },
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

// A Claude Code API refusal, with its reason where claude.ai puts it.
function refusal(reason) {
  return { type: 'error', error: { type: 'invalid_request_error', message: `Refused: ${reason}`, details: { error_code: reason } } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
