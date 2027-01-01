// Importing chats into Cowork projects.

import { IMPORT_FLAGS, IMPORT_REFUSALS, READ_GAP_MS, WRITE_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, esc, fileStamp, plural } from './util.js';
import { channelPath, chatById, openChannels, title } from './lookup.js';
import { api } from './api.js';
import { begin } from './actions.js';
import { showDialog, titleList } from './dialogs.js';
import { buildZip, download } from './export.js';
import { noUndo } from './line.js';
import { renderAll } from './list.js';
import { loadChats, readChannels } from './load.js';
import { fetchConversations, runSteps, summaryHtml } from './run.js';

// Importing a chat into a Cowork project turns it into a thread there.
// claude.ai archives the original at once, deletes it some days later, and
// has no call to undo the import. So every chat is checked with claude.ai
// first, and only chats it would import without warning about anything are
// offered; the confirmation lists the rest with claude.ai's reason.
export async function importChats(chats, channelId) {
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
