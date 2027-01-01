// The preview beside the list.

import { PREVIEW_CHARS, PREVIEW_MESSAGES } from './constants.js';
import { S, ui } from './state.js';
import { assert, clip, esc, fmtDate, fmtStamp } from './util.js';
import {
  audienceName, channelName, folderOf, itemById, itemPath, projectName, projectsOf, sectionOf, speaker,
  threadStatus, title,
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

export function previewMeta(c, count) {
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

export function closePreview() {
  S.previewId = null;
  S.previewSeq++;
  if (!ui.app) return;
  ui.preview.hidden = true;
  ui.preview.innerHTML = '';
  for (const row of ui.list.querySelectorAll('.row.cur')) row.classList.remove('cur');
  refocus();
}

// Removing a focused control drops focus to the page body, where the
// organizer's Esc and / keys no longer reach it.
export function refocus() {
  if (!ui.app.hidden) ui.app.focus({ preventScroll: true });
}
