// Limits, storage keys, and the words for what claude.ai answers.

export const PAGE_SIZE = 100;          // list endpoints page size (limit=100 is accepted)
export const THREAD_PAGE = 200;        // messages per page of a thread, as the web app asks
export const FILES_PAGE = 500;         // files per page of a Cowork project, as the web app asks
export const MOVE_BATCH = 20;          // chats per move_many call
export const WRITE_GAP_MS = 400;       // pause between write calls
export const READ_GAP_MS = 200;        // pause between conversation reads
export const CHECK_DELAY_MS = 1500;     // how long things stay quiet before the last changes are checked
export const MAX_RETRIES = 5;          // for 429 / 503 answers
export const MAX_WAIT_MS = 60000;
export const PREVIEW_MESSAGES = 30;
export const PREVIEW_CHARS = 1500;
export const TOOL_RESULT_CHARS = 2000;
export const CLAUDE_URL = 'https://claude.ai';
export const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; // the digits of tagged ids
// Cowork projects live behind claude.ai's Claude Code API, which wants these
// headers on top of the signed-in session, as the web app sends them.
export const CODE_HEADERS = { 'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01', 'anthropic-client-feature': 'ccr' };
// The statuses claude.ai sorts threads into, with the tag each one gets.
export const THREAD_STATUS = {
  needs_input: 'Needs input', failed: 'Failed', working: 'Working', idle: '', resolved: 'Resolved', archived: 'Archived',
};
// claude.ai keeps its sidebar in synced settings, one JSON text per entry.
// This entry holds the sections and which chats are in them.
export const SIDEBAR_ENTRY = 'ccd/dframe-store';
// And this one the pinned threads, as "<Cowork project id>:thread:<thread id>".
export const PINS_ENTRY = 'ccd/dframe-pinned-project-outputs';
export const SETTINGS_TRIES = 4;       // reads and writes when something else keeps changing the settings
// Where this browser keeps the "Hide shared" setting, and the grouping of each kind of list.
export const HIDE_SHARED_KEY = 'claude-chat-tidy:hide-shared';
export const GROUP_KEY = 'claude-chat-tidy:group:';
// The ways to group each kind of list.
export const GROUPINGS = {
  chat: { project: 'By project', used: 'By last used', created: 'By date created', section: 'By section' },
  thread: { used: 'By last used', created: 'By date created', status: 'By status', person: 'By who started it' },
  artifact: {
    project: 'By project', used: 'By last used', created: 'By date created', type: 'By type', folder: 'By folder',
    person: 'By who shared it', access: 'By who can open it',
  },
};
export const MONTH = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
export const NOT_ALLOWED = 'claude.ai doesn’t let you do this with this folder.';
export const OWNER_ONLY = 'Only the Cowork project’s owner can do this.';
// Why claude.ai won't import a chat into a Cowork project, by the refusal
// its import check answers with. Others show their code.
export const IMPORT_REFUSALS = {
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
export const IMPORT_FLAGS = {
  attaches: 'claude.ai would attach it rather than move it',
  memory_off: 'memory would be off for it',
  turns_off_routines: 'its routines would be turned off',
  unpushed_work_left_behind: 'unpushed work would be left behind',
  protected_project_required: 'it can only go into a protected Cowork project',
};
// Why claude.ai won't convert a project into a Cowork project, or stopped
// converting it, by the reason it names. Others show their code.
export const CONVERT_REFUSALS = {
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
export const ARTIFACT_REFUSALS = {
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
export const NO_SIDEBAR = 'claude.ai has no saved sidebar for this account yet. Make a section in claude.ai once, then reload the organizer.';
export const NO_SHARED_CONVERT = 'claude.ai converts only private projects.';
// The parts of a conversion claude.ai reports on, as the summary names them.
export const CONVERT_STEPS = {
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
export const CONVERT_RUNNING = new Set(['PROJECT_CONVERSION_STATE_VALIDATING', 'PROJECT_CONVERSION_STATE_RUNNING']);
export const CONVERT_WAIT_MS = 300000; // how long to follow a conversion before leaving it to claude.ai
