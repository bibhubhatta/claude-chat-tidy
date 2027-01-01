// What the organizer knows and shows, shared by every other file.

import { GROUP_KEY, GROUPINGS, HIDE_SHARED_KEY } from './constants.js';
import { readSetting } from './util.js';
import { title } from './lookup.js';
import { readSidebar } from './api.js';

export const S = {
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

export const SORTS = {
  updated: (a, b) => b.updated_at.localeCompare(a.updated_at),
  oldest: (a, b) => a.updated_at.localeCompare(b.updated_at),
  created: (a, b) => b.created_at.localeCompare(a.created_at),
  title: (a, b) => title(a).localeCompare(title(b)),
};

export const ui = {}; // element references, filled in on first open

function readGroupings() {
  return Object.fromEntries(Object.entries(GROUPINGS).map(([kind, ways]) => {
    const by = readSetting(GROUP_KEY + kind);
    return [kind, Object.hasOwn(ways, by) ? by : ''];
  }));
}
