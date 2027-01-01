// The line under the list. Changes run there one after the other while the
// person goes on working, each ending in a result and, where claude.ai has a
// way back, an Undo.

import { CHECK_DELAY_MS } from './constants.js';
import { icon } from './icons.js';
import { S, ui } from './state.js';
import { assert, esc, plural, sleep } from './util.js';
import { chatById, nounFor, picksOf, title } from './lookup.js';
import { fetchChats } from './api.js';
import { guard } from './actions.js';
import { tell } from './dialogs.js';
import { renderAll, renderSelection, showBanner } from './list.js';
import { useChats } from './load.js';
import { refocus, refreshPreview } from './preview.js';

// Jobs that wait for their turn, and the one that's running. A job is
// {
//   doing   what it does, as "Moving 4 chats to “Garden”"
//   items   what it changes
//   to      what their rows say meanwhile, as "→ Garden"
//   keep    whether they stay selected
//   of      the job it tries again, if it does that
//   run     does it, with the progress it's given, and answers a result
// }
// and a result is, all of it optional,
// {
//   text     what was done, or with `quiet` why nothing was
//   left     the items that aren't changed; they're selected again
//   ticks    other items to select again
//   problem  { text, html, again }: what went wrong, more about it, and a function that makes the job to try again
//   undo     { job }, a function that makes the job to put it back, or { cant }, why there's none
//   more     the words on the button that undoes the change before it, when it has no undo of its own
// }
const queue = [];
let running = null;
let idle = Promise.resolve(); // settles once nothing is running or waiting
// Changes claude.ai has accepted, which its next list of chats has to show:
// '<what changed>:<chat id>' -> { c, holds, wrong }.
const unchecked = new Map();

// Runs a job once the ones before it are done. What it was asked for leaves
// the selection at once, so the next ones can be picked. `asked` can hold
// items that already are as the job would make them.
export function later(job, asked = job.items) {
  const picks = asked.length ? picksOf(asked) : null;
  job.ticked = job.keep ? [] : asked.filter(c => picks.delete(c.uuid));
  S.before = null;
  queue.push(job);
  if (!S.busy) idle = work();
  renderSelection();
  renderLine();
}

export function whenIdle() {
  return idle;
}

// What the rows of items on their way say, by id.
export function onTheWay() {
  return new Map([running, ...queue].filter(Boolean).flatMap(job => job.items.map(c => [c.uuid, job.to])));
}

// Undoes the last change, or else the one a job made. That's looked up when its
// turn comes, so a change that's still running is the one that gets undone.
export function undoLast(job = null) {
  if (!job && !S.undo.length && !S.busy) return;
  later({
    doing: 'Undoing the last change',
    items: [],
    run: async progress => {
      const i = job ? S.undo.findIndex(u => u.of === job) : S.undo.length - 1;
      const last = i < 0 ? null : S.undo.splice(i, 1)[0];
      const more = 'Undo one more';
      if (job) S.problems = S.problems.filter(p => p.of !== job);
      if (!last || last.cant) return { text: last?.cant || 'There’s nothing to undo.', quiet: true, more };
      const result = await last.job().run(progress);
      for (const c of last.of.items) S.passed.delete(c.uuid); // going through them one by one shows them again
      return { ...result, undo: null, more, left: [], ticks: last.ticked };
    },
  });
}

// Has claude.ai's next list of chats checked for a change it accepted.
// `holds` tells whether a chat as listed has it, and `wrong` words what's
// wrong with the ones that don't.
export function expect(what, chats, holds, wrong) {
  for (const c of chats) unchecked.set(`${what}:${c.uuid}`, { c, holds, wrong });
}

// Compares a fresh list of chats with the changes made since the last one.
export function checkChanges() {
  const wrong = [...unchecked.values()].filter(({ c, holds }) => !holds(chatById(c.uuid)));
  unchecked.clear();
  for (const words of new Set(wrong.map(x => x.wrong))) {
    const chats = wrong.filter(x => x.wrong === words).map(x => x.c);
    addProblem({ text: `${plural(chats.length, 'chat')} ${words}.`, html: whyHtml(chats.map(item => ({ item }))) });
    tickAgain(chats);
  }
  return wrong.length;
}

// Reads the chats again once things have been quiet for a moment, to check
// what was done. A change made meanwhile makes the answer out of date, and
// then the check after that one covers both.
export async function checkSoon(wait = CHECK_DELAY_MS) {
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
    if (!same) renderAll();
    renderSelection();
    renderLine();
    refreshPreview();
  } catch (e) {
    if (stale()) return;
    S.problems = S.problems.filter(p => !p.retry);
    addProblem({ text: `Couldn’t check the last changes with claude.ai’s list. ${e.message}`, retry: () => checkSoon(0) });
  }
}

export function addProblem(problem) {
  S.problems.push(problem);
  renderLine();
}

// What went wrong with each of these: [{ item, error }], where the error is optional.
export function whyHtml(failures) {
  return `<ul class="titles why">${failures.map(({ item, error }) => `<li><span class="cut" title="${esc(title(item))}">${esc(title(item))}</span> `
    + `${error ? `<span class="muted small">${esc(error.message)}</span>` : ''}</li>`).join('')}</ul>`;
}

// Forgets everything about the account that was open.
export function resetLine() {
  assert(!S.busy, 'the account can’t change while a change is running');
  S.undo = [];
  S.problems = [];
  S.result = null;
  unchecked.clear();
  renderLine();
}

export function onLineClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const i = Number(btn.closest('[data-i]')?.dataset.i);
  const problem = S.problems[i];
  switch (btn.dataset.act) {
    case 'undo': undoLast(); break;
    case 'stop': running?.progress.stop(); return refocus(); // it's disabled now
    case 'hide-result': S.result = null; break;
    case 'why': return void guard(() => tell(problem.text, problem.html));
    case 'hide-problem': S.problems.splice(i, 1); break;
    case 'again':
      S.problems.splice(i, 1);
      if (problem.again) later({ ...problem.again(), of: problem.of });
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
      showBanner(e.message);
      result = { left: job.items };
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

function settle(job, { text = '', quiet = false, left = [], ticks = [], problem = null, undo = null, more = '' }) {
  const out = new Set(left.map(c => c.uuid));
  const of = job.of || job;
  if (undo) S.undo.push({ ...undo, of, ticked: job.ticked.filter(c => !out.has(c.uuid)) });
  S.result = text ? { text, quiet, undo: undo?.job ? 'Undo' : S.undo.length ? more : '' } : null;
  if (problem) S.problems.push({ ...problem, of });
  tickAgain([...job.ticked.filter(c => out.has(c.uuid)), ...ticks]);
  renderAll();
  refreshPreview();
}

// Selects these again, unless the person has started on another selection.
function tickAgain(items) {
  if (!items.length) return;
  const picks = picksOf(items);
  if (picks.size) return;
  const noun = nounFor(items);
  const list = { chat: S.chats, thread: S.threads, artifact: S.artifacts }[noun];
  const ids = new Set(items.map(c => c.uuid));
  for (const c of list) if (ids.has(c.uuid)) picks.add(c.uuid);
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

export const UNDO_KEYS = /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘Z' : 'Ctrl Z';

export function renderLine() {
  const hide = (act, what) => `<button type="button" data-act="${act}" aria-label="Dismiss this ${what}" title="Dismiss">${icon('close')}</button>`;
  const problems = S.problems.map((p, i) => `<div class="lrow bad" role="alert" data-i="${i}">${icon('alert')}<span class="cut" title="${esc(p.text)}">${esc(p.text)}</span>`
    + (p.again || p.retry ? '<button type="button" class="soft" data-act="again">Try again</button>' : '')
    + (p.html ? '<button type="button" class="soft" data-act="why">See why</button>' : '') + `<span class="grow"></span>${hide('hide-problem', 'problem')}</div>`);
  const next = queue.length ? `Next: ${queue[0].doing}${queue.length > 1 ? `, and ${queue.length - 1} more` : ''}` : '';
  const status = running ? `<div class="lrow"><i class="lbar"></i><span class="cut"><b>${esc(running.doing)}</b> <span class="lnum muted"></span> <span class="lnote muted"></span></span>`
      + `<span class="grow"></span><span class="muted cut">${esc(next)}</span><button type="button" class="soft" data-act="stop" hidden>Stop</button></div>`
    : S.result ? `<div class="lrow">${S.result.quiet ? '' : icon('check', '', 'ok')}<span class="cut" title="${esc(S.result.text)}">${esc(S.result.text)}</span>`
      + (S.result.undo ? `<button type="button" class="soft" data-act="undo">${S.result.undo} <kbd>${UNDO_KEYS}</kbd></button>` : '') + `<span class="grow"></span>${hide('hide-result', 'message')}</div>` : '';
  ui.line.innerHTML = problems.join('') + status;
  running?.progress.draw();
}
