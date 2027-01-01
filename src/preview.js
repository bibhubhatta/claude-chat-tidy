// The preview beside the list.

import { PREVIEW_CHARS, PREVIEW_MESSAGES } from './constants.js';
import { S, ui } from './state.js';
import { icon } from './icons.js';
import { assert, clip, esc, fmtDay, fmtStamp } from './util.js';
import {
  channelName, folderOf, itemById, itemPath, movable, openTo, projectName, projectsOf, sectionOf, speaker, threadStatus, title,
} from './lookup.js';
import { api, fetchThread, threadAsChat } from './api.js';
import { currentBranch, messageMarkdown } from './export.js';

export async function openPreview(id) {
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
export function readAhead(id) {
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
export function factsHtml(c, count) {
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
export function refreshPreview() {
  const c = S.previewId && itemById(S.previewId);
  if (!S.previewId) return;
  if (!c) return closePreview();
  ui.preview.querySelector('h2').textContent = title(c);
  ui.preview.querySelector('.facts').innerHTML = factsHtml(c, messages);
}

export function closePreview() {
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
export function refocus() {
  if (!ui.app.hidden) ui.app.focus({ preventScroll: true });
}

// Gives the keyboard to a row of the list, or to the organizer when the row isn't there.
export function focusRow(id) {
  const row = rowOf(id);
  if (row) row.focus({ preventScroll: true });
  else refocus();
}

// The row of an item. In a list by project an artifact can have several, and
// then it's the one in the group that last had the keyboard.
export function rowOf(id) {
  const rows = [...ui.list.querySelectorAll('.row')].filter(r => r.dataset.id === id);
  return rows.find(r => groupOf(r) === lastGroup) || rows[0];
}

export function onListFocus(e) {
  lastGroup = groupOf(e.target);
}
let lastGroup;

export function groupOf(el) {
  return el.closest('.group')?.dataset.group;
}
