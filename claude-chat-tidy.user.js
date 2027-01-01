// ==UserScript==
// @name         Claude Chat Tidy
// @namespace    claude-chat-tidy
// @version      0.16.0
// @description  Organize claude.ai chats in bulk: move them into projects and sections, go through them one by one, import them into Cowork projects, archive, pin, rename, export and delete chats and Cowork threads, and manage projects and artifacts.
// @match        https://claude.ai/*
// @grant        GM_registerMenuCommand
// @inject-into  content
// @run-at       document-idle
// @noframes
// ==/UserScript==

// Uses claude.ai's internal web API, the same calls the claude.ai web app makes.
// It is unofficial and can change without notice; when a call fails, the
// organizer stops and shows the error rather than guessing.

(function () {
  'use strict';

  // Limits, storage keys, and the words for what claude.ai answers.

  const PAGE_SIZE = 100;          // list endpoints page size (limit=100 is accepted)
  const THREAD_PAGE = 200;        // messages per page of a thread, as the web app asks
  const FILES_PAGE = 500;         // files per page of a Cowork project, as the web app asks
  const MOVE_BATCH = 20;          // chats per move_many call
  const WRITE_GAP_MS = 400;       // pause between write calls
  const READ_GAP_MS = 200;        // pause between conversation reads
  const CHECK_DELAY_MS = 1500;     // how long things stay quiet before the last changes are checked
  const MAX_RETRIES = 5;          // for 429 / 503 answers
  const MAX_WAIT_MS = 60000;
  const PREVIEW_MESSAGES = 30;
  const PREVIEW_CHARS = 1500;
  const TOOL_RESULT_CHARS = 2000;
  const CLAUDE_URL = 'https://claude.ai';
  const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; // the digits of tagged ids
  // Cowork projects live behind claude.ai's Claude Code API, which wants these
  // headers on top of the signed-in session, as the web app sends them.
  const CODE_HEADERS = { 'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01', 'anthropic-client-feature': 'ccr' };
  // The statuses claude.ai sorts threads into, with the tag each one gets.
  const THREAD_STATUS = {
    needs_input: 'Needs input', failed: 'Failed', working: 'Working', idle: '', resolved: 'Resolved', archived: 'Archived',
  };
  // claude.ai keeps its sidebar in synced settings, one JSON text per entry.
  // This entry holds the sections and which chats are in them.
  const SIDEBAR_ENTRY = 'ccd/dframe-store';
  // And this one the pinned threads, as "<Cowork project id>:thread:<thread id>".
  const PINS_ENTRY = 'ccd/dframe-pinned-project-outputs';
  const SETTINGS_TRIES = 4;       // reads and writes when something else keeps changing the settings
  // Where this browser keeps the "Hide shared" setting, and the grouping of each kind of list.
  const HIDE_SHARED_KEY = 'claude-chat-tidy:hide-shared';
  const GROUP_KEY = 'claude-chat-tidy:group:';
  // The ways to group each kind of list.
  const GROUPINGS = {
    chat: { project: 'By project', used: 'By last used', created: 'By date created', section: 'By section' },
    thread: { used: 'By last used', created: 'By date created', status: 'By status', person: 'By who started it' },
    artifact: {
      project: 'By project', used: 'By last used', created: 'By date created', type: 'By type', folder: 'By folder',
      person: 'By who shared it', access: 'By who can open it',
    },
  };
  const MONTH = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  const NOT_ALLOWED = 'claude.ai doesn’t let you do this with this folder.';
  const OWNER_ONLY = 'Only the Cowork project’s owner can do this.';
  // Why claude.ai won't import a chat into a Cowork project, by the refusal
  // its import check answers with. Others show their code.
  const IMPORT_REFUSALS = {
    chat_already_moved: 'already imported into a Cowork project',
    chat_in_classic_project: 'in a project; remove it from the project first',
    chat_shared_with_people: 'shared with other people',
    chat_busy: 'busy; try again when its reply has finished',
    chat_empty: 'empty',
    chat_too_large: 'too large',
    chat_files_too_large: 'its files are too large',
    chat_temporary: 'a temporary chat',
    chat_not_found: 'claude.ai couldn’t find it',
    chat_other_organization: 'from another organization',
    chat_other_provider: 'from another provider',
  };
  // What the import check's warning flags mean. claude.ai's own import
  // explains these and asks first, so the organizer leaves such chats to it.
  const IMPORT_FLAGS = {
    attaches: 'claude.ai would attach it rather than move it',
    memory_off: 'memory would be off for it',
    turns_off_routines: 'its routines would be turned off',
    unpushed_work_left_behind: 'unpushed work would be left behind',
    protected_project_required: 'it can only go into a protected Cowork project',
  };
  // Why claude.ai won't convert a project into a Cowork project, or stopped
  // converting it, by the reason it names. Others show their code.
  const CONVERT_REFUSALS = {
    shared_project_unsupported: 'it’s shared, and claude.ai converts only private projects',
    project_archived: 'it’s archived',
    starter_project: 'it’s a starter project',
    project_too_large: 'it’s too large',
    tool_only_files_too_large: 'its files are too large',
    project_type_unsupported: 'claude.ai can’t convert this kind of project',
    upgrade_refused: 'claude.ai can’t convert this kind of project',
    bound_folder_project_unsupported: 'it’s linked to a folder on a computer',
    scheduled_task_on_computer: 'a scheduled task on a computer uses it',
    local_move_in_progress: 'it’s already being moved',
    not_project_owner: 'only its owner can convert it',
    project_read_only: 'it’s read-only',
    project_not_found: 'claude.ai couldn’t find it',
    project_unreadable: 'claude.ai couldn’t read it',
    feature_disabled: 'converting projects isn’t turned on for this account',
    project_conversion_disabled: 'converting projects isn’t turned on for this account',
    channel_disabled_by_plan: 'this plan doesn’t include Cowork projects',
    project_files_storage_limit: 'Cowork’s file storage is full',
    compliance_restricted: 'your organization’s compliance settings don’t allow it',
    account_migration_in_progress: 'your account is being migrated; try again later',
    sync_sources_unavailable: 'claude.ai couldn’t read its synced sources',
    retries_exhausted: 'claude.ai gave up after several tries',
    archive_unavailable: 'claude.ai couldn’t archive the original project',
    archive_not_permitted: 'claude.ai isn’t allowed to archive the original project',
    awaiting_next_release: 'claude.ai will finish it in a later release',
  };
  // Why claude.ai refuses a change to an artifact, by the reason it names.
  // Others show their code.
  const ARTIFACT_REFUSALS = {
    not_found: 'it can’t be found',
    not_owner: 'you don’t have permission',
    title_invalid: 'that title can’t be used',
    content_too_large: 'that title can’t be used',
    content_refused: 'ask Claude to update it with the new name instead',
    write_conflict: 'something else changed it at the same time; try again',
    in_trash: 'it’s already in claude.ai’s Trash',
    folder_stale: 'the folder changed meanwhile; reload and try again',
    folder_full: 'the folder is full',
    folder_limit: 'you have as many folders as claude.ai allows',
    folder_name_invalid: 'that name can’t be used',
    folder_not_empty: 'the folder isn’t empty',
    artifact_not_movable: 'this artifact can’t be moved',
    move_preview_required: 'the move changes who can open it, so move it in claude.ai',
  };
  const NO_SIDEBAR = 'claude.ai has no saved sidebar for this account yet. Make a section in claude.ai once, then reload the organizer.';
  const NO_SHARED_CONVERT = 'claude.ai converts only private projects.';
  // The parts of a conversion claude.ai reports on, as the summary names them.
  const CONVERT_STEPS = {
    PROJECT_CONVERSION_STEP_NAME_PREFLIGHT: 'checking the project',
    PROJECT_CONVERSION_STEP_NAME_CREATE_CHANNEL: 'making the Cowork project',
    PROJECT_CONVERSION_STEP_NAME_COPY_CONFIG: 'instructions and settings',
    PROJECT_CONVERSION_STEP_NAME_COPY_FILES: 'knowledge files',
    PROJECT_CONVERSION_STEP_NAME_COPY_MEMORY: 'memory',
    PROJECT_CONVERSION_STEP_NAME_ATTACH_SESSIONS: 'sessions',
    PROJECT_CONVERSION_STEP_NAME_ATTACH_CHATS: 'chats',
    PROJECT_CONVERSION_STEP_NAME_COPY_OUTPUTS: 'outputs',
    PROJECT_CONVERSION_STEP_NAME_FINALIZE: 'archiving the original project',
  };
  // States in which a conversion is still going, so the organizer keeps asking.
  const CONVERT_RUNNING = new Set(['PROJECT_CONVERSION_STATE_VALIDATING', 'PROJECT_CONVERSION_STATE_RUNNING']);
  const CONVERT_WAIT_MS = 300000; // how long to follow a conversion before leaving it to claude.ai

  // Helpers that know nothing about the organizer.


  function readSetting(key) {
    try {
      return localStorage.getItem(key) || '';
    } catch {
      return ''; // storage is blocked
    }
  }

  function saveSetting(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch { /* storage is blocked, so the setting lasts until the page is reloaded */ }
  }

  // Whether an error means the thing is already gone. The Claude Code API
  // answers 400 with a reason for a thread it can't find.
  function isGone(e) {
    return e.status === 404 || e.reason === 'message_not_found';
  }

  // The id claude.ai's Claude Code API uses for a classic project or account:
  // the prefix, "_01", and the uuid in base58 padded to 22 characters, as the
  // web app builds it.
  function taggedId(prefix, uuid) {
    const hex = String(uuid).replace(/-/g, '');
    assert(/^[0-9a-f]{32}$/i.test(hex), 'tagged ids are built from uuids');
    let n = BigInt(`0x${hex}`);
    let s = '';
    for (; n > 0n; n /= 58n) s = BASE58[Number(n % 58n)] + s;
    return `${prefix}_01${s.padStart(22, '1')}`;
  }

  // The uuid in a tagged id, or '' for an id that isn't one.
  function untagged(prefix, id) {
    const digits = id.startsWith(`${prefix}_01`) ? id.slice(prefix.length + 3) : '';
    if (digits.length !== 22 || [...digits].some(d => !BASE58.includes(d))) return '';
    const hex = [...digits].reduce((n, d) => n * 58n + BigInt(BASE58.indexOf(d)), 0n).toString(16).padStart(32, '0');
    return hex.length === 32 ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : '';
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  }

  function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  function dedupe(list) {
    const seen = new Set();
    return list.filter(x => x.uuid && !seen.has(x.uuid) && seen.add(x.uuid));
  }

  function clip(text, n) {
    return text.length > n ? text.slice(0, n) + ' …' : text;
  }

  function fmtDate(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  // A date the way a list shows it: Today, Yesterday, or without the year when it's this one.
  function fmtDay(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const midnight = x => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const days = Math.round((midnight(now) - midnight(d)) / 864e5);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
  }

  function fmtStamp(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fileStamp() {
    return fmtStamp(new Date().toISOString()).replace(' ', '-').replace(':', '');
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  }

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  function isDark() {
    const h = document.documentElement;
    const mode = (h.dataset.mode || h.dataset.theme || '').toLowerCase();
    if (h.classList.contains('dark') || mode === 'dark') return true;
    if (h.classList.contains('light') || mode === 'light') return false;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }

  // Constructed stylesheets are used where possible: page style policies
  // don't apply to them. Falls back to a <style> element.
  function applyStyles(root, css) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = css;
      root.appendChild(style);
    }
  }

  function assert(cond, message) {
    if (!cond) throw new Error(`Chat Tidy bug: ${message}`);
  }

  // Finding and describing what’s loaded.


  function chatById(id) {
    return S.chats.find(c => c.uuid === id);
  }

  // The list shows chats, the open Cowork project's threads, or artifacts, each
  // with a selection of its own. These answer for whichever is showing.
  function viewKind() {
    return viewChannel() ? 'thread' : viewsArtifacts() ? 'artifact' : 'chat';
  }

  function listItems() {
    return { chat: S.chats, thread: S.threads, artifact: S.artifacts }[viewKind()];
  }

  function picked() {
    return { chat: S.selected, thread: S.pickedThreads, artifact: S.pickedArtifacts }[viewKind()];
  }

  // The selection these items belong to, whatever the list shows.
  function picksOf(items) {
    return { chat: S.selected, thread: S.pickedThreads, artifact: S.pickedArtifacts }[nounFor(items)];
  }

  // An item as it's loaded now, if it still is: reading a list again makes new
  // ones. Of the threads, only the open Cowork project's are kept. Any other is
  // as the one who asks has it.
  function current(c) {
    if (c.thread) return (S.threadsOf === c.channel && S.threads.find(t => t.uuid === c.uuid)) || (threadsLoaded(c.channel) ? undefined : c);
    return c.artifact ? S.artifacts.find(a => a.uuid === c.uuid) : chatById(c.uuid);
  }

  function threadsLoaded(channelId) {
    return S.threadsOf === channelId && !S.threadsLoading && !S.threadsError;
  }

  function pickedItems() {
    return listItems().filter(c => picked().has(c.uuid));
  }

  function itemById(id) {
    return listItems().find(c => c.uuid === id) || chatById(id);
  }

  // These ids without other people's artifacts, which can only be viewed.
  function selectable(ids) {
    const theirs = new Set(S.artifacts.filter(a => a.owner).map(a => a.uuid));
    return ids.filter(id => !theirs.has(id));
  }

  function itemPath(c) {
    return c.artifact ? c.path : c.thread ? `${channelPath(c.channel)}?thread=${encodeURIComponent(c.uuid)}` : `/chat/${c.uuid}`;
  }

  function nounFor(items) {
    return items[0].thread ? 'thread' : items[0].artifact ? 'artifact' : 'chat';
  }

  function viewsArtifacts() {
    return S.view === 'artifacts' || S.view.startsWith('artifacts:');
  }

  // How the list showing is grouped, or '' when it isn't.
  function grouping() {
    return S.groupBy[viewKind()];
  }

  // Whether the list has a heading for each project artifacts are in, which reading a Cowork project can change.
  function showsProjectGroups() {
    return viewsArtifacts() && grouping() === 'project';
  }

  // The name S.collapsed has for a group of the list showing. A project closed
  // in one list of artifacts is closed in the others.
  function groupKey(id) {
    return `${viewKind()}:${grouping()}:${id}`;
  }

  function groupSelector(id) {
    return `.group[data-group="${CSS.escape(id)}"]`;
  }

  // The sidebar entry for an artifact's type.
  function typeView(a) {
    return `artifacts:type:${a.type}`;
  }

  function folderView(f) {
    return `artifacts:folder:${f.id}`;
  }

  function viewFolder() {
    return S.folders?.find(f => folderView(f) === S.view);
  }

  function folderOf(a) {
    return S.folders?.find(f => f.id === a.folder);
  }

  // The projects an artifact is in: Cowork projects that have it among their
  // files or made it in a thread, and projects with a chat started with it.
  function projectsOf(a) {
    const chats = S.chats.filter(c => c.started_with === a.uuid && c.project_uuid);
    return [
      ...S.channels.filter(ch => inChannel(a, ch)).map(ch => ({ id: ch.id, kind: 'Cowork project', name: ch.name })),
      ...new Map(chats.map(c => [c.project_uuid, { id: c.project_uuid, kind: 'Project', name: projectName(c) }])).values(),
    ];
  }

  function inChannel(a, ch) {
    return [S.threadArtifacts, S.fileArtifacts].some(known => !!known.get(ch.id)?.has(a.uuid));
  }

  // Whether an artifact can be taken out of a Cowork project. claude.ai keeps
  // showing one in the project whose thread made it.
  function filedIn(a, ch) {
    return inChannel(a, ch) && !S.threadArtifacts.get(ch.id)?.has(a.uuid);
  }

  // Whether there are projects an item can be added to. claude.ai has that for artifacts and Cowork projects.
  function addable(c) {
    return !!c.artifact && !c.owner && openChannels().length > 0;
  }

  // The Cowork projects whose artifacts aren't all known.
  function unreadChannels() {
    return S.channels.filter(ch => !S.threadArtifacts.has(ch.id) || !S.fileArtifacts.has(ch.id));
  }

  // An artifact's id as one of claude.ai's APIs gives it, in the form all share.
  function artifactId(id) {
    return typeof id === 'string' ? id.toLowerCase() : '';
  }

  function folderPath(f) {
    return `/artifacts?folder=${encodeURIComponent(f.id)}`;
  }

  // The folders artifacts can be moved to. Moving one to a shared folder
  // shares it, which claude.ai asks about first, so that's left to claude.ai.
  function openFolders() {
    return (S.folders || []).filter(f => !f.shared && f.can.has('add_artifact'));
  }

  // Why a folder can't be deleted from here, or ''.
  function noFolderDelete(f) {
    return f.shared ? 'This folder is shared. Delete it in claude.ai, which shows who loses access.'
      : f.can.has('delete') && f.can.has('delete_keeps') ? '' : NOT_ALLOWED;
  }

  // What a list says about who can open an artifact, or who it's from when it's someone else's.
  function accessText(a) {
    return a.owner ? `From ${a.owner.name || 'someone else'}` : openTo(a);
  }

  // Who can open an artifact, or '' when only its owner can.
  function openTo(a) {
    if (a.audience === 'owner') return folderOf(a)?.shared ? 'Its folder’s people' : '';
    return { public: 'Anyone', org: 'Organization', users: 'Specific people' }[a.audience] || 'Shared';
  }

  // Where an item is, as its row shows it: a chat's project or an artifact's
  // folder. A thread can't be moved, so its row has its status there.
  function placeText(c) {
    return c.thread ? threadStatus(c) : c.artifact ? folderOf(c)?.path || '' : c.project_uuid ? projectName(c) : '';
  }

  // Who can open an artifact, or '' when only its owner can.
  function audienceName(a) {
    return a.audience === 'owner' ? '' : a.audience === 'public' ? 'Public' : 'Shared';
  }

  // The tag for a thread's status. One this script doesn't know shows as claude.ai names it.
  function threadStatus(t) {
    return THREAD_STATUS[t.status] ?? t.status;
  }

  function sectionById(id) {
    return S.sidebar.sections.find(s => s.id === id);
  }

  // The section of claude.ai's sidebar a chat is in, if it's in one.
  function sectionOf(c) {
    return sectionById(S.sidebar.sectionOf.get(c.uuid));
  }

  // Whether the picker has places for an item: chats, and one's own artifacts where there are folders.
  function movable(c) {
    return c.artifact ? !c.owner && !!S.folders : !c.thread;
  }

  // Why chats can't go into sections, or '' when they can.
  function noSections() {
    return S.sidebarError ? `The sidebar settings couldn't be read. ${S.sidebarError}` : S.sidebar.saved ? '' : NO_SIDEBAR;
  }

  // claude.ai stars the chats in its sections too, but shows only the others as pinned.
  function isPinned(c) {
    return c.artifact ? c.starred : c.thread ? S.sidebar.pins.has(threadPin(c)) : !!c.is_starred && !sectionOf(c);
  }

  function threadPin(t) {
    return `${t.channel}:thread:${t.uuid}`;
  }

  function allPinned(items) {
    return items.length > 0 && items.every(isPinned);
  }

  function pinLabel(items) {
    return allPinned(items) ? 'Unpin' : 'Pin';
  }

  function allUnread(items) {
    const markable = items.filter(c => c.markable);
    return markable.length > 0 && markable.every(c => c.unread);
  }

  function markLabel(items) {
    return allUnread(items) ? 'Mark as read' : 'Mark as unread';
  }

  function isResolved(t) {
    return t.status === 'resolved';
  }

  function resolvable(t) {
    return !!t.thread && !isResolved(t) && t.status !== 'archived';
  }

  function channelName(t) {
    return S.channels.find(ch => ch.id === t.channel)?.name || 'Unknown Cowork project';
  }

  function speaker(m) {
    return m.sender !== 'human' ? 'Claude' : m.other ? 'Another member' : 'You';
  }

  function title(c) {
    return c?.name || 'Untitled chat';
  }

  function projectName(c) {
    return S.projects.find(p => p.uuid === c.project_uuid)?.name || c.project_name || 'Unknown project';
  }

  // The project open in the sidebar, if one is.
  function viewProject() {
    return S.projects.find(p => p.uuid === S.view);
  }

  // The Cowork project open in the sidebar, if one is.
  function viewChannel() {
    return S.channels.find(ch => ch.id === S.view);
  }

  function channelPath(id) {
    return `/code/project/${encodeURIComponent(id)}`;
  }

  // What "Hide shared" leaves of a list. Chats and threads always stay.
  function unhidden(list) {
    return S.hideShared ? list.filter(x => !isShared(x)) : list;
  }

  // Whether others can open a project, Cowork project, folder or artifact, or
  // own the artifact. What's in a shared folder is shared too.
  function isShared(x) {
    return x.artifact ? !!x.owner || !!audienceName(x) || !!folderOf(x)?.shared : x.is_private === false || !!x.shared;
  }

  // The Cowork projects the person can pick to import chats into or add artifacts to.
  function openChannels() {
    return unhidden(S.channels).filter(ch => !closed(ch));
  }

  // Archived and unavailable Cowork projects are listed, but take no chats.
  function closed(ch) {
    return ch.archived || ch.disabled;
  }

  // Projects the organizer offers to convert: open ones not converted already,
  // while the Cowork API answers. Shared ones are offered but disabled, as
  // claude.ai refuses them.
  function convertible(p) {
    return !p.archived && !p.moved_to && !S.channelsError;
  }

  // The claude.ai calls, and turning their answers into the shapes the rest uses.


  // The claude.ai calls this script makes, as the web app makes them.
  const api = {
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

  class ApiError extends Error {
    constructor(status, message, reason = '') {
      super(message);
      this.status = status;
      this.auth = status === 401 || status === 403;
      this.reason = reason; // the code claude.ai gave for refusing, when it gave one
    }
  }

  async function fetchChats(org, progress) {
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

  async function fetchProjects(org) {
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

  function normalizeProject(p) {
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
  async function fetchChannels(org) {
    const page = await api.channels(org);
    if (!page || !Array.isArray(page.data)) throw new ApiError(200, 'The Cowork project list came back in an unexpected shape.');
    return page.data.filter(ch => ch && typeof ch.id === 'string' && ch.id).map(normalizeChannel);
  }

  function normalizeChannel(ch) {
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

  async function fetchSettings(org) {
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

  function readSidebar(entries) {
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
  async function changeSettings(key, change, blank = null) {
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
  function fileInState(state, chats, section, starred = []) {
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
  async function fetchThreads(org, channelId) {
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
  async function fetchNames(org, ids) {
    const byUuid = new Map(ids.map(id => [untagged('user', id), id]));
    byUuid.delete('');
    if (!byUuid.size) return new Map();
    const res = await api.names(org, [...byUuid.keys()]);
    if (!Array.isArray(res?.data)) throw new ApiError(200, 'The names came back in an unexpected shape.');
    return new Map(res.data.filter(p => byUuid.has(p?.account_uuid) && p.display_name).map(p => [byUuid.get(p.account_uuid), p.display_name]));
  }

  // The artifacts among a Cowork project's files, each with the paths of its
  // links there: small files whose names end in ".<artifact id>.link".
  async function fetchFileArtifacts(org, channelId) {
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
  async function fetchThread(t) {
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
  async function fetchArtifacts(org, rel) {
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
  async function fetchFolders(org) {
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
  function threadAsChat({ messages }, t) {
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

  async function request(method, path, body, extraHeaders = {}) {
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

  // What the organizer knows and shows, shared by every other file.


  const S = {
    orgs: [],
    org: null,
    chats: [],
    projects: [],
    channels: [],         // Cowork projects; claude.ai's API calls them channels
    channelsError: '',    // why the Cowork projects didn't load, if they didn't
    sidebar: readSidebar({}), // sections and pinned threads, from claude.ai's own sidebar
    sidebarError: '',     // why they didn't load, if they didn't
    threadCounts: new Map(), // Cowork project id -> how many threads it has, once read
    threadArtifacts: new Map(), // Cowork project id -> ids of the artifacts made in its threads, once read
    fileArtifacts: new Map(), // Cowork project id -> the artifacts among its files, once read: id -> the paths of its links
    channelsRead: false,  // whether the reads for these three are over
    countSeq: 0,
    threads: [],          // the threads of one Cowork project, read when it's opened
    threadsOf: null,      // the id of that Cowork project
    threadsLoading: false,
    threadsError: '',     // why its threads didn't load, if they didn't
    threadsSeq: 0,
    pickedThreads: new Set(), // selected threads; S.selected holds selected chats
    artifacts: [],        // docs, sheets, whiteboards, pages and so on: the person's own, then those others shared with them
    artifactsError: '',   // why the person's own didn't load, if they didn't
    sharedArtifacts: [],  // the ones others shared
    sharedError: '',      // why those didn't load, if they didn't
    pickedArtifacts: new Set(),
    folders: null,        // the folders of claude.ai's artifact library, or null where it has none
    loading: false,
    held: false,          // whether an action is asking something or running in a window of its own, so no other can start
    busy: false,          // whether changes are running in the line under the list
    changes: 0,           // goes up with every change, to tell what was read before it
    // 'all' | 'none' | 'pinned' | a project uuid | a section id | a Cowork project id |
    // 'artifacts' | 'artifacts:none' | 'artifacts:pinned' | 'artifacts:shared' | 'artifacts:type:<type>' | 'artifacts:folder:<id>'
    view: 'all',
    hideShared: readSetting(HIDE_SHARED_KEY) === '1', // leave shared projects, folders and artifacts out of the sidebar, lists and pickers
    groupBy: readGroupings(), // kind of list -> how it's grouped, or '' when it isn't
    collapsed: new Set(), // the groups that are closed, as groupKey names them
    people: new Map(),    // account id in the Cowork API -> name, or '' when claude.ai didn't give one
    tabs: {},             // what the tab that isn't open goes back to: its view, search, filter and order
    query: '',
    ageDays: 0,
    sort: 'updated',
    selected: new Set(),
    anchor: null,         // last clicked row, for shift-click ranges: { id, at }, its uuid and place in S.visible
    before: null,         // the selection as it was before a whole list or group was ticked, or null
    visible: [],          // uuids in display order; one listed under several projects repeats
    groups: [],           // the groups of the list, or [] when it isn't grouped
    undo: [],             // the changes that can be undone, the last one last, as line.js describes them
    result: null,         // what the line says of the last change: { text, quiet, undo, change }, with the words on its Undo button and what that undoes
    problems: [],         // what the line says went wrong, until it's dismissed
    total: 0,             // how many items the open sidebar entry has
    filtered: false,      // whether the search or the filter leaves some of them out
    pass: null,           // going through items one by one, as pass.js describes it
    passed: new Set(),    // ids of the items that were decided on in one, to continue where it stopped
    previewId: null,
    previewSeq: 0,
    drag: null,           // uuids of the chats being dragged
    onWait: null,         // set while a bulk run is showing progress
    closeModal: null,     // set while a closable dialog is open
  };

  const SORTS = {
    updated: (a, b) => b.updated_at.localeCompare(a.updated_at),
    oldest: (a, b) => a.updated_at.localeCompare(b.updated_at),
    created: (a, b) => b.created_at.localeCompare(a.created_at),
    title: (a, b) => title(a).localeCompare(title(b)),
  };

  const ui = {}; // element references, filled in on first open

  function readGroupings() {
    return Object.fromEntries(Object.entries(GROUPINGS).map(([kind, ways]) => {
      const by = readSetting(GROUP_KEY + kind);
      return [kind, Object.hasOwn(ways, by) ? by : ''];
    }));
  }

  // The icons, drawn on a 16 by 16 grid with the text's colour.

  const PATHS = {
    shared: '<circle cx="6" cy="5.4" r="2.4"/><path d="M1.8 13c.2-2.6 1.9-4 4.2-4s4 1.4 4.2 4M10.4 3.2a2.4 2.4 0 0 1 0 4.4M11.8 9.4c1.4.5 2.3 1.7 2.4 3.6"/>',
    archived: '<path d="M2 3h12v3.2H2zM3.2 6.2V13h9.6V6.2M6.5 9h3"/>',
    star: '<path class="fill" d="M8 1.6l2 4.1 4.5.6-3.3 3.1.8 4.5L8 11.7l-4 2.2.8-4.5L1.5 6.3l4.5-.6z"/>',
    dot: '<circle class="fill" cx="8" cy="8" r="4"/>',
    search: '<circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2l3.3 3.3"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    out: '<path d="M5.5 4H12v6.5M12 4l-7.5 7.5"/>',
    plus: '<path d="M8 3.5v9M3.5 8h9"/>',
    more: '<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.2"/>',
    down: '<path d="M4.5 6.5L8 10l3.5-3.5"/>',
    check: '<path d="M3.5 8.5l3 3 6-7"/>',
    alert: '<path d="M8 2.2l6.2 11.2H1.8zM8 6.5v3.2M8 11.6h.01"/>',
  };

  // With a label the icon says something on its own; without one it's decoration.
  function icon(name, label = '', cls = '') {
    const says = label ? `role="img" aria-label="${label}"><title>${label}</title>` : 'aria-hidden="true">';
    return `<svg class="i${cls ? ` ${cls}` : ''}" viewBox="0 0 16 16" ${says}${PATHS[name]}</svg>`;
  }

  // Reading everything from claude.ai, and opening sidebar entries.


  function start() {
    guard(reload);
  }

  async function reload() {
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

  async function loadChats() {
    useChats(await fetchChats(S.org, n => setStatus(`Loading chats… ${n}`)));
  }

  // Takes on a list of chats as claude.ai has just given it.
  function useChats(chats) {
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
  async function loadChannels() {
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
  async function loadSidebar(saved = null) {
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
  async function readArtifacts(withShared = false) {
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
  async function readAgain(items, more = null) {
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

  function setHideShared(on) {
    S.hideShared = on;
    saveSetting(HIDE_SHARED_KEY, on ? '1' : '');
    const view = S.view;
    leaveGoneView();
    if (S.view === view) renderAll();
    else openView(S.view);
  }

  function setGrouping(by) {
    S.groupBy[viewKind()] = by;
    saveSetting(GROUP_KEY + viewKind(), by);
    renderList();
    loadPeople();
  }

  // Switches between chats and artifacts. Each keeps its own place, search, filter and order.
  function openTab(tab) {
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
  function openView(view) {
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
  async function readChannels() {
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

  function noteThreads(channelId, threads) {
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
  function toggleGroup(id) {
    const key = groupKey(id);
    if (!S.collapsed.delete(key)) S.collapsed.add(key);
    renderList();
    const above = ui.list.querySelector(groupSelector(id)).getBoundingClientRect().top - ui.list.getBoundingClientRect().top;
    if (above < 0) ui.list.scrollTop += above;
  }

  // Closes every group in the list, or opens them all when none is open.
  function toggleAllGroups() {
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

  function showThreads(channelId, threads, error = '') {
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

  // Filing chats in projects and sections, and artifacts in folders.


  // The three ways to file something. `at` tells where an item is now, as an id
  // or null for nowhere, `open` whether items can go to a place, `shut` says why
  // not to one they were in, `out` words leaving one, and `put` sends changes to claude.ai and answers the run and
  // what failed. In claude.ai's sidebar a chat is in a section, pinned, or
  // neither, so there "pinned" is a place too.
  const WAYS = {
    project: {
      at: c => c.project_uuid || null,
      open: id => S.projects.some(p => p.uuid === id && !p.archived),
      shut: n => `${n === 1 ? 'its old project is' : 'their old projects are'} archived or gone`,
      out: n => `taken out of ${n === 1 ? 'its project' : 'their projects'}`,
      put: putInProjects,
    },
    sidebar: {
      at: c => sectionOf(c)?.id || (isPinned(c) ? 'pinned' : null),
      open: id => id === 'pinned' || !!sectionById(id),
      shut: n => `${n === 1 ? 'its old section is' : 'their old sections are'} gone`,
      out: n => `taken out of ${n === 1 ? 'its section' : 'their sections'}`,
      put: putInSidebar,
    },
    folder: {
      at: a => a.folder || null,
      open: id => openFolders().some(f => f.id === id),
      shut: n => `${n === 1 ? 'its old folder is' : 'their old folders are'} shared or gone`,
      out: n => `taken out of ${n === 1 ? 'its folder' : 'their folders'}`,
      put: putInFolders,
    },
  };

  // The job that files items. Each change is { c, to }, with the id of a place
  // or null for none. `name` is that place's. `make` makes the place first and
  // answers its id. `doing` and `did` word it in place of "Moving" and "moved to “name”".
  function fileJob(way, changes, { name = '', make = null, doing = '', did = null } = {}) {
    assert(changes.length > 0, 'filing needs something to file');
    const { at, out, put } = WAYS[way];
    const items = changes.map(x => x.c);
    const noun = nounFor(items);
    const goes = changes[0].to !== null;
    const words = did || (goes ? () => `moved to “${name}”` : out);
    return {
      doing: doing ? `${doing} ${plural(items.length, noun)}` : goes ? `Moving ${plural(items.length, noun)} to “${name}”` : `Taking out ${plural(items.length, noun)}`,
      items,
      kind: way,
      to: doing ? `${doing}…` : `→ ${goes ? name : `No ${way === 'sidebar' ? 'section' : way}`}`,
      run: async progress => {
        const made = make ? await make() : undefined;
        const now = changes.map(x => ({ c: current(x.c), to: x.to === undefined ? made : x.to })).filter(x => x.c);
        const todo = now.filter(x => at(x.c) !== x.to);
        const there = now.length - todo.length;
        const note = there ? `${plural(there, noun)} ${there === 1 ? 'was' : 'were'} already there.` : '';
        if (!todo.length) return { text: note || `${items.length === 1 ? 'It isn’t' : 'They aren’t'} in claude.ai’s list any more.`, quiet: true };
        const before = new Map(todo.map(x => [x.c.uuid, at(x.c)]));
        const { run, done, failures } = await put(todo, progress, name);
        const filed = done.map(x => ({ ...x, from: before.get(x.c.uuid) }));
        return report({
          items: todo.map(x => x.c), done: done.map(x => x.c), failures, run, did: words, note,
          again: left => {
            const to = new Map(todo.map(x => [x.c.uuid, x.to]));
            return fileJob(way, left.map(c => ({ c, to: to.get(c.uuid) })), { name, doing, did });
          },
          undo: filed.some(x => canReturn(way, x)) ? { job: () => putBack(way, filed, make && `The new ${way === 'sidebar' ? 'section' : way} “${name}” stays.`) }
            : { cant: `There’s no way back from here: ${WAYS[way].shut(filed.length)}.` },
        });
      },
    };
  }

  function canReturn(way, { from }) {
    return from === null || WAYS[way].open(from);
  }

  // The job that undoes filing, for the items that are still where they were put.
  function putBack(way, filed, kept) {
    const { at, shut } = WAYS[way];
    const still = filed.filter(({ c, to }) => current(c) && at(current(c)) === to);
    const back = still.filter(x => canReturn(way, x));
    const alone = (n, why) => (n ? `${plural(n, nounFor([filed[0].c]))} ${n === 1 ? 'was' : 'were'} left alone, because ${why}.` : '');
    const moved = filed.length - still.length;
    const stuck = still.length - back.length;
    const note = [alone(moved, `${moved === 1 ? 'it has' : 'they have'} moved since`), alone(stuck, shut(stuck))].filter(Boolean).join(' ');
    if (!back.length) return { run: async () => ({ text: `Nothing was moved back. ${note}`, quiet: true }) };
    const job = fileJob(way, back.map(({ c, from }) => ({ c, to: from })), { doing: 'Moving back', did: () => 'moved back' });
    return { ...job, run: async progress => {
      const result = await job.run(progress);
      return { ...result, text: [result.text, kept, note].filter(Boolean).join(' ') };
    } };
  }

  // Chats go in batches, one project at a time. claude.ai names the ones it
  // didn't move, and its next list of chats shows whether the rest did.
  async function putInProjects(changes, progress) {
    const targets = [...new Set(changes.map(x => x.to))];
    const steps = targets.flatMap(to => chunk(changes.filter(x => x.to === to), MOVE_BATCH));
    const refused = new Set();
    const run = await runSteps({
      ui: progress,
      steps,
      size: s => s.length,
      label: s => plural(s.length, 'chat'),
      gap: WRITE_GAP_MS,
      work: async batch => {
        for (const id of await moveBatch(batch.map(x => x.c), batch[0].to)) refused.add(id);
      },
    });
    const sent = run.ok.flatMap(r => r.step);
    const done = sent.filter(x => !refused.has(x.c.uuid));
    for (const { c, to } of done) {
      c.project_uuid = to;
      c.project_name = to && S.projects.find(p => p.uuid === to)?.name || null;
      expect('project', [c], now => !now || (now.project_uuid || null) === to, 'didn’t move, according to claude.ai’s list');
    }
    return {
      run,
      done,
      failures: [
        ...run.failed.flatMap(f => f.step.map(x => ({ item: x.c, error: f.error }))),
        ...sent.filter(x => refused.has(x.c.uuid)).map(x => ({ item: x.c, error: new Error('claude.ai refused to move it.') })),
      ],
    };
  }

  // One move_many call. Answers the ids of the chats claude.ai says it didn't
  // move. When that's all of them, the call counts as failed.
  async function moveBatch(batch, targetId) {
    const res = await api.move(S.org, batch.map(c => c.uuid), targetId);
    const failed = Array.isArray(res?.failed) ? res.failed.map(x => (typeof x === 'string' ? x : x?.uuid)).filter(Boolean) : [];
    if (failed.length === batch.length) throw new Error(`claude.ai refused to move ${plural(failed.length, 'chat')}.`);
    return failed;
  }

  // As claude.ai does it, a chat in a section is starred, which keeps it in the
  // sidebar however old it is, and so is a pinned one. One change to the
  // settings then files them all.
  async function putInSidebar(changes, progress, name) {
    const starred = [];
    const run = await runSteps({
      ui: progress,
      steps: changes,
      label: x => title(x.c),
      gap: 0,
      work: async x => {
        const star = x.to !== null;
        if (x.c.is_starred === star) return;
        await api.star(S.org, x.c.uuid, star);
        starred.push({ c: x.c, was: !star });
        if (changes.length > 1) await sleep(WRITE_GAP_MS);
      },
    });
    const sent = run.ok.map(r => r.step);
    const filed = sent.filter(x => sectionOf(x.c) || (x.to !== null && x.to !== 'pinned'));
    if (filed.length) {
      const section = id => (id === null || id === 'pinned' ? null : sectionById(id) || { id, name });
      let saved;
      try {
        saved = await changeSettings(SIDEBAR_ENTRY, state => [...new Set(filed.map(x => x.to))].reduce((s, to) => {
          const chats = filed.filter(x => x.to === to).map(x => x.c);
          return fileInState(s, chats, section(to), starred.map(x => x.c).filter(c => chats.includes(c)));
        }, state));
      } catch (e) {
        throw new Error([e.message, ...await restoreStars(starred)].join(' '));
      }
      await loadSidebar(saved);
    }
    for (const { c, to } of sent) {
      c.is_starred = to !== null;
      expect('sidebar', [c], now => !now || !!now.is_starred === (to !== null), 'still show as before in claude.ai’s list', changes.length > 1);
    }
    const done = sent.filter(x => WAYS.sidebar.at(x.c) === x.to);
    return {
      run,
      done,
      failures: [
        ...run.failed.map(f => ({ item: f.step.c, error: f.error })),
        ...sent.filter(x => !done.includes(x)).map(x => ({ item: x.c, error: new Error('claude.ai’s sidebar doesn’t show the change.') })),
      ],
    };
  }

  // The chats didn't move after all, so their stars go back to what they were.
  // Answers what there is to say about the ones that don't.
  async function restoreStars(starred) {
    const stuck = [];
    for (const { c, was } of starred) {
      await api.star(S.org, c.uuid, was).catch(() => {
        c.is_starred = !was;
        stuck.push(c);
      });
    }
    return [true, false].map(on => [on, stuck.filter(c => c.is_starred === on).length]).filter(([, n]) => n)
      .map(([on, n]) => `${plural(n, 'chat')} ended up ${on ? 'pinned' : 'unpinned'}, and that couldn’t be put back.`);
  }

  async function putInFolders(changes, progress) {
    const run = await runSteps({
      ui: progress,
      steps: changes,
      label: x => title(x.c),
      gap: WRITE_GAP_MS,
      work: x => api.fileArtifact(S.org, x.c, x.to),
    });
    const sent = run.ok.map(r => r.step);
    for (const { c, to } of sent) c.folder = to;
    const fresh = changes.length > 1 && sent.length ? await readAgain(changes.map(x => x.c)) : null;
    const done = fresh ? sent.filter(x => !fresh.has(x.c.uuid) || WAYS.folder.at(fresh.get(x.c.uuid)) === x.to) : sent;
    return {
      run,
      done,
      failures: [
        ...run.failed.map(f => ({ item: f.step.c, error: f.error })),
        ...sent.filter(x => !done.includes(x)).map(x => ({ item: x.c, error: new Error('claude.ai’s list doesn’t show the change.') })),
      ],
    };
  }

  // Creating, renaming, archiving and deleting Cowork projects.


  async function newChannel() {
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
  async function createChannel(name) {
    const res = await api.createChannel(S.org, name);
    if (!res?.channel?.id) throw new Error('claude.ai did not return the new Cowork project.');
    const ch = normalizeChannel(res.channel);
    S.channels.push(ch);
    noteThreads(ch.id, []);
    S.fileArtifacts.set(ch.id, new Map());
    return ch;
  }

  async function renameChannel(ch) {
    assert(ch?.owned, 'rename needs a Cowork project the person owns');
    const name = await askName('Rename Cowork project', ch.name);
    if (!name || name === ch.name) return;
    await begin();
    await api.renameChannel(S.org, ch.id, name);
    noUndo('A Cowork project’s new name isn’t undone from here. Rename it again instead.');
    ch.name = name;
    renderAll();
  }

  async function archiveChannel(ch) {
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
  async function deleteChannel(ch) {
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

  // Adding artifacts to Cowork projects, and taking them out.
  //
  // As claude.ai does it, a small file among the project's files links to the
  // artifact, and the project's Claude gets access to the artifact. One can be
  // in several projects.


  // The job for a place the picker lists: it adds these to a Cowork project, or
  // to a new one, or takes out the ones that are in it.
  function projectJob(place, artifacts) {
    if (place.make) return newProjectJob(place.name, artifacts);
    const ch = S.channels.find(x => x.id === place.id);
    assert(ch, 'the picker lists only loaded Cowork projects');
    if (place.out) return takeOutJob(artifacts.filter(a => filedIn(a, ch)), ch);
    const todo = artifacts.filter(a => !inChannel(a, ch));
    const there = artifacts.length - todo.length;
    return addJob(todo, ch, { note: there ? `${plural(there, 'artifact')} ${there === 1 ? 'was' : 'were'} already there.` : '' });
  }

  // Makes the project first. A job before this one may have done that by then,
  // and a second project with the name is no use.
  function newProjectJob(name, artifacts) {
    const job = {
      doing: `Adding ${plural(artifacts.length, 'artifact')} to “${name}”`,
      items: artifacts,
      to: `→ ${name}`,
      cell: '.c-proj',
      run: async progress => {
        const ch = S.channels.find(x => !closed(x) && x.name.toLowerCase() === name.toLowerCase()) || await createChannel(name);
        const adding = addJob(artifacts, ch);
        job.kind = adding.kind;
        const result = await adding.run(progress);
        const { undo } = result;
        return { ...result, undo: undo && { job: () => saying(undo.job(), `The new Cowork project “${name}” stays.`) } };
      },
    };
    return job;
  }

  // A job whose result says one thing more.
  function saying(job, more) {
    return { ...job, run: async progress => {
      const result = await job.run(progress);
      return { ...result, text: [result.text, more].filter(Boolean).join(' ') };
    } };
  }

  // `back` has how each was in the project before, when this puts them back.
  function addJob(artifacts, ch, { back = null, note = '' } = {}) {
    const added = new Map(); // id -> how it's in the project now, as add() answers it
    return changeJob(artifacts, {
      ...wordsFor(ch),
      doing: back ? 'Putting back' : 'Adding',
      where: ` ${back ? 'in' : 'to'} “${ch.name}”`,
      to: `→ ${ch.name}`,
      did: () => `${back ? 'put back in' : 'added to'} “${ch.name}”`,
      note,
      work: async a => {
        const how = await add(a, ch, back?.get(a.uuid));
        if (how.isNew) added.set(a.uuid, how);
      },
      holds: a => !!filesOf(ch)?.has(a.uuid),
      apply: a => filesOf(ch)?.set(a.uuid, [linkPath(a)]),
      // One that turned out to be there already stays.
      undo: done => {
        const mine = done.filter(a => added.has(a.uuid));
        return mine.length ? takeOutJob(mine, ch, added) : { run: async () => ({ text: 'Nothing was taken out: it was in the project before.', quiet: true }) };
      },
    });
  }

  // `added` has how each was added, when this undoes that: access the project's
  // Claude had before stays.
  function takeOutJob(artifacts, ch, added = null) {
    const was = new Map(); // id -> how it was in the project, as takeOut() answers it
    return changeJob(artifacts, {
      ...wordsFor(ch),
      doing: 'Taking out',
      where: ` of “${ch.name}”`,
      did: () => `taken out of “${ch.name}”`,
      first: () => readFiles(ch), // where the links are now
      work: async a => was.set(a.uuid, await takeOut$1(a, ch, !added || added.get(a.uuid).role !== null)),
      holds: a => !filesOf(ch).has(a.uuid),
      apply: a => filesOf(ch).delete(a.uuid),
      undo: done => addJob(done, ch, { back: was }),
    });
  }

  // What both jobs say, and how their result is checked.
  function wordsFor(ch) {
    return { kind: `cowork:${ch.id}`, cell: '.c-proj', check: true, reread: () => readFiles(ch) };
  }

  function filesOf(ch) {
    return S.fileArtifacts.get(ch.id);
  }

  async function readFiles(ch) {
    S.fileArtifacts.set(ch.id, await fetchFileArtifacts(S.org, ch.id));
  }

  // Puts one artifact in the project. Answers the link's path, whether it's new,
  // and the role this gave the project's Claude, or null if it gave none.
  async function add(a, ch, { path = linkPath(a), role } = {}) {
    const { claude, role: has, best } = await accessOf(a, ch);
    const gives = claude && !has && role !== null ? role || best : null;
    if (gives) await api.shareArtifact(S.org, a.uuid, claude, gives);
    try {
      return { path, role: gives, isNew: await writeLink(a, ch, path) };
    } catch (e) {
      if (gives) {
        await api.unshareArtifact(S.org, a.uuid, claude).catch(() => {
          throw new Error(`${e.message} The project’s Claude can open it, though, and that couldn’t be taken back.`);
        });
      }
      throw e;
    }
  }

  // Takes one artifact out of the project. Answers where its link was, and the
  // role this took from the project's Claude, or null if it took none.
  async function takeOut$1(a, ch, unshare) {
    const { claude, role } = await accessOf(a, ch);
    const links = [];
    for (const path of filesOf(ch).get(a.uuid)) if (await isLink(a, ch, path)) links.push(path);
    if (!links.length) throw new Error('claude.ai keeps it there in a way this script doesn’t know. Take it out in claude.ai.');
    for (const path of links) await api.deleteFile(S.org, ch.id, path);
    const [path] = links;
    if (!unshare || !role || role === 'origin') return { path, role: null };
    try {
      await api.unshareArtifact(S.org, a.uuid, claude);
    } catch (e) {
      await writeLink(a, ch, path).catch(() => {
        throw new Error(`${e.message} It’s out of the project, but the project’s Claude can still open it.`);
      });
      throw e;
    }
    return { path, role };
  }

  // What the project's Claude can do with an artifact: { claude, role, best },
  // with the id claude.ai knows that Claude by, the role it has ('origin' where
  // it made the artifact, '' for none) and the one claude.ai would give it.
  // Without an id, there's nobody to give access to: the account doesn't have
  // that, or an organization's rules are against it.
  async function accessOf(a, ch) {
    const access = await api.artifactAccess(S.org, a.uuid);
    if (!access || typeof access !== 'object') throw new ApiError(200, 'claude.ai didn’t say who can open it.');
    if (access.projectsEnabled !== true || access.compartment) return { claude: null, role: '', best: '' };
    const found = await api.projectClaude(S.org, a.uuid, ch.id);
    if (found?.outcome === 'denied') return { claude: null, role: '', best: '' };
    const claude = found?.outcome === 'granted' ? artifactId(found.agent_uuid) : '';
    if (!claude) throw new ApiError(200, 'claude.ai didn’t say who works on that project.');
    const isIn = list => Array.isArray(list) && list.some(id => artifactId(id) === claude);
    const role = isIn([access.origin_agent_space, access.owner_agent?.agent_uuid]) ? 'origin'
      : isIn(access.agent_space_writers) ? (isIn(access.agent_space_editors) ? 'editor' : 'writer')
      : isIn(access.agent_space_readers) ? (isIn(access.agent_space_viewers) ? 'viewer' : 'reader')
      : '';
    return { claude, role, best: access.spaceEditorsEnabled === true ? 'editor' : 'reader' };
  }

  function linkPath(a) {
    return `artifact.${a.uuid}.link`;
  }

  // The file's text, to the letter as claude.ai writes it: that's how it tells its own links from other files.
  function linkText(a, ch) {
    return `${JSON.stringify({ type: 'claude-artifact-link', version: 1, url: `${CLAUDE_URL}/code/artifact/${a.uuid}`, project: { id: ch.id } }, null, 2)}\n`;
  }

  async function isLink(a, ch, path) {
    try {
      return (await api.openFile(S.org, ch.id, path))?.content === linkText(a, ch);
    } catch (e) {
      if (isGone(e)) return false;
      throw e;
    }
  }

  // Answers whether the link is new. claude.ai doesn't write over a file, so one that's there already is checked.
  async function writeLink(a, ch, path) {
    const written = (await api.writeFile(S.org, ch.id, path, linkText(a, ch)))?.results?.[0];
    const why = written?.error_reason;
    if (written?.entry && !why) return true;
    if (why === 'project_file_write_rejected' && await isLink(a, ch, path)) return false;
    throw new Error(`claude.ai didn’t put it in the project${why ? ` (${why})` : ''}.`);
  }

  // Creating and deleting projects.


  async function newProject() {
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
  async function createProject(name, isPrivate) {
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
  async function deleteProject(p) {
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

  // The picker for where things go: a project, a section or a folder, or the
  // Cowork projects an artifact is in. A click or Enter does it at once; only a
  // shared project asks first.


  let open = null; // the picker while it's open: { items, projects, row, q, at, shown, ask }

  // Opens it at a place on the screen: { left, top, bottom }. `row` is the id of
  // the row it was opened from, which gets the keyboard back. With `projects`
  // it's for the Cowork projects of artifacts, and otherwise for their folder.
  function openPicker(at, items, row = null, projects = false) {
    assert(items.length > 0, 'a move needs something to move');
    closePicker();
    open = { items, projects, row, q: '', at: -1, shown: [], ask: null };
    const noun = nounFor(items);
    const many = plural(items.length, noun);
    const [name, heading, what] = projects ? ['Add to project', `Cowork projects of ${many}`, 'Cowork project']
      : ['Move to', `Move ${many} to`, noun === 'artifact' ? 'folder' : 'project or section'];
    ui.picker.setAttribute('aria-label', name);
    ui.picker.innerHTML = `<p class="ttl">${heading}</p>
    <input type="text" class="full" role="combobox" aria-expanded="true" aria-controls="ops" autocomplete="off" maxlength="200" aria-label="${name}"
      placeholder="Find or name a ${what}">
    <div class="ops" id="ops" role="listbox" aria-label="Places"></div><div class="ask" hidden></div>`;
    ui.picker.hidden = false;
    draw$1();
    const below = innerHeight - at.bottom - 12;
    const above = at.top - 12;
    const down = below >= Math.min(360, ui.picker.scrollHeight) || below >= above;
    Object.assign(ui.picker.style, {
      left: `${Math.max(8, Math.min(at.left, innerWidth - ui.picker.offsetWidth - 8))}px`,
      top: down ? `${at.bottom + 4}px` : 'auto',
      bottom: down ? 'auto' : `${innerHeight - at.top + 4}px`,
      maxHeight: `${Math.min(560, down ? below : above)}px`,
    });
    ui.list.querySelector(`.row[data-id="${CSS.escape(row || '')}"]`)?.classList.add('ctx');
    field$1().focus({ preventScroll: true });
  }

  function closePicker() {
    if (!open) return;
    open = null;
    ui.picker.hidden = true;
    ui.picker.innerHTML = '';
    for (const row of ui.list.querySelectorAll('.row.ctx')) row.classList.remove('ctx');
  }

  function onPickerInput() {
    open.q = field$1().value.trim();
    // Enter picks the first match, but never makes something new out of a typo, or takes anything out.
    const first = found(open.items, open.q, open.projects)[0];
    open.at = open.q && first && !first.make && !first.here && !first.out ? 0 : -1;
    draw$1();
  }

  function onPickerClick(e) {
    if (e.detail > 1) return; // the second half of a double click
    const op = e.target.closest('.op');
    if (op) return choose$1(open.shown[Number(op.dataset.n)]);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') back();
    else if (act === 'yes') choose$1(open.ask, true);
  }

  function onPickerKey(e) {
    e.stopPropagation(); // the keys of the list, and claude.ai's own, stay out of it
    const go = by => {
      e.preventDefault();
      const n = open.shown.length;
      for (let i = 0, at = open.at; i < n; i++) {
        at = at < 0 && by < 0 ? n - 1 : (at + by + n) % n;
        if (!open.shown[at].here) { open.at = at; break; }
      }
      draw$1();
      ui.picker.querySelector('.op.hi')?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'Escape') {
      e.preventDefault();
      if (open.ask) back();
      else if (open.q) { field$1().value = ''; onPickerInput(); }
      else leave$1();
    } else if (e.key === 'Tab' && !open.ask) {
      e.preventDefault();
      leave$1();
    } else if (open.ask) { /* its two buttons have keys of their own */
      if (e.key === 'Enter' && e.repeat) e.preventDefault();
    } else if (e.key === 'ArrowDown') go(1);
    else if (e.key === 'ArrowUp') go(-1);
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat && open.at >= 0) choose$1(open.shown[open.at]);
    }
  }

  // Where these can go, each { way, id, name, head, here, shared }. An id of
  // null takes them out. `here` is for a place all of them are in already.
  function placesFor(items, projects = false) {
    if (projects) return projectPlaces(items);
    const arts = nounFor(items) === 'artifact';
    const place = (head, way, id, name, shared = false) => ({ head, way, id, name, shared, here: items.every(c => WAYS[way].at(c) === id) });
    const byName = (a, b) => a.name.localeCompare(b.name);
    if (arts) {
      return [
        ...(items.some(a => a.folder) ? [place('Take out', 'folder', null, 'No folder')] : []),
        ...openFolders().map(f => place('Folders', 'folder', f.id, f.path)),
      ];
    }
    return [
      ...(items.some(c => c.project_uuid) ? [place('Take out', 'project', null, 'No project')] : []),
      ...(items.some(sectionOf) ? [place('Take out', 'sidebar', null, 'No section')] : []),
      ...unhidden(S.projects).filter(p => !p.archived).sort(byName).map(p => place('Projects', 'project', p.uuid, p.name, p.is_private === false)),
      ...(noSections() ? [] : S.sidebar.sections.map(s => place('Sections', 'sidebar', s.id, s.name))),
    ];
  }

  // The Cowork projects that artifacts can be taken out of, each with `out`, and
  // the ones they can be added to.
  function projectPlaces(items) {
    const places = openChannels().sort((a, b) => a.name.localeCompare(b.name)).map(ch => ({
      place: { way: 'cowork', id: ch.id, name: ch.name },
      shared: ch.shared,
      out: items.some(a => filedIn(a, ch)),
      here: items.every(a => inChannel(a, ch)),
    }));
    return [
      ...places.filter(p => p.out).map(({ place }) => ({ ...place, head: 'Take out of', out: true })),
      ...places.filter(p => !p.here || !p.out).map(({ place, shared, here }) => ({ ...place, head: 'Add to', shared, here })),
    ];
  }

  // The places a search finds, best first, and then what can be made with that name.
  function found(items, q, projects = false) {
    const places = placesFor(items, projects);
    if (!q) return places;
    const low = q.toLowerCase();
    const rank = ({ name }) => {
      const n = name.toLowerCase();
      return n.startsWith(low) ? 0 : n.split(/[\s/]+/).some(word => word.startsWith(low)) ? 1 : n.includes(low) ? 2 : 3;
    };
    const hits = places.filter(p => rank(p) < 3).sort((a, b) => rank(a) - rank(b));
    if (places.some(p => p.name.toLowerCase() === low)) return hits;
    const make = (way, what) => ({ make: true, way, name: q, what });
    return [...hits, ...(projects ? [make('cowork', 'Cowork project')] : nounFor(items) === 'artifact' ? [make('folder', 'folder')]
      : [make('project', 'project'), ...(noSections() ? [] : [make('sidebar', 'section')])])];
  }

  // One place as the picker lists it. `tagged` says so of a section, and `key` is the key that picks it.
  function opHtml(p, n, { on = false, tagged = false, key = '' } = {}) {
    return `<button type="button" class="op${on ? ' hi' : ''}" role="option" id="op-${n}" data-n="${n}" tabindex="-1" aria-selected="${on}"${p.here ? ' disabled' : ''}>`
      + `${key ? `<kbd>${key}</kbd>` : ''}${p.make ? icon('plus') : ''}<span class="cut">${p.make ? `New ${p.what} “${esc(p.name)}”` : esc(p.name)}</span>`
      + `${p.here ? '<span class="muted small">Already there</span>' : p.out ? '<span class="muted small">Take out</span>' : p.make && ['project', 'cowork'].includes(p.way) ? '<span class="muted small">Private</span>' : tagged && !p.make && p.way === 'sidebar' ? '<span class="muted small">Section</span>' : ''}`
      + `${p.shared ? icon('shared', 'Shared, asks first') : ''}${on ? '<kbd>Enter</kbd>' : ''}</button>`;
  }

  function askHtml(p, items) {
    const n = items.length;
    const noun = nounFor(items);
    return `<b>“${esc(p.name)}” is shared</b><p class="warn" data-f="sharedwarn">Others in your organization may be able to see ${n === 1 ? `this ${noun}` : `these ${n} ${noun}s`} once ${n === 1 ? 'it’s' : 'they’re'} in it.</p>`
      + `<div><button type="button" class="soft" data-act="back">Back</button><button type="button" class="primary" data-act="yes">${p.way === 'cowork' ? 'Add' : 'Move'} to shared project</button></div>`;
  }

  // Files these in a place the picker lists, or makes it first. A change before
  // this one may have made it by then, and a second one with the name is no use.
  function fileIn(p, items) {
    assert(p && !p.here, 'a move needs a place to go');
    if (p.way === 'cowork') return projectJob(p, items);
    const chosen = p.way === 'sidebar' && p.id === null ? items.filter(sectionOf) : items;
    const made = () => placesFor(items).find(x => x.way === p.way && x.id !== null && x.name.toLowerCase() === p.name.toLowerCase())?.id;
    const create = {
      project: async () => (await createProject(p.name, true)).uuid,
      folder: async () => (await createFolder(p.name)).id,
      sidebar: async () => `cg-${crypto.randomUUID()}`, // claude.ai has it once something is in it
    }[p.way];
    const make = p.make && (async () => made() || create());
    return fileJob(p.way, chosen.map(c => ({ c, to: p.make ? undefined : p.id })), { name: p.name, make });
  }

  function choose$1(p, sure = false) {
    if (p.shared && !sure) {
      open.ask = p;
      return draw$1();
    }
    const { items } = open;
    leave$1();
    later(fileIn(p, items), items);
  }

  function back() {
    open.ask = null;
    draw$1();
    field$1().focus({ preventScroll: true });
  }

  function leave$1() {
    const { row } = open;
    closePicker();
    focusRow(row);
  }

  function field$1() {
    return ui.picker.querySelector('input');
  }

  function draw$1() {
    const { items, projects, q, at, ask } = open;
    const places = open.shown = found(items, q, projects);
    const ops = ui.picker.querySelector('.ops');
    const askBox = ui.picker.querySelector('.ask');
    for (const el of ui.picker.children) el.hidden = (el === askBox) !== !!ask;
    if (ask) {
      askBox.innerHTML = askHtml(ask, items);
      return void askBox.querySelector('[data-act=back]').focus();
    }
    const before = (p, i) => {
      const last = places[i - 1];
      if (!q) return p.head === last?.head ? '' : `<div class="oh">${p.head}</div>`;
      return p.make && last && !last.make ? '<hr>' : '';
    };
    const notes = projects ? 'The project’s Claude gets access too, as when you add one in claude.ai.' + (S.projects.some(p => !p.archived) ? ' Other projects can’t hold artifacts: one shows there when a chat in the project was started with it.' : '')
      : nounFor(items) === 'chat' ? noSections() && `Sections can’t be picked. ${noSections()}`
      : S.folders.some(f => f.shared) && 'Shared folders aren’t listed: moving something there shares it, which claude.ai asks about first.';
    ops.innerHTML = places.map((p, i) => before(p, i) + opHtml(p, i, { on: i === at, tagged: !!q })).join('')
      + (notes && !q ? `<p class="muted small">${esc(notes)}</p>` : '');
    field$1().setAttribute('aria-activedescendant', at < 0 ? '' : `op-${at}`);
  }

  // Going through chats or artifacts one by one: each shows beside numbered
  // places, and a key files it in one and brings the next.


  const SLOTS = 9; // places with a number; 0 marks a chat to archive
  const KEY_GAP_MS = 300; // a second press that soon was meant for the item before

  // The items of the list showing that one can go through.
  function passable() {
    const shown = new Set(S.visible);
    return listItems().filter(c => shown.has(c.uuid) && movable(c));
  }

  // Starts at the first of these that hasn't been decided on yet. `ticked` says
  // that they're the selection, so the ones left over are selected again.
  function startPass(items, ticked) {
    assert(items.length > 0 && items.every(movable), 'a pass needs things to file');
    const order = new Map(S.visible.map((id, i) => [id, i]));
    const at = c => order.get(c.uuid) ?? order.size;
    items = items.toSorted((a, b) => at(a) - at(b));
    if (items.every(c => S.passed.has(c.uuid))) for (const c of items) S.passed.delete(c.uuid);
    const noun = nounFor(items);
    S.pass = {
      items, noun, ticked,
      i: items.findIndex(c => !S.passed.has(c.uuid)),
      out: new Map(), // id -> what was decided: { kind: 'file', name, job }, { kind: 'archive' } or { kind: 'leave' }
      steps: [],      // the decisions, for Undo: { i, was }, where `was` is the item's decision before
      slots: fullest(items),
      q: '', at: -1, shown: [], ask: null, drawn: '',
      time: 0,        // when the decision that led here was made, if one did
    };
    picksOf(items).clear();
    S.before = null;
    ui.app.classList.add('passing');
    ui.passbar.hidden = ui.file.hidden = false;
    ui.file.innerHTML = `<div class="ask" hidden></div>
    <div><input type="text" class="full" role="combobox" aria-expanded="true" aria-controls="slots" autocomplete="off" maxlength="200" aria-label="Move this ${noun} to" placeholder="Press a number, or type to find a place">
    <div class="slots" id="slots" role="listbox" aria-label="Places"></div>
    <div class="keys"><button type="button" class="soft" data-act="prev"><kbd>←</kbd> Back</button><button type="button" class="soft" data-act="leave">Leave it <kbd>→</kbd></button>
      <span class="grow"></span><button type="button" class="soft" data-act="undo-step">Undo <kbd>${UNDO_KEYS}</kbd></button></div></div>`;
    go(0);
  }

  // The places that get a number, by name: the ones with the most in them.
  // They keep it for the whole pass, so the fingers can learn them.
  function fullest(items) {
    const all = items[0].artifact ? S.artifacts : S.chats;
    const size = p => all.filter(c => WAYS[p.way].at(c) === p.id).length;
    return placesFor(items).filter(p => p.id !== null).map(p => ({ ...p, n: size(p) }))
      .sort((a, b) => a.here - b.here || (a.way === 'sidebar') - (b.way === 'sidebar') || b.n - a.n)
      .slice(0, SLOTS).sort((a, b) => a.way.localeCompare(b.way) || a.name.localeCompare(b.name)).map(p => p.id);
  }

  // Ends it. What was marked to archive is selected, to archive it all at once.
  function finishPass() {
    const p = S.pass;
    S.pass = null;
    ui.app.classList.remove('passing');
    ui.passbar.hidden = ui.file.hidden = true;
    closePreview();
    const decided = kind => p.items.map(current).filter(c => c && p.out.get(c.uuid)?.kind === kind);
    const marked = decided('archive');
    const picks = marked.length || !p.ticked ? marked : p.items.map(current).filter(c => c && !S.passed.has(c.uuid));
    picksOf(p.items).clear();
    for (const c of picks) picksOf(picks).add(c.uuid);
    renderAll();
    if (!p.out.size) return;
    // The line says how it went once the last ones are where they belong.
    later({
      doing: 'Finishing',
      items: [],
      run: async () => {
        const filed = decided('file');
        const failed = filed.filter(c => p.out.get(c.uuid).job.left.length);
        for (const c of failed) S.passed.delete(c.uuid); // they come up again
        const n = filed.length - failed.length;
        const one = marked.length === 1;
        return {
          text: [
            n ? `${plural(n, p.noun)} filed.` : marked.length ? '' : 'Nothing was changed.',
            marked.length ? `The ${one ? 'one' : marked.length} you marked ${one ? 'is' : 'are'} ticked: press Archive to archive ${one ? 'it' : 'them'}.` : '',
          ].filter(Boolean).join(' '),
          quiet: !n,
          more: n ? 'Undo the last one' : '',
        };
      },
    });
  }

  // Draws how far it is, and the list, which is drawn again after every change.
  function renderPass() {
    const p = S.pass;
    if (!item()) return go(0); // it's gone from claude.ai meanwhile
    const n = p.items.length;
    const going = onTheWay();
    const rows = p.items.map(current).map((c, i) => c && { c, i, o: p.out.get(c.uuid), going: going.get(c.uuid)?.to }).filter(Boolean);
    for (const r of rows) r.failed = r.o?.kind === 'file' && !r.going && r.o.job.left.length > 0;
    const count = kind => rows.filter(r => r.o?.kind === kind && !r.failed).length;
    const failed = rows.filter(r => r.failed).length;
    const passed = p.items.filter(c => S.passed.has(c.uuid)).length;
    ui.passbar.innerHTML = `<div><b>One by one</b><span class="muted">${p.i + 1} of ${n}</span><span class="grow"></span><button type="button" class="soft" data-act="finish">Finish <kbd>Esc</kbd></button></div>`
      + `<div class="track" role="progressbar" aria-label="Gone through" aria-valuenow="${passed}" aria-valuemax="${n}"><i style="width:${(100 * passed) / n}%"></i></div>`
      + `<div class="muted small">${[`${count('file')} filed`, p.noun === 'chat' && `${count('archive')} to archive at the end`, `${count('leave')} left as ${count('leave') === 1 ? 'it is' : 'they are'}`, failed && `${failed} not moved`].filter(Boolean).join(', ')}</div>`;
    ui.main.dataset.list = 'pass';
    ui.list.innerHTML = rows.map(rowHtml$1).join('');
    renderSelection();
    draw();
  }

  function rowHtml$1({ c, i, o, going, failed }) {
    const [sign, words] = !o ? ['', going || fmtDay(c.updated_at)] : failed ? ['alert', 'Not moved']
      : { file: [going ? '' : 'check', going || o.name], archive: ['archived', 'To archive'], leave: ['', 'Left as it is'] }[o.kind];
    return `<div class="row${i === S.pass.i ? ' cur' : S.passed.has(c.uuid) ? ' was' : ''}${failed ? ' failed' : ''}" data-id="${esc(c.uuid)}" tabindex="-1"><span class="tick">${sign && icon(sign)}</span><span></span>`
      + `<span class="title"><span class="t" title="${esc(title(c))}">${esc(title(c))}</span></span><span class="cell cut" title="${esc(words)}">${esc(words)}</span></div>`;
  }

  // Goes to the item `by` places on, over any that are gone. After the last one it's over.
  function go(by) {
    const p = S.pass;
    let i = p.i + by;
    while (p.items[i] && !current(p.items[i])) i += by < 0 ? -1 : 1;
    if (i >= p.items.length) return finishPass();
    if (i < 0) return;
    Object.assign(p, { i, q: '', at: -1, ask: null, time: 0 });
    field().value = '';
    renderList();
    ui.list.querySelector('.row.cur').scrollIntoView({ block: 'nearest' });
    openPreview(p.items[i].uuid);
    readAhead(p.items[i + 1]?.uuid);
    field().focus({ preventScroll: true });
  }

  function field() {
    return ui.file.querySelector('input');
  }

  function item() {
    return current(S.pass.items[S.pass.i]);
  }

  // The places under the item: the numbered ones, or what a search finds.
  function draw() {
    const p = S.pass;
    const [askBox, main] = ui.file.children;
    askBox.hidden = !p.ask;
    main.hidden = !!p.ask;
    if (p.ask) {
      if (askBox.dataset.id === p.ask.id) return;
      askBox.dataset.id = p.ask.id;
      askBox.innerHTML = askHtml(p.ask, [item()]);
      return void askBox.querySelector('[data-act=back]').focus();
    }
    delete askBox.dataset.id;
    const places = placesFor([item()]).filter(x => p.q || x.id !== null);
    const fresh = places.map(x => x.id).filter(id => id !== null && !p.slots.includes(id)); // made during the pass
    p.slots.push(...fresh.slice(0, SLOTS - p.slots.length));
    p.shown = (p.q ? found([item()], p.q) : p.slots.map(id => places.find(x => x.id === id)).filter(Boolean))
      .map(x => ({ ...x, here: x.here && !onTheWay().has(item().uuid) })); // it may be leaving there
    const html = p.shown.map((x, n) => (p.q && x.make && n && !p.shown[n - 1].make ? '<hr>' : '')
        + opHtml(x, n, { on: n === p.at, tagged: true, key: p.q ? '' : p.slots.indexOf(x.id) + 1 })).join('')
      + (p.q || p.noun !== 'chat' ? '' : '<button type="button" class="op" data-act="archive" tabindex="-1"><kbd>0</kbd><span class="cut">Mark to archive</span></button>');
    // Most of the time nothing differs, and then the places under the pointer stay as they are.
    const box = main.querySelector('.slots');
    if (html !== p.drawn || !box.firstChild) box.innerHTML = html;
    p.drawn = html;
    box.classList.toggle('found', !!p.q);
    field().setAttribute('aria-activedescendant', p.at < 0 ? '' : `op-${p.at}`);
    main.querySelector('[data-act=prev]').disabled = p.i === 0;
    main.querySelector('[data-act=undo-step]').disabled = !p.steps.length;
  }

  function onPassInput() {
    const p = S.pass;
    p.q = field().value.trim();
    // Enter picks the first match, but never makes something new out of a typo.
    p.at = -1;
    draw();
    if (!p.q || !p.shown.length || p.shown[0].make || p.shown[0].here) return;
    p.at = 0;
    draw();
  }

  const ACTS = {
    finish: finishPass,
    prev: () => go(-1),
    leave,
    archive: () => decide({ kind: 'archive' }),
    'undo-step': undoStep,
    yes: () => choose(S.pass.ask, true),
    back() {
      S.pass.ask = null;
      draw();
      field().focus({ preventScroll: true });
    },
  };

  function onPassClick(e) {
    if (S.held) return; // everything is being read again
    const op = e.target.closest('.op[data-n]');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (e.detail > 1 && !['prev', 'leave', 'undo-step'].includes(act)) return; // the second half of a double click
    if (op) choose(S.pass.shown[Number(op.dataset.n)]);
    else if (act) ACTS[act]();
  }

  function onPassRow(id) {
    go(S.pass.items.findIndex(c => c.uuid === id) - S.pass.i);
  }

  function onPassKey(e) {
    if (S.held) return;
    const p = S.pass;
    const act = run => { e.preventDefault(); run(); };
    const ctrl = e.ctrlKey || e.metaKey;
    const arrow = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.key === 'Escape') return act(p.ask ? ACTS.back : p.q ? clear : finishPass);
    if (e.altKey) return;
    if (p.ask) { // its two buttons have keys of their own
      if (e.key === 'Enter' && e.repeat) e.preventDefault();
      return;
    }
    if (ctrl) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey && !p.q) act(undoStep);
      return;
    }
    if (p.q) {
      if (arrow) return act(() => mark(arrow));
      if (e.key === 'Enter' && e.target === field()) return act(() => { if (!e.repeat && p.at >= 0) choose(p.shown[p.at]); });
    } else {
      if (/^\d$/.test(e.key)) return act(() => { if (!e.repeat) press(Number(e.key)); });
      if (e.key === 'ArrowRight') return act(leave);
      if (e.key === 'ArrowLeft') return act(ACTS.prev);
      if (arrow) return act(() => ui.preview.querySelector('.pbody').scrollBy(0, arrow * 80));
    }
    if (e.key.length === 1 && e.key !== ' ') field().focus(); // typing lands in the field
  }

  function press(key) {
    const p = S.pass;
    if (Date.now() - p.time < KEY_GAP_MS) return;
    const place = key && p.shown.find(x => x.id === p.slots[key - 1]);
    if (place) choose(place);
    else if (!key && p.noun === 'chat') ACTS.archive();
  }

  function clear() {
    field().value = '';
    onPassInput();
    field().focus({ preventScroll: true });
  }

  function mark(by) {
    const p = S.pass;
    const n = p.shown.length;
    for (let k = 0, at = p.at; k < n; k++) {
      at = at < 0 && by < 0 ? n - 1 : (at + by + n) % n;
      if (!p.shown[at].here) { p.at = at; break; }
    }
    draw();
    ui.file.querySelector('.op.hi')?.scrollIntoView({ block: 'nearest' });
  }

  function choose(place, sure = false) {
    const p = S.pass;
    if (place.here) return leave();
    if (place.shared && !sure) {
      p.ask = place;
      return draw();
    }
    const job = fileIn(place, [item()]);
    later(job);
    decide({ kind: 'file', name: place.name, job });
  }

  // Going on from one that has been decided on leaves that as it is.
  function leave() {
    const p = S.pass;
    if (p.out.has(item().uuid)) go(1);
    else decide({ kind: 'leave' });
  }

  function decide(what) {
    const p = S.pass;
    const id = item().uuid;
    p.steps.push({ i: p.i, was: p.out.get(id) });
    p.out.set(id, what);
    S.passed.add(id);
    go(1);
    p.time = Date.now();
  }

  // Takes back the last decision, and shows that item again.
  function undoStep() {
    const p = S.pass;
    const step = p.steps.pop();
    if (!step) return;
    const id = p.items[step.i].uuid;
    const { job } = p.out.get(id);
    if (step.was) p.out.set(id, step.was);
    else {
      p.out.delete(id);
      S.passed.delete(id);
    }
    if (job) undoLast(job);
    p.i = step.i;
    go(0);
  }

  // Drawing the sidebar, the list and the line above it.


  // The buttons for each kind of item the list shows. What a narrow window leaves out is under More.
  const TOOLBAR = {
    chat: ['move', 'archive', 'delete', 'pin', 'rename', 'export', 'pass', 'more'],
    thread: ['resolve', 'reopen', 'delete', 'pin', 'rename', 'export', 'more'],
    artifact: ['move', 'project', 'duplicate', 'delete', 'pin', 'rename', 'pass', 'more'],
  };

  // The choices for "not used in", as days and words.
  const AGES = { 30: '30 days', 90: '90 days', 180: '6 months', 365: 'a year' };

  function renderAll() {
    renderSide();
    renderList();
  }

  const REST_MS = 600; // how long the pointer has to rest in the list before its rows may move
  let touched = 0;      // when it last did something there
  let waiting = 0;      // the timer, while changes wait for that
  const kept = new Map(); // the jobs that are over but whose rows aren't drawn again yet, by id

  function touchList() {
    touched = Date.now();
  }

  // Draws everything again after a change in the background. The list waits
  // until the pointer rests, so that no row moves away under a click. Until
  // then the rows of the job that's over stay as they were.
  function renderLater(job = null) {
    for (const c of job?.items || []) if (job.to) kept.set(c.uuid, job);
    clearTimeout(waiting);
    const wait = touched + REST_MS - Date.now();
    if (S.pass || wait <= 0) return renderAll();
    renderSide();
    renderSelection();
    waiting = setTimeout(renderLater, wait);
  }

  // The ones of these that can be selected now. What a change is on the way for
  // would go along with the next one, mostly unnoticed.
  function tickable(ids) {
    const going = onTheWay();
    return selectable(ids).filter(id => !going.has(id) && !kept.has(id));
  }

  // The sidebar has the places for what the open tab shows: chats and threads, or artifacts.
  function renderSide() {
    const arts = viewsArtifacts();
    ui.tabs.innerHTML = [
      ['chats', 'Chats', !arts, S.loading && !S.chats.length ? '' : S.chats.length],
      ['artifacts', 'Artifacts', arts, S.artifactsError || (S.loading && !S.artifacts.length) ? '' : unhidden(S.artifacts).length],
    ].map(([tab, name, on, n]) => `<button type="button" data-tab="${tab}" aria-pressed="${on}">${name} <span class="muted small">${n}</span></button>`).join('');
    const held = ui.side.contains(focused()) && focused().closest('.navrow')?.querySelector('.nav').dataset.view;
    ui.side.innerHTML = arts ? artifactPlaces() : chatPlaces();
    if (held) (ui.side.querySelector(`.nav[data-view="${CSS.escape(held)}"]`) || ui.app).focus({ preventScroll: true });
  }

  function focused() {
    return ui.app.getRootNode().activeElement;
  }

  function chatPlaces() {
    const count = test => S.chats.filter(test).length;
    const byName = shut => (a, b) => (shut(a) - shut(b)) || a.name.localeCompare(b.name);
    const perProject = new Map();
    for (const c of S.chats) perProject.set(c.project_uuid, (perProject.get(c.project_uuid) || 0) + 1);
    const channels = S.channels.length || S.channelsError
      ? navHead('Cowork projects', 'Import into Cowork, asks first', S.channels.length && ['newchannel', 'New Cowork project'])
        + unhidden([...S.channels]).sort(byName(closed)).map(ch => navItem(ch.id, ch.name, S.threadCounts.get(ch.id) ?? '', {
          menu: true, shut: closed(ch), marks: (ch.shared ? icon('shared', 'Shared') : '') + (ch.archived ? icon('archived', 'Archived') : ch.disabled ? icon('alert', 'Unavailable') : ''),
        })).join('')
        + navNote(S.channelsError && `Couldn't load Cowork projects. ${S.channelsError}`)
      : '';
    return navItem('all', 'All chats', S.chats.length) + navItem('none', 'No project', count(c => !c.project_uuid)) + navItem('pinned', 'Pinned', count(isPinned))
      + (S.sidebar.sections.length || S.sidebarError ? navHead('Sections', 'Move to section') : '')
      + S.sidebar.sections.map(s => navItem(s.id, s.name, count(c => sectionOf(c)?.id === s.id))).join('')
      + navNote(S.sidebarError && `Couldn't load the sections of claude.ai's sidebar. ${S.sidebarError}`)
      + navHead('Projects', 'Move to project', ['newproject', 'New project'])
      + unhidden([...S.projects]).sort(byName(p => p.archived)).map(p => navItem(p.uuid, p.name, perProject.get(p.uuid) || 0, {
        menu: true, shut: p.archived,
        marks: (p.is_private === false ? icon('shared', 'Shared') : '') + (p.moved_to ? icon('archived', 'Moved to Cowork') : p.archived ? icon('archived', 'Archived') : ''),
      })).join('')
      + channels;
  }

  function artifactPlaces() {
    if (S.artifactsError) return navHead('Artifacts') + navNote(`Couldn't load artifacts. ${S.artifactsError}`);
    const all = unhidden(S.artifacts);
    const count = test => all.filter(test).length;
    const types = new Map(all.map(a => [typeView(a), a.typeName]));
    const theirs = count(a => a.owner);
    return navHead('Artifacts', 'Artifacts', ['newartifact', 'New artifact'])
      + navItem('artifacts', 'All artifacts', all.length)
      + (S.folders ? navItem('artifacts:none', 'No folder', count(a => !a.folder && !a.owner)) : '')
      + navItem('artifacts:pinned', 'Pinned', count(isPinned))
      + (theirs ? navItem('artifacts:shared', 'Shared with you', theirs) : '')
      + navNote(S.sharedError && `Couldn't load the artifacts others shared with you. ${S.sharedError}`)
      + navNote(S.channelsRead && unreadChannels().length && `Couldn't read all of ${plural(unreadChannels().length, 'Cowork project')}, so some artifacts may not show their project.`)
      + (S.folders ? navHead('Folders', 'Move to folder', ['newfolder', 'New folder'])
        + unhidden(S.folders).map(f => navItem(folderView(f), f.path, count(a => a.folder === f.id), { menu: true, marks: f.shared ? icon('shared', 'Shared') : '' })).join('') : '')
      + (types.size ? navHead('Types') + [...types].sort((a, b) => a[1].localeCompare(b[1])).map(([view, name]) => navItem(view, name, count(a => typeView(a) === view))).join('') : '');
  }

  // A sidebar entry. One with a menu has a button for it, next to the count.
  function navItem(view, label, n, { menu = false, shut = false, marks = '' } = {}) {
    return `<div class="navrow"><button type="button" class="nav${S.view === view ? ' on' : ''}${shut ? ' closed' : ''}" data-view="${esc(view)}" title="${esc(label)}">`
      + `<span class="nl">${esc(label)}</span>${marks}<span class="nc">${n}</span></button>`
      + (menu ? `<button type="button" class="dots" data-act="placemenu" aria-haspopup="menu" aria-label="Actions for ${esc(label)}" title="Actions">${icon('more')}</button>` : '') + '</div>';
  }

  // A heading, what it says while something is dragged, and its New button: [action, label].
  function navHead(name, dragged = name, add = null) {
    return `<div class="navhead"><span data-dragged="${esc(dragged)}">${name}</span>`
      + `${add ? `<button type="button" data-act="${add[0]}" aria-label="${add[1]}">${icon('plus')}New</button>` : ''}</div>`;
  }

  function navNote(text) {
    return text ? `<p class="navnote">${esc(text)}</p>` : '';
  }

  function renderList() {
    clearTimeout(waiting);
    kept.clear();
    if (S.pass) return renderPass();
    const keepFocus = heldFocus();
    const ch = viewChannel();
    const kind = viewKind();
    const here = unhidden(listItems()).filter(inView);
    const q = S.query.trim().toLowerCase();
    const older = days => { const cutoff = Date.now() - days * 864e5; return c => Date.parse(c.updated_at) < cutoff; };
    const found = here.filter(c => !q || title(c).toLowerCase().includes(q));
    const rows = S.ageDays ? found.filter(older(S.ageDays)) : found;
    const sorter = SORTS[S.sort];
    assert(sorter, `unknown sort ${S.sort}`);
    rows.sort(sorter);
    const by = grouping();
    S.groups = by ? intoGroups(rows, by) : [];
    S.visible = (by ? S.groups.filter(g => g.open).flatMap(g => g.items) : rows).map(c => c.uuid);
    S.total = here.length;
    S.filtered = rows.length < here.length;

    ui.q.placeholder = `Search titles${placeName() ? ` in ${placeName()}` : ''}`;
    ui.age.innerHTML = '<option value="0">Used any time</option>'
      + Object.entries(AGES).map(([days, words]) => `<option value="${days}">Not used in ${words} (${found.filter(older(days)).length})</option>`).join('');
    ui.age.value = String(S.ageDays);
    ui.age.parentElement.classList.toggle('set', S.ageDays > 0);
    ui.noage.hidden = !S.ageDays;
    ui.sort.value = S.sort;
    if (ui.group.dataset.kind !== kind) {
      ui.group.dataset.kind = kind;
      ui.group.innerHTML = Object.entries({ '': 'No groups', ...GROUPINGS[kind] }).map(([way, name]) => `<option value="${way}">${name}</option>`).join('');
    }
    ui.group.value = by;

    // Under a project's own heading or entry, a column for the project says nothing.
    const plain = kind === 'chat' && (by === 'project' || !!viewProject());
    ui.main.dataset.list = plain ? 'plain' : kind;
    const empty = S.loading || (ch && S.threadsLoading) ? 'Loading…'
      : S.filtered ? `No ${kind}s match. Search looks at titles, not at what’s in them.`
      : S.view === 'none' ? 'Every chat is in a project.'
      : S.view === 'artifacts:none' ? 'Every artifact of yours is in a folder.'
      : !ch ? `No ${kind}s here.`
      : S.threadsError ? `Couldn't load its threads. ${S.threadsError}`
      : 'This Cowork project has no threads.' + (closed(ch) ? '' : ' To import chats into it, drag them onto it in the sidebar, or right-click them.');
    const draw = plain ? c => rowHtml(c, false) : c => rowHtml(c, true);
    ui.list.innerHTML = rows.length ? (by ? S.groups.map(g => groupHtml(g, draw)) : rows.map(draw)).join('') : `<p class="empty">${esc(empty)}</p>`;
    renderSelection();
    keepFocus();
  }

  // What puts the keyboard back where it is in the list once that's drawn
  // again: on the same row or heading, or on the row that took its place. An
  // item that's in several groups has a row in each.
  function heldFocus() {
    const el = ui.list.contains(focused()) && focused();
    const row = el && el.closest('.row');
    const group = el && groupOf(el);
    if (!row && !group) return () => {};
    const rows = () => [...ui.list.querySelectorAll('.row')];
    const key = r => JSON.stringify([groupOf(r), r.dataset.id]);
    const keys = rows().map(key);
    const at = row && rows().indexOf(row);
    const control = el === row || !row ? '' : el.matches('[data-pick]') ? '[data-pick]' : el.matches('.open') ? '.open' : `[data-act=${el.dataset.act}]`;
    return () => {
      const there = new Map(rows().map(r => [key(r), r]));
      const nearest = () => there.get([...keys.slice(at), ...keys.slice(0, at).reverse()].find(k => there.has(k)));
      const now = row ? there.get(keys[at]) || rows().find(r => r.dataset.id === row.dataset.id) || nearest()
        : ui.list.querySelector(`${groupSelector(group)} .ghead button`);
      (control && now?.querySelector(control) || now || ui.app).focus({ preventScroll: true });
    };
  }

  // Whether an item belongs in the open sidebar entry.
  function inView(c) {
    if (viewChannel()) return true; // S.threads holds only the open Cowork project's threads
    switch (S.view) {
      case 'all': case 'artifacts': return true;
      case 'none': return !c.project_uuid;
      case 'pinned': case 'artifacts:pinned': return isPinned(c);
      case 'artifacts:none': return !c.folder && !c.owner;
      case 'artifacts:shared': return !!c.owner;
      default:
        if (viewFolder()) return c.folder === viewFolder().id;
        if (c.artifact) return typeView(c) === S.view;
        if (sectionById(S.view)) return sectionOf(c)?.id === S.view;
        return c.project_uuid === S.view;
    }
  }

  // The name of the open project, Cowork project, folder or section.
  function placeName() {
    return (viewProject() || viewChannel() || sectionById(S.view))?.name || viewFolder()?.path || '';
  }

  // The rows in their groups, which go by rank and then by name. An artifact
  // that's in several projects is in the group of each.
  function intoGroups(rows, by) {
    const groups = new Map();
    for (const c of rows) {
      for (const g of groupsOf(c, by)) {
        if (!groups.has(g.id)) groups.set(g.id, { rank: 0, ...g, open: !S.collapsed.has(groupKey(g.id)), items: [] });
        groups.get(g.id).items.push(c);
      }
    }
    return [...groups.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  }

  // The groups an item is in, each { id, name, rank, tag }. The last two are optional.
  function groupsOf(c, by) {
    const none = name => [{ id: 'none', name, rank: Infinity }];
    switch (by) {
      case 'used': return [timeGroup(c.updated_at)];
      case 'created': return [timeGroup(c.created_at)];
      case 'project': {
        if (!c.artifact) return c.project_uuid ? [{ id: c.project_uuid, name: projectName(c) }] : none('No project');
        const projects = projectsOf(c).map(p => ({ id: p.id, name: p.name, tag: p.kind === 'Cowork project' ? 'Cowork' : '' }));
        return projects.length ? projects : none('No project found');
      }
      case 'section': {
        const section = sectionOf(c);
        return section ? [{ ...section, rank: S.sidebar.sections.indexOf(section) }] : none('No section');
      }
      case 'status': {
        const known = Object.keys(THREAD_STATUS).indexOf(c.status);
        return [{ id: c.status, name: threadStatus(c) || 'Idle', rank: known < 0 ? Infinity : known }];
      }
      case 'type': return [{ id: c.type, name: c.typeName }];
      case 'folder': return folderOf(c) ? [{ id: c.folder, name: folderOf(c).path, tag: folderOf(c).shared ? 'Shared' : '' }] : none('No folder');
      case 'person': return [c.thread ? starterGroup(c) : sharerGroup(c)];
      case 'access': return [accessGroup(c)];
      default: return assert(false, `unknown grouping ${by}`);
    }
  }

  // Today, yesterday, the 7 or 30 days before today, or else the month. The
  // newest comes first, except with the least recently used sorted first.
  function timeGroup(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return { id: 'none', name: 'No date', rank: Infinity };
    const now = new Date();
    const daysAgo = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
    const recent = [[0, 'Today'], [1, 'Yesterday'], [7, 'Previous 7 days'], [30, 'Previous 30 days']].find(([n]) => date >= daysAgo(n));
    const start = recent ? daysAgo(recent[0]) : new Date(date.getFullYear(), date.getMonth(), 1);
    return {
      id: recent ? `days-${recent[0]}` : `month-${date.getFullYear()}-${date.getMonth() + 1}`,
      name: recent ? recent[1] : MONTH.format(date),
      rank: S.sort === 'oldest' ? start.getTime() : -start.getTime(),
    };
  }

  function starterGroup(t) {
    if (!t.author) return { id: 'claude', name: 'Claude', rank: 2 };
    if (t.author === viewChannel().me) return { id: 'me', name: 'You', rank: -1 };
    const name = S.people.get(t.author);
    return name ? { id: t.author, name } : { id: 'other', name: 'Another member', rank: 1 };
  }

  function sharerGroup(a) {
    if (a.owner) return a.owner.name ? { id: a.owner.id, name: a.owner.name } : { id: 'other', name: 'Someone else', rank: 1 };
    return isShared(a) ? { id: 'me', name: 'You', rank: 2 } : { id: 'none', name: 'Not shared', rank: 3 };
  }

  function accessGroup(a) {
    if (a.audience === 'owner') {
      return folderOf(a)?.shared ? { id: 'folder', name: 'People who can open its folder', rank: 3 } : { id: 'owner', name: 'Only you', rank: 4 };
    }
    const names = { public: 'Anyone with the link', org: 'Your organization', users: 'Specific people' };
    const known = Object.keys(names).indexOf(a.audience);
    return known < 0 ? { id: 'shared', name: 'Shared', rank: 3 } : { id: a.audience, name: names[a.audience], rank: known };
  }

  // A closed group shows when its newest item was used and a few titles, so it
  // says what's in it. Its box selects all of it, open or closed.
  function groupHtml(g, draw) {
    const newest = g.items.reduce((a, b) => (a.updated_at > b.updated_at ? a : b));
    return `<div class="group" data-group="${esc(g.id)}"><h3 class="ghead">`
      + `<label class="tick"><input type="checkbox" data-pick="group" aria-label="Select all in ${esc(g.name)}"${selectable(g.items.map(c => c.uuid)).length ? '' : ' disabled'}></label>`
      + `<button type="button" aria-expanded="${g.open}">${icon('down')}<span class="gname">${esc(g.name)}</span>`
      + `${g.tag === 'Shared' ? icon('shared', 'Shared') : g.tag ? `<span class="tag">${esc(g.tag)}</span>` : ''}<span class="nc">${g.items.length}</span>`
      + `<span class="peek muted small cut">${g.open ? '' : g.items.slice(0, 3).map(c => esc(title(c))).join(' · ')}</span>`
      + `${g.open ? '' : `<span class="muted small">${esc(fmtDay(newest.updated_at))}</span>`}</button></h3>`
      + `${g.open ? g.items.map(draw).join('') : ''}</div>`;
  }

  function rowHtml(c, withPlace) {
    const t = title(c);
    const date = S.sort === 'created' ? c.created_at : c.updated_at;
    const section = sectionOf(c) && grouping() !== 'section' ? `<span class="sec" title="Section">${esc(sectionOf(c).name)}</span>` : '';
    const where = esc(placeText(c));
    const mover = (cls, label) => `<button type="button" class="${cls}" data-act="place" aria-haspopup="dialog" title="${where || 'Move to…'}" aria-label="${where ? `${where}. ` : ''}Move ${esc(t)} to…">${label}</button>`;
    const place = !withPlace ? '' : movable(c) ? mover('cell pull place', `<span class="pl cut">${where}</span><span class="hint cut">Move to…</span>${icon('down')}`)
      : `<span class="cell pull place" title="${where}"><span class="pl cut">${where}</span></span>`;
    const access = c.artifact && accessText(c);
    // Threads and other people's artifacts can't be moved, so they don't drag.
    return `<div class="row${S.previewId === c.uuid ? ' cur' : ''}${c.unread ? ' unread' : ''}" data-id="${esc(c.uuid)}" tabindex="-1" draggable="${!c.thread && !c.owner}">`
      + (c.owner ? '<span class="tick" title="Only its owner can change it"></span>' : `<label class="tick"><input type="checkbox" data-pick="row" aria-label="Select ${esc(t)}"></label>`)
      + `<span class="mark">${c.unread ? icon('dot', 'Unread', 'dot') : isPinned(c) ? icon('star', 'Pinned', 'star') : ''}</span>`
      + `<span class="title"><span class="t" title="${esc(t)}">${esc(t)}</span>${section}</span>`
      + (c.artifact ? `<span class="cell cut c-type">${esc(c.typeName)}</span>${place}${projectsHtml(c)}`
        + `<span class="cell cut c-open${c.audience === 'public' && !c.owner ? ' open-to-all' : ''}" title="${esc(access)}">${esc(access)}</span>` : place)
      + `<span class="cell cut date" title="${esc(fmtDate(date))}">${esc(fmtDay(date))}</span>`
      + `<span class="acts">${withPlace ? '' : mover('mv', 'Move to…')}<a class="btn open" href="${esc(itemPath(c))}" target="_blank" rel="noopener" draggable="false" title="Open in a new tab" aria-label="Open ${esc(t)} in a new tab">${icon('out')}</a>`
      + `<button type="button" data-act="rowmenu" aria-haspopup="menu" title="Actions" aria-label="Actions for ${esc(t)}">${icon('more')}</button></span></div>`;
  }

  // The projects an artifact is in, as its row shows them. It's also the button to add it to others.
  function projectsHtml(a) {
    const projects = projectsOf(a);
    const names = `<span class="pl cut">${projects.map(p => `<span title="${p.kind}">${esc(p.name)}</span>`).join(', ')}</span>`;
    const all = esc(projects.map(p => p.name).join(', '));
    if (!addable(a)) return `<span class="cell pull c-proj" title="${all}">${names}</span>`;
    return `<button type="button" class="cell pull c-proj" data-act="project" aria-haspopup="dialog" title="${all || 'Add to project…'}" aria-label="${all ? `In ${all}. ` : ''}Add ${esc(title(a))} to a project…">`
      + `${names}<span class="hint cut">Add to…</span>${icon('down')}</button>`;
  }

  // Shows them in a row that's drawn already.
  function showProjects(cell, a) {
    const focus = cell === focused();
    cell.outerHTML = projectsHtml(a);
    if (focus) ui.list.querySelector(`.row[data-id="${CSS.escape(a.uuid)}"] .c-proj`).focus({ preventScroll: true });
  }

  // What depends on the selection: the ticks, and the line above the list.
  function renderSelection() {
    const going = new Map([...kept, ...onTheWay()]);
    for (const row of ui.list.querySelectorAll('.row')) {
      const on = picked().has(row.dataset.id);
      row.classList.toggle('sel', on);
      const job = going.get(row.dataset.id);
      row.classList.toggle('going', !!job);
      for (const cell of row.querySelectorAll('[data-to]')) cell.removeAttribute('data-to');
      if (job) row.querySelector(job.cell || '.place, .mv')?.setAttribute('data-to', job.to);
      const box = row.querySelector('[data-pick]');
      if (box) Object.assign(box, { checked: on, disabled: !!job && !on });
    }
    const setBox = (box, ids) => {
      const on = ids.filter(id => picked().has(id)).length;
      box.checked = on > 0 && on === ids.length;
      box.indeterminate = on > 0 && on < ids.length;
      return on;
    };
    for (const box of ui.list.querySelectorAll('[data-pick=group]')) {
      const g = S.groups.find(x => x.id === box.closest('.group').dataset.group);
      setBox(box, tickable(g.items.map(c => c.uuid)));
    }
    const n = picked().size;
    const kind = viewKind();
    const visible = new Set(S.visible);
    const mine = selectable([...visible]).length;
    const shown = tickable([...visible]);
    const hidden = [...picked()].filter(id => !visible.has(id)).length;
    setBox(ui.all, shown);
    if (n && !ui.all.checked) ui.all.indeterminate = true;
    const theirs = mine < visible.size;
    ui.allLabel.textContent = theirs && !mine ? 'View only' : `Select all ${shown.length}${theirs ? ' of yours' : ''}`;
    ui.count.textContent = n ? `${n} selected${hidden ? ` (${hidden} not shown)` : ''}` : '';
    ui.total.textContent = `of ${S.total}`;
    ui.foldall.textContent = S.groups.some(g => g.open) ? 'Close all groups' : 'Open all groups';
    const place = viewProject() || viewChannel() ? 'Project' : viewFolder() ? 'Folder' : '';
    ui.placeacts.textContent = `${place} actions`;
    ui.back.textContent = S.before ? `Back to ${S.before.size}` : '';
    const through = n ? [] : passable();
    const begun = through.filter(c => S.passed.has(c.uuid)).length;
    ui.onebyone.textContent = `${begun && begun < through.length ? 'Continue' : 'Go through'} one by one`;
    ui.cols.innerHTML = columns().map(([name, cls]) => `<span${cls ? ` class="${cls}"` : ''}>${name}</span>`).join('');

    const items = pickedItems();
    const acts = n ? TOOLBAR[kind].filter(act => (act === 'project' ? items.every(addable) : !['move', 'pass'].includes(act) || items.every(movable))) : [];
    const off = {
      resolve: !items.some(resolvable), reopen: !items.some(isResolved), rename: n !== 1, pass: n < 2,
      pin: kind === 'thread' && !!S.sidebarError,
    };
    const many = n > 1 ? ` ${n}` : '';
    const words = { pin: n ? pinLabel(items) : 'Pin', archive: `Archive${many}…`, delete: `Delete${many}…` };
    for (const btn of ui.selbar.querySelectorAll('.verb')) {
      const { act } = btn.dataset;
      btn.hidden = !acts.includes(act);
      btn.disabled = S.held || !!off[act];
      if (words[act]) btn.textContent = words[act];
    }
    const show = {
      allLabel: !n, count: n, clear: n, total: !n && S.filtered, showall: !n && S.filtered, back: S.before,
      foldall: !n && S.groups.length, onebyone: through.length > 1, placeacts: !n && place, cols: !n,
    };
    for (const [el, on] of Object.entries(show)) ui[el].hidden = !on;
    ui.all.disabled = S.held || !shown.length;
    ui.onebyone.disabled = S.held;
    ui.reload.disabled = ui.org.disabled = S.held || S.busy;
    holdLine();
    fitHeadings();
  }

  // Leaves the columns without headings where what's beside them takes the room.
  function fitHeadings() {
    ui.cols.classList.remove('off');
    ui.cols.classList.toggle('off', ui.selbar.scrollWidth > ui.selbar.clientWidth + 1);
  }

  // The headings of the list's columns, each with the class that folds it away.
  function columns() {
    const date = [S.sort === 'created' ? 'Created' : 'Last used'];
    const kind = viewKind();
    if (kind === 'artifact') return [['Type', 'c-type'], ['Folder'], ['Project', 'c-proj'], ['Can open it', 'c-open'], date, ['']];
    if (kind === 'thread') return [['Status'], date, ['']];
    return ui.main.dataset.list === 'plain' ? [date, ['']] : [['Project'], date, ['']];
  }

  // What's being loaded, or when that was done. Only the last is left out of a narrow window.
  function setStatus(text, done = false) {
    ui.status.textContent = text;
    ui.status.classList.toggle('done', done);
  }

  function showBanner(text) {
    ui.banner.textContent = text;
    ui.banner.hidden = false;
  }

  function hideBanner() {
    ui.banner.hidden = true;
  }

  // The line under the list. Changes run there one after the other while the
  // person goes on working, each ending in a result and, where claude.ai has a
  // way back, an Undo.


  // Jobs that wait for their turn, and the one that's running. A job is
  // {
  //   doing   what it does, as "Moving 4 chats to “Garden”"
  //   items   what it changes
  //   to      what their rows say meanwhile, as "→ Garden"
  //   cell    the selector of the cell that says it, if it isn't the one for where they are
  //   kind    what it changes about them: a later job of the kind can solve this one's problem
  //   keep    whether they stay selected
  //   of      the job it tries again, if it does that
  //   undoes  the change it undoes, if it does that
  //   left    once it's over, the items it or the last try didn't change
  //   run     does it, with the progress it's given, and answers a result
  // }
  // and a result is, all of it optional,
  // {
  //   text     what was done, or with `quiet` why nothing was
  //   left     the items that aren't changed
  //   stopped  whether the person stopped it; what's left is selected again
  //   ticks    other items to select again
  //   problem  { text, html, again }: what went wrong, more about it, and a function that makes the job to try again
  //   undo     { job }, a function that makes the job to put it back, or { cant }, why there's none
  //   more     the words on the button that undoes the change before it, when it has no undo of its own
  // }
  //
  // S.undo has the changes that can be undone, the last one last. Each is there
  // from the moment it's asked for, so that Undo never reaches past it to an
  // older one:
  // {
  //   of, items  the job it came from, or the one that job tried again, and what that changes
  //   job, cant  as in the result's undo, once the change is made
  //   ticked     what to select again
  //   taken      whether an undo of it is on the way
  // }
  const queue = [];
  let running = null;
  let idle = Promise.resolve(); // settles once nothing is running or waiting
  // Changes claude.ai has accepted, which its next list of chats has to show:
  // '<kind>:<chat id>' -> { kind, c, holds, wrong }.
  const unchecked = new Map();

  // Runs a job once the ones before it are done. What it was asked for leaves
  // the selection at once, so the next ones can be picked. `asked` can hold
  // items that already are as the job would make them.
  function later(job, asked = job.items) {
    const picks = asked.length ? picksOf(asked) : null;
    job.ticked = job.keep ? [] : asked.filter(c => picks.delete(c.uuid));
    if (job.items.length && !job.undoes) S.undo.push(job.change = { of: job.of || job, items: job.items });
    S.before = null;
    queue.push(job);
    if (!S.busy) idle = work();
    renderSelection();
    renderLine();
  }

  function whenIdle() {
    return idle;
  }

  // The jobs that items are on their way in, by id. Their rows say so.
  function onTheWay() {
    return new Map([running, ...queue].filter(Boolean).flatMap(job => job.items.map(c => [c.uuid, job])));
  }

  // Undoes the last change, or else the one a job made. One that's still on its
  // way is undone once it's made.
  function undoLast(job = null) {
    const change = S.undo.findLast(u => !u.taken && (!job || u.of === job));
    if (change) return undo(change);
    if (!job) return;
    S.problems = S.problems.filter(p => p.of !== job);
    renderLine();
  }

  function undo(change) {
    assert(S.undo.includes(change) && !change.taken, 'a change is undone once');
    change.taken = true;
    S.problems = S.problems.filter(p => p.undoes !== change);
    later({
      doing: 'Undoing the last change',
      items: change.items,
      kind: change.of?.kind,
      to: 'Undoing…',
      cell: change.of?.cell,
      undoes: change,
      run: async progress => {
        const more = 'Undo one more';
        if (change.of) S.problems = S.problems.filter(p => p.of !== change.of); // what it didn't change isn't wanted now either
        if (!change.job) return { text: change.cant || 'Nothing was changed, so there’s nothing to undo.', quiet: true, more };
        const result = await change.job().run(progress);
        const { left = [], quiet } = result;
        for (const c of change.items) S.passed.delete(c.uuid); // going through them one by one shows them again
        return { ...result, undo: null, more: left.length ? 'Undo the rest' : more, ticks: quiet ? [] : change.ticked.filter(c => !left.some(x => x.uuid === c.uuid)) };
      },
    }, []);
  }

  // Notes that the last change is one Undo can't take back, and why.
  function noUndo(why) {
    S.undo.push({ items: [], cant: why });
    S.result = null; // that's of the change before it
    renderLine();
  }

  function forget(change) {
    S.undo = S.undo.filter(u => u !== change);
  }

  // Has claude.ai's next list of chats checked for a change it accepted.
  // `holds` tells whether a chat as listed has it, and `wrong` words what's
  // wrong with the ones that don't. A change that isn't `worth` reading the
  // list for only takes the place of an earlier one that is.
  function expect(kind, chats, holds, wrong, worth = true) {
    for (const c of chats) {
      const key = `${kind}:${c.uuid}`;
      if (worth || unchecked.has(key)) unchecked.set(key, { kind, c, holds, wrong });
    }
  }

  // Compares a fresh list of chats with the changes made since the last one.
  function checkChanges() {
    const wrong = [...unchecked.values()].filter(({ c, holds }) => !holds(chatById(c.uuid)));
    unchecked.clear();
    for (const words of new Set(wrong.map(x => x.wrong))) {
      const group = wrong.filter(x => x.wrong === words);
      const items = group.map(x => x.c);
      addProblem({ text: `${plural(items.length, 'chat')} ${words}.`, html: whyHtml(items.map(item => ({ item }))), kind: group[0].kind, items });
    }
    return wrong.length;
  }

  // Reads the chats again once things have been quiet for a moment, to check
  // what was done. A change made meanwhile makes the answer out of date, and
  // then the check after that one covers both.
  async function checkSoon(wait = CHECK_DELAY_MS) {
    if (!unchecked.size) return;
    const { changes } = S;
    const stale = () => changes !== S.changes;
    await sleep(wait);
    try {
      if (stale()) return;
      const chats = await fetchChats(S.org, () => { if (stale()) throw new Error('out of date'); });
      while (S.drag && !stale()) await sleep(100); // showing it can move rows
      if (stale()) return;
      S.problems = S.problems.filter(p => !p.retry);
      // Most of the time nothing differs, and then the rows under the pointer stay as they are.
      const same = JSON.stringify(chats) === JSON.stringify(S.chats);
      useChats(chats);
      if (!same) renderLater();
      renderSelection();
      renderLine();
      refreshPreview();
    } catch (e) {
      if (stale()) return;
      S.problems = S.problems.filter(p => !p.retry);
      addProblem({ text: `Couldn’t check the last changes with claude.ai’s list. ${e.message}`, retry: () => checkSoon(0) });
    }
  }

  // Adds something that went wrong: { text, html, again } as in a result, with
  // the items it's about and what kind of change they still need. `retry` is
  // for one that isn't about a job.
  function addProblem(problem) {
    S.problems.push(problem);
    renderLine();
  }

  // What went wrong with each of these: [{ item, error }], where the error is optional.
  function whyHtml(failures) {
    return `<ul class="titles why">${failures.map(({ item, error }) => `<li><span class="cut" title="${esc(title(item))}">${esc(title(item))}</span> `
    + `${error ? `<span class="muted small">${esc(error.message)}</span>` : ''}</li>`).join('')}</ul>`;
  }

  // Forgets everything about the account that was open.
  function resetLine() {
    assert(!S.busy, 'the account can’t change while a change is running');
    S.undo = [];
    S.problems = [];
    S.result = null;
    unchecked.clear();
    renderLine();
  }

  function onLineClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const i = Number(btn.closest('[data-i]')?.dataset.i);
    const problem = S.problems[i];
    switch (btn.dataset.act) {
      case 'undo': undo(S.result.change); break;
      case 'stop': running?.progress.stop(); return refocus(); // it's disabled now
      case 'hide-result': S.result = null; break;
      case 'why': return void guard(() => tell(problem.text, problem.html));
      case 'select':
        S.before = picksOf(problem.items).size ? new Set(picksOf(problem.items)) : null;
        picksOf(problem.items).clear();
        tick(problem.items);
        renderSelection();
        break;
      case 'hide-problem':
        S.problems.splice(i, 1);
        if (problem.undoes) forget(problem.undoes); // or Undo would try this one again, and never the ones before it
        break;
      case 'again':
        S.problems.splice(i, 1);
        if (problem.undoes) undo(problem.undoes);
        else if (problem.again) later({ ...problem.again(), of: problem.of });
        else problem.retry();
        break;
      default: assert(false, `unknown action ${btn.dataset.act}`);
    }
    renderLine();
    if (!ui.app.getRootNode().activeElement) refocus();
  }

  async function work() {
    S.busy = true;
    while (queue.length) {
      const job = running = queue.shift();
      job.progress = progressInLine();
      S.changes++;
      renderLine();
      let result;
      try {
        result = await job.run(job.progress);
      } catch (e) {
        result = { left: job.items, problem: { text: `${job.doing} didn’t work. ${e.message}`, again: () => ({ ...job }) } };
      }
      while (S.drag) await sleep(100); // showing it can move rows
      running = null;
      settle(job, result);
    }
    S.busy = false;
    renderSelection();
    renderLine();
    checkSoon();
  }

  function settle(job, { text = '', quiet = false, left = [], stopped = false, ticks = [], problem = null, undo = null, more = '' }) {
    const out = new Set(left.map(c => c.uuid));
    const of = job.of || job;
    const { change, undoes } = job;
    of.left = left;
    if (undo) Object.assign(change, undo, { ticked: job.ticked.filter(c => !out.has(c.uuid)) });
    else if (change) forget(change); // it changed nothing
    if (undoes) {
      undoes.taken = false;
      if (!left.length) forget(undoes);
    }
    S.result = text ? { text, quiet, undo: undo?.job ? 'Undo' : more, change: undo?.job ? change : S.undo.findLast(u => !u.taken) } : null;
    dropSolved(job, out);
    if (problem) S.problems.push({ ...problem, of, undoes, kind: job.kind, items: left.length ? left : null });
    // Only after the person pressed Stop or Undo, and not once they've started on
    // another selection: it could go along with that unnoticed.
    const again = stopped ? job.ticked.filter(c => out.has(c.uuid)) : ticks;
    if (again.length && !picksOf(again).size) tick(again);
    renderLater(job);
    refreshPreview();
  }

  // A problem is over for the items that a later change of the kind worked for, and for the ones that are gone.
  function dropSolved(job, out) {
    const done = new Set(job.items.map(c => c.uuid).filter(id => !out.has(id)));
    for (const p of S.problems) if (p.items) p.items = p.items.filter(c => current(c) && !(p.kind === job.kind && done.has(c.uuid)));
    S.problems = S.problems.filter(p => !p.items || p.items.length);
  }

  // Selects these, as far as they're still listed and nothing is on the way for them.
  function tick(items) {
    const list = { chat: S.chats, thread: S.threads, artifact: S.artifacts }[nounFor(items)];
    const ids = new Set(items.map(c => c.uuid));
    const going = onTheWay();
    for (const c of list) if (ids.has(c.uuid) && !going.has(c.uuid)) picksOf(items).add(c.uuid);
  }

  // Shows how far the running job is. Only what changes is written, so Stop keeps the keyboard.
  function progressInLine() {
    const started = Date.now();
    let cancelled = false;
    let total = 0;
    let done = 0;
    let note = '';
    const draw = () => {
      const at = sel => ui.line.querySelector(sel);
      const stop = at('[data-act=stop]');
      at('.lnote').textContent = note;
      if (total < 2) return;
      const left = done ? Math.ceil(((Date.now() - started) / done) * (total - done) / 1000) : 0;
      at('.lbar').style.width = `${Math.round((done / total) * 100)}%`;
      at('.lnum').textContent = `${done} of ${total}${left > 3 ? `, about ${left} s left` : ''}. You can keep working.`;
      stop.hidden = false;
      stop.disabled = cancelled;
      stop.textContent = cancelled ? 'Stopping…' : 'Stop';
    };
    return {
      draw,
      cancelled: () => cancelled,
      start(n) { total = n; },
      stop() { cancelled = true; draw(); },
      set(n) { done = n; draw(); },
      note(text) { note = text; draw(); },
      log() {}, // the result says what failed
    };
  }

  const UNDO_KEYS = /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘Z' : 'Ctrl Z';

  function renderLine() {
    const hide = (act, what) => `<button type="button" data-act="${act}" aria-label="Dismiss this ${what}" title="Dismiss">${icon('close')}</button>`;
    const problems = S.problems.map((p, i) => `<div class="lrow bad" role="alert" data-i="${i}">${icon('alert')}<span class="cut" title="${esc(p.text)}">${esc(p.text)}</span>`
      + (p.again || p.retry ? '<button type="button" class="soft" data-act="again">Try again</button>' : '')
      + (p.html ? '<button type="button" class="soft" data-act="why">See why</button>' : '')
      + (p.items && nounFor(p.items) === viewKind() ? `<button type="button" class="soft" data-act="select">Select ${p.items.length === 1 ? 'it' : 'them'}</button>` : '') + `<span class="grow"></span>${hide('hide-problem', 'problem')}</div>`);
    const next = queue.length ? `Next: ${queue[0].doing}${queue.length > 1 ? `, and ${queue.length - 1} more` : ''}` : '';
    const status = running ? `<div class="lrow"><i class="lbar"></i><span class="cut"><b>${esc(running.doing)}</b> <span class="lnum muted"></span> <span class="lnote muted"></span></span>`
        + `<span class="grow"></span><span class="muted cut">${esc(next)}</span><button type="button" class="soft" data-act="stop" hidden>Stop</button></div>`
      : S.result ? `<div class="lrow">${S.result.quiet ? '' : icon('check', '', 'ok')}<span class="cut" title="${esc(S.result.text)}">${esc(S.result.text)}</span>`
        + (S.result.undo && S.undo.includes(S.result.change) ? `<button type="button" class="soft" data-act="undo">${S.result.undo} <kbd>${UNDO_KEYS}</kbd></button>` : '') + `<span class="grow"></span>${hide('hide-result', 'message')}</div>` : '';
    ui.line.innerHTML = (problems.length ? `<div class="problems">${problems.join('')}</div>` : '') + status;
    const box = ui.line.querySelector('.problems');
    if (box) box.scrollTop = box.scrollHeight; // the newest
    ui.app.style.setProperty('--under', `${ui.line.offsetHeight}px`); // what a preview over the list leaves free
    running?.progress.draw();
    holdLine();
    // Once the organizer is closed, this is all there is to see of it.
    const waiting = queue.length + (running ? 1 : 0);
    ui.left.textContent = waiting ? `${plural(waiting, 'change')} to go` : S.problems.length ? plural(S.problems.length, 'problem') : '';
  }

  // Keeps changes from being started in the line while an action is on.
  function holdLine() {
    for (const btn of ui.line.querySelectorAll('[data-act=undo], [data-act=again]')) btn.disabled = S.held;
  }

  // Running many requests one after the other, with progress.


  // Reads full conversations one at a time for export or backup.
  function fetchConversations(chats, heading) {
    return runSteps({
      title: heading,
      steps: chats,
      label: c => title(c),
      gap: READ_GAP_MS,
      work: async c => {
        if (c.thread) return fetchThread(c);
        const conv = await api.chat(S.org, c.uuid);
        if (!conv || !Array.isArray(conv.chat_messages)) throw new Error('The chat came back in an unexpected shape.');
        return conv;
      },
    });
  }

  // Runs steps one at a time. Stops on Stop, on a signed-out answer, or after 3
  // failures in a row. Progress shows in `ui`, or else in a dialog of its own,
  // which the caller gets back to show a summary in.
  async function runSteps({ title: heading, ui: prog, steps, size = () => 1, label, gap, work }) {
    assert(Array.isArray(steps), 'steps must be an array');
    const total = steps.reduce((n, s) => n + size(s), 0);
    if (prog) prog.start(total);
    else prog = progressDialog(heading, total);
    const run = { ok: [], failed: [], cancelled: false, stopReason: '', ui: prog };
    let done = 0;
    let streak = 0;
    S.onWait = ms => prog.note(`claude.ai asked to slow down. Waiting ${Math.ceil(ms / 1000)} s…`);
    try {
      for (const step of steps) {
        if (prog.cancelled()) { run.cancelled = true; break; }
        prog.set(done, label(step));
        try {
          const result = await work(step);
          run.ok.push({ step, result });
          streak = 0;
        } catch (e) {
          run.failed.push({ step, error: e });
          prog.log(`${label(step)}: ${e.message}`);
          if (e.auth) { run.stopReason = e.message; break; }
          if (++streak >= 3) { run.stopReason = 'Stopped after 3 failures in a row.'; break; }
        }
        done += size(step);
        prog.set(done, '');
        prog.note('');
        if (gap && step !== steps[steps.length - 1]) await sleep(gap);
      }
    } finally {
      S.onWait = null;
    }
    return run;
  }

  // What a job in the line answers about its run. `did` words what was done to
  // a number of items, as in "3 chats <moved to “Garden”>". `failures` are
  // { item, error }, and `again` makes the job that tries the items it gets.
  function report({ items, done, failures, run, did, note = '', again = null, undo = null }) {
    const noun = nounFor(items);
    const ids = new Set(done.map(c => c.uuid));
    const left = items.filter(c => !ids.has(c.uuid));
    const untried = left.length - failures.length;
    assert(untried >= 0, 'an item can’t be both done and failed');
    const n = run.stopReason ? left.length : failures.length; // stopped by itself, so the rest wasn't changed either
    const rest = `the other ${untried} ${untried === 1 ? 'is' : 'are'} unchanged`;
    return {
      text: [
        done.length ? `${plural(done.length, noun)} ${did(done.length)}.` : '',
        run.cancelled ? (done.length ? `Stopped: ${rest}.` : 'Stopped. Nothing was changed.') : '',
        note,
      ].filter(Boolean).join(' '),
      left,
      stopped: run.cancelled,
      undo: done.length ? undo : null,
      problem: failures.length ? {
        text: `${plural(n, noun)} ${n === 1 ? 'wasn’t' : 'weren’t'} ${did(n)}. ${run.stopReason || (n === 1 ? failures[0].error.message : '')}`.trim(),
        html: whyHtml(failures) + (untried ? `<p>${esc(run.stopReason || 'Stopped before finishing.')} ${rest[0].toUpperCase()}${rest.slice(1)}.</p>` : ''),
        again: again && (() => again(left)),
      } : null,
    };
  }

  function summaryHtml(lines, run, problemHeading = '', problemChats = []) {
    const parts = lines.filter(Boolean).map(l => `<p>${l}</p>`);
    if (run.cancelled) parts.push('<p class="warn">Stopped before finishing. Nothing after that point was changed.</p>');
    if (run.stopReason) parts.push(`<p class="warn">${esc(run.stopReason)}</p>`);
    if (run.failed.length) {
      parts.push(`<p class="err">${plural(run.failed.length, 'step')} failed:</p><ul class="titles why">${run.failed.map(f => `<li><span>${esc(stepLabel(f.step))}</span> <span class="muted small">${esc(f.error.message)}</span></li>`).join('')}</ul>`);
    }
    if (problemChats.length) parts.push(`<p class="err">${esc(problemHeading)}</p>${titleList(problemChats)}`);
    return parts.join('');
  }

  function stepLabel(step) {
    return Array.isArray(step) ? plural(step.length, 'chat') : title(step);
  }

  // Exports and backups: Markdown, JSON and the .zip they come in.


  // conversations: [{ step: chat, result: conversation }]
  function buildZip(conversations, format, failed = []) {
    assert(['md', 'json', 'both'].includes(format), `unknown export format ${format}`);
    const files = [];
    for (const { step: chat, result: conv } of conversations) {
      const base = fileBase(chat);
      if (format !== 'json') files.push({ name: (format === 'both' ? 'markdown/' : '') + base + '.md', data: conversationMarkdown(chat.thread ? threadAsChat(conv, chat) : conv, chat) });
      if (format !== 'md') files.push({ name: (format === 'both' ? 'json/' : '') + base + '.json', data: JSON.stringify(conv, null, 2) });
    }
    if (failed.length) {
      files.push({ name: 'not-exported.txt', data: failed.map(f => `${stepLabel(f.step)}\t${f.step.uuid || ''}\t${f.error.message}`).join('\n') + '\n' });
    }
    return makeZip(files);
  }

  function conversationMarkdown(conv, chat) {
    const lines = [`# ${conv.name || title(chat)}`, ''];
    const meta = [
      ['Link', CLAUDE_URL + itemPath(chat)],
      chat.thread ? ['Cowork project', channelName(chat)] : ['Project', chat.project_uuid ? projectName(chat) : ''],
      ['Started', fmtStamp(conv.created_at)],
      ['Last used', fmtStamp(conv.updated_at)],
      ['Model', conv.model],
    ];
    for (const [k, v] of meta) if (v) lines.push(`- ${k}: ${v}`);
    lines.push('', '---', '');
    for (const m of currentBranch(conv)) {
      lines.push(`### ${speaker(m)}${m.created_at ? ' · ' + fmtStamp(m.created_at) : ''}`, '');
      lines.push(messageMarkdown(m) || '_(empty)_', '');
    }
    return lines.join('\n');
  }

  // The messages on the chat's current branch (edits and retries create
  // branches). Falls back to the order claude.ai sent if there's no tree.
  function currentBranch(conv) {
    const msgs = Array.isArray(conv?.chat_messages) ? conv.chat_messages : [];
    const byId = new Map(msgs.map(m => [m.uuid, m]));
    const leaf = byId.get(conv?.current_leaf_message_uuid);
    if (leaf && msgs.some(m => m.parent_message_uuid)) {
      const chain = [];
      const seen = new Set();
      for (let m = leaf; m && !seen.has(m.uuid); m = byId.get(m.parent_message_uuid)) {
        seen.add(m.uuid);
        chain.push(m);
      }
      return chain.reverse();
    }
    return [...msgs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  }

  function messageMarkdown(m) {
    const blocks = Array.isArray(m.content) && m.content.length ? m.content : m.text ? [{ type: 'text', text: m.text }] : [];
    const parts = [];
    for (const b of blocks) {
      if (b.type === 'text') {
        if (b.text) parts.push(b.text);
      } else if (b.type === 'thinking') {
        if (b.thinking) parts.push(`<details><summary>Thinking</summary>\n\n${b.thinking}\n\n</details>`);
      } else if (b.type === 'tool_use') {
        const input = b.input || {};
        parts.push(typeof input.content === 'string'
          ? `**${input.title || b.name || 'Tool output'}**\n\n${fence(input.content, input.language || '')}`
          : `Tool call: \`${b.name || 'tool'}\`\n\n${fence(JSON.stringify(input, null, 2), 'json')}`);
      } else if (b.type === 'tool_result') {
        const text = typeof b.content === 'string' ? b.content
          : Array.isArray(b.content) ? b.content.map(x => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean).join('\n') : '';
        parts.push(`Tool result${b.name ? ` (${b.name})` : ''}:\n\n${fence(clip(text, TOOL_RESULT_CHARS))}`);
      } else {
        parts.push(`_[${b.type || 'unknown'} block not shown; see the JSON export]_`);
      }
    }
    const files = new Set();
    for (const list of [m.attachments, m.files, m.files_v2]) {
      if (Array.isArray(list)) for (const f of list) if (f?.file_name) files.add(f.file_name);
    }
    if (files.size) parts.push(`Attached: ${[...files].join(', ')}`);
    return parts.join('\n\n');
  }

  function fence(text, lang = '') {
    const runs = String(text).match(/`+/g) || [];
    const ticks = '`'.repeat(Math.max(2, ...runs.map(r => r.length)) + 1);
    return `${ticks}${lang}\n${text}\n${ticks}`;
  }

  function fileBase(chat) {
    const name = title(chat).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
    // Thread ids in one Cowork project all start alike, so theirs is told apart by its end.
    const id = chat.thread ? chat.uuid.slice(-8) : chat.uuid.slice(0, 8);
    return `${(chat.created_at || '').slice(0, 10)} ${name} ${id}`.trim();
  }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.hidden = true;
    ui.app.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // A minimal ZIP writer (stored, uncompressed), enough for text exports.
  function makeZip(files) {
    assert(files.length < 0xffff, 'too many files for a basic zip');
    const enc = new TextEncoder();
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // names are UTF-8
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(12, time, true);
      cen.setUint16(14, date, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, name.length, true);
      cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + data.length;
    }
    assert(offset < 0xffffffff, 'export too large for a basic zip');
    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  }

  function crc32(bytes) {
    if (!crc32.table) {
      crc32.table = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc32.table[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crc32.table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // The preview beside the list.


  async function openPreview(id) {
    const c = itemById(id);
    assert(c, 'previewed chat must be loaded');
    S.previewId = id;
    const seq = ++S.previewSeq;
    for (const row of ui.list.querySelectorAll('.row')) row.classList.toggle('cur', row.dataset.id === id);
    ui.preview.hidden = false;
    if (c.artifact) return showArtifact(c);
    show(c, '<p class="muted">Loading…</p>');
    try {
      const reading = ahead?.id === id ? ahead.reading : readMessages(c);
      ahead = null;
      const conv = await reading;
      if (seq !== S.previewSeq) return;
      const msgs = currentBranch(conv);
      show(c, msgs.slice(0, PREVIEW_MESSAGES).map(m => `<div class="msg ${m.sender === 'human' ? 'you' : 'claude'}">`
          + `<div class="who">${speaker(m)}${m.created_at ? ' · ' + esc(fmtStamp(m.created_at)) : ''}</div>`
          + `<div class="txt">${esc(clip(messageMarkdown(m), PREVIEW_CHARS)) || '<span class="muted">(empty)</span>'}</div></div>`).join('')
        + (msgs.length > PREVIEW_MESSAGES ? `<p class="muted">${msgs.length - PREVIEW_MESSAGES} more messages. Open the ${c.thread ? 'thread' : 'chat'} to read them.</p>` : ''), msgs.length);
    } catch (e) {
      if (seq !== S.previewSeq) return;
      show(c, `<p class="err">${esc(e.message)}</p>`);
    }
  }

  async function readMessages(c) {
    return c.thread ? threadAsChat(await fetchThread(c), c) : api.chat(S.org, c.uuid);
  }

  let ahead = null; // what's being read before it's asked for: { id, reading }

  // Reads the messages of the chat that's likely next, so that they're there at once.
  function readAhead(id) {
    const c = itemById(id);
    if (!c || c.artifact) return;
    ahead = { id, reading: readMessages(c) };
    ahead.reading.catch(() => {}); // its preview says so, if it comes to that
  }

  // claude.ai keeps a picture of each artifact. The artifact itself runs on a
  // site of its own that this page can't read.
  function showArtifact(a) {
    show(a, (a.description ? `<p>${esc(a.description)}</p>` : '')
      + (a.picture ? `<img class="picture" src="${esc(a.picture)}" alt="" referrerpolicy="no-referrer">` : '<p class="muted">claude.ai has no picture of it yet.</p>'));
    ui.preview.querySelector('.picture')?.addEventListener('error', e => e.target.remove()); // its address expires
  }

  let messages; // how many the previewed chat has, once read

  function show(c, body, count) {
    messages = count;
    ui.preview.innerHTML = `<div class="phead"><div class="pbtns"><span class="muted small">${esc(c.artifact ? c.typeName : c.thread ? 'Thread' : 'Chat')}</span><span class="grow"></span>`
      + `<a class="btn" href="${esc(itemPath(c))}" target="_blank" rel="noopener">Open ${icon('out')}</a>`
      + (movable(c) ? '<button type="button" data-act="move-preview" aria-haspopup="dialog">Move to…</button>' : '')
      + (c.owner ? '' : '<button type="button" data-act="rename-preview">Rename</button>')
      + `<button type="button" data-act="close-preview" aria-label="Close preview" title="Close (Esc)">${icon('close')}</button></div>`
      + `<h2>${esc(title(c))}</h2><dl class="facts">${factsHtml(c, count)}</dl></div><div class="pbody">${body}</div>`;
  }

  // Where the item is, who can open it, and its dates.
  function factsHtml(c, count) {
    const projects = kind => projectsOf(c).filter(p => p.kind === kind).map(p => p.name).join(', ');
    const facts = c.thread ? [['In', channelName(c)], ['Status', threadStatus(c)]]
      : c.artifact ? [
        ['Folder', c.owner ? '' : folderOf(c)?.path || 'None'],
        ['Project', projects('Project')],
        ['Cowork', projects('Cowork project')],
        ['From', c.owner && (c.owner.name || 'Someone else')],
        ['Can open it', openTo(c) || (c.owner ? '' : 'Only you')],
      ]
      : [['Project', c.project_uuid ? projectName(c) : 'None'], ['Section', sectionOf(c)?.name]];
    return [
      ...facts,
      ['Last used', fmtDay(c.updated_at)],
      [c.artifact ? 'Created' : 'Started', fmtDay(c.created_at)],
      ['Messages', count],
    ].filter(([, value]) => value || value === 0).map(([name, value]) => `<dt>${name}</dt><dd>${esc(value)}</dd>`).join('');
  }

  // Shows what has changed about the previewed item, and leaves its messages where they are.
  function refreshPreview() {
    const c = S.previewId && itemById(S.previewId);
    if (!S.previewId) return;
    if (!c) return closePreview();
    ui.preview.querySelector('h2').textContent = title(c);
    ui.preview.querySelector('.facts').innerHTML = factsHtml(c, messages);
  }

  function closePreview() {
    const id = S.previewId;
    S.previewId = null;
    S.previewSeq++;
    if (!ui.app) return;
    ui.preview.hidden = true;
    ui.preview.innerHTML = '';
    for (const row of ui.list.querySelectorAll('.row.cur')) row.classList.remove('cur');
    focusRow(id);
  }

  // Removing a focused control drops focus to the page body, where the
  // organizer's Esc and / keys no longer reach it.
  function refocus() {
    if (!ui.app.hidden) ui.app.focus({ preventScroll: true });
  }

  // Gives the keyboard to a row of the list, or to the organizer when the row isn't there.
  function focusRow(id) {
    const row = rowOf(id);
    if (row) row.focus({ preventScroll: true });
    else refocus();
  }

  // The row of an item. In a list by project an artifact can have several, and
  // then it's the one in the group that last had the keyboard.
  function rowOf(id) {
    const rows = [...ui.list.querySelectorAll('.row')].filter(r => r.dataset.id === id);
    return rows.find(r => groupOf(r) === lastGroup) || rows[0];
  }

  function onListFocus(e) {
    lastGroup = groupOf(e.target);
  }
  let lastGroup;

  function groupOf(el) {
    return el.closest('.group')?.dataset.group;
  }

  // Dialogs, and the window that shows progress.


  // Asks for a new name. Answers null when cancelled.
  function askName(heading, current, confirmLabel = 'Rename') {
    return showDialog({
      title: heading,
      html: `<input class="full" data-f="name" maxlength="500" value="${esc(current)}" autofocus aria-label="New name">`,
      confirmLabel,
      wire: (d, ok) => {
        const input = d.querySelector('[data-f=name]');
        const check = () => { ok.disabled = !input.value.trim(); };
        input.addEventListener('input', check);
        input.addEventListener('keydown', e => { if (e.key === 'Enter' && !ok.disabled) ok.click(); });
        input.select();
        check();
        return () => input.value.trim() || null;
      },
    });
  }

  // Asks before going on. Answers null when cancelled, and otherwise what the
  // function `wire` returns says, or true. `alt` names a second way to confirm,
  // which that function gets told about.
  function showDialog({ title: heading, html, confirmLabel, alt = '', danger = false, wire }) {
    return new Promise(resolve => {
      const d = ui.dialog;
      d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div>`
        + `<div class="dfoot"><button type="button" class="soft" data-d="cancel">Cancel</button>${alt ? `<button type="button" class="soft" data-d="alt">${esc(alt)}</button>` : ''}`
        + `<button type="button" data-d="ok" class="${danger ? 'danger' : 'primary'}">${esc(confirmLabel)}</button></div>`;
      ui.modal.hidden = false;
      const ok = d.querySelector('[data-d=ok]');
      const finish = value => {
        S.closeModal = null;
        ui.modal.hidden = true;
        d.innerHTML = '';
        refocus();
        resolve(value);
      };
      S.closeModal = () => finish(null);
      const cancel = d.querySelector('[data-d=cancel]');
      cancel.addEventListener('click', () => finish(null));
      const getValue = wire ? wire(d, ok) : null;
      const confirm = byAlt => {
        if (ok.disabled) return;
        const value = getValue ? getValue(byAlt) : true;
        if (value !== null && value !== undefined) finish(value);
      };
      ok.addEventListener('click', () => confirm(false));
      d.querySelector('[data-d=alt]')?.addEventListener('click', () => confirm(true));
      // A key press meant for something else must not confirm a delete.
      (d.querySelector('[autofocus]') || (danger ? cancel : ok)).focus();
    });
  }

  function progressDialog(heading, total) {
    const d = ui.dialog;
    S.closeModal = null; // Esc does nothing while work is running; use Stop
    d.innerHTML = `<h2>${esc(heading)}</h2><div class="bar"><div></div></div><p class="ptext"></p>`
      + `<p class="pnote muted"></p><ul class="plog titles why" hidden></ul>`
      + `<div class="dfoot"><button type="button" class="soft" data-p="stop">Stop</button></div>`;
    ui.modal.hidden = false;
    const bar = d.querySelector('.bar > div');
    const text = d.querySelector('.ptext');
    const note = d.querySelector('.pnote');
    const log = d.querySelector('.plog');
    const stop = d.querySelector('[data-p=stop]');
    let cancelled = false;
    stop.addEventListener('click', () => {
      cancelled = true;
      stop.disabled = true;
      stop.textContent = 'Stopping after this step…';
    });
    stop.focus();
    return {
      cancelled: () => cancelled,
      set(done, current) {
        bar.style.width = `${total ? Math.round((done / total) * 100) : 100}%`;
        text.textContent = `${done} of ${total}${current ? ` · ${current}` : ''}`;
      },
      note(t) { note.textContent = t; },
      log(t) {
        log.hidden = false;
        const li = document.createElement('li');
        li.textContent = t;
        log.appendChild(li);
      },
      finish: html => tell(heading, html),
      close() {
        ui.modal.hidden = true;
        d.innerHTML = '';
        refocus();
      },
    };
  }

  // Shows something to read, until it's closed.
  function tell(heading, html, button = 'Done') {
    return new Promise(resolve => {
      const d = ui.dialog;
      d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div><div class="dfoot"><button type="button" class="primary" data-p="done">${button}</button></div>`;
      ui.modal.hidden = false;
      const done = () => {
        S.closeModal = null;
        ui.modal.hidden = true;
        d.innerHTML = '';
        refocus();
        resolve();
      };
      S.closeModal = done;
      const btn = d.querySelector('[data-p=done]');
      btn.addEventListener('click', done);
      btn.focus();
    });
  }

  // The titles of these items, most recently used first, each with where it is and its date.
  function titleList(items, showPlace = true) {
    return `<ul class="titles">${[...items].sort(SORTS.updated).map(c => `<li><span class="cut" title="${esc(title(c))}">${esc(title(c))}</span> `
    + `<span class="muted small">${esc([c.artifact && c.typeName, showPlace && placeText(c), fmtDay(c.updated_at)].filter(Boolean).join(', '))}</span></li>`).join('')}</ul>`;
  }

  // What to see before items go: whether some aren't on screen, and how
  // recently they were used.
  function leavingHtml(items) {
    const shown = onScreen(items).length;
    const off = items.length - shown;
    const recent = items.filter(c => Date.now() - Date.parse(c.updated_at) < 30 * 864e5).length;
    return (off ? `<p class="warn" data-f="offscreen">${shown ? `Only ${shown} of them ${shown === 1 ? 'is' : 'are'} on screen.` : items.length === 1 ? 'It isn’t on screen.' : 'None of them are on screen.'} A filter, a closed group or another view hides ${shown ? `the other ${off}` : items.length === 1 ? 'it' : 'them'}.</p>` : '')
      + (items.length > 1 ? `<p>${recent ? `${recent} ${recent === 1 ? 'was' : 'were'} used in the last 30 days. ` : ''}Most recently used first:</p>` : '')
      + titleList(items);
  }

  // The ones among these that the list shows.
  function onScreen(items) {
    return items.filter(c => S.visible.includes(c.uuid));
  }

  // "Archive the 9 shown", when the list shows only some of these.
  function onlyShown(verb, items) {
    const n = onScreen(items).length;
    return n && n < items.length ? `${verb} the ${n} shown` : '';
  }

  function forGood(text) {
    return `<p class="gone">${icon('alert')}<span><b>This can’t be undone.</b> ${text}</span></p>`;
  }

  // What can be done to several chats, threads or artifacts at once.


  async function renameOne(c) {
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

  async function exportChats(chats) {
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

  function pinItems(items) {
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
  function markItems(items) {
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
  function resolveThreads(threads, resolved) {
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
  async function archiveChats(chats) {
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
  function drop$1(c) {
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
  function changeJob(items, how) {
    const {
      doing, where = '', did, work, gone = false, holds = () => !gone, apply = gone ? drop$1 : () => {}, check = gone, undo = null, cant = '', note = '',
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

  function deleteItems(items) {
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

  // Making, filing and deleting artifacts and their folders.


  // Pins artifacts in claude.ai's artifact library, or unpins them when all of
  // them are pinned. Its API calls a pinned artifact a favorite.
  function pinArtifacts(artifacts) {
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
  function duplicateArtifacts(artifacts) {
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
  async function newArtifact() {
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

  async function newFolder() {
    const name = await askName('New folder', '', 'Create');
    if (!name) return;
    await begin();
    await createFolder(name);
    noUndo('A new folder isn’t undone from here. Delete it instead.');
    renderSide();
  }

  // Makes a folder outside any other, and answers it as the list has it.
  async function createFolder(name) {
    const made = await api.createFolder(S.org, name);
    S.folders = await fetchFolders(S.org);
    const folder = S.folders.find(f => f.id === made?.folder?.id);
    if (!folder) throw new Error('claude.ai did not return the new folder.');
    return folder;
  }

  async function renameFolder(f) {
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
  async function deleteFolder(f) {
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
  async function deleteArtifacts(artifacts) {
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

  // Starting an action.


  // What the buttons above the list and in the sidebar do. Move is the picker's.
  function action(act) {
    const chats = pickedItems(); // or threads or artifacts, whichever the list shows
    switch (act) {
      case 'rename': return guard(() => renameOne(chats[0]));
      case 'pin': return guard(() => pinItems(chats));
      case 'duplicate': return guard(() => duplicateArtifacts(chats));
      case 'resolve': return guard(() => resolveThreads(chats, true));
      case 'reopen': return guard(() => resolveThreads(chats, false));
      case 'export': return guard(() => exportChats(chats));
      case 'archive': return guard(() => archiveChats(chats));
      case 'delete': return guard(() => deleteItems(chats));
      case 'newfolder': return guard(() => newFolder());
      case 'newartifact': return guard(() => newArtifact());
      case 'newchannel': return guard(() => newChannel());
      case 'newproject': return guard(() => newProject());
      default: assert(false, `unknown action ${act}`);
    }
  }

  let begun = false; // whether the action has

  // Runs one action of the person's at a time and reports unexpected errors in
  // the banner. An action either hands its change to the line under the list,
  // which makes room for the next one, or calls begin() and shows its own
  // progress until it's done.
  async function guard(fn) {
    if (S.held) return;
    S.held = true;
    try {
      await fn();
    } catch (e) {
      // A progress window the failed action left open has no way to close: its
      // Stop button only acts while steps are running.
      if (!ui.modal.hidden) {
        S.closeModal = null;
        ui.modal.hidden = true;
        ui.dialog.innerHTML = '';
        refocus();
      }
      if (!(e instanceof Cancelled)) showBanner(e.message);
    } finally {
      S.held = false;
      if (begun) checkSoon();
      begun = false;
      renderSelection();
      // Disabling the clicked control meanwhile (Reload, the account list) drops focus out of the organizer.
      if (ui.modal.hidden && !ui.app.getRootNode().activeElement) refocus();
    }
  }

  // Waits until no change is running in the line, and keeps new ones from
  // starting until the action is over. What it read and asked before this can
  // be out of date by then.
  async function begin() {
    assert(S.held, 'only an action can begin');
    if (S.busy) await waitForLine();
    begun = true;
    S.changes++;
    renderSelection();
  }

  class Cancelled extends Error {}

  async function waitForLine() {
    let state = 'waiting'; // then 'over' or 'cancelled'
    const wait = whenIdle().then(() => {
      if (state === 'cancelled') return;
      state = 'over';
      S.closeModal?.();
    });
    await Promise.race([wait, sleep(400)]); // most changes take less, and then nothing flashes up
    if (state === 'over') return;
    await tell('One moment', '<p>Another change is still running. This starts as soon as it’s done.</p>', 'Cancel');
    if (state === 'over') return;
    state = 'cancelled';
    throw new Cancelled();
  }

  // Drag and drop onto the sidebar.


  function onDragStart(e) {
    const row = e.target.closest('.row');
    if (!row || S.held) return void e.preventDefault();
    const chats = gestureChats(row.dataset.id);
    S.drag = chats.map(c => c.uuid);
    e.dataTransfer.effectAllowed = 'copyMove';
    // Dropped outside the organizer, they arrive as links.
    e.dataTransfer.setData('text/plain', chats.map(c => CLAUDE_URL + itemPath(c)).join('\n'));
    ui.ghost.textContent = chats.length === 1 ? title(chats[0]) : plural(chats.length, nounFor(chats));
    e.dataTransfer.setDragImage(ui.ghost, 14, 14);
    const ids = new Set(S.drag);
    for (const r of ui.list.querySelectorAll('.row')) r.classList.toggle('dragging', ids.has(r.dataset.id));
    // The sidebar says what a drop there does, and fades the entries that take none.
    ui.app.classList.add('dragging');
    for (const nav of ui.side.querySelectorAll('.nav')) nav.classList.toggle('no', !dropOn(nav.dataset.view));
    for (const head of ui.side.querySelectorAll('[data-dragged]')) head.textContent = head.dataset.dragged;
  }

  function endDrag() {
    if (!S.drag) return;
    S.drag = null;
    ui.app.classList.remove('dragging');
    renderSide();
    for (const r of ui.list.querySelectorAll('.row.dragging')) r.classList.remove('dragging');
  }

  // The sidebar entry under a drag, if dropping there would do something:
  // No project, or a project the move picker offers (one that isn't archived),
  // or a section, as long as not every dragged chat is already there; or a
  // Cowork project that isn't archived, which starts an import. For artifacts,
  // No folder, or a folder they can go to and aren't all in.
  function dropTarget(e) {
    if (!S.drag || S.held) return null;
    const nav = e.target.closest('.nav[data-view]');
    const drop = nav && dropOn(nav.dataset.view);
    return drop ? { nav, ...drop } : null;
  }

  // What dropping what's being dragged on a sidebar entry does, or null for nothing.
  function dropOn(view) {
    if (viewsArtifacts()) {
      const artifacts = S.drag.map(itemById).filter(Boolean);
      const folder = view === 'artifacts:none' ? null : openFolders().find(f => folderView(f) === view);
      return folder !== undefined && artifacts.some(a => a.folder !== (folder?.id ?? null)) ? { folder, artifacts } : null;
    }
    const chats = S.drag.map(chatById).filter(Boolean);
    const ch = S.channels.find(x => x.id === view);
    if (ch) return closed(ch) || !chats.length ? null : { channelId: ch.id, chats };
    const section = sectionById(view);
    if (section) return chats.some(c => sectionOf(c) !== section) ? { section, chats } : null;
    const targetId = view === 'none' ? null : S.projects.find(p => p.uuid === view && !p.archived)?.uuid;
    if (targetId === undefined) return null; // All chats, Pinned, an archived project
    if (!chats.some(c => (c.project_uuid || null) !== targetId)) return null;
    return { targetId, chats };
  }

  // Marks the entry under the drag, and has it say how many land there.
  function markDrop(nav) {
    for (const n of ui.side.querySelectorAll('.nav.drop')) {
      if (n === nav) return;
      n.classList.remove('drop');
      n.querySelector('.nc').textContent = n.dataset.count;
    }
    if (!nav) return;
    const count = nav.querySelector('.nc');
    nav.dataset.count = count.textContent;
    nav.classList.add('drop');
    count.textContent = S.channels.some(ch => ch.id === nav.dataset.view) ? `Import ${S.drag.length}…` : `Move ${S.drag.length} here`;
  }

  // Files what was dropped on a sidebar entry. A drop is the confirmation,
  // except into a shared project, where people may be able to see the chats.
  async function drop({ artifacts, folder, chats, section, targetId }) {
    if (artifacts) return later(fileJob('folder', artifacts.map(c => ({ c, to: folder?.id ?? null })), { name: folder?.path }));
    if (section) return later(fileJob('sidebar', chats.map(c => ({ c, to: section.id })), { name: section.name }));
    const target = targetId === null ? null : S.projects.find(p => p.uuid === targetId);
    assert(targetId === null || target, 'drop target must be a loaded project');
    if (target?.is_private === false) {
      const todo = chats.filter(c => c.project_uuid !== targetId);
      const ok = await showDialog({
        title: `Move ${plural(todo.length, 'chat')} to “${target.name}”?`,
        html: '<p class="warn" data-f="sharedwarn">This project is shared with others in your organization. They may be able to see chats you move into it.</p>'
          + titleList(todo),
        confirmLabel: 'Move to shared project',
      });
      if (!ok) return;
    }
    later(fileJob('project', chats.map(c => ({ c, to: targetId })), { name: target?.name }));
  }

  // Importing chats into Cowork projects.


  // Importing a chat into a Cowork project turns it into a thread there.
  // claude.ai archives the original at once, deletes it some days later, and
  // has no call to undo the import. So every chat is checked with claude.ai
  // first, and only chats it would import without warning about anything are
  // offered; the confirmation lists the rest with claude.ai's reason.
  async function importChats(chats, channelId) {
    assert(chats.length > 0, 'import needs chats');
    const open = openChannels().sort((a, b) => a.name.localeCompare(b.name));
    assert(open.length > 0, 'import needs a Cowork project that takes chats');
    const preset = channelId === null ? null : open.find(ch => ch.id === channelId);
    assert(channelId === null || preset, 'import target must be a Cowork project that takes chats');
    await begin();
    const check = await runSteps({
      title: `Checking ${plural(chats.length, 'chat')} with claude.ai`,
      steps: chats,
      label: c => title(c),
      gap: READ_GAP_MS,
      work: checkImport,
    });
    if (check.cancelled || check.stopReason) {
      await check.ui.finish(summaryHtml(['Nothing was imported.'], check));
      return;
    }
    const ready = check.ok.filter(r => r.result.days).map(r => r.step);
    const daysOf = new Map(check.ok.filter(r => r.result.days).map(r => [r.step.uuid, r.result.days]));
    const refused = check.ok.filter(r => r.result.refused);
    const ask = check.ok.filter(r => r.result.ask);
    const it = list => (list.length === 1 ? 'it' : 'them');
    const leftHtml = [
      [refused, `${plural(refused.length, 'chat')} can't be imported:`, r => r.result.refused],
      [ask, `${plural(ask.length, 'chat')} need claude.ai's own import, which explains what changes and asks first. Import ${it(ask)} from the chat in claude.ai:`, r => r.result.ask],
      [check.failed, `${plural(check.failed.length, 'chat')} couldn't be checked:`, f => f.error.message],
    ].filter(([list]) => list.length)
      .map(([list, heading, why]) => `<p>${esc(heading)}</p><ul class="titles why">${list.map(x => `<li><span>${esc(title(x.step))}</span> <span class="muted small">${esc(why(x))}</span></li>`).join('')}</ul>`)
      .join('');
    if (!ready.length) {
      await check.ui.finish(`<p>Nothing can be imported.</p>${leftHtml}`);
      return;
    }

    const n = ready.length;
    const days = [...new Set(daysOf.values())].sort((a, b) => a - b);
    const when = days.length === 1 ? plural(days[0], 'day') : `${days[0]} to ${days[days.length - 1]} days`;
    const choice = await showDialog({
      title: preset ? `Import ${plural(n, 'chat')} into “${preset.name}”?` : `Import ${plural(n, 'chat')} into a Cowork project`,
      html: (preset ? '' : `<div class="plist">${open.map((ch, i) => `<label class="pick"><input type="radio" name="channel" value="${esc(ch.id)}"${open.length === 1 ? ' checked' : ''}${i ? '' : ' autofocus'}>`
        + `<span class="pn">${esc(ch.name)}</span>${ch.shared ? '<span class="tag shared">Shared</span>' : ''}</label>`).join('')}</div>`)
        + '<p class="warn" data-f="sharedwarn" hidden>This Cowork project has other members. They may be able to see the threads your chats become.</p>'
        + `<p>Each chat becomes a new thread in the Cowork project. claude.ai archives the original chat right away, so it leaves your chat list, and deletes it after ${esc(when)}. The organizer can't undo this, and claude.ai has no way to turn a thread back into a chat.</p>`
        + titleList(ready) + leftHtml
        + '<label class="check"><input type="checkbox" data-f="backup" checked> Download a backup first (Markdown and JSON). Chats that can\'t be backed up aren\'t imported.</label>',
      confirmLabel: `Import ${plural(n, 'chat')}`,
      danger: true,
      wire: (d, ok) => {
        const picked = () => preset || open.find(ch => ch.id === d.querySelector('input[name=channel]:checked')?.value);
        const update = () => {
          ok.disabled = !picked();
          d.querySelector('[data-f=sharedwarn]').hidden = !picked()?.shared;
        };
        d.addEventListener('change', update);
        update();
        return () => (picked() ? { target: picked(), backup: d.querySelector('[data-f=backup]').checked } : null);
      },
    });
    if (!choice) return;
    await begin();
    const { target } = choice;
    let todo = ready;
    const notes = [];
    if (choice.backup) {
      const backup = await fetchConversations(ready, `Backing up ${plural(n, 'chat')}`);
      if (backup.cancelled || backup.stopReason) {
        await backup.ui.finish(summaryHtml(['Nothing was imported.'], backup));
        return;
      }
      if (backup.ok.length) download(buildZip(backup.ok, 'both', backup.failed), `claude-chats-backup-${fileStamp()}.zip`);
      const saved = new Set(backup.ok.map(r => r.step.uuid));
      todo = ready.filter(c => saved.has(c.uuid));
      notes.push(`Backup of ${plural(todo.length, 'chat')} downloaded.`);
      if (backup.failed.length) notes.push(`${plural(backup.failed.length, 'chat')} couldn't be backed up, so ${backup.failed.length === 1 ? 'it was' : 'they were'} left alone.`);
    }
    const run = await runSteps({
      title: `Importing into ${target.name}`,
      steps: todo,
      label: c => title(c),
      gap: WRITE_GAP_MS,
      work: c => api.importChat(S.org, target.id, c.uuid, daysOf.get(c.uuid)),
    });
    if (run.ok.length) noUndo('An import can’t be undone.');
    run.ui.note('Checking the result with claude.ai…');
    await loadChats();
    S.threadCounts.delete(target.id);
    readChannels();
    renderAll();
    const sent = run.ok.map(r => r.step);
    const still = sent.filter(c => chatById(c.uuid));
    const done = sent.length - still.length;
    const left = chats.length - n;
    await run.ui.finish(summaryHtml([
      `${plural(done, 'chat')} imported into “${esc(target.name)}”. <a href="${esc(channelPath(target.id))}" target="_blank" rel="noopener">Open it in claude.ai ↗</a>`,
      done ? `claude.ai deletes the original ${done === 1 ? 'chat' : 'chats'} after ${esc(when)}.` : '',
      ...notes,
      left ? `${plural(left, 'chat')} ${left === 1 ? 'was' : 'were'} left alone, as listed before you confirmed.` : '',
    ], run, still.length ? `${plural(still.length, 'chat')} still ${still.length === 1 ? 'shows' : 'show'} in claude.ai's chat list, so ${it(still)} may not have been imported:` : '', still));
  }

  // What claude.ai's import check says about one chat: { days } until it
  // deletes the original, when it would import the chat without warning
  // about anything; { refused } with the reason it won't; or { ask } with what
  // its own import would warn about first.
  async function checkImport(c) {
    const res = await api.importCheck(S.org, c.uuid);
    if (!res || typeof res !== 'object') throw new Error('The import check came back in an unexpected shape.');
    if (res.refusal) return { refused: IMPORT_REFUSALS[res.refusal] || `claude.ai refused (${res.refusal})` };
    const warnings = Object.keys(res).filter(k => res[k] === true).map(k => IMPORT_FLAGS[k] || `claude.ai flagged “${k}”`);
    const files = Number(res.files_left_out) || 0;
    if (files > 0) warnings.unshift(`${plural(files, 'file')} would be left out`);
    if (warnings.length) return { ask: warnings.join('; ') };
    const days = res.original_delete_days;
    if (!Number.isInteger(days) || days <= 0) return { ask: "claude.ai didn't say when it would delete the original" };
    return { days };
  }

  // Converting projects into Cowork projects.


  // Converts a classic project into a Cowork project with claude.ai's own
  // conversion: a dry run, the person's go-ahead, then the conversion,
  // followed until claude.ai says it has finished.
  async function convertProject(p) {
    assert(p && convertible(p) && p.is_private !== false, 'convert needs an open, private project and the Cowork API');
    await begin();
    const check = await runSteps({ title: `Checking “${p.name}” with claude.ai`, steps: [p], label: x => x.name, work: checkConvert });
    if (check.cancelled || check.stopReason || check.failed.length) {
      await check.ui.finish(summaryHtml(['Nothing was converted.'], check));
      return;
    }
    const r = check.ok[0].result;
    const name = esc(p.name);
    const openProject = `<a href="/project/${esc(p.uuid)}" target="_blank" rel="noopener">Open “${name}” in claude.ai ↗</a>`;
    if (r.refused) {
      await check.ui.finish(`<p>claude.ai won't convert “${name}”: ${esc(r.refused)}.</p>`);
      return;
    }
    if (r.exists !== undefined) {
      const link = r.exists ? ` <a href="${esc(channelPath(r.exists))}" target="_blank" rel="noopener">Open the Cowork project ↗</a>` : '';
      await check.ui.finish(`<p>claude.ai says “${name}” was converted already.${link}</p>`);
      return;
    }
    if (r.ask) {
      await check.ui.finish(`<p>“${name}” needs claude.ai's own conversion, which explains what changes and asks first. ${openProject}</p>`
        + `<ul class="titles">${r.ask.map(a => `<li>${esc(a)}</li>`).join('')}</ul>`);
      return;
    }

    const n = S.chats.filter(c => c.project_uuid === p.uuid).length;
    const copies = r.carries.length > 1 ? `${r.carries.slice(0, -1).join(', ')} and ${r.carries.at(-1)}` : r.carries[0];
    const ok = await showDialog({
      title: `Convert “${p.name}” into a Cowork project?`,
      html: `<p>claude.ai makes a new Cowork project from it${copies ? `, copies over ${esc(copies)}` : ''}`
        + `${n ? `, attaches its ${plural(n, 'chat')}` : ''} and archives “${name}”.</p>`
        + `<p>Its chats aren't moved or deleted: they stay in your chat list, under the archived project. To undo, restore “${name}” from its page in claude.ai; the new Cowork project stays until you delete it there.</p>`,
      confirmLabel: 'Convert project',
    });
    if (!ok) return;
    await begin();

    const prog = progressDialog(`Converting “${p.name}”`, 1);
    prog.set(0, p.name);
    S.onWait = ms => prog.note(`claude.ai asked to slow down. Waiting ${Math.ceil(ms / 1000)} s…`);
    let outcome;
    try {
      outcome = await followConversion(p, prog);
      if (!/_(FAILED|CANCELLED)$/.test(outcome.conv.state)) noUndo('A conversion isn’t undone from here. To undo it, restore the project from its page in claude.ai.');
    } catch (e) {
      outcome = { error: e.reason ? convertReason(e.reason) : e.message };
    } finally {
      S.onWait = null;
    }
    prog.set(1, '');
    prog.note('Checking the result with claude.ai…');
    S.projects = await fetchProjects(S.org);
    await loadChannels();
    readChannels();
    renderAll();
    await prog.finish(conversionSummary(p, outcome, S.projects.find(x => x.uuid === p.uuid)));
  }

  // What claude.ai's dry run says about a project: { carries }, the parts it
  // would copy, when it would convert it without warning about anything;
  // { refused } with the reason it won't; { exists } when it was converted
  // already; or { ask } with what its own conversion would warn about first.
  async function checkConvert(p) {
    let res;
    try {
      res = await api.convertCheck(S.org, p.uuid);
    } catch (e) {
      if (e.reason) return { refused: convertReason(e.reason) };
      throw e;
    }
    if (!res || typeof res !== 'object') throw new Error('The conversion check came back in an unexpected shape.');
    if (res.already_exists === true) return { exists: res.conversion?.channel_id || '' };
    const f = res.preflight_summary;
    if (!f || typeof f !== 'object') return { ask: ["claude.ai didn't say what the conversion would carry over"] };
    const count = v => (Array.isArray(v) ? v.length : Number(v) || 0);
    const ask = [];
    if (f.instructions_locked) ask.push("its instructions are locked, so they wouldn't be copied");
    else if (f.instructions_truncated) ask.push('its instructions would be cut short');
    if (count(f.oversize_file_count)) ask.push(`${plural(count(f.oversize_file_count), 'file')} would be left out as too large`);
    if (count(f.paused_tasks)) ask.push(`${plural(count(f.paused_tasks), 'scheduled task')} would be paused`);
    if (count(f.github_repos)) ask.push(`it has ${count(f.github_repos)} GitHub ${count(f.github_repos) === 1 ? 'repository' : 'repositories'}`);
    if (count(f.other_source_count)) ask.push(`it has ${plural(count(f.other_source_count), 'other synced source')}`);
    if (ask.length) return { ask };
    const files = count(f.knowledge_file_count);
    return {
      carries: [
        count(f.instructions_bytes) && 'its instructions',
        files && plural(files, 'knowledge file'),
        f.memory_present === true && 'its memory',
      ].filter(Boolean),
    };
  }

  // Starts the conversion and follows it, at the pace claude.ai's own page
  // asks, until it settles, the person stops waiting, or CONVERT_WAIT_MS passes.
  async function followConversion(p, prog) {
    const started = Date.now();
    let conv = conversionOf(await api.convertProject(S.org, p.uuid));
    for (let polls = 1; CONVERT_RUNNING.has(conv.state); polls++) {
      if (prog.cancelled()) return { conv, waiting: 'stopped' };
      if (Date.now() - started > CONVERT_WAIT_MS) return { conv, waiting: 'timeout' };
      if (!/^pcnv_[A-Za-z0-9_]{1,120}$/.test(conv.id)) throw new Error("claude.ai didn't say which conversion to follow.");
      const step = CONVERT_STEPS[conv.steps.find(s => s?.state === 'PROJECT_CONVERSION_STEP_STATE_RUNNING')?.name];
      prog.note(`claude.ai is converting it${step ? `: ${step}` : ''}…`);
      await sleep(polls <= 3 ? 1000 : Math.min(2000 * Math.ceil(polls / 3), 10000));
      conv = conversionOf(await api.conversion(S.org, conv.id));
    }
    return { conv };
  }

  function conversionOf(res) {
    const conv = res?.conversion;
    if (!conv || typeof conv.state !== 'string' || !Array.isArray(conv.steps)) throw new Error('The conversion came back in an unexpected shape.');
    return conv;
  }

  function conversionSummary(p, { conv, waiting, error }, now) {
    const name = esc(p.name);
    const openProject = `<a href="/project/${esc(p.uuid)}" target="_blank" rel="noopener">Open “${name}” in claude.ai ↗</a>`;
    const channel = conv?.channel_id || now?.moved_to;
    const openChannel = channel ? ` <a href="${esc(channelPath(channel))}" target="_blank" rel="noopener">Open the Cowork project ↗</a>` : '';
    if (error) {
      return `<p class="err">claude.ai didn't convert “${name}”: ${esc(error)}.</p>`
        + (now?.moved_to ? `<p class="warn">Its project list shows “${name}” as moved to Cowork all the same.${openChannel}</p>` : '');
    }
    if (waiting) {
      return `<p class="warn">claude.ai is still converting “${name}”${waiting === 'stopped' ? '. The organizer stopped waiting' : ''}. Check on it in claude.ai. ${openProject}</p>`;
    }
    const why = conv.error_code ? `: ${esc(convertReason(conv.error_code))}` : '';
    switch (conv.state) {
      case 'PROJECT_CONVERSION_STATE_DONE':
      case 'PROJECT_CONVERSION_STATE_DONE_WITH_WARNINGS': {
        const failed = conv.steps.filter(s => s?.state === 'PROJECT_CONVERSION_STEP_STATE_FAILED')
          .map(s => `${CONVERT_STEPS[s.name] || s.name}${s.error_code ? ` (${s.error_code})` : ''}`);
        const warned = failed.length || conv.state === 'PROJECT_CONVERSION_STATE_DONE_WITH_WARNINGS';
        return `<p>“${name}” is now a Cowork project.${openChannel}</p>`
          + (warned ? `<p class="warn">claude.ai finished with warnings${failed.length ? `. These parts failed: ${esc(failed.join(', '))}` : ''}. Check the Cowork project in claude.ai.</p>` : '')
          + (now?.archived ? '<p>claude.ai archived the original project. Its chats stay in your chat list.</p>'
            : `<p class="warn">claude.ai says it has finished, but its project list doesn't show “${name}” as archived yet.</p>`);
      }
      case 'PROJECT_CONVERSION_STATE_PAUSED':
        return `<p class="warn">claude.ai paused converting “${name}”${why}. ${openProject}</p>`;
      case 'PROJECT_CONVERSION_STATE_FAILED':
      case 'PROJECT_CONVERSION_STATE_CANCELLED':
        return `<p class="err">claude.ai ${conv.state.endsWith('CANCELLED') ? 'cancelled' : "couldn't finish"} converting “${name}”${why}.</p>`
          + (channel ? `<p>It may have made the Cowork project already.${openChannel}</p>` : '');
      default:
        return `<p class="warn">claude.ai reported an unexpected state for the conversion (${esc(conv.state)}). ${openProject}</p>`;
    }
  }

  function convertReason(code) {
    return CONVERT_REFUSALS[code] || (code.startsWith('routines_unsupported') ? 'one of its routines can’t move to Cowork' : `claude.ai refused (${code})`);
  }

  // The right-click menus.


  let menuRuns = []; // what each item of the open context menu does
  let menuMark = null; // the row or sidebar entry the open context menu is for

  // The toolbar's More button: everything the selection's own menu offers.
  function openSelectionMenu(btn) {
    openMenuAt(btn, itemMenu(pickedItems()), btn);
  }

  // The menu of a project, Cowork project or folder, under the button for it.
  function openPlaceMenu(view, btn) {
    const nav = btn.previousElementSibling;
    openMenuAt(btn, placeMenu(view), nav?.matches('.nav') ? nav : btn);
  }

  // The menu for a sidebar entry, or null for one that has none.
  function placeMenu(view) {
    const p = S.projects.find(x => x.uuid === view);
    const ch = S.channels.find(x => x.id === view);
    const f = S.folders?.find(x => folderView(x) === view);
    return p ? projectMenu(p) : ch ? channelMenu(ch) : f ? folderMenu(f) : null;
  }

  function openMenuAt(btn, items, mark) {
    const { left, bottom } = btn.getBoundingClientRect();
    openMenu(left, bottom + 4, items, mark);
  }

  function itemMenu(items) {
    assert(items.length > 0, 'a menu needs something to act on');
    return { chat: chatMenu, thread: threadMenu, artifact: artifactMenu }[nounFor(items)](items);
  }

  // Menu items: { label, run, disabled?, danger?, why? } runs an action,
  // { label, href } opens a link in a new tab, { head } is a heading and
  // 'sep' a divider. Falsy entries are skipped.
  function chatMenu(chats) {
    const one = chats.length === 1;
    const inProject = chats.filter(c => c.project_uuid);
    const inSection = chats.filter(sectionOf);
    const hidden = chats.filter(c => !S.visible.includes(c.uuid)).length;
    return [
      { head: one ? title(chats[0]) : `${plural(chats.length, 'selected chat')}${hidden ? ` (${hidden} not shown)` : ''}` },
      one && { label: 'Open in new tab ↗', href: `/chat/${chats[0].uuid}` },
      { label: 'Move to…', run: (at, row) => openPicker(at, chats, row) },
      !one && { label: 'Go through one by one', run: () => startPass(chats, true) },
      inProject.length && { label: 'Remove from project', run: () => takeOut('project', inProject, chats) },
      inSection.length && { label: 'Remove from section', run: () => takeOut('sidebar', inSection, chats) },
      openChannels().length && { label: 'Import into Cowork project…', run: () => importChats(chats, null) },
      { label: 'Rename…', run: () => renameOne(chats[0]), disabled: !one },
      { label: pinLabel(chats), run: () => pinItems(chats) },
      { label: markLabel(chats), run: () => markItems(chats), disabled: !chats.some(c => c.markable), why: 'claude.ai can mark only chats Claude has replied in.' },
      { label: 'Export…', run: () => exportChats(chats) },
      'sep',
      { label: one ? 'Archive…' : `Archive ${plural(chats.length, 'chat')}…`, run: () => archiveChats(chats) },
      { label: one ? 'Delete…' : `Delete ${plural(chats.length, 'chat')}…`, run: () => deleteItems(chats), danger: true },
    ];
  }

  function takeOut(way, items, asked) {
    later(fileJob(way, items.map(c => ({ c, to: null }))), asked);
  }

  function projectMenu(p) {
    return [
      { head: p.name },
      { label: 'Open in claude.ai ↗', href: `/project/${p.uuid}` },
      p.moved_to && { label: 'Open its Cowork project ↗', href: channelPath(p.moved_to) },
      convertible(p) && { label: 'Convert to Cowork project…', run: () => convertProject(p), disabled: p.is_private === false, why: NO_SHARED_CONVERT },
      'sep',
      { label: 'Delete project…', run: () => deleteProject(p), danger: true, disabled: !p.can_delete, why: 'Only the project’s owner can delete it.' },
    ];
  }

  function channelMenu(ch) {
    const owner = { disabled: !ch.owned, why: OWNER_ONLY };
    return [
      { head: ch.name },
      { label: 'Open in claude.ai ↗', href: channelPath(ch.id) },
      { label: 'Rename…', run: () => renameChannel(ch), ...owner },
      { label: ch.archived ? 'Restore' : 'Archive…', run: () => archiveChannel(ch), ...owner },
      'sep',
      { label: 'Delete Cowork project…', run: () => deleteChannel(ch), danger: true, ...owner },
    ];
  }

  function folderMenu(f) {
    const why = noFolderDelete(f);
    return [
      { head: f.path },
      { label: 'Open in claude.ai ↗', href: folderPath(f) },
      { label: 'Rename…', run: () => renameFolder(f), disabled: !f.can.has('rename'), why: NOT_ALLOWED },
      'sep',
      { label: 'Delete folder…', run: () => deleteFolder(f), danger: true, disabled: !!why, why },
    ];
  }

  // claude.ai has no released way to move a thread to another Cowork project,
  // so the menu has no move.
  function threadMenu(threads) {
    const one = threads.length === 1;
    const hidden = threads.filter(t => !S.visible.includes(t.uuid)).length;
    const open = threads.filter(resolvable);
    const resolved = threads.filter(isResolved);
    return [
      { head: one ? title(threads[0]) : `${plural(threads.length, 'selected thread')}${hidden ? ` (${hidden} not shown)` : ''}` },
      one && { label: 'Open in new tab ↗', href: itemPath(threads[0]) },
      { label: 'Rename…', run: () => renameOne(threads[0]), disabled: !one },
      { label: pinLabel(threads), run: () => pinItems(threads), disabled: !!S.sidebarError, why: noSections() },
      { label: markLabel(threads), run: () => markItems(threads) },
      open.length && { label: one ? 'Resolve' : `Resolve ${plural(open.length, 'thread')}`, run: () => resolveThreads(threads, true) },
      resolved.length && { label: one ? 'Reopen' : `Reopen ${plural(resolved.length, 'thread')}`, run: () => resolveThreads(threads, false) },
      { label: 'Export…', run: () => exportChats(threads) },
      'sep',
      { label: one ? 'Delete…' : `Delete ${plural(threads.length, 'thread')}…`, run: () => deleteItems(threads), danger: true },
    ];
  }

  function artifactMenu(artifacts) {
    const one = artifacts.length === 1;
    if (artifacts[0].owner) return [{ head: title(artifacts[0]) }, { label: 'Open in new tab ↗', href: itemPath(artifacts[0]) }];
    const inFolder = artifacts.filter(a => a.folder);
    const inProjects = placesFor(artifacts, true).filter(p => p.out);
    const hidden = artifacts.filter(a => !S.visible.includes(a.uuid)).length;
    return [
      { head: one ? title(artifacts[0]) : `${plural(artifacts.length, 'selected artifact')}${hidden ? ` (${hidden} not shown)` : ''}` },
      one && { label: 'Open in new tab ↗', href: itemPath(artifacts[0]) },
      S.folders && { label: 'Move to…', run: (at, row) => openPicker(at, artifacts, row) },
      S.folders && !one && { label: 'Go through one by one', run: () => startPass(artifacts, true) },
      inFolder.length && { label: 'Remove from folder', run: () => takeOut('folder', inFolder, artifacts) },
      addable(artifacts[0]) && { label: 'Add to project…', run: (at, row) => openPicker(at, artifacts, row, true) },
      inProjects.length === 1 && { label: `Remove from “${inProjects[0].name}”`, run: () => later(fileIn(inProjects[0], artifacts), artifacts) },
      inProjects.length > 1 && { label: 'Remove from project…', run: (at, row) => openPicker(at, artifacts, row, true) },
      { label: 'Rename…', run: () => renameOne(artifacts[0]), disabled: !one },
      { label: pinLabel(artifacts), run: () => pinItems(artifacts) },
      { label: 'Duplicate', run: () => duplicateArtifacts(artifacts) },
      'sep',
      { label: one ? 'Delete…' : `Delete ${plural(artifacts.length, 'artifact')}…`, run: () => deleteItems(artifacts), danger: true },
    ];
  }

  // Opens a menu with these items, and marks what it's for.
  function openMenu(left, top, items, mark) {
    closeMenu();
    const m = ui.menu;
    menuRuns = [];
    m.innerHTML = items.filter(Boolean).map(it => {
      if (it === 'sep') return '<hr>';
      if (it.head) return `<div class="mhead" title="${esc(it.head)}">${esc(it.head)}</div>`;
      if (it.href) return `<a role="menuitem" href="${esc(it.href)}" target="_blank" rel="noopener">${esc(it.label)}</a>`;
      assert(typeof it.run === 'function', `menu item ${it.label} needs an action`);
      menuRuns.push(it.run);
      return `<button type="button" role="menuitem" data-i="${menuRuns.length - 1}"${it.danger ? ' class="danger-text"' : ''}`
        + `${it.disabled ? ` disabled${it.why ? ` title="${esc(it.why)}"` : ''}` : ''}>${esc(it.label)}</button>`;
    }).join('');
    menuMark = mark;
    mark.classList.add('ctx');
    // Measured at the corner first, so the right edge doesn't squeeze it. Near
    // an edge it opens up or to the left of the pointer, as the browser's own
    // menu does, so the pointer never lands on an item.
    m.style.left = m.style.top = '0px';
    m.hidden = false;
    const { width, height } = m.getBoundingClientRect();
    const x = left + width + 4 <= innerWidth ? left : left - width;
    const y = top + height + 4 <= innerHeight ? top : top - height;
    m.style.left = `${Math.max(4, x)}px`;
    m.style.top = `${Math.max(4, y)}px`;
    menuItems()[0]?.focus({ preventScroll: true });
  }

  // Does what an item of the open menu says. It gets the menu's place, and the id of the row it was for.
  function runMenuItem(i) {
    const run = menuRuns[i];
    assert(run, 'menu item must have an action');
    const { left, top } = ui.menu.getBoundingClientRect();
    const row = menuMark?.dataset.id;
    closeMenu();
    guard(() => run({ left, top, bottom: top - 4 }, row));
  }

  // Hides the menu but keeps its items, so a link that was just clicked
  // still opens.
  function closeMenu() {
    if (!ui.app || ui.menu.hidden) return;
    ui.menu.hidden = true;
    menuMark?.classList.remove('ctx');
    menuMark = null;
  }

  function menuItems() {
    return [...ui.menu.querySelectorAll('[role=menuitem]:not(:disabled)')];
  }

  function onMenuKey(e) {
    const items = menuItems();
    const i = items.indexOf(ui.menu.getRootNode().activeElement);
    const go = n => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Tab') { e.preventDefault(); closeMenu(); refocus(); }
  }

  // The organizer’s elements and their events.


  function buildApp(root) {
    const app = document.createElement('div');
    app.className = 'app';
    app.hidden = true;
    app.tabIndex = -1; // keeps keyboard focus inside the organizer when a focused control goes away
    app.innerHTML = `
    <header>
      <strong class="brand">Chat Tidy</strong>
      <div class="tabs" id="tabs" role="group" aria-label="What to organize"></div>
      <span class="grow"></span>
      <label class="opt" title="Leave shared projects, folders and artifacts out of the sidebar, lists and pickers"><input type="checkbox" id="hideshared"> Hide shared</label>
      <select id="org" aria-label="Account" hidden></select>
      <span id="status" class="muted"></span>
      <button type="button" id="reload">Reload</button>
      <button type="button" id="close" aria-label="Close" title="Close (Esc)">${icon('close')}</button>
    </header>
    <div id="banner" class="banner" role="alert" hidden></div>
    <div class="body">
      <nav id="side" aria-label="Places"></nav>
      <section class="main" id="main">
        <div id="passbar" class="passbar" hidden></div>
        <div class="tools">
          <label class="find">${icon('search')}<input id="q" type="search" aria-label="Search titles"><kbd>/</kbd></label>
          <span class="filter"><select id="age" aria-label="Last used"></select><button type="button" id="noage" aria-label="Clear this filter" title="Clear this filter">${icon('close')}</button></span>
          <span class="filter"><select id="sort" aria-label="Sort">
            <option value="updated">Recently used first</option>
            <option value="created">Newest first</option>
            <option value="oldest">Least recently used first</option>
            <option value="title">By title</option>
          </select></span>
          <span class="filter"><select id="group" aria-label="Group"></select></span>
        </div>
        <div class="selbar" id="selbar">
          <label class="tick"><input type="checkbox" id="all" aria-label="Select all shown"></label>
          <label class="all" id="allLabel" for="all"></label>
          <strong id="count"></strong>
          <span id="total" class="muted"></span>
          <button type="button" class="link" id="showall">Show all</button>
          <button type="button" class="link" id="clear">Clear</button>
          <button type="button" class="link" id="back"></button>
          <button type="button" class="link" id="onebyone"></button>
          <button type="button" class="link" id="foldall"></button>
          <button type="button" class="link" id="placeacts" aria-haspopup="menu"></button>
          <button type="button" class="verb primary" data-act="move" aria-haspopup="dialog">Move to… <kbd>M</kbd></button>
          <button type="button" class="verb fold2" data-act="project" aria-haspopup="dialog">Add to project…</button>
          <button type="button" class="verb" data-act="resolve">Resolve</button>
          <button type="button" class="verb" data-act="reopen">Reopen</button>
          <button type="button" class="verb" data-act="archive"></button>
          <button type="button" class="verb fold2" data-act="duplicate">Duplicate</button>
          <button type="button" class="verb danger-text fold3" data-act="delete"></button>
          <button type="button" class="verb fold1" data-act="pin"></button>
          <button type="button" class="verb fold1" data-act="rename">Rename</button>
          <button type="button" class="verb fold1" data-act="export">Export</button>
          <button type="button" class="verb fold1" data-act="pass">One by one</button>
          <button type="button" class="verb" data-act="more" aria-haspopup="menu">More ${icon('down')}</button>
          <span class="cols" id="cols"></span>
        </div>
        <div id="list"></div>
        <div id="line" role="status"></div>
      </section>
      <aside aria-label="Preview">
        <div id="preview" hidden></div>
        <div id="file" class="file" hidden></div>
      </aside>
    </div>
    <div id="modal" class="modal" hidden><div class="dialog" role="dialog" aria-modal="true"></div></div>
    <div id="menu" class="menu" role="menu" hidden></div>
    <div id="picker" class="picker" role="dialog" aria-label="Move to" hidden></div>
    <div id="ghost" class="ghost" aria-hidden="true"></div>`;
    root.appendChild(app);
    const refs = { app, dialog: app.querySelector('.dialog') };
    for (const el of app.querySelectorAll('[id]')) refs[el.id] = el;

    refs.tabs.addEventListener('click', e => {
      const tab = e.target.closest('[data-tab]');
      if (!tab) return;
      if (S.pass) finishPass();
      openTab(tab.dataset.tab);
    });
    refs.hideshared.checked = S.hideShared;
    refs.hideshared.addEventListener('change', () => setHideShared(refs.hideshared.checked));
    refs.close.addEventListener('click', () => S.close());
    refs.reload.addEventListener('click', () => guard(reload));
    refs.org.addEventListener('change', () => {
      S.org = refs.org.value;
      S.selected.clear();
      S.before = null;
      S.tabs = {};
      S.view = 'all';
      resetLine();
      closePreview();
      guard(reload);
    });

    refs.q.addEventListener('input', () => { S.query = refs.q.value; renderList(); });
    refs.age.addEventListener('change', () => { S.ageDays = Number(refs.age.value); renderList(); });
    refs.sort.addEventListener('change', () => { S.sort = refs.sort.value; renderList(); });
    refs.group.addEventListener('change', () => setGrouping(refs.group.value));
    refs.noage.addEventListener('click', () => { S.ageDays = 0; renderList(); refs.age.focus(); });
    refs.showall.addEventListener('click', () => {
      S.ageDays = 0;
      S.query = refs.q.value = '';
      renderList();
      refocus();
    });

    refs.all.addEventListener('change', () => pickAll(S.visible, refs.all.checked));
    refs.clear.addEventListener('click', () => pickAll([...picked()], false));
    refs.back.addEventListener('click', backToBefore);
    refs.onebyone.addEventListener('click', () => startPass(passable(), false));
    refs.foldall.addEventListener('click', toggleAllGroups);
    refs.placeacts.addEventListener('click', () => openPlaceMenu(S.view, refs.placeacts));
    new ResizeObserver(() => { if (ui.app) fitHeadings(); }).observe(refs.selbar);
    refs.selbar.addEventListener('click', e => {
      const btn = e.target.closest('.verb');
      if (!btn) return;
      if (btn.dataset.act === 'more') openSelectionMenu(btn);
      else if (btn.dataset.act === 'move') openPicker(btn.getBoundingClientRect(), pickedItems());
      else if (btn.dataset.act === 'project') openPicker(btn.getBoundingClientRect(), pickedItems(), null, true);
      else if (btn.dataset.act === 'pass') startPass(pickedItems(), true);
      else action(btn.dataset.act);
    });

    refs.side.addEventListener('click', e => {
      const act = e.target.closest('[data-act]');
      if (act?.dataset.act === 'placemenu') return openPlaceMenu(act.previousElementSibling.dataset.view, act);
      if (act) return void action(act.dataset.act);
      const nav = e.target.closest('[data-view]');
      if (!nav) return;
      if (S.pass) finishPass();
      openView(nav.dataset.view);
    });
    refs.list.addEventListener('click', onListClick);
    refs.list.addEventListener('focusin', onListFocus);
    for (const type of ['pointermove', 'pointerdown', 'wheel']) refs.list.addEventListener(type, touchList, { passive: true });
    refs.list.addEventListener('dragstart', onDragStart);
    refs.list.addEventListener('dragend', endDrag);
    refs.side.addEventListener('dragover', e => {
      const drop = dropTarget(e);
      markDrop(drop?.nav);
      if (!drop) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    refs.side.addEventListener('dragleave', e => {
      if (!refs.side.contains(e.relatedTarget)) markDrop(null);
    });
    refs.side.addEventListener('drop', e => {
      const target = dropTarget(e);
      endDrag();
      if (!target) return;
      e.preventDefault();
      guard(() => (target.channelId ? importChats(target.chats, target.channelId) : drop(target)));
    });
    refs.list.addEventListener('contextmenu', e => {
      const row = e.target.closest('.row');
      if (!row || e.target.closest('a') || S.held || S.pass) return; // the ↗ link keeps the browser's own menu
      e.preventDefault();
      openMenu(e.clientX, e.clientY, itemMenu(gestureChats(row.dataset.id)), row);
    });
    refs.side.addEventListener('contextmenu', e => {
      const nav = e.target.closest('.nav[data-view]');
      const items = nav && !S.held && !S.pass && placeMenu(nav.dataset.view);
      if (!items) return;
      e.preventDefault();
      openMenu(e.clientX, e.clientY, items, nav);
    });
    refs.menu.addEventListener('click', e => {
      if (e.target.closest('a')) return void closeMenu(); // the browser opens the link
      const btn = e.target.closest('button[data-i]');
      if (btn && !btn.disabled) runMenuItem(Number(btn.dataset.i));
    });
    refs.menu.addEventListener('keydown', onMenuKey);
    refs.picker.addEventListener('mousedown', e => { if (!e.target.matches('input')) e.preventDefault(); }); // the field keeps the keyboard
    refs.picker.addEventListener('input', onPickerInput);
    refs.picker.addEventListener('click', onPickerClick);
    refs.picker.addEventListener('keydown', onPickerKey);
    refs.line.addEventListener('click', onLineClick);
    refs.passbar.addEventListener('click', onPassClick);
    refs.file.addEventListener('mousedown', e => { if (!e.target.matches('input')) e.preventDefault(); });
    refs.file.addEventListener('input', onPassInput);
    refs.file.addEventListener('click', onPassClick);
    app.addEventListener('pointerdown', e => {
      if (!refs.menu.contains(e.target)) closeMenu();
      if (!refs.picker.contains(e.target)) closePicker();
    }, true);
    app.addEventListener('wheel', e => { if (!refs.picker.contains(e.target)) closePicker(); }, { passive: true });
    app.addEventListener('scroll', e => { if (!refs.menu.contains(e.target)) closeMenu(); }, true);
    for (const type of ['blur', 'resize']) window.addEventListener(type, closeMenu);
    window.addEventListener('resize', closePicker);
    refs.preview.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'close-preview') closePreview();
      else if (S.held) return;
      else if (btn.dataset.act === 'move-preview') openPicker(btn.getBoundingClientRect(), [itemById(S.previewId)], S.previewId);
      else if (btn.dataset.act === 'rename-preview') guard(() => renameOne(itemById(S.previewId)));
    });
    app.addEventListener('keydown', onKey);
    return refs;
  }

  function onKey(e) {
    e.stopPropagation(); // keep claude.ai's own shortcuts from reacting while the organizer is open
    const row = e.target.closest('.row');
    if (S.pass && [ui.menu, ui.modal, ui.picker].every(el => el.hidden)) return onPassKey(e);
    const typing = e.target.matches('input:not([type=checkbox], [type=radio]), select, textarea');
    const go = run => { e.preventDefault(); run(); };
    if (e.key === 'Escape') {
      return go(() => {
        if (!ui.menu.hidden) { closeMenu(); refocus(); }
        else if (!ui.modal.hidden) S.closeModal?.();
        else if (!ui.picker.hidden) closePicker();
        else if (!ui.preview.hidden) closePreview();
        else S.close();
      });
    }
    if (!ui.modal.hidden || !ui.menu.hidden || S.held || e.altKey) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) return go(() => (S.before ? backToBefore() : undoLast()));
    if (ctrl) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.target === ui.app || e.target === ui.q || ui.list.contains(e.target))) return go(() => step(row, e.key === 'ArrowDown' ? 1 : -1));
    if (typing) return;
    if (e.key === '/') return go(() => ui.q.focus());
    if (e.key.toLowerCase() === 'm') return go(() => openFromKeys(row));
    if (e.target !== row) return; // a button or a box in the row has keys of its own
    if (e.key === 'Enter') go(() => openPreview(row.dataset.id));
    else if (e.key === ' ') go(() => toggle(row, !picked().has(row.dataset.id), e.shiftKey));
  }

  // Moves the keyboard to the row above or below. An open preview follows once it rests.
  function step(row, by) {
    const rows = [...ui.list.querySelectorAll('.row')];
    const from = rows.indexOf(row || rowOf(S.previewId));
    const next = rows[Math.max(0, Math.min(rows.length - 1, from + by))];
    if (!next) return;
    next.focus();
    if (!S.previewId) return;
    clearTimeout(followTimer);
    followTimer = setTimeout(() => { if (S.previewId && next.matches(':focus-within')) openPreview(next.dataset.id); }, 150);
  }
  let followTimer = 0;

  // M moves the selection, or else the row that has the keyboard.
  function openFromKeys(row) {
    const items = picked().size ? pickedItems() : row ? [itemById(row.dataset.id)] : [];
    if (!items.length || !items.every(movable)) return;
    const at = picked().size ? ui.selbar.querySelector('[data-act=move]') : row.querySelector('[data-act=place]');
    openPicker(at.getBoundingClientRect(), items, row?.dataset.id);
  }

  function backToBefore() {
    picked().clear();
    for (const id of S.before) picked().add(id);
    S.before = null;
    renderSelection();
    refocus();
  }

  function onListClick(e) {
    const box = e.target.closest('[data-pick=group]');
    if (box) return pickAll(S.groups.find(g => g.id === box.closest('.group').dataset.group).items.map(c => c.uuid), box.checked);
    const heading = e.target.closest('.ghead button');
    if (heading) return toggleGroup(heading.closest('.group').dataset.group);
    const row = e.target.closest('.row');
    if (!row) return;
    const id = row.dataset.id;
    if (S.pass) return onPassRow(id);
    if (e.target.matches('[data-pick]')) return toggle(row, e.target.checked, e.shiftKey);
    if (e.target.closest('a, .tick')) return; // the open-in-new-tab link, or the label whose box gets a click of its own
    const btn = e.target.closest('[data-act]');
    if (btn && S.held) return;
    if (btn?.dataset.act === 'rowmenu') return openMenuAt(btn, itemMenu(gestureChats(id)), row);
    if (btn) return openPicker(btn.getBoundingClientRect(), gestureChats(id), id, btn.dataset.act === 'project');
    if (itemById(id).owner) return openPreview(id);
    if (e.ctrlKey || e.metaKey) return toggle(row, !picked().has(id), false);
    if (e.shiftKey) return toggle(row, true, true);
    openPreview(id);
  }

  function toggle(row, on, range) {
    const at = [...ui.list.querySelectorAll('.row')].indexOf(row);
    const id = S.visible[at];
    assert(id === row.dataset.id, 'clicked row must be where S.visible has it');
    const from = range ? anchorAt() : -1;
    pick(from < 0 ? [id] : S.visible.slice(Math.min(from, at), Math.max(from, at) + 1), on);
    S.anchor = { id, at };
    S.before = null;
    renderSelection();
  }

  // Ticks or clears a whole list or group. That can replace a selection made by
  // hand, so the one before it can be brought back.
  function pickAll(ids, on) {
    const before = new Set(picked());
    pick(ids, on);
    S.before = before.size > 0 && before.size !== picked().size ? before : null;
    renderSelection();
  }

  // Selects these items, as far as they can be, or takes them out of the selection.
  function pick(ids, on) {
    for (const id of on ? tickable(ids) : ids) on ? picked().add(id) : picked().delete(id);
  }

  // Where the last clicked row is now, or -1. The list may have changed since.
  function anchorAt() {
    if (!S.anchor) return -1;
    const { id, at } = S.anchor;
    return S.visible[at] === id ? at : S.visible.indexOf(id);
  }

  // A gesture on a selected chat acts on the whole selection, as the toolbar
  // does. On any other chat it acts on that chat alone and leaves the
  // selection as it is.
  function gestureChats(id) {
    if (!picked().has(id)) {
      const c = itemById(id);
      assert(c, 'a chat in the list must be loaded');
      return [c];
    }
    return pickedItems();
  }

  var css = `
:host { all: initial; }
[hidden] { display: none !important; }
.launch {
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483000;
  font: 500 12px/1 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  padding: 8px 12px; border-radius: 999px; border: 1px solid rgba(0,0,0,.15);
  background: #fff; color: #333; opacity: .55; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.12);
}
:host([data-theme=dark]) .launch { background: #2b2926; color: #e8e4de; border-color: rgba(255,255,255,.15); }
.launch:hover, .launch:focus-visible, .launch:has(span:not(:empty)) { opacity: 1; }
.launch span:not(:empty)::before { content: "·"; margin-right: 6px; }

/* Colours. Each strong one has a single job: orange is what you picked and
   where it will land, red removes something for good, amber is to be read
   before going on. */
.app {
  color-scheme: light;
  --bg: #f4f2ec;      /* the frame: header and sidebar */
  --panel: #fdfcfa;   /* the work: list and preview */
  --pop: #fff;        /* floating: menus, dialogs, the search field */
  --cur: #ebe8df;     /* hover, the open sidebar entry, the previewed row */
  --ink: #1f1e1c; --muted: #625f58;
  --line: #e4e0d6;    /* between areas */
  --edge: #857f74;    /* around what can be filled in */
  --acc: #b3532f; --acc-ink: #fff; --sel: #fbe9d8;
  --danger: #b42318; --danger-fill: #b42318; --danger-bg: #f8d8da;
  --warn-bg: #faf0d7; --warn-ink: #6b4200;
  --shadow: 0 0 0 1px rgba(40,34,24,.1), 0 12px 32px rgba(40,34,24,.18);
  --scrim: rgba(40,34,24,.38);
}
:host([data-theme=dark]) .app {
  color-scheme: dark;
  --bg: #1c1b19; --panel: #242320; --pop: #302e2a; --cur: #373530;
  --ink: #edeae4; --muted: #aba69c; --line: #3a3732; --edge: #89847a;
  --acc: #e08a63; --acc-ink: #1c1b19; --sel: #432e21;
  --danger: #ff9a8f; --danger-fill: #c2362b; --danger-bg: #47231f;
  --warn-bg: #40311a; --warn-ink: #f2cd92;
  --shadow: 0 0 0 1px rgba(255,255,255,.1), 0 12px 32px rgba(0,0,0,.5);
  --scrim: rgba(0,0,0,.55);
}

/* Shared pieces */
.app {
  position: fixed; inset: 0; z-index: 2147483001; display: grid; grid-template-rows: 44px auto minmax(0, 1fr);
  background: var(--bg); color: var(--ink);
  font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
.app:focus, .app:focus-visible { outline: none; }
* { box-sizing: border-box; }
button, select, input { font: inherit; color: inherit; }
button, .btn {
  border: 0; background: none; border-radius: 6px; padding: 0 10px; min-height: 28px; cursor: pointer;
  color: inherit; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
}
button:hover:not(:disabled), .btn:hover { background: var(--cur); }
button:disabled { opacity: .45; cursor: default; }
button.primary { background: var(--ink); color: var(--panel); font-weight: 600; }
button.primary:hover:not(:disabled) { background: var(--ink); opacity: .88; }
button.soft { background: var(--cur); }
button.danger { background: var(--danger-fill); color: #fff; font-weight: 600; }
button.danger:hover:not(:disabled) { background: var(--danger-fill); opacity: .9; }
button.danger-text { color: var(--danger); }
button.link { text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--edge); }
:focus-visible { outline: 2px solid var(--acc); outline-offset: 1px; }
input[type=search], input.full { border: 1px solid var(--edge); background: var(--pop); border-radius: 6px; padding: 0 10px; height: 32px; }
input[type=checkbox], input[type=radio] { width: 16px; height: 16px; accent-color: var(--acc); margin: 0; flex: none; cursor: pointer; }
input:disabled { cursor: default; }
::placeholder { color: var(--muted); opacity: 1; }
.i { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
.i .fill { fill: currentColor; stroke: none; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.grow { flex: 1; }
.cut { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.full { width: 100%; }
.err { color: var(--danger); }
.warn { background: var(--warn-bg); color: var(--warn-ink); padding: 8px 10px; border-radius: 6px; }
.gone { background: var(--danger-bg); padding: 8px 10px; border-radius: 6px; display: flex; gap: 8px; align-items: center; }
.gone .i { color: var(--danger); }

/* Header */
header { display: flex; align-items: center; gap: 8px; padding: 0 12px 0 18px; border-bottom: 1px solid var(--line); min-width: 0; }
.brand { font-size: 15px; margin-right: 10px; white-space: nowrap; }
.tabs { display: flex; background: var(--cur); border-radius: 8px; padding: 2px; flex: none; }
.tabs [aria-pressed=true] { background: var(--pop); font-weight: 600; box-shadow: 0 0 0 1px var(--line); }
.opt { display: inline-flex; align-items: center; gap: 8px; padding: 0 8px; min-height: 28px; cursor: pointer; white-space: nowrap; }
#org { border: 0; border-radius: 6px; background: var(--bg); height: 28px; padding: 0 4px; max-width: 200px; cursor: pointer; }
#org:hover { background: var(--cur); }
#status { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
.banner { background: var(--warn-bg); color: var(--warn-ink); padding: 10px 18px; border-bottom: 1px solid var(--line); }
.body { grid-row: 3; position: relative; display: grid; grid-template-columns: 240px minmax(0, 1fr) auto; min-height: 0; }

/* Sidebar */
nav { overflow: auto; overscroll-behavior: contain; border-right: 1px solid var(--line); padding: 8px; }
.navrow { position: relative; }
.nav { width: 100%; gap: 8px; text-align: left; }
.nav .i { color: var(--muted); width: 14px; height: 14px; }
.nav.on { background: var(--cur); font-weight: 600; }
.nav.inside { padding-left: 24px; }
.nav.closed { color: var(--muted); }
.nl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc { color: var(--muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; min-width: 14px; text-align: right; }
.dots { position: absolute; right: 0; top: 0; width: 28px; padding: 0; justify-content: center; opacity: 0; }
.navrow:hover .dots, .dots:focus-visible, .nav.on + .dots, .nav.ctx + .dots { opacity: 1; }
.navrow:hover .nav:not(:last-child), .navrow:focus-within .nav:not(:last-child), .nav.on:not(:last-child), .nav.ctx:not(:last-child) { padding-right: 32px; }
.navhead {
  display: flex; justify-content: space-between; align-items: center; min-height: 28px; margin: 10px 2px 2px 10px;
  color: var(--muted); font-size: 12px; font-weight: 600;
}
.navhead button { padding: 0 6px; }
.navnote { margin: 4px 10px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.dragging .nav.no { opacity: .35; }
.dragging .navhead { color: var(--ink); white-space: nowrap; }
.dragging .navhead button { display: none; }
.dragging .dots { visibility: hidden; }
.nav.drop { background: var(--sel); box-shadow: inset 0 0 0 2px var(--acc); font-weight: 600; }
.nav.drop .nc { color: var(--ink); font-weight: 600; }
.nav.ctx, .row.ctx { box-shadow: inset 0 0 0 2px var(--acc); }

/* Search and filters */
.main {
  background: var(--panel); display: grid; grid-template-rows: auto 36px minmax(0, 1fr) auto; grid-template-columns: minmax(0, 1fr);
  min-width: 0; min-height: 0; container-type: inline-size;
}
.tools { display: flex; align-items: center; gap: 8px; padding: 8px 16px; }
.find { flex: 1; min-width: 120px; position: relative; display: flex; }
.find input { width: 100%; padding: 0 34px 0 32px; }
.find .i { position: absolute; left: 9px; top: 8px; color: var(--muted); }
.find kbd { position: absolute; right: 9px; top: 7px; }
kbd { font: 11px/16px ui-monospace, monospace; border: 1px solid var(--edge); border-radius: 4px; padding: 0 5px; opacity: .8; }
.filter { display: inline-flex; align-items: center; height: 32px; border-radius: 6px; padding: 0 4px 0 10px; }
.filter select { border: 0; background: var(--panel); height: 28px; padding: 0 2px 0 4px; font-weight: 600; field-sizing: content; cursor: pointer; }
.filter:hover, .filter:hover select { background: var(--cur); }
.filter.set, .filter.set select { background: var(--sel); }
.filter button { padding: 0 6px; }
select option { background: var(--pop); }

/* The line above the list: what's shown, or what to do with the selection. Its
   height never changes, so selecting doesn't move the rows. */
.selbar, #list { scrollbar-gutter: stable; }
.selbar { overflow: hidden; display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--line); }
.selbar :focus-visible { outline-offset: -2px; }
.tick { display: grid; place-items: center; align-self: stretch; width: 44px; flex: none; cursor: pointer; }
.all { font-weight: 600; cursor: pointer; white-space: nowrap; margin-right: 6px; }
#count { white-space: nowrap; margin-right: 6px; }
.cols { margin-left: auto; align-self: stretch; display: grid; grid-template-columns: var(--cols); align-items: center; font-size: 12px; color: var(--muted); font-weight: 600; flex: none; }
.cols.off { display: none; }
.cols span { padding-left: 9px; }

/* The list */
.main { --cols: 220px 96px 88px; }
.main[data-list=plain] { --cols: 96px 160px; }
.main[data-list=artifact] { --cols: 104px 150px 180px 128px 96px 80px; }
#list { overflow: auto; overscroll-behavior: contain; }
.row {
  display: grid; grid-template-columns: 44px 16px minmax(0, 1fr) var(--cols); align-items: center; height: 34px; cursor: pointer;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
}
.row:hover, .row.cur { background: var(--cur); }
.row.sel { background: var(--sel); }
.row.dragging { opacity: .5; }
:is(.row, .row *):focus-visible { outline-offset: -2px; }
.mark .i { width: 11px; height: 11px; display: block; }
.title { display: flex; gap: 10px; align-items: center; padding-right: 10px; min-width: 0; }
.t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.unread .t { font-weight: 650; }
.sec { color: var(--muted); font-size: 12px; margin-left: auto; white-space: nowrap; flex: none; }
.cell { font-size: 13px; color: var(--muted); padding-left: 9px; }
.cell.pull { color: var(--ink); }
.cell.open-to-all { color: var(--warn-ink); font-weight: 600; }
/* Where a row's item is, which is also the button to move it. An artifact has one for its projects too. */
span.pull { display: flex; min-width: 0; }
button.pull { justify-content: space-between; width: 100%; padding: 0 9px; min-width: 0; font-weight: 400; }
.pull .i { opacity: 0; width: 13px; color: var(--muted); }
.pull :is(.hint, .pl:empty) { display: none; }
.pull .hint { color: var(--muted); }
.row:is(:hover, :focus-within) button.pull { background: var(--pop); box-shadow: inset 0 0 0 1px var(--edge); }
.row:is(:hover, :focus-within) .pull .i { opacity: 1; }
.row:is(:hover, :focus-within) .pl:empty + .hint { display: inline; }
.row.going { color: var(--muted); }
.row.going > :is(.tick, .mark, .acts) { opacity: .45; }
.row.going button.pull { background: none; box-shadow: none; }
.pull[data-to] > * { display: none; }
.pull[data-to]::before { content: attr(data-to); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.acts { display: flex; justify-content: flex-end; padding-right: 10px; }
.acts :is(button, a) { padding: 0 6px; }
.acts :is(a, .mv) { visibility: hidden; }
.row:is(:hover, :focus-within) .acts :is(a, .mv) { visibility: visible; }
.row :is(button, a):hover { background: var(--line); }
.ghead { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; height: 34px; margin: 0; background: var(--bg); border-bottom: 1px solid var(--line); font-size: 14px; }
.ghead button { flex: 1; min-width: 0; height: 33px; border-radius: 0; padding: 0 16px 0 0; gap: 8px; text-align: left; }
.ghead .i { width: 14px; height: 14px; margin-left: -3px; }
.ghead [aria-expanded=false] .i:first-child { transform: rotate(-90deg); }
.ghead :focus-visible { outline-offset: -2px; }
.ghead .small { font-weight: 400; }
.ghead .peek { flex: 1; }
#list:has(.ghead) { scroll-padding-top: 36px; } /* keeps a focused row out from under the heading */
.gname { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: none; max-width: 60%; }
.empty { padding: 28px 44px; margin: 0; color: var(--muted); }

/* The line under the list: what's running, what was done, what went wrong */
.problems { max-height: 132px; overflow: auto; overscroll-behavior: contain; } /* three of them */
.lrow { position: relative; display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 12px 0 16px; border-top: 1px solid var(--line); background: var(--bg); }
.lrow.bad { background: var(--warn-bg); color: var(--warn-ink); }
.lrow .ok { color: var(--acc); stroke-width: 2; }
.lrow button:disabled { opacity: .6; }
.lbar { position: absolute; left: 0; top: -2px; height: 2px; width: 0; background: var(--acc); }

/* Preview */
aside { width: 420px; border-left: 1px solid var(--line); background: var(--panel); min-height: 0; display: grid; grid-template: minmax(0, 1fr) auto / minmax(0, 1fr); }
aside:has(> #preview[hidden]) { display: none; }
#preview { min-height: 0; display: grid; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); }
.phead { padding: 10px 16px 12px 20px; }
.pbtns { display: flex; align-items: center; margin: 0 -6px 4px 0; }
.phead h2 { font-size: 16px; line-height: 1.35; margin: 0 0 8px; overflow-wrap: anywhere; }
.facts { display: grid; grid-template-columns: 84px minmax(0, 1fr); margin: 0; line-height: 24px; }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.pbody { overflow: auto; overscroll-behavior: contain; padding: 0 20px 16px; border-top: 1px solid var(--line); }
.msg { padding-top: 14px; }
.who { font-size: 12px; font-weight: 600; color: var(--muted); margin-bottom: 2px; }
.msg.you .who { color: var(--ink); }
.txt { white-space: pre-wrap; overflow-wrap: anywhere; }
.picture { width: 100%; border: 1px solid var(--line); border-radius: 6px; }

/* One by one: how far it is above the list, and the places under the preview */
.passbar { grid-row: 1 / 3; display: grid; align-content: center; gap: 6px; padding: 8px 16px; min-height: 84px; border-bottom: 1px solid var(--line); }
.passbar > div:first-child { display: flex; align-items: center; gap: 10px; }
.track { height: 4px; background: var(--cur); border-radius: 2px; overflow: hidden; }
.track i { display: block; height: 4px; background: var(--acc); }
.passing :is(.tools, .selbar, .opt, #org, #reload, .dots, .navhead button, .lrow:not(.bad), [data-act=move-preview], [data-act=close-preview], [data-act=select]) { display: none; }
.passing aside { width: 540px; }
.main[data-list=pass] { --cols: 210px; }
[data-list=pass] .row.cur { background: var(--sel); }
[data-list=pass] .tick { cursor: inherit; }
[data-list=pass] .tick .i { width: 14px; height: 14px; color: var(--muted); }
[data-list=pass] .failed :is(.i, .cell) { color: var(--danger); }
.row.was { color: var(--muted); }
.file { border-top: 1px solid var(--line); background: var(--bg); padding: 12px 20px; }
.slots { display: grid; grid-auto-flow: column; grid-template: repeat(5, 32px) / repeat(2, minmax(0, 1fr)); gap: 0 10px; margin: 8px -6px; }
.slots.found { display: block; height: 160px; overflow: auto; overscroll-behavior: contain; }
.slots hr { border: 0; border-top: 1px solid var(--line); margin: 6px 0; }
.keys { display: flex; gap: 6px; }
.file .ask { min-height: 236px; padding: 0; } /* as tall as what it covers */

/* Menus and dragging */
.menu { position: fixed; z-index: 20; min-width: 200px; max-width: 320px; padding: 6px; background: var(--pop); border-radius: 12px; box-shadow: var(--shadow); }
.menu :is(button, a) {
  display: flex; width: 100%; border-radius: 6px; padding: 0 10px; min-height: 30px; align-items: center;
  text-align: left; color: inherit; text-decoration: none; cursor: pointer;
}
.menu button:disabled { cursor: default; }
.menu :is(button:hover:not(:disabled), a:hover, :focus-visible) { background: var(--cur); outline: none; }
.menu .danger-text { color: var(--danger); }
.menu hr { border: 0; border-top: 1px solid var(--line); margin: 6px 0; }
.mhead { padding: 6px 10px 4px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* The picker for where things go */
.picker {
  position: fixed; z-index: 20; width: 320px; display: flex; flex-direction: column; padding: 8px; overflow: hidden;
  background: var(--pop); border-radius: 12px; box-shadow: var(--shadow);
}
.ttl { margin: 4px 8px 8px; font-weight: 600; flex: none; }
.picker .full { flex: none; }
.ops { overflow: auto; overscroll-behavior: contain; margin-top: 6px; }
.ops hr { border: 0; border-top: 1px solid var(--line); margin: 6px 0; }
.ops p { margin: 8px; }
.oh { font-size: 12px; font-weight: 600; color: var(--muted); padding: 8px 8px 2px; }
.op { width: 100%; text-align: left; padding: 0 8px; min-height: 30px; }
.op .cut { flex: 1; }
.op .i { color: var(--muted); }
.op.hi { background: var(--sel); box-shadow: inset 0 0 0 2px var(--acc); }
.ask { padding: 10px; }
.ask p { margin: 8px 0 12px; }
.ask div { display: flex; gap: 8px; }
.ghost {
  position: fixed; top: -200px; left: 0; max-width: 320px; padding: 5px 12px; border-radius: 6px;
  background: var(--acc); color: var(--acc-ink); font-weight: 600; pointer-events: none;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* Dialogs */
.modal { position: fixed; inset: 0; background: var(--scrim); display: grid; place-items: center; z-index: 10; }
.dialog { background: var(--pop); width: min(560px, 94vw); max-height: 86vh; overflow: auto; border-radius: 12px; padding: 20px 22px; box-shadow: var(--shadow); }
.dialog h2 { margin: 0 0 12px; font-size: 18px; line-height: 1.35; overflow-wrap: anywhere; }
.dialog p { margin: 0 0 10px; }
.dfoot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.dfoot button { min-height: 32px; }
.check { display: flex; gap: 8px; align-items: flex-start; margin: 10px 0; cursor: pointer; }
.check input { margin-top: 2px; }
.check.sub { margin-left: 24px; }
.titles { list-style: none; max-height: 250px; overflow: auto; border-block: 1px solid var(--line); margin: 0 0 12px; padding: 0; }
.titles li { display: flex; gap: 12px; justify-content: space-between; align-items: center; min-height: 29px; }
.titles .small { white-space: nowrap; max-width: 60%; overflow: hidden; text-overflow: ellipsis; }
.titles.why li { align-items: baseline; }
.titles.why .small { white-space: normal; }
.plist { max-height: 300px; overflow: auto; border-block: 1px solid var(--line); margin: 8px 0; }
.pick { display: flex; gap: 10px; align-items: center; min-height: 32px; padding: 0 8px; border-radius: 6px; cursor: pointer; }
.pick:hover { background: var(--cur); }
.pn { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.newp { margin-top: 8px; }
.tag { font-size: 12px; color: var(--muted); white-space: nowrap; }
.bar { height: 6px; background: var(--cur); border-radius: 3px; overflow: hidden; margin: 6px 0 10px; }
.bar > div { height: 100%; width: 0; background: var(--acc); transition: width .2s; }
@media (prefers-reduced-motion: reduce) { .bar > div { transition: none; } }

/* Narrower windows: columns and buttons fold away, and the preview covers the list */
@container (max-width: 1140px) {
  [data-list=artifact] > :is(.selbar, #list) { --cols: 150px 180px 128px 96px 80px; }
  .c-type { display: none; }
}
@container (max-width: 1030px) {
  [data-list=artifact] > :is(.selbar, #list) { --cols: 140px 160px 96px 80px; }
  .c-open { display: none; }
}
@container (max-width: 900px) {
  :is(.selbar, #list) { --cols: 182px 92px 76px; }
  [data-list=plain] > :is(.selbar, #list) { --cols: 92px 150px; }
  [data-list=artifact] > :is(.selbar, #list) { --cols: 122px 126px 92px 76px; }
  .fold1 { display: none; }
}
@container (max-width: 700px) {
  :is(.selbar, #list) { --cols: 136px 92px 44px; }
  [data-list=plain] > :is(.selbar, #list) { --cols: 92px 120px; }
  [data-list=artifact] > :is(.selbar, #list) { --cols: 118px 92px 44px; }
  .sec, :is(.row, .cols) .c-proj, .fold2, .acts a { display: none; }
}
@container (max-width: 560px) {
  .tools { flex-wrap: wrap; gap: 4px 2px; padding: 8px 8px 4px; }
  .find { flex: 1 0 100%; }
  :is(.selbar, #list) { --cols: 106px 92px 36px; }
  [data-list=artifact] > :is(.selbar, #list) { --cols: 100px 92px 36px; }
  .cols, .fold3, .selbar kbd, .lnum, .lrow kbd { display: none; }
}
@container (max-width: 700px) { [data-list=pass] > #list { --cols: 160px; } }
/* No room for where things are: the title matters more, and a row's menu still moves it. */
@container (max-width: 430px) {
  :is([data-list=chat], [data-list=thread], [data-list=artifact]) > :is(.selbar, #list) { --cols: 92px 36px; }
  .row .place, .all, .selbar [data-act=archive] { display: none; }
  .selbar button { padding: 0 6px; }
}
@media (max-width: 1100px) {
  .body { grid-template-columns: 208px minmax(0, 1fr); }
  aside { position: absolute; top: 84px; right: 0; bottom: var(--under, 0); width: min(420px, 94vw); z-index: 3; box-shadow: var(--shadow); }
  #status.done { display: none; }
}
@media (max-width: 768px) {
  aside { top: 120px; }
  .app { grid-template-rows: auto auto minmax(0, 1fr); }
  header { flex-wrap: wrap; min-height: 44px; }
  .brand { display: none; }
}
@media (max-width: 1100px) {
  .passing .body { grid-template-columns: minmax(0, 1fr) auto; }
  .passing nav { display: none; }
  .passing aside { position: static; width: 480px; box-shadow: none; }
}
@media (max-width: 600px) {
  .body { grid-template-columns: 150px minmax(0, 1fr); }
  .passing .body { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 820px) {
  .passing .body { grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); }
  .passing .main { display: block; container-type: normal; }
  .passing #list { display: none; }
  .passing .problems { max-height: 88px; }
  .passing aside { width: auto; border-left: 0; }
}
`;

  // The launch button, and opening and closing the organizer.


  function main() {
    const host = document.createElement('div');
    host.id = 'claude-chat-tidy';
    const attach = () => { if (!host.isConnected) (document.body || document.documentElement).appendChild(host); };
    attach();
    setInterval(attach, 3000); // claude.ai's page code may replace the body
    const root = host.attachShadow({ mode: 'open' });
    applyStyles(root, css);
    const launch = document.createElement('button');
    launch.className = 'launch';
    launch.type = 'button';
    const left = document.createElement('span'); // what line.js says of changes on their way
    launch.append('Organize chats', left);
    launch.title = 'Open Claude Chat Tidy (Alt+Shift+O)';
    launch.addEventListener('click', open);
    root.appendChild(launch);

    function open() {
      attach();
      host.dataset.theme = isDark() ? 'dark' : 'light';
      if (!ui.app) {
        Object.assign(ui, buildApp(root), { left });
        start();
      }
      ui.app.hidden = false;
      launch.hidden = true;
      ui.q.focus();
    }
    function close() {
      if (!ui.app || S.held) return; // changes in the line go on
      closeMenu();
      closePicker();
      if (S.pass) finishPass();
      ui.app.hidden = true;
      launch.hidden = false;
    }
    S.close = close;

    // Changes that wait for their turn are gone with the page.
    window.addEventListener('beforeunload', e => { if (S.busy || S.onWait) e.preventDefault(); });
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Organize chats', open);
    document.addEventListener('keydown', e => {
      if (e.altKey && e.shiftKey && e.code === 'KeyO') {
        e.preventDefault();
        if (ui.app && !ui.app.hidden) close(); else open();
      } else if (ui.app && !ui.app.hidden && (!document.activeElement || document.activeElement === document.body)) {
        // The browser gives the keyboard to the page when the control that had
        // it goes away. While the organizer is open, the keys are still for it.
        e.stopPropagation();
        refocus();
        if (!ui.app.dispatchEvent(new KeyboardEvent('keydown', e))) e.preventDefault();
      }
    }, true);
  }

  main();

})();
