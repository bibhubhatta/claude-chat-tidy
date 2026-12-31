// ==UserScript==
// @name         Claude Chat Tidy
// @namespace    claude-chat-tidy
// @version      0.14.0
// @description  Organize claude.ai chats in bulk: move them into projects or import them into Cowork projects, sort them into sections, archive, pin, rename, export and delete chats and Cowork threads, and manage projects and artifacts.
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

  const PAGE_SIZE = 100;          // list endpoints page size (limit=100 is accepted)
  const THREAD_PAGE = 200;        // messages per page of a thread, as the web app asks
  const FILES_PAGE = 500;         // files per page of a Cowork project, as the web app asks
  const MOVE_BATCH = 20;          // chats per move_many call
  const WRITE_GAP_MS = 400;       // pause between write calls
  const READ_GAP_MS = 200;        // pause between conversation reads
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
    fileArtifacts: new Map(), // Cowork project id -> ids of the artifacts among its files, once read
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
    busy: false,
    // 'all' | 'none' | 'pinned' | a project uuid | a section id | a Cowork project id |
    // 'artifacts' | 'artifacts:pinned' | 'artifacts:shared' | 'artifacts:type:<type>' | 'artifacts:folder:<id>'
    view: 'all',
    hideShared: readSetting(HIDE_SHARED_KEY) === '1', // leave shared projects, folders and artifacts out of the sidebar, lists and pickers
    groupBy: readGroupings(), // kind of list -> how it's grouped, or '' when it isn't
    collapsed: new Set(), // the groups that are closed, as groupKey names them
    people: new Map(),    // account id in the Cowork API -> name, or '' when claude.ai didn't give one
    query: '',
    ageDays: 0,
    sort: 'updated',
    selected: new Set(),
    anchor: null,         // last clicked row, for shift-click ranges: { id, at }, its uuid and place in S.visible
    visible: [],          // uuids in display order; one listed under several projects repeats
    previewId: null,
    previewSeq: 0,
    drag: null,           // uuids of the chats being dragged
  };

  // The toolbar buttons for each kind of item the list shows.
  const TOOLBAR = {
    chat: ['move', 'unproject', 'import', 'rename', 'pin', 'export', 'more', 'archive', 'delete', 'clear'],
    thread: ['rename', 'pin', 'resolve', 'reopen', 'export', 'more', 'delete', 'clear'],
    artifact: ['folder', 'rename', 'pin', 'duplicate', 'more', 'delete', 'clear'],
  };

  const SORTS = {
    updated: (a, b) => b.updated_at.localeCompare(a.updated_at),
    oldest: (a, b) => a.updated_at.localeCompare(b.updated_at),
    created: (a, b) => b.created_at.localeCompare(a.created_at),
    title: (a, b) => title(a).localeCompare(title(b)),
  };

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

  let ui = null;          // element references, built on first open
  let onWait = null;      // set while a bulk run is showing progress
  let closeModal = null;  // set while a closable dialog is open
  let menuRuns = [];      // what each item of the open context menu does
  let menuMark = null;    // the row or sidebar entry the open context menu is for

  function main() {
    const host = document.createElement('div');
    host.id = 'claude-chat-tidy';
    const attach = () => { if (!host.isConnected) (document.body || document.documentElement).appendChild(host); };
    attach();
    setInterval(attach, 3000); // claude.ai's page code may replace the body
    const root = host.attachShadow({ mode: 'open' });
    applyStyles(root, styles());
    const launch = document.createElement('button');
    launch.className = 'launch';
    launch.type = 'button';
    launch.textContent = 'Organize chats';
    launch.title = 'Open Claude Chat Tidy (Alt+Shift+O)';
    launch.addEventListener('click', open);
    root.appendChild(launch);

    function open() {
      attach();
      host.dataset.theme = isDark() ? 'dark' : 'light';
      if (!ui) {
        ui = buildApp(root);
        start();
      }
      ui.app.hidden = false;
      launch.hidden = true;
      ui.q.focus();
    }
    function close() {
      if (!ui || S.busy) return;
      closeMenu();
      ui.app.hidden = true;
      launch.hidden = false;
    }
    S.close = close;

    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Organize chats', open);
    document.addEventListener('keydown', e => {
      if (e.altKey && e.shiftKey && e.code === 'KeyO') {
        e.preventDefault();
        if (ui && !ui.app.hidden) close(); else open();
      }
    }, true);
  }

  // ---------------------------------------------------------------- startup

  function start() {
    guard(reload);
  }

  async function reload() {
    begin();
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
    S.chats = await fetchChats(S.org, n => setStatus(`Loading chats… ${n}`));
    const ids = new Set(S.chats.map(c => c.uuid));
    S.selected = new Set([...S.selected].filter(id => ids.has(id)));
    if (S.previewId && !itemById(S.previewId)) closePreview();
    const time = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    setStatus(`${plural(S.chats.length, 'chat')} · ${plural(S.projects.length, 'project')} · loaded ${time}`);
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
  // shows in the sidebar and leaves the rest working.
  async function loadSidebar() {
    try {
      S.sidebar = readSidebar((await fetchSettings(S.org)).entries);
      S.sidebarError = '';
    } catch (e) {
      S.sidebar = readSidebar({});
      S.sidebarError = e.message;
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
      'all', 'none', 'pinned', 'artifacts', 'artifacts:pinned',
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

  function readGroupings() {
    return Object.fromEntries(Object.entries(GROUPINGS).map(([kind, ways]) => {
      const by = readSetting(GROUP_KEY + kind);
      return [kind, Object.hasOwn(ways, by) ? by : ''];
    }));
  }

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

  // Opens a sidebar entry. A Cowork project's threads are read each time it's opened.
  function openView(view) {
    S.view = view;
    if (S.previewId && !chatById(S.previewId)) closePreview(); // a thread's preview belongs to its project
    const ch = viewChannel();
    if (ch) loadThreads(ch);
    renderAll();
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
      while (S.busy) await sleep(READ_GAP_MS);
      if (seq !== S.countSeq) return;
      if (known.has(id)) continue; // opened since
      try {
        const answer = await read(S.org, id);
        while (S.drag && showsProjectGroups()) await sleep(READ_GAP_MS); // showing it can move rows
        if (seq !== S.countSeq) return;
        show(id, answer);
      } catch (e) {
        if (e.status === 401) return; // signed out, so the rest would fail too
      }
      await sleep(READ_GAP_MS);
    }
    while (S.busy || S.drag) await sleep(READ_GAP_MS);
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
    if (found.length && showsProjectGroups()) relist();
    for (const a of found) {
      const meta = ui.list.querySelector(`.row[data-id="${CSS.escape(a.uuid)}"] .m`);
      if (meta) meta.innerHTML = rowMeta(a);
      if (S.previewId === a.uuid) ui.preview.querySelector('.pmeta').textContent = previewMeta(a);
    }
  }

  // Renders the list again with keyboard focus on the same row or heading, if one had it.
  function relist() {
    const held = ui.list.querySelector('.row:focus-within, .ghead:focus-within');
    const at = held?.matches('.ghead') ? `${groupSelector(held.parentElement.dataset.group)} .ghead button`
      : held && `.row[data-id="${CSS.escape(held.dataset.id)}"] :is(input:enabled, .open)`;
    renderList();
    if (!held) return;
    const el = ui.list.querySelector(at);
    if (el) el.focus({ preventScroll: true });
    else refocus();
  }

  // Opens or closes a group. One closed from further down would leave its
  // heading out of view, so the list scrolls up to it.
  function toggleGroup(id) {
    const key = groupKey(id);
    if (!S.collapsed.delete(key)) S.collapsed.add(key);
    relist();
    const above = ui.list.querySelector(groupSelector(id)).getBoundingClientRect().top - ui.list.getBoundingClientRect().top;
    if (above < 0) ui.list.scrollTop += above;
  }

  // Closes every group in the list, or opens them all when none is open.
  function toggleAllGroups() {
    const keys = [...ui.list.querySelectorAll('.group')].map(g => groupKey(g.dataset.group));
    const close = keys.some(key => !S.collapsed.has(key));
    for (const key of keys) close ? S.collapsed.add(key) : S.collapsed.delete(key);
    relist();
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
    if (viewKind() === 'thread' && grouping() === 'person') relist();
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

  // ---------------------------------------------------------------- claude.ai API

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
  // `blank` is the entry to start from when claude.ai has none.
  async function changeSettings(key, change, blank = null) {
    for (let tries = 1; ; tries++) {
      const { entries, checksum } = await fetchSettings(S.org);
      const entry = readEntry(entries, key) || blank;
      if (!entry) throw new Error(NO_SIDEBAR);
      try {
        await api.saveSettings(S.org, { [key]: JSON.stringify({ ...entry, state: change(entry.state), updatedAt: Date.now() }) }, checksum);
        return;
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

  // The artifacts among a Cowork project's files. claude.ai keeps each one there
  // as a small file whose name ends in ".<artifact id>.link".
  async function fetchFileArtifacts(org, channelId) {
    const ids = new Set();
    let cursor = '';
    do {
      const page = await api.channelFiles(org, channelId, cursor);
      if (!page || !Array.isArray(page.entries)) throw new ApiError(200, 'The project files came back in an unexpected shape.');
      for (const f of page.entries) {
        const id = artifactId(/\.([a-z0-9-]+)\.link$/i.exec(f?.path)?.[1]);
        if (id) ids.add(id);
      }
      cursor = nextCursor({ next_cursor: page.cursor }, cursor);
    } while (cursor);
    return ids;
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
        onWait?.(ms);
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

  // ---------------------------------------------------------------- app shell

  function buildApp(root) {
    const app = document.createElement('div');
    app.className = 'app';
    app.hidden = true;
    app.tabIndex = -1; // keeps keyboard focus inside the organizer when a focused control goes away
    app.innerHTML = `
      <header>
        <strong class="brand">Chat Tidy</strong>
        <select id="org" aria-label="Account" hidden></select>
        <span id="status" class="muted"></span>
        <span class="grow"></span>
        <button type="button" id="reload">Reload</button>
        <button type="button" id="close" aria-label="Close" title="Close (Esc)">✕</button>
      </header>
      <div id="banner" class="banner" role="alert" hidden></div>
      <div class="body">
        <nav id="side" aria-label="Projects"></nav>
        <section class="main">
          <div id="pbar" class="pbar" hidden></div>
          <div class="tools">
            <input id="q" type="search" placeholder="Search titles   ( / )" aria-label="Search titles">
            <select id="age" aria-label="Last used">
              <option value="0">Any time</option>
              <option value="30">Not used in 30 days</option>
              <option value="90">Not used in 90 days</option>
              <option value="180">Not used in 6 months</option>
              <option value="365">Not used in a year</option>
            </select>
            <select id="sort" aria-label="Sort">
              <option value="updated">Recently used</option>
              <option value="oldest">Least recently used</option>
              <option value="created">Newest</option>
              <option value="title">Title</option>
            </select>
            <select id="group" aria-label="Group"></select>
            <span class="opts">
              <button type="button" class="link" id="foldall"></button>
              <label class="opt" title="Leave shared projects, folders and artifacts out of the sidebar, lists and pickers"><input type="checkbox" id="hideshared"> Hide shared</label>
            </span>
          </div>
          <div class="selbar">
            <label class="all"><input type="checkbox" id="all"> <span id="allLabel">Select all</span></label>
            <span id="count" class="muted"></span>
            <span class="grow"></span>
            <button type="button" data-act="move">Move to project</button>
            <button type="button" data-act="unproject">Remove from project</button>
            <button type="button" data-act="import" hidden>Import to Cowork</button>
            <button type="button" data-act="folder" hidden>Move to folder</button>
            <button type="button" data-act="rename">Rename</button>
            <button type="button" data-act="pin">Pin</button>
            <button type="button" data-act="resolve" hidden>Resolve</button>
            <button type="button" data-act="reopen" hidden>Reopen</button>
            <button type="button" data-act="duplicate" hidden>Duplicate</button>
            <button type="button" data-act="export">Export</button>
            <button type="button" data-act="more" aria-haspopup="menu">More ▾</button>
            <button type="button" data-act="archive">Archive</button>
            <button type="button" data-act="delete" class="danger-outline">Delete</button>
            <button type="button" data-act="clear">Clear</button>
          </div>
          <div id="list"></div>
        </section>
        <aside id="preview" hidden></aside>
      </div>
      <div id="modal" class="modal" hidden><div class="dialog" role="dialog" aria-modal="true"></div></div>
      <div id="menu" class="menu" role="menu" hidden></div>
      <div id="ghost" class="ghost" aria-hidden="true"></div>`;
    root.appendChild(app);
    const $ = id => app.querySelector('#' + id);
    const refs = {
      app, org: $('org'), status: $('status'), banner: $('banner'), side: $('side'), pbar: $('pbar'), q: $('q'), age: $('age'),
      sort: $('sort'), all: $('all'), allLabel: $('allLabel'), count: $('count'), list: $('list'),
      preview: $('preview'), modal: $('modal'), dialog: app.querySelector('.dialog'), reload: $('reload'), ghost: $('ghost'),
      menu: $('menu'), group: $('group'), foldall: $('foldall'),
    };
    refs.group.addEventListener('change', () => setGrouping(refs.group.value));
    refs.foldall.addEventListener('click', toggleAllGroups);
    $('hideshared').checked = S.hideShared;
    $('hideshared').addEventListener('change', e => setHideShared(e.target.checked));

    $('close').addEventListener('click', () => S.close());
    refs.reload.addEventListener('click', () => guard(reload));
    refs.org.addEventListener('change', () => {
      S.org = refs.org.value;
      S.selected.clear();
      S.view = 'all';
      closePreview();
      guard(reload);
    });
    refs.q.addEventListener('input', () => { S.query = refs.q.value; renderList(); });
    refs.age.addEventListener('change', () => { S.ageDays = Number(refs.age.value); renderList(); });
    refs.sort.addEventListener('change', () => { S.sort = refs.sort.value; renderList(); });
    refs.all.addEventListener('change', () => {
      pick(S.visible, refs.all.checked);
      renderSelection();
    });
    refs.side.addEventListener('click', e => {
      const act = e.target.closest('[data-act]');
      if (act) return void action(act.dataset.act);
      const nav = e.target.closest('[data-view]');
      if (nav) openView(nav.dataset.view);
    });
    for (const bar of [app.querySelector('.selbar'), refs.pbar]) {
      bar.addEventListener('click', e => {
        const btn = e.target.closest('button[data-act]');
        if (!btn || btn.disabled) return;
        if (btn.dataset.act === 'more') openSelectionMenu(btn);
        else action(btn.dataset.act);
      });
    }
    refs.list.addEventListener('click', onListClick);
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
      const drop = dropTarget(e);
      endDrag();
      if (!drop) return;
      e.preventDefault();
      guard(() => (drop.folder ? fileArtifacts(drop.artifacts, drop.folder)
        : drop.channelId ? importChats(drop.chats, drop.channelId)
        : drop.section ? fileChats(drop.chats, drop.section)
        : dropMove(drop.chats, drop.targetId)));
    });
    refs.list.addEventListener('contextmenu', e => {
      const row = e.target.closest('.row');
      if (!row || e.target.closest('a') || S.busy) return; // the ↗ link keeps the browser's own menu
      const items = gestureChats(row.dataset.id);
      e.preventDefault();
      openMenu(e.clientX, e.clientY, itemMenu(items), row);
    });
    refs.side.addEventListener('contextmenu', e => {
      const nav = e.target.closest('.nav[data-view]');
      if (!nav || S.busy) return;
      const p = S.projects.find(x => x.uuid === nav.dataset.view);
      const ch = S.channels.find(x => x.id === nav.dataset.view);
      const folder = S.folders?.find(f => folderView(f) === nav.dataset.view);
      if (!p && !ch && !folder) return;
      e.preventDefault();
      openMenu(e.clientX, e.clientY, p ? projectMenu(p) : ch ? channelMenu(ch) : folderMenu(folder), nav);
    });
    refs.menu.addEventListener('click', e => {
      if (e.target.closest('a')) return void closeMenu(); // the browser opens the link
      const btn = e.target.closest('button[data-i]');
      if (!btn || btn.disabled) return;
      const run = menuRuns[Number(btn.dataset.i)];
      assert(run, 'menu item must have an action');
      closeMenu();
      guard(run);
    });
    refs.menu.addEventListener('keydown', onMenuKey);
    app.addEventListener('pointerdown', e => { if (!refs.menu.contains(e.target)) closeMenu(); }, true);
    app.addEventListener('scroll', e => { if (!refs.menu.contains(e.target)) closeMenu(); }, true);
    for (const type of ['blur', 'resize']) window.addEventListener(type, closeMenu);
    refs.preview.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'close-preview') closePreview();
      else if (btn.dataset.act === 'rename-preview') guard(() => renameOne(itemById(S.previewId)));
    });
    app.addEventListener('keydown', e => {
      e.stopPropagation(); // keep claude.ai's own shortcuts from reacting while the organizer is open
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!refs.menu.hidden) { closeMenu(); refocus(); }
        else if (!refs.modal.hidden) closeModal?.();
        else if (!refs.preview.hidden) closePreview();
        else S.close();
      } else if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
        e.preventDefault();
        refs.q.focus();
      }
    });
    return refs;
  }

  function onListClick(e) {
    const heading = e.target.closest('.ghead button');
    if (heading) return toggleGroup(heading.closest('.group').dataset.group);
    const row = e.target.closest('.row');
    if (!row) return;
    const id = row.dataset.id;
    if (e.target.matches('input[type=checkbox]')) return toggle(row, e.target.checked, e.shiftKey);
    if (e.target.closest('a')) return; // the open-in-new-tab link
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
    renderSelection();
  }

  // Selects these items or takes them out of the selection. What others shared can't be selected.
  function pick(ids, on) {
    for (const id of selectable(ids)) on ? picked().add(id) : picked().delete(id);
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

  // ---------------------------------------------------------------- drag and drop

  function onDragStart(e) {
    const row = e.target.closest('.row');
    if (!row || S.busy) return void e.preventDefault();
    const chats = gestureChats(row.dataset.id);
    S.drag = chats.map(c => c.uuid);
    e.dataTransfer.effectAllowed = 'copyMove';
    // Dropped outside the organizer, they arrive as links.
    e.dataTransfer.setData('text/plain', chats.map(c => CLAUDE_URL + itemPath(c)).join('\n'));
    ui.ghost.textContent = chats.length === 1 ? title(chats[0]) : plural(chats.length, nounFor(chats));
    e.dataTransfer.setDragImage(ui.ghost, 14, 14);
    const ids = new Set(S.drag);
    for (const r of ui.list.querySelectorAll('.row')) r.classList.toggle('dragging', ids.has(r.dataset.id));
  }

  function endDrag() {
    S.drag = null;
    markDrop(null);
    for (const r of ui.list.querySelectorAll('.row.dragging')) r.classList.remove('dragging');
  }

  // The sidebar entry under a drag, if dropping there would do something:
  // No project, or a project the move picker offers (one that isn't archived),
  // or a section, as long as not every dragged chat is already there; or a
  // Cowork project that isn't archived, which starts an import. For artifacts,
  // a folder they can go to and aren't all in.
  function dropTarget(e) {
    if (!S.drag || S.busy) return null;
    const nav = e.target.closest('.nav[data-view]');
    if (!nav) return null;
    const view = nav.dataset.view;
    if (viewsArtifacts()) {
      const artifacts = S.drag.map(itemById).filter(Boolean);
      const folder = openFolders().find(f => folderView(f) === view);
      return folder && artifacts.some(a => a.folder !== folder.id) ? { nav, folder, artifacts } : null;
    }
    const chats = S.drag.map(chatById).filter(Boolean);
    const ch = S.channels.find(x => x.id === view);
    if (ch) return closed(ch) || !chats.length ? null : { nav, channelId: ch.id, chats };
    const section = sectionById(view);
    if (section) return chats.some(c => sectionOf(c) !== section) ? { nav, section, chats } : null;
    const targetId = view === 'none' ? null : S.projects.find(p => p.uuid === view && !p.archived)?.uuid;
    if (targetId === undefined) return null; // All chats, Pinned, an archived project
    if (!chats.some(c => (c.project_uuid || null) !== targetId)) return null;
    return { nav, targetId, chats };
  }

  function markDrop(nav) {
    for (const n of ui.side.querySelectorAll('.nav.drop')) if (n !== nav) n.classList.remove('drop');
    nav?.classList.add('drop');
  }

  // A drop is the confirmation, except into a shared project, where people
  // may be able to see the chats.
  async function dropMove(chats, targetId) {
    const target = targetId === null ? null : S.projects.find(p => p.uuid === targetId);
    assert(targetId === null || target, 'drop target must be a loaded project');
    const todo = chats.filter(c => (c.project_uuid || null) !== targetId);
    assert(todo.length > 0, 'a drop target must move something');
    if (target?.is_private === false) {
      const ok = await showDialog({
        title: `Move ${plural(todo.length, 'chat')} to “${target.name}”?`,
        html: '<p class="warn" data-f="sharedwarn">This project is shared with others in your organization. They may be able to see chats you move into it.</p>'
          + titleList(todo),
        confirmLabel: 'Move to shared project',
      });
      if (!ok) return;
    }
    begin();
    await runMove(todo, target, chats.length - todo.length);
  }

  // ---------------------------------------------------------------- context menu

  // The toolbar's More button: everything the selection's own menu offers.
  function openSelectionMenu(btn) {
    const { left, bottom } = btn.getBoundingClientRect();
    openMenu(left, bottom + 4, itemMenu(pickedItems()), btn);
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
      { label: 'Move to project…', run: () => moveChats(chats) },
      { label: 'Remove from project', run: () => unprojectChats(inProject), disabled: !inProject.length },
      { label: 'Move to section…', run: () => moveToSection(chats), disabled: !!noSections(), why: noSections() },
      inSection.length && { label: 'Remove from section', run: () => fileChats(inSection, null) },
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
      open.length && { label: one ? 'Resolve' : `Resolve ${plural(open.length, 'thread')}`, run: () => resolveThreads(open, true) },
      resolved.length && { label: one ? 'Reopen' : `Reopen ${plural(resolved.length, 'thread')}`, run: () => resolveThreads(resolved, false) },
      { label: 'Export…', run: () => exportChats(threads) },
      'sep',
      { label: one ? 'Delete…' : `Delete ${plural(threads.length, 'thread')}…`, run: () => deleteItems(threads), danger: true },
    ];
  }

  function artifactMenu(artifacts) {
    const one = artifacts.length === 1;
    if (artifacts[0].owner) return [{ head: title(artifacts[0]) }, { label: 'Open in new tab ↗', href: itemPath(artifacts[0]) }];
    const inFolder = artifacts.filter(a => a.folder);
    const hidden = artifacts.filter(a => !S.visible.includes(a.uuid)).length;
    return [
      { head: one ? title(artifacts[0]) : `${plural(artifacts.length, 'selected artifact')}${hidden ? ` (${hidden} not shown)` : ''}` },
      one && { label: 'Open in new tab ↗', href: itemPath(artifacts[0]) },
      S.folders && { label: 'Move to folder…', run: () => moveToFolder(artifacts) },
      inFolder.length && { label: 'Remove from folder', run: () => fileArtifacts(inFolder, null) },
      { label: 'Rename…', run: () => renameOne(artifacts[0]), disabled: !one },
      { label: pinLabel(artifacts), run: () => pinItems(artifacts) },
      { label: 'Duplicate', run: () => duplicateArtifacts(artifacts) },
      'sep',
      { label: one ? 'Delete…' : `Delete ${plural(artifacts.length, 'artifact')}…`, run: () => deleteItems(artifacts), danger: true },
    ];
  }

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

  // Hides the menu but keeps its items, so a link that was just clicked
  // still opens.
  function closeMenu() {
    if (!ui || ui.menu.hidden) return;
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

  // ---------------------------------------------------------------- rendering

  function renderAll() {
    renderSide();
    renderList();
  }

  function renderSide() {
    const counts = new Map();
    let none = 0;
    let pinned = 0;
    for (const c of S.chats) {
      if (c.project_uuid) counts.set(c.project_uuid, (counts.get(c.project_uuid) || 0) + 1);
      else none++;
      if (isPinned(c)) pinned++;
    }
    const item = (view, label, n, tags = '') =>
      `<button type="button" class="nav${S.view === view ? ' on' : ''}" data-view="${esc(view)}" title="${esc(label)}"><span class="nl">${esc(label)}</span>${tags}<span class="nc">${n}</span></button>`;
    const inSection = id => S.chats.filter(c => sectionOf(c)?.id === id).length;
    const sections = S.sidebar.sections.length || S.sidebarError
      ? '<div class="navhead"><span>Sections</span></div>'
        + S.sidebar.sections.map(s => item(s.id, s.name, inSection(s.id))).join('')
        + (S.sidebarError ? `<p class="navnote">Couldn't load the sections of claude.ai's sidebar. ${esc(S.sidebarError)}</p>` : '')
      : '';
    const projects = unhidden([...S.projects]).sort((a, b) => (a.archived - b.archived) || a.name.localeCompare(b.name));
    const channels = unhidden([...S.channels]).sort((a, b) => (closed(a) - closed(b)) || a.name.localeCompare(b.name));
    const cowork = S.channels.length || S.channelsError
      ? `<div class="navhead"><span>Cowork projects</span>${S.channels.length ? '<button type="button" class="link" data-act="newchannel" aria-label="New Cowork project">+ New</button>' : ''}</div>`
        + channels.map(ch => item(ch.id, ch.name, S.threadCounts.get(ch.id) ?? '', channelTags(ch))).join('')
        + (S.channelsError ? `<p class="navnote">Couldn't load Cowork projects. ${esc(S.channelsError)}</p>` : '')
      : '';
    const mine = unhidden(S.artifacts);
    const theirs = mine.filter(a => a.owner).length;
    const types = new Map(mine.map(a => [typeView(a), a.typeName]));
    const artifacts = S.artifactsError
      ? `<div class="navhead"><span>Artifacts</span></div><p class="navnote">Couldn't load artifacts. ${esc(S.artifactsError)}</p>`
      : '<div class="navhead"><span>Artifacts</span><button type="button" class="link" data-act="newartifact" aria-label="New artifact">+ New</button></div>'
        + item('artifacts', 'All artifacts', mine.length) + item('artifacts:pinned', 'Pinned artifacts', mine.filter(isPinned).length)
        + (theirs ? item('artifacts:shared', 'Shared with you', theirs) : '')
        + [...types].sort((a, b) => a[1].localeCompare(b[1])).map(([view, name]) => item(view, name, mine.filter(a => typeView(a) === view).length)).join('')
        + (S.sharedError ? `<p class="navnote">Couldn't load the artifacts others shared with you. ${esc(S.sharedError)}</p>` : '')
        + (S.channelsRead && unreadChannels().length ? `<p class="navnote">Couldn't read all of ${plural(unreadChannels().length, 'Cowork project')}, so some artifacts may not show their project.</p>` : '')
        + (S.folders ? '<div class="navhead"><span>Artifact folders</span><button type="button" class="link" data-act="newfolder" aria-label="New folder">+ New</button></div>'
          + unhidden(S.folders).map(f => item(folderView(f), f.path, mine.filter(a => a.folder === f.id).length, f.shared ? '<span class="tag shared">Shared</span>' : '')).join('') : '');
    ui.side.innerHTML = item('all', 'All chats', S.chats.length) + item('none', 'No project', none) + item('pinned', 'Pinned', pinned)
      + sections
      + `<div class="navhead"><span>Projects</span><button type="button" class="link" data-act="newproject">+ New</button></div>`
      + projects.map(p => item(p.uuid, p.name, counts.get(p.uuid) || 0, projectTags(p))).join('')
      + cowork
      + artifacts;
    renderProjectBar(counts.get(S.view) || 0);
  }

  // Shown above the list while a project, Cowork project or folder is open.
  function renderProjectBar(chatCount) {
    const ch = viewChannel();
    if (ch) {
      ui.pbar.hidden = false;
      const owner = ch.owned ? '' : ` disabled title="${esc(OWNER_ONLY)}"`;
      const read = S.threadsOf === ch.id && !S.threadsLoading && !S.threadsError;
      ui.pbar.innerHTML = `<strong class="pname">${esc(ch.name)}</strong><span class="tag">Cowork</span>${channelTags(ch)}`
        + `${read ? `<span class="muted">${plural(S.threads.length, 'thread')}</span>` : ''}<span class="grow"></span>`
        + `<a href="${esc(channelPath(ch.id))}" target="_blank" rel="noopener">Open in claude.ai ↗</a>`
        + `<button type="button" data-act="renamechannel"${owner}>Rename project</button>`
        + `<button type="button" data-act="archivechannel"${owner}>${ch.archived ? 'Restore' : 'Archive'}</button>`
        + `<button type="button" data-act="deletechannel" class="danger-outline"${owner}>Delete project</button>`;
      return;
    }
    const f = viewFolder();
    if (f) {
      const why = noFolderDelete(f);
      ui.pbar.hidden = false;
      ui.pbar.innerHTML = `<strong class="pname">${esc(f.path)}</strong><span class="tag">Folder</span>${f.shared ? '<span class="tag shared">Shared</span>' : ''}`
        + `<span class="muted">${plural(unhidden(S.artifacts).filter(a => a.folder === f.id).length, 'artifact')}</span><span class="grow"></span>`
        + `<a href="${esc(folderPath(f))}" target="_blank" rel="noopener">Open in claude.ai ↗</a>`
        + `<button type="button" data-act="renamefolder"${f.can.has('rename') ? '' : ` disabled title="${esc(NOT_ALLOWED)}"`}>Rename folder</button>`
        + `<button type="button" data-act="deletefolder" class="danger-outline"${why ? ` disabled title="${esc(why)}"` : ''}>Delete folder</button>`;
      return;
    }
    const p = S.projects.find(x => x.uuid === S.view);
    ui.pbar.hidden = !p;
    if (!p) return void (ui.pbar.innerHTML = '');
    ui.pbar.innerHTML = `<strong class="pname">${esc(p.name)}</strong>${projectTags(p)}`
      + `<span class="muted">${plural(chatCount, 'chat')}</span><span class="grow"></span>`
      + `<a href="/project/${esc(p.uuid)}" target="_blank" rel="noopener">Open in claude.ai ↗</a>`
      + (p.moved_to ? `<a href="${esc(channelPath(p.moved_to))}" target="_blank" rel="noopener">Open its Cowork project ↗</a>` : '')
      + (convertible(p) ? `<button type="button" data-act="convertproject"${p.is_private === false ? ` disabled title="${esc(NO_SHARED_CONVERT)}"` : ''}>Convert to Cowork</button>` : '')
      + `<button type="button" data-act="deleteproject" class="danger-outline"${p.can_delete ? '' : ' disabled title="Only the project’s owner can delete it."'}>Delete project</button>`;
  }

  function projectTags(p) {
    return (p.is_private === false ? '<span class="tag shared">Shared</span>' : '')
      + (p.moved_to ? '<span class="tag">Moved to Cowork</span>' : p.archived ? '<span class="tag">Archived</span>' : '');
  }

  function channelTags(ch) {
    return (ch.shared ? '<span class="tag shared">Shared</span>' : '') + (ch.archived ? '<span class="tag">Archived</span>' : '')
      + (ch.disabled ? '<span class="tag">Unavailable</span>' : '');
  }

  function renderList() {
    const q = S.query.trim().toLowerCase();
    const cutoff = S.ageDays ? Date.now() - S.ageDays * 864e5 : 0;
    const ch = viewChannel();
    const kind = viewKind();
    let rows = unhidden(listItems()).filter(c => {
      if (ch) return true; // S.threads holds only the open Cowork project's threads
      if (S.view === 'artifacts') return true;
      if (S.view === 'artifacts:pinned') return isPinned(c);
      if (S.view === 'artifacts:shared') return !!c.owner;
      if (viewFolder()) return c.folder === viewFolder().id;
      if (kind === 'artifact') return typeView(c) === S.view;
      if (S.view === 'none') return !c.project_uuid;
      if (S.view === 'pinned') return isPinned(c);
      if (sectionById(S.view)) return sectionOf(c)?.id === S.view;
      if (S.view !== 'all') return c.project_uuid === S.view;
      return true;
    });
    if (q) rows = rows.filter(c => title(c).toLowerCase().includes(q));
    if (cutoff) rows = rows.filter(c => Date.parse(c.updated_at) < cutoff);
    const sorter = SORTS[S.sort];
    assert(sorter, `unknown sort ${S.sort}`);
    rows.sort(sorter);
    const by = grouping();
    const groups = by ? intoGroups(rows, by) : [];
    S.visible = (by ? groups.filter(g => g.open).flatMap(g => g.items) : rows).map(c => c.uuid);
    if (ui.group.dataset.kind !== kind) {
      ui.group.dataset.kind = kind;
      ui.group.innerHTML = Object.entries({ '': 'No groups', ...GROUPINGS[kind] }).map(([way, name]) => `<option value="${way}">${name}</option>`).join('');
    }
    ui.group.value = by;
    ui.foldall.hidden = !groups.length;
    ui.foldall.textContent = groups.some(g => g.open) ? 'Collapse all' : 'Expand all';
    const empty = S.loading || (ch && S.threadsLoading) ? 'Loading…'
      : !ch ? `No ${kind}s match.`
      : S.threadsError ? `Couldn't load its threads. ${S.threadsError}`
      : S.threads.length ? 'No threads match.'
      : 'This Cowork project has no threads.' + (closed(ch) ? '' : ' To import chats into it, drag them onto it in the sidebar, or right-click them.');
    ui.list.innerHTML = rows.length ? (by ? groups.map(groupHtml) : rows.map(rowHtml)).join('') : `<p class="empty">${esc(empty)}</p>`;
    renderSelection();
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

  function groupHtml(g) {
    return `<div class="group" data-group="${esc(g.id)}"><h3 class="ghead"><button type="button" aria-expanded="${g.open}">`
      + `<span class="gname">${esc(g.name)}</span>${g.tag ? `<span class="tag${g.tag === 'Shared' ? ' shared' : ''}">${esc(g.tag)}</span>` : ''}<span class="nc">${g.items.length}</span></button></h3>`
      + `${g.open ? g.items.map(rowHtml).join('') : ''}</div>`;
  }

  function rowHtml(c) {
    const t = title(c);
    // Threads and other people's artifacts can't be moved, so they don't drag.
    return `<div class="row${S.previewId === c.uuid ? ' cur' : ''}" data-id="${esc(c.uuid)}" draggable="${!c.thread && !c.owner}">`
      + `<input type="checkbox" aria-label="Select ${esc(t)}"${c.owner ? ' disabled title="Only its owner can change it"' : ''}>`
      + `<div class="cell"><div class="t">${c.unread ? '<span class="dot" title="Unread">●</span>' : ''}${isPinned(c) ? '<span class="star" title="Pinned">★</span>' : ''}${esc(t)}</div>`
      + `<div class="m">${rowMeta(c)}</div></div>`
      + `<a class="open" href="${esc(itemPath(c))}" target="_blank" rel="noopener" draggable="false" title="Open in a new tab" aria-label="Open ${esc(t)} in a new tab">↗</a></div>`;
  }

  // The line under a row's title: its tags and date.
  function rowMeta(c) {
    const status = c.thread && threadStatus(c);
    const project = c.project_uuid ? `<span class="ptag">${esc(projectName(c))}</span>` : status ? `<span class="tag">${esc(status)}</span>` : c.artifact ? artifactTags(c) : '';
    const section = sectionOf(c) ? `<span class="tag" title="Section">${esc(sectionOf(c).name)}</span>` : '';
    return `${project}${section}<span>${esc(fmtDate(c.updated_at))}</span>`;
  }

  function artifactTags(a) {
    const audience = audienceName(a);
    return `<span class="tag">${esc(a.typeName)}</span>${audience ? `<span class="tag shared">${esc(audience)}</span>` : ''}`
      + (a.owner ? `<span class="ptag" title="Shared by">by ${esc(a.owner.name || 'someone else')}</span>` : '')
      + projectsOf(a).map(p => `<span class="ptag" title="${p.kind}">${esc(p.name)}</span>`).join('')
      + (folderOf(a) ? `<span class="tag" title="Folder">${esc(folderOf(a).path)}</span>` : '');
  }

  function renderSelection() {
    for (const row of ui.list.querySelectorAll('.row')) {
      const on = picked().has(row.dataset.id);
      row.classList.toggle('sel', on);
      row.firstElementChild.checked = on;
    }
    const n = picked().size;
    const shown = new Set(selectable(S.visible));
    const shownSelected = [...shown].filter(id => picked().has(id)).length;
    ui.all.checked = shown.size > 0 && shownSelected === shown.size;
    ui.all.indeterminate = shownSelected > 0 && shownSelected < shown.size;
    ui.allLabel.textContent = `Select all ${shown.size} shown${S.visible.some(id => !shown.has(id)) ? ' that are yours' : ''}`;
    const hidden = n - shownSelected;
    ui.count.textContent = n ? `${n} selected${hidden ? ` (${hidden} not shown)` : ''}` : '';
    const anyInProject = n > 0 && [...picked()].some(id => chatById(id)?.project_uuid);
    const items = pickedItems();
    const enabled = {
      resolve: items.some(resolvable), reopen: items.some(isResolved),
      move: n > 0, unproject: anyInProject, import: n > 0, rename: n === 1, pin: n > 0 && !(viewChannel() && S.sidebarError), duplicate: n > 0, folder: n > 0, export: n > 0, more: n > 0, archive: n > 0, delete: n > 0, clear: n > 0,
    };
    for (const btn of ui.app.querySelectorAll('.selbar button[data-act]')) btn.disabled = S.busy || !enabled[btn.dataset.act];
    const acts = TOOLBAR[viewKind()].filter(act => (act === 'import' ? openChannels().length : act !== 'folder' || S.folders));
    for (const btn of ui.app.querySelectorAll('.selbar button[data-act]')) btn.hidden = !acts.includes(btn.dataset.act);
    ui.app.querySelector('.selbar [data-act=pin]').textContent = pinLabel(items);
    ui.all.disabled = S.busy;
    ui.reload.disabled = S.busy;
    ui.org.disabled = S.busy;
  }

  function setStatus(text) {
    if (ui) ui.status.textContent = text;
  }

  function showBanner(text) {
    ui.banner.textContent = text;
    ui.banner.hidden = false;
  }

  function hideBanner() {
    ui.banner.hidden = true;
  }

  // ---------------------------------------------------------------- preview

  async function openPreview(id) {
    const c = itemById(id);
    assert(c, 'previewed chat must be loaded');
    S.previewId = id;
    const seq = ++S.previewSeq;
    for (const row of ui.list.querySelectorAll('.row')) row.classList.toggle('cur', row.dataset.id === id);
    ui.preview.hidden = false;
    if (c.artifact) return showArtifact(c);
    ui.preview.innerHTML = previewHead(c) + '<p class="muted">Loading…</p>';
    try {
      const conv = c.thread ? threadAsChat(await fetchThread(c), c) : await api.chat(S.org, id);
      if (seq !== S.previewSeq) return;
      const msgs = currentBranch(conv);
      ui.preview.innerHTML = previewHead(c, msgs.length)
        + msgs.slice(0, PREVIEW_MESSAGES).map(m => `<div class="msg ${m.sender === 'human' ? 'you' : 'claude'}">`
          + `<div class="who">${speaker(m)}${m.created_at ? ' · ' + esc(fmtStamp(m.created_at)) : ''}</div>`
          + `<div class="txt">${esc(clip(messageMarkdown(m), PREVIEW_CHARS)) || '<span class="muted">(empty)</span>'}</div></div>`).join('')
        + (msgs.length > PREVIEW_MESSAGES ? `<p class="muted">${msgs.length - PREVIEW_MESSAGES} more messages. Open the ${c.thread ? 'thread' : 'chat'} to read them.</p>` : '');
    } catch (e) {
      if (seq !== S.previewSeq) return;
      ui.preview.innerHTML = previewHead(c) + `<p class="err">${esc(e.message)}</p>`;
    }
  }

  // claude.ai keeps a picture of each artifact. The artifact itself runs on a
  // site of its own that this page can't read.
  function showArtifact(a) {
    ui.preview.innerHTML = previewHead(a)
      + (a.description ? `<p>${esc(a.description)}</p>` : '')
      + (a.picture ? `<img class="picture" src="${esc(a.picture)}" alt="" referrerpolicy="no-referrer">` : '<p class="muted">claude.ai has no picture of it yet.</p>');
    ui.preview.querySelector('.picture')?.addEventListener('error', e => e.target.remove()); // its address expires
  }

  function previewHead(c, count) {
    return `<div class="phead"><h2>${esc(title(c))}</h2><div class="pbtns">`
      + `<a class="btn" href="${esc(itemPath(c))}" target="_blank" rel="noopener">Open ↗</a>`
      + (c.owner ? '' : '<button type="button" data-act="rename-preview">Rename</button>')
      + `<button type="button" data-act="close-preview" aria-label="Close preview">✕</button></div></div>`
      + `<p class="muted pmeta">${esc(previewMeta(c, count))}</p>`;
  }

  function previewMeta(c, count) {
    return [
      c.artifact ? c.typeName : c.thread ? `Cowork project: ${channelName(c)}` : c.project_uuid ? `Project: ${projectName(c)}` : 'No project',
      c.artifact ? audienceName(c) || 'Private' : '',
      c.owner ? `Shared by ${c.owner.name || 'someone else'}` : '',
      ...(c.artifact ? projectsOf(c).map(p => `${p.kind}: ${p.name}`) : []),
      c.artifact && folderOf(c) ? `Folder: ${folderOf(c).path}` : '',
      c.thread ? threadStatus(c) : '',
      sectionOf(c) ? `Section: ${sectionOf(c).name}` : '',
      `${c.artifact ? 'Created' : 'Started'} ${fmtDate(c.created_at)}`,
      `Last used ${fmtDate(c.updated_at)}`,
      count === undefined ? '' : `${count} message${count === 1 ? '' : 's'}`,
    ].filter(Boolean).join(' · ');
  }

  function closePreview() {
    S.previewId = null;
    S.previewSeq++;
    if (!ui) return;
    ui.preview.hidden = true;
    ui.preview.innerHTML = '';
    for (const row of ui.list.querySelectorAll('.row.cur')) row.classList.remove('cur');
    refocus();
  }

  // Removing a focused control drops focus to the page body, where the
  // organizer's Esc and / keys no longer reach it.
  function refocus() {
    if (!ui.app.hidden) ui.app.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- actions

  function action(act) {
    const chats = pickedItems(); // or threads or artifacts, whichever the list shows
    switch (act) {
      case 'move': return guard(() => moveChats(chats));
      case 'unproject': return guard(() => unprojectChats(chats.filter(c => c.project_uuid)));
      case 'import': return guard(() => importChats(chats, null));
      case 'rename': return guard(() => renameOne(chats[0]));
      case 'pin': return guard(() => pinItems(chats));
      case 'duplicate': return guard(() => duplicateArtifacts(chats));
      case 'resolve': return guard(() => resolveThreads(chats.filter(resolvable), true));
      case 'reopen': return guard(() => resolveThreads(chats.filter(isResolved), false));
      case 'export': return guard(() => exportChats(chats));
      case 'archive': return guard(() => archiveChats(chats));
      case 'delete': return guard(() => deleteItems(chats));
      case 'clear': picked().clear(); return renderSelection();
      case 'folder': return guard(() => moveToFolder(chats));
      case 'newfolder': return guard(() => newFolder());
      case 'renamefolder': return guard(() => renameFolder(viewFolder()));
      case 'deletefolder': return guard(() => deleteFolder(viewFolder()));
      case 'newartifact': return guard(() => newArtifact());
      case 'newchannel': return guard(() => newChannel());
      case 'renamechannel': return guard(() => renameChannel(viewChannel()));
      case 'archivechannel': return guard(() => archiveChannel(viewChannel()));
      case 'deletechannel': return guard(() => deleteChannel(viewChannel()));
      case 'newproject': return guard(() => newProject());
      case 'deleteproject': return guard(() => deleteProject(S.projects.find(p => p.uuid === S.view)));
      case 'convertproject': return guard(() => convertProject(S.projects.find(p => p.uuid === S.view)));
      default: assert(false, `unknown action ${act}`);
    }
  }

  // Runs one user action at a time and reports unexpected errors in the banner.
  async function guard(fn) {
    if (S.busy) return;
    try {
      await fn();
    } catch (e) {
      // A progress window the failed action left open has no way to close: its
      // Stop button only acts while steps are running.
      if (ui && !ui.modal.hidden) {
        closeModal = null;
        ui.modal.hidden = true;
        ui.dialog.innerHTML = '';
        refocus();
      }
      showBanner(e.message);
    } finally {
      S.busy = false;
      if (ui) {
        renderSelection();
        // Disabling the clicked control while busy (Reload, the account list) drops focus out of the organizer.
        if (ui.modal.hidden && !ui.app.getRootNode().activeElement) refocus();
      }
    }
  }

  function begin() {
    S.busy = true;
    renderSelection();
  }

  async function moveChats(chats) {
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

  async function unprojectChats(chats) {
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
  async function runMove(chats, target, alreadyThere) {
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
  async function moveBatch(batch, targetId) {
    const res = await api.move(S.org, batch.map(c => c.uuid), targetId);
    const failed = Array.isArray(res?.failed) ? res.failed.map(x => (typeof x === 'string' ? x : x?.uuid)).filter(Boolean) : [];
    if (failed.length === batch.length) throw new Error(`claude.ai refused to move ${plural(failed.length, 'chat')}.`);
    return res;
  }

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
    begin();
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
      .map(([list, heading, why]) => `<p>${esc(heading)}</p><ul class="titles">${list.map(x => `<li>${esc(title(x.step))} <span class="muted">· ${esc(why(x))}</span></li>`).join('')}</ul>`)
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

  async function renameOne(c) {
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
    begin();
    const created = await api.createProject(S.org, choice.name, choice.isPrivate);
    if (!created?.uuid) throw new Error('claude.ai did not return the new project.');
    const made = normalizeProject({ ...created, name: created.name || choice.name, is_private: created.is_private ?? choice.isPrivate });
    S.projects.push(made);
    renderSide();
    if (!unhidden([made]).length) setStatus(`Created “${made.name}”. It’s shared, so “Hide shared” leaves it out.`);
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
    begin();
    const run = await fetchConversations(chats, `Exporting ${plural(chats.length, noun)}`);
    if (run.ok.length) download(buildZip(run.ok, format, run.failed), `claude-${noun}s-${fileStamp()}.zip`);
    await run.ui.finish(summaryHtml([
      run.ok.length ? `Exported ${plural(run.ok.length, noun)}. Check your downloads.` : 'Nothing was exported.',
    ], run));
  }

  // Asks for a section of claude.ai's sidebar, or the name of a new one.
  async function moveToSection(chats) {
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
  async function fileChats(chats, section) {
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

  function pinItems(items) {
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

  // Pins artifacts in claude.ai's artifact library, or unpins them when all of
  // them are pinned. Its API calls a pinned artifact a favorite.
  async function pinArtifacts(artifacts) {
    const pin = !allPinned(artifacts);
    await changeEach(artifacts.filter(a => isPinned(a) !== pin), {
      doing: pin ? 'Pinning' : 'Unpinning',
      did: pin ? 'pinned' : 'unpinned',
      work: a => api.pinArtifact(S.org, a.uuid, pin),
      holds: a => !a || isPinned(a) === pin,
      apply: a => { a.starred = pin; },
    });
  }

  // claude.ai names each copy after the original, and only its owner can open it.
  async function duplicateArtifacts(artifacts) {
    const copies = new Map();
    await changeEach(artifacts, {
      doing: 'Duplicating',
      did: 'duplicated',
      work: async a => {
        const copy = await api.duplicateArtifact(S.org, a.uuid);
        if (typeof copy?.slug !== 'string') throw new Error('claude.ai did not return the copy.');
        copies.set(a.uuid, copy.slug);
      },
      holds: a => !a || S.artifacts.some(x => x.uuid === copies.get(a.uuid)),
      problem: 'have no copy in claude.ai’s list',
    });
  }

  // Makes an empty doc, sheet, whiteboard or other artifact, and shows it.
  async function newArtifact() {
    begin();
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
    const made = await api.createArtifact(S.org, choice.type, choice.name);
    if (typeof made?.slug !== 'string') throw new Error('claude.ai did not return the new artifact.');
    await readArtifacts();
    openView('artifacts');
    if (itemById(made.slug)) openPreview(made.slug);
  }

  async function moveToFolder(artifacts) {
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
  async function fileArtifacts(artifacts, folder) {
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

  async function newFolder() {
    const name = await askName('New folder', '', 'Create');
    if (!name) return;
    begin();
    await createFolder(name);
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
    begin();
    await api.renameFolder(S.org, f, name);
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
    begin();
    await api.removeFolder(S.org, f);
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

  // Marks chats or threads unread, or read when all of them are unread
  // already, as the menu says.
  async function markItems(items) {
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
  async function resolveThreads(threads, resolved) {
    assert(threads.every(resolved ? resolvable : isResolved), 'only threads this would change');
    await changeEach(threads, {
      doing: resolved ? 'Resolving' : 'Reopening',
      did: resolved ? 'resolved' : 'reopened',
      work: t => api.resolveThread(S.org, t, resolved),
      holds: t => !t || isResolved(t) === resolved,
    });
  }

  // The organizer doesn't list archived chats, so the dialog says where to find them.
  async function archiveChats(chats) {
    const ok = await showDialog({
      title: `Archive ${plural(chats.length, 'chat')}?`,
      html: `<p>${chats.length === 1 ? 'It leaves' : 'They leave'} your chat list and ${chats.length === 1 ? 'isn’t' : 'aren’t'} deleted. To bring one back, open <b>Your library</b> in claude.ai and change <b>Active</b> to <b>Archived</b>.</p>${titleList(chats)}`,
      confirmLabel: `Archive ${plural(chats.length, 'chat')}`,
    });
    if (!ok) return;
    await changeEach(chats, {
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
  async function changeEach(items, { doing, did, work, after, holds, apply, problem }) {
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

  function deleteItems(items) {
    assert(items.length > 0, 'delete needs a selection');
    return items[0].artifact ? deleteArtifacts(items) : deleteChats(items);
  }

  // An artifact can't be backed up from here: its content is on a site of its
  // own that this page can't read. So the dialog says to save a copy first.
  async function deleteArtifacts(artifacts) {
    begin();
    const trash = await fetchTrash(S.org);
    const n = artifacts.length;
    const it = n === 1 ? 'it' : 'them';
    const shared = artifacts.filter(audienceName).length;
    const ok = await showDialog({
      title: `Delete ${plural(n, 'artifact')}?`,
      html: (trash.on
        ? `<p>claude.ai moves ${it} to its Trash and deletes ${it} for good after ${esc(plural(trash.days, 'day'))}. Until then you can restore ${it} from Trash in claude.ai.</p>`
        : `<p>Deleted artifacts can't be recovered from claude.ai, and the organizer can't back them up. To keep a copy, open the artifact in claude.ai and save a copy first.</p>`)
        + (shared ? `<p class="warn" data-f="sharedwarn">${shared === n ? (n === 1 ? 'This artifact is' : 'These artifacts are') : `${shared} of these artifacts ${shared === 1 ? 'is' : 'are'}`} shared. Links to ${shared === 1 ? 'it' : 'them'} stop working for everyone.</p>` : '')
        + titleList(artifacts),
      confirmLabel: trash.on ? `Move ${plural(n, 'artifact')} to Trash` : `Delete ${plural(n, 'artifact')}`,
      danger: true,
    });
    if (!ok) return;
    await changeEach(artifacts, {
      doing: 'Deleting',
      did: trash.on ? 'moved to claude.ai’s Trash' : 'deleted',
      work: async a => {
        try {
          await (trash.on ? api.trashArtifact(S.org, a.uuid) : api.removeArtifact(S.org, a.uuid));
        } catch (e) {
          if (!isGone(e)) throw e; // already gone counts as deleted
        }
      },
      holds: a => !a,
    });
  }

  // Whether deleted artifacts go to claude.ai's Trash, and for how many days.
  async function fetchTrash(org) {
    const trash = await api.trash(org);
    if (typeof trash?.enabled !== 'boolean' || (trash.enabled && !Number.isInteger(trash.days))) throw new ApiError(200, 'The Trash settings came back in an unexpected shape.');
    return { on: trash.enabled, days: trash.days };
  }

  async function deleteChats(chats) {
    const noun = nounFor(chats);
    const ch = noun === 'thread' ? S.channels.find(x => x.id === chats[0].channel) : null;
    const working = chats.filter(c => c.status === 'working').length;
    const choice = await showDialog({
      title: `Delete ${plural(chats.length, noun)}?`,
      html: `<p>Deleted ${noun}s can't be recovered from claude.ai.</p>`
        + (ch?.shared ? '<p class="warn" data-f="sharedwarn">This Cowork project has other members. Deleting a thread deletes it for everyone.</p>' : '')
        + (working ? `<p class="warn">Claude is still working in ${plural(working, 'thread')}.</p>` : '')
        + `${titleList(chats)}
        <label class="check"><input type="checkbox" data-f="backup" checked> Download a backup first (Markdown and JSON${ch ? ' of the messages, not of attached files' : ''}). ${ch ? 'Threads' : 'Chats'} that can't be backed up aren't deleted.</label>`,
      confirmLabel: `Delete ${plural(chats.length, noun)}`,
      danger: true,
      wire: d => () => ({ backup: d.querySelector('[data-f=backup]').checked }),
    });
    if (!choice) return;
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

  // claude.ai deletes a project together with every chat in it at that moment.
  // So the project is deleted only after a fresh read of the chat list shows
  // that every chat still in it is one the person agreed to delete (and, with
  // backup on, one that is in the backup). Chats they chose to keep are moved
  // out first.
  async function deleteProject(p) {
    assert(p, 'delete-project needs an open project');
    const chats = S.chats.filter(c => c.project_uuid === p.uuid);
    const n = chats.length;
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
    begin();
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
    begin();
    const res = await api.createChannel(S.org, name);
    if (!res?.channel?.id) throw new Error('claude.ai did not return the new Cowork project.');
    S.channels.push(normalizeChannel(res.channel));
    noteThreads(res.channel.id, []);
    S.fileArtifacts.set(res.channel.id, new Set());
    renderSide();
  }

  async function renameChannel(ch) {
    assert(ch?.owned, 'rename needs a Cowork project the person owns');
    const name = await askName('Rename Cowork project', ch.name);
    if (!name || name === ch.name) return;
    begin();
    await api.renameChannel(S.org, ch.id, name);
    ch.name = name;
    renderSide();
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
    begin();
    await (ch.archived ? api.restoreChannel(S.org, ch.id) : api.archiveChannel(S.org, ch.id));
    ch.archived = !ch.archived;
    renderAll();
  }

  // claude.ai deletes a Cowork project together with its threads. So the
  // threads are read before asking, and again right before the delete, which
  // goes ahead only if every thread is one the person was shown (and, with
  // backup on, one that is in the backup).
  async function deleteChannel(ch) {
    assert(ch?.owned, 'delete needs a Cowork project the person owns');
    begin();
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

  // Converts a classic project into a Cowork project with claude.ai's own
  // conversion: a dry run, the person's go-ahead, then the conversion,
  // followed until claude.ai says it has finished.
  async function convertProject(p) {
    assert(p && convertible(p) && p.is_private !== false, 'convert needs an open, private project and the Cowork API');
    begin();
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

    const prog = progressDialog(`Converting “${p.name}”`, 1);
    prog.set(0, p.name);
    onWait = ms => prog.note(`claude.ai asked to slow down. Waiting ${Math.ceil(ms / 1000)} s…`);
    let outcome;
    try {
      outcome = await followConversion(p, prog);
    } catch (e) {
      outcome = { error: e.reason ? convertReason(e.reason) : e.message };
    } finally {
      onWait = null;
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

  // Runs steps one at a time behind a progress dialog. Stops on Stop, on a
  // signed-out answer, or after 3 failures in a row. Returns the dialog so the
  // caller can show its own summary in it.
  async function runSteps({ title: heading, steps, size = () => 1, label, gap, work }) {
    assert(Array.isArray(steps), 'steps must be an array');
    const total = steps.reduce((n, s) => n + size(s), 0);
    const prog = progressDialog(heading, total);
    const run = { ok: [], failed: [], cancelled: false, stopReason: '', ui: prog };
    let done = 0;
    let streak = 0;
    onWait = ms => prog.note(`claude.ai asked to slow down. Waiting ${Math.ceil(ms / 1000)} s…`);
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
      onWait = null;
    }
    return run;
  }

  function summaryHtml(lines, run, problemHeading = '', problemChats = []) {
    const parts = lines.filter(Boolean).map(l => `<p>${l}</p>`);
    if (run.cancelled) parts.push('<p class="warn">Stopped before finishing. Nothing after that point was changed.</p>');
    if (run.stopReason) parts.push(`<p class="warn">${esc(run.stopReason)}</p>`);
    if (run.failed.length) {
      parts.push(`<p class="err">${plural(run.failed.length, 'step')} failed:</p><ul class="titles">${run.failed.map(f => `<li>${esc(stepLabel(f.step))}: ${esc(f.error.message)}</li>`).join('')}</ul>`);
    }
    if (problemChats.length) parts.push(`<p class="err">${esc(problemHeading)}</p>${titleList(problemChats)}`);
    return parts.join('');
  }

  function stepLabel(step) {
    return Array.isArray(step) ? plural(step.length, 'chat') : title(step);
  }

  // ---------------------------------------------------------------- dialogs

  function showDialog({ title: heading, html, confirmLabel, danger = false, wire }) {
    return new Promise(resolve => {
      const d = ui.dialog;
      d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div>`
        + `<div class="dfoot"><button type="button" data-d="cancel">Cancel</button>`
        + `<button type="button" data-d="ok" class="${danger ? 'danger' : 'primary'}">${esc(confirmLabel)}</button></div>`;
      ui.modal.hidden = false;
      const ok = d.querySelector('[data-d=ok]');
      const finish = value => {
        closeModal = null;
        ui.modal.hidden = true;
        d.innerHTML = '';
        refocus();
        resolve(value);
      };
      closeModal = () => finish(null);
      const cancel = d.querySelector('[data-d=cancel]');
      cancel.addEventListener('click', () => finish(null));
      const getValue = wire ? wire(d, ok) : null;
      ok.addEventListener('click', () => {
        if (ok.disabled) return;
        const value = getValue ? getValue() : true;
        if (value !== null && value !== undefined) finish(value);
      });
      // A key press meant for something else must not confirm a delete.
      (d.querySelector('[autofocus]') || (danger ? cancel : ok)).focus();
    });
  }

  function progressDialog(heading, total) {
    const d = ui.dialog;
    closeModal = null; // Esc does nothing while work is running; use Stop
    d.innerHTML = `<h2>${esc(heading)}</h2><div class="bar"><div></div></div><p class="ptext"></p>`
      + `<p class="pnote muted"></p><ul class="plog titles" hidden></ul>`
      + `<div class="dfoot"><button type="button" data-p="stop">Stop</button></div>`;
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
      finish(html) {
        return new Promise(resolve => {
          d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div><div class="dfoot"><button type="button" class="primary" data-p="done">Done</button></div>`;
          const done = () => {
            closeModal = null;
            ui.modal.hidden = true;
            d.innerHTML = '';
            refocus();
            resolve();
          };
          closeModal = done;
          const btn = d.querySelector('[data-p=done]');
          btn.addEventListener('click', done);
          btn.focus();
        });
      },
    };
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

  function titleList(chats, showProject = true) {
    return `<ul class="titles">${chats.map(c => `<li>${esc(title(c))}${c.artifact ? ` <span class="muted">· ${esc(c.typeName)}</span>` : showProject && c.project_uuid ? ` <span class="muted">· ${esc(projectName(c))}</span>` : ''}</li>`).join('')}</ul>`;
  }

  // ---------------------------------------------------------------- export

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

  // ---------------------------------------------------------------- helpers

  function chatById(id) {
    return S.chats.find(c => c.uuid === id);
  }

  // The list shows chats, the open Cowork project's threads, or artifacts, each
  // with a selection of its own. These five answer for whichever is showing.
  function viewKind() {
    return viewChannel() ? 'thread' : viewsArtifacts() ? 'artifact' : 'chat';
  }

  function listItems() {
    return { chat: S.chats, thread: S.threads, artifact: S.artifacts }[viewKind()];
  }

  function picked() {
    return { chat: S.selected, thread: S.pickedThreads, artifact: S.pickedArtifacts }[viewKind()];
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
      ...S.channels.filter(ch => [S.threadArtifacts, S.fileArtifacts].some(known => known.get(ch.id)?.has(a.uuid))).map(ch => ({ id: ch.id, kind: 'Cowork project', name: ch.name })),
      ...new Map(chats.map(c => [c.project_uuid, { id: c.project_uuid, kind: 'Project', name: projectName(c) }])).values(),
    ];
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

  // Whether an error means the thing is already gone. The Claude Code API
  // answers 400 with a reason for a thread it can't find.
  function isGone(e) {
    return e.status === 404 || e.reason === 'message_not_found';
  }

  function title(c) {
    return c?.name || 'Untitled chat';
  }

  function projectName(c) {
    return S.projects.find(p => p.uuid === c.project_uuid)?.name || c.project_name || 'Unknown project';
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

  // The Cowork projects the person can pick to import chats into.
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

  function styles() {
    return `
    :host { all: initial; }
    [hidden] { display: none !important; }
    .launch {
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483000;
      font: 500 12px/1 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      padding: 8px 12px; border-radius: 999px; border: 1px solid rgba(0,0,0,.15);
      background: #fff; color: #333; opacity: .55; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.12);
    }
    :host([data-theme=dark]) .launch { background: #2b2926; color: #e8e4de; border-color: rgba(255,255,255,.15); }
    .launch:hover, .launch:focus-visible { opacity: 1; }
    .app {
      --bg: #f7f6f3; --panel: #fff; --ink: #1f1e1c; --muted: #6b6862; --line: #e3e0da;
      --acc: #b3532f; --acc-ink: #fff; --sel: #fbece5; --cur: #f1efeb; --danger: #c22b2b;
      --warn-bg: #fff3e0; --warn-ink: #7a4100;
      position: fixed; inset: 0; z-index: 2147483001; display: grid; grid-template-rows: auto auto minmax(0, 1fr);
      background: var(--bg); color: var(--ink);
      font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    :host([data-theme=dark]) .app {
      --bg: #1c1b19; --panel: #252321; --ink: #ece9e4; --muted: #a29e97; --line: #3a3733;
      --acc: #d9774f; --sel: #3d2b22; --cur: #2f2c29; --danger: #ef6b6b; --warn-bg: #3a2c16; --warn-ink: #f3c98b;
    }
    * { box-sizing: border-box; }
    button, select, input { font: inherit; color: inherit; }
    button, .btn {
      border: 1px solid var(--line); background: var(--panel); border-radius: 8px; padding: 5px 12px;
      min-height: 32px; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px;
    }
    button:hover:not(:disabled), .btn:hover { border-color: var(--muted); }
    button:disabled { opacity: .45; cursor: default; }
    button.primary { background: var(--acc); border-color: var(--acc); color: var(--acc-ink); }
    button.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
    button.danger-outline { color: var(--danger); }
    button.link { border: 0; background: none; color: var(--acc); padding: 0 4px; min-height: 0; }
    :focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
    .app:focus, .app:focus-visible { outline: none; }
    select, input[type=search], input.full {
      border: 1px solid var(--line); background: var(--panel); border-radius: 8px; padding: 6px 10px; min-height: 34px;
    }
    .muted { color: var(--muted); }
    .grow { flex: 1; }
    header {
      display: flex; align-items: center; gap: 12px; padding: 10px 16px; background: var(--panel);
      border-bottom: 1px solid var(--line); min-width: 0;
    }
    header #status { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .brand { font-size: 15px; }
    .banner { background: var(--warn-bg); color: var(--warn-ink); padding: 10px 16px; border-bottom: 1px solid var(--line); }
    .body { grid-row: 3; display: grid; grid-template-columns: 250px minmax(0, 1fr) auto; min-height: 0; }
    nav { overflow: auto; overscroll-behavior: contain; border-right: 1px solid var(--line); padding: 10px 8px; }
    .nav {
      width: 100%; border: 0; background: none; border-radius: 8px; padding: 6px 10px; min-height: 32px;
      display: flex; gap: 6px; align-items: center; text-align: left;
    }
    .nav:hover { background: var(--cur); }
    .nav.on { background: var(--sel); font-weight: 600; }
    .nl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nc { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .navhead {
      display: flex; justify-content: space-between; align-items: center; margin: 14px 10px 4px;
      color: var(--muted); font-size: 12px; font-weight: 600;
    }
    .navnote { margin: 4px 10px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
    .tag { font-size: 11px; border: 1px solid var(--line); border-radius: 999px; padding: 0 6px; color: var(--muted); white-space: nowrap; }
    .tag.shared { border-color: var(--acc); color: var(--acc); }
    .main { display: grid; grid-template-rows: auto auto auto minmax(0, 1fr); min-width: 0; min-height: 0; }
    .pbar {
      display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 16px 0;
    }
    .pbar .pname { font-size: 16px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pbar a { color: var(--acc); text-decoration: none; }
    .check.sub { margin-left: 25px; }
    .tools { display: flex; gap: 8px; padding: 10px 16px; flex-wrap: wrap; }
    .tools input[type=search] { flex: 1 1 150px; min-width: 0; }
    .opts { display: flex; gap: 8px 18px; align-items: center; flex-wrap: wrap; }
    .opt { display: inline-flex; gap: 8px; align-items: center; cursor: pointer; white-space: nowrap; }
    .selbar {
      display: flex; gap: 6px; align-items: center; flex-wrap: wrap; padding: 6px 16px 10px;
      border-bottom: 1px solid var(--line);
    }
    .all { display: inline-flex; gap: 8px; align-items: center; cursor: pointer; margin-right: 8px; }
    input[type=checkbox], input[type=radio] { width: 17px; height: 17px; accent-color: var(--acc); margin: 0; flex: none; }
    #list { grid-row: 4; overflow: auto; overscroll-behavior: contain; }
    .ghead { position: sticky; top: 0; z-index: 1; margin: 0; background: var(--bg); border-bottom: 1px solid var(--line); }
    .ghead button {
      width: 100%; border: 0; border-radius: 0; background: none; padding: 8px 16px; gap: 8px;
      font-size: 13px; font-weight: 600; text-align: left;
    }
    .ghead button::before { content: ""; border: 4px solid transparent; border-top: 5px solid var(--muted); border-bottom: 0; margin: 0 4px; flex: none; }
    .ghead button[aria-expanded=false]::before { transform: rotate(-90deg); }
    .ghead button:hover { background: var(--cur); }
    .ghead :focus-visible { outline-offset: -2px; }
    #list:has(.ghead) { scroll-padding-top: 40px; } /* keeps a focused row out from under the heading */
    .gname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row { display: flex; align-items: center; gap: 12px; padding: 8px 16px; border-bottom: 1px solid var(--line); cursor: pointer; }
    .row:hover { background: var(--cur); }
    .row.sel { background: var(--sel); }
    .row.cur { box-shadow: inset 3px 0 0 var(--acc); }
    .row.dragging { opacity: .5; }
    .nav.drop { background: var(--sel); box-shadow: inset 0 0 0 2px var(--acc); }
    .row.ctx, .nav.ctx { box-shadow: inset 0 0 0 2px var(--acc); }
    .menu {
      position: fixed; z-index: 20; min-width: 200px; max-width: 320px; padding: 4px;
      background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.22);
    }
    .menu button, .menu a {
      display: flex; width: 100%; border: 0; background: none; border-radius: 6px; padding: 6px 10px; min-height: 30px;
      align-items: center; text-align: left; color: inherit; text-decoration: none; cursor: pointer;
    }
    .menu button:disabled { cursor: default; }
    .menu button:hover:not(:disabled), .menu a:hover, .menu :focus-visible { background: var(--cur); outline: none; }
    .menu .danger-text { color: var(--danger); }
    .menu hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0; }
    .mhead { padding: 6px 10px 4px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ghost {
      position: fixed; top: -200px; left: 0; max-width: 320px; padding: 6px 12px; border-radius: 8px;
      background: var(--acc); color: var(--acc-ink); font-weight: 600; pointer-events: none;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .cell { flex: 1; min-width: 0; }
    .t { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
    .star, .dot { color: var(--acc); margin-right: 4px; }
    .dot { font-size: 10px; vertical-align: 1px; }
    .m { display: flex; gap: 10px; color: var(--muted); font-size: 12px; min-width: 0; }
    .m .tag { overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
    .ptag { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 50%; }
    .open { color: var(--muted); text-decoration: none; padding: 4px 8px; border-radius: 6px; }
    .open:hover { background: var(--line); color: var(--ink); }
    .empty { padding: 24px 16px; color: var(--muted); }
    aside {
      width: 420px; border-left: 1px solid var(--line); background: var(--panel); overflow: auto;
      overscroll-behavior: contain; padding: 16px;
    }
    @media (max-width: 1100px) {
      aside { position: fixed; top: 0; right: 0; bottom: 0; width: min(440px, 94vw); z-index: 3; box-shadow: -10px 0 30px rgba(0,0,0,.25); }
    }
    .phead { display: flex; gap: 8px; align-items: flex-start; }
    .phead h2 { flex: 1; font-size: 17px; margin: 4px 0 0; overflow-wrap: anywhere; }
    .pbtns { display: flex; gap: 6px; flex: none; }
    .pmeta { margin: 6px 0 14px; font-size: 12px; }
    .msg { border-top: 1px solid var(--line); padding: 10px 0; }
    .who { font-size: 12px; font-weight: 600; color: var(--muted); margin-bottom: 4px; }
    .msg.you .who { color: var(--acc); }
    .txt { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; }
    .picture { width: 100%; border: 1px solid var(--line); border-radius: 8px; }
    .err { color: var(--danger); }
    .warn { background: var(--warn-bg); color: var(--warn-ink); padding: 8px 10px; border-radius: 8px; }
    .modal { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: grid; place-items: center; z-index: 10; }
    .dialog {
      background: var(--panel); color: var(--ink); width: min(580px, 94vw); max-height: 86vh; overflow: auto;
      border-radius: 14px; padding: 20px 22px; box-shadow: 0 24px 70px rgba(0,0,0,.35);
    }
    .dialog h2 { margin: 0 0 12px; font-size: 18px; }
    .dialog p { margin: 0 0 10px; }
    .dfoot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
    .full { width: 100%; }
    .check { display: flex; gap: 8px; align-items: flex-start; margin: 10px 0; cursor: pointer; }
    .check input { margin-top: 2px; }
    .titles {
      max-height: 220px; overflow: auto; border: 1px solid var(--line); border-radius: 8px;
      margin: 8px 0; padding: 6px 10px 6px 28px; font-size: 13px;
    }
    .titles li { margin: 2px 0; overflow-wrap: anywhere; }
    .plist { max-height: 300px; overflow: auto; border: 1px solid var(--line); border-radius: 8px; margin: 8px 0; }
    .pick { display: flex; gap: 10px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--line); cursor: pointer; }
    .pick:last-child { border-bottom: 0; }
    .pick:hover { background: var(--cur); }
    .pn { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .newp { margin-top: 8px; }
    .bar { height: 8px; background: var(--line); border-radius: 4px; overflow: hidden; margin: 6px 0 10px; }
    .bar > div { height: 100%; width: 0; background: var(--acc); transition: width .2s; }
    @media (prefers-reduced-motion: reduce) { .bar > div { transition: none; } }
  `;
  }

  main();
})();
