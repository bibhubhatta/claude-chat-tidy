// Running many requests one after the other, with progress.

import { READ_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, esc, plural, sleep } from './util.js';
import { title } from './lookup.js';
import { api, fetchThread } from './api.js';
import { progressDialog, titleList } from './dialogs.js';

// Reads full conversations one at a time for export or backup.
export function fetchConversations(chats, heading) {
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
export async function runSteps({ title: heading, steps, size = () => 1, label, gap, work }) {
  assert(Array.isArray(steps), 'steps must be an array');
  const total = steps.reduce((n, s) => n + size(s), 0);
  const prog = progressDialog(heading, total);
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

export function summaryHtml(lines, run, problemHeading = '', problemChats = []) {
  const parts = lines.filter(Boolean).map(l => `<p>${l}</p>`);
  if (run.cancelled) parts.push('<p class="warn">Stopped before finishing. Nothing after that point was changed.</p>');
  if (run.stopReason) parts.push(`<p class="warn">${esc(run.stopReason)}</p>`);
  if (run.failed.length) {
    parts.push(`<p class="err">${plural(run.failed.length, 'step')} failed:</p><ul class="titles">${run.failed.map(f => `<li>${esc(stepLabel(f.step))}: ${esc(f.error.message)}</li>`).join('')}</ul>`);
  }
  if (problemChats.length) parts.push(`<p class="err">${esc(problemHeading)}</p>${titleList(problemChats)}`);
  return parts.join('');
}

export function stepLabel(step) {
  return Array.isArray(step) ? plural(step.length, 'chat') : title(step);
}
