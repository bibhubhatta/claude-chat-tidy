// Finding and describing what’s loaded.

import { NO_SIDEBAR, NOT_ALLOWED, THREAD_STATUS } from './constants.js';
import { S } from './state.js';

export function chatById(id) {
  return S.chats.find(c => c.uuid === id);
}

// The list shows chats, the open Cowork project's threads, or artifacts, each
// with a selection of its own. These answer for whichever is showing.
export function viewKind() {
  return viewChannel() ? 'thread' : viewsArtifacts() ? 'artifact' : 'chat';
}

export function listItems() {
  return { chat: S.chats, thread: S.threads, artifact: S.artifacts }[viewKind()];
}

export function picked() {
  return { chat: S.selected, thread: S.pickedThreads, artifact: S.pickedArtifacts }[viewKind()];
}

// The selection these items belong to, whatever the list shows.
export function picksOf(items) {
  return { chat: S.selected, thread: S.pickedThreads, artifact: S.pickedArtifacts }[nounFor(items)];
}

// An item as it's loaded now, if it still is: reading a list again makes new
// ones. Of the threads, only the open Cowork project's are kept. Any other is
// as the one who asks has it.
export function current(c) {
  if (c.thread) return (S.threadsOf === c.channel && S.threads.find(t => t.uuid === c.uuid)) || (threadsLoaded(c.channel) ? undefined : c);
  return c.artifact ? S.artifacts.find(a => a.uuid === c.uuid) : chatById(c.uuid);
}

function threadsLoaded(channelId) {
  return S.threadsOf === channelId && !S.threadsLoading && !S.threadsError;
}

export function pickedItems() {
  return listItems().filter(c => picked().has(c.uuid));
}

export function itemById(id) {
  return listItems().find(c => c.uuid === id) || chatById(id);
}

// These ids without other people's artifacts, which can only be viewed.
export function selectable(ids) {
  const theirs = new Set(S.artifacts.filter(a => a.owner).map(a => a.uuid));
  return ids.filter(id => !theirs.has(id));
}

export function itemPath(c) {
  return c.artifact ? c.path : c.thread ? `${channelPath(c.channel)}?thread=${encodeURIComponent(c.uuid)}` : `/chat/${c.uuid}`;
}

export function nounFor(items) {
  return items[0].thread ? 'thread' : items[0].artifact ? 'artifact' : 'chat';
}

export function viewsArtifacts() {
  return S.view === 'artifacts' || S.view.startsWith('artifacts:');
}

// How the list showing is grouped, or '' when it isn't.
export function grouping() {
  return S.groupBy[viewKind()];
}

// Whether the list has a heading for each project artifacts are in, which reading a Cowork project can change.
export function showsProjectGroups() {
  return viewsArtifacts() && grouping() === 'project';
}

// The name S.collapsed has for a group of the list showing. A project closed
// in one list of artifacts is closed in the others.
export function groupKey(id) {
  return `${viewKind()}:${grouping()}:${id}`;
}

export function groupSelector(id) {
  return `.group[data-group="${CSS.escape(id)}"]`;
}

// The sidebar entry for an artifact's type.
export function typeView(a) {
  return `artifacts:type:${a.type}`;
}

export function folderView(f) {
  return `artifacts:folder:${f.id}`;
}

export function viewFolder() {
  return S.folders?.find(f => folderView(f) === S.view);
}

export function folderOf(a) {
  return S.folders?.find(f => f.id === a.folder);
}

// The projects an artifact is in: Cowork projects that have it among their
// files or made it in a thread, and projects with a chat started with it.
export function projectsOf(a) {
  const chats = S.chats.filter(c => c.started_with === a.uuid && c.project_uuid);
  return [
    ...S.channels.filter(ch => inChannel(a, ch)).map(ch => ({ id: ch.id, kind: 'Cowork project', name: ch.name })),
    ...new Map(chats.map(c => [c.project_uuid, { id: c.project_uuid, kind: 'Project', name: projectName(c) }])).values(),
  ];
}

export function inChannel(a, ch) {
  return [S.threadArtifacts, S.fileArtifacts].some(known => !!known.get(ch.id)?.has(a.uuid));
}

// Whether an artifact can be taken out of a Cowork project. claude.ai keeps
// showing one in the project whose thread made it.
export function filedIn(a, ch) {
  return inChannel(a, ch) && !S.threadArtifacts.get(ch.id)?.has(a.uuid);
}

// Whether there are projects an item can be added to. claude.ai has that for artifacts and Cowork projects.
export function addable(c) {
  return !!c.artifact && !c.owner && openChannels().length > 0;
}

// The Cowork projects whose artifacts aren't all known.
export function unreadChannels() {
  return S.channels.filter(ch => !S.threadArtifacts.has(ch.id) || !S.fileArtifacts.has(ch.id));
}

// An artifact's id as one of claude.ai's APIs gives it, in the form all share.
export function artifactId(id) {
  return typeof id === 'string' ? id.toLowerCase() : '';
}

export function folderPath(f) {
  return `/artifacts?folder=${encodeURIComponent(f.id)}`;
}

// The folders artifacts can be moved to. Moving one to a shared folder
// shares it, which claude.ai asks about first, so that's left to claude.ai.
export function openFolders() {
  return (S.folders || []).filter(f => !f.shared && f.can.has('add_artifact'));
}

// Why a folder can't be deleted from here, or ''.
export function noFolderDelete(f) {
  return f.shared ? 'This folder is shared. Delete it in claude.ai, which shows who loses access.'
    : f.can.has('delete') && f.can.has('delete_keeps') ? '' : NOT_ALLOWED;
}

// What a list says about who can open an artifact, or who it's from when it's someone else's.
export function accessText(a) {
  return a.owner ? `From ${a.owner.name || 'someone else'}` : openTo(a);
}

// Who can open an artifact, or '' when only its owner can.
export function openTo(a) {
  if (a.audience === 'owner') return folderOf(a)?.shared ? 'Its folder’s people' : '';
  return { public: 'Anyone', org: 'Organization', users: 'Specific people' }[a.audience] || 'Shared';
}

// Where an item is, as its row shows it: a chat's project or an artifact's
// folder. A thread can't be moved, so its row has its status there.
export function placeText(c) {
  return c.thread ? threadStatus(c) : c.artifact ? folderOf(c)?.path || '' : c.project_uuid ? projectName(c) : '';
}

// Who can open an artifact, or '' when only its owner can.
export function audienceName(a) {
  return a.audience === 'owner' ? '' : a.audience === 'public' ? 'Public' : 'Shared';
}

// The tag for a thread's status. One this script doesn't know shows as claude.ai names it.
export function threadStatus(t) {
  return THREAD_STATUS[t.status] ?? t.status;
}

export function sectionById(id) {
  return S.sidebar.sections.find(s => s.id === id);
}

// The section of claude.ai's sidebar a chat is in, if it's in one.
export function sectionOf(c) {
  return sectionById(S.sidebar.sectionOf.get(c.uuid));
}

// Whether the picker has places for an item: chats, and one's own artifacts where there are folders.
export function movable(c) {
  return c.artifact ? !c.owner && !!S.folders : !c.thread;
}

// Why chats can't go into sections, or '' when they can.
export function noSections() {
  return S.sidebarError ? `The sidebar settings couldn't be read. ${S.sidebarError}` : S.sidebar.saved ? '' : NO_SIDEBAR;
}

// claude.ai stars the chats in its sections too, but shows only the others as pinned.
export function isPinned(c) {
  return c.artifact ? c.starred : c.thread ? S.sidebar.pins.has(threadPin(c)) : !!c.is_starred && !sectionOf(c);
}

export function threadPin(t) {
  return `${t.channel}:thread:${t.uuid}`;
}

export function allPinned(items) {
  return items.length > 0 && items.every(isPinned);
}

export function pinLabel(items) {
  return allPinned(items) ? 'Unpin' : 'Pin';
}

export function allUnread(items) {
  const markable = items.filter(c => c.markable);
  return markable.length > 0 && markable.every(c => c.unread);
}

export function markLabel(items) {
  return allUnread(items) ? 'Mark as read' : 'Mark as unread';
}

export function isResolved(t) {
  return t.status === 'resolved';
}

export function resolvable(t) {
  return !!t.thread && !isResolved(t) && t.status !== 'archived';
}

export function channelName(t) {
  return S.channels.find(ch => ch.id === t.channel)?.name || 'Unknown Cowork project';
}

export function speaker(m) {
  return m.sender !== 'human' ? 'Claude' : m.other ? 'Another member' : 'You';
}

export function title(c) {
  return c?.name || 'Untitled chat';
}

export function projectName(c) {
  return S.projects.find(p => p.uuid === c.project_uuid)?.name || c.project_name || 'Unknown project';
}

// The project open in the sidebar, if one is.
export function viewProject() {
  return S.projects.find(p => p.uuid === S.view);
}

// The Cowork project open in the sidebar, if one is.
export function viewChannel() {
  return S.channels.find(ch => ch.id === S.view);
}

export function channelPath(id) {
  return `/code/project/${encodeURIComponent(id)}`;
}

// What "Hide shared" leaves of a list. Chats and threads always stay.
export function unhidden(list) {
  return S.hideShared ? list.filter(x => !isShared(x)) : list;
}

// Whether others can open a project, Cowork project, folder or artifact, or
// own the artifact. What's in a shared folder is shared too.
export function isShared(x) {
  return x.artifact ? !!x.owner || !!audienceName(x) || !!folderOf(x)?.shared : x.is_private === false || !!x.shared;
}

// The Cowork projects the person can pick to import chats into or add artifacts to.
export function openChannels() {
  return unhidden(S.channels).filter(ch => !closed(ch));
}

// Archived and unavailable Cowork projects are listed, but take no chats.
export function closed(ch) {
  return ch.archived || ch.disabled;
}

// Projects the organizer offers to convert: open ones not converted already,
// while the Cowork API answers. Shared ones are offered but disabled, as
// claude.ai refuses them.
export function convertible(p) {
  return !p.archived && !p.moved_to && !S.channelsError;
}
