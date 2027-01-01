// Running many requests one after the other, with progress.

import { READ_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, esc, plural, sleep } from './util.js';
import { nounFor, title } from './lookup.js';
import { api, fetchThread } from './api.js';
import { progressDialog, titleList } from './dialogs.js';
import { whyHtml } from './line.js';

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

// Runs steps one at a time. Stops on Stop, on a signed-out answer, or after 3
// failures in a row. Progress shows in `ui`, or else in a dialog of its own,
// which the caller gets back to show a summary in.
export async function runSteps({ title: heading, ui: prog, steps, size = () => 1, label, gap, work }) {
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
export function report({ items, done, failures, run, did, note = '', again = null, undo = null }) {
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

export function summaryHtml(lines, run, problemHeading = '', problemChats = []) {
  const parts = lines.filter(Boolean).map(l => `<p>${l}</p>`);
  if (run.cancelled) parts.push('<p class="warn">Stopped before finishing. Nothing after that point was changed.</p>');
  if (run.stopReason) parts.push(`<p class="warn">${esc(run.stopReason)}</p>`);
  if (run.failed.length) {
    parts.push(`<p class="err">${plural(run.failed.length, 'step')} failed:</p><ul class="titles why">${run.failed.map(f => `<li><span>${esc(stepLabel(f.step))}</span> <span class="muted small">${esc(f.error.message)}</span></li>`).join('')}</ul>`);
  }
  if (problemChats.length) parts.push(`<p class="err">${esc(problemHeading)}</p>${titleList(problemChats)}`);
  return parts.join('');
}

export function stepLabel(step) {
  return Array.isArray(step) ? plural(step.length, 'chat') : title(step);
}
