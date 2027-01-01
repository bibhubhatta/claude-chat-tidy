// The line under the list. Changes run there one after the other while the
// person goes on working, each ending in a result and, where claude.ai has a
// way back, an Undo.

import { CHECK_DELAY_MS } from './constants.js';
import { icon } from './icons.js';
import { S, ui } from './state.js';
import { assert, esc, plural, sleep } from './util.js';
import { chatById, current, nounFor, picksOf, title, viewKind } from './lookup.js';
import { fetchChats } from './api.js';
import { guard } from './actions.js';
import { tell } from './dialogs.js';
import { renderLater, renderSelection } from './list.js';
import { useChats } from './load.js';
import { refocus, refreshPreview } from './preview.js';

// Jobs that wait for their turn, and the one that's running. A job is
// {
//   doing   what it does, as "Moving 4 chats to “Garden”"
//   items   what it changes
//   to      what their rows say meanwhile, as "→ Garden"
//   cell    the selector of the cell that says it, if it isn't the one for where they are
//   kind    what it changes about them: a later job of the kind can solve this one's problem
//   keep    whether they stay selected
//   of      the job it tries again, if it does that
//   undoes  the change it undoes, if it does that
//   left    once it's over, the items it or the last try didn't change
//   run     does it, with the progress it's given, and answers a result
// }
// and a result is, all of it optional,
// {
//   text     what was done, or with `quiet` why nothing was
//   left     the items that aren't changed
//   stopped  whether the person stopped it; what's left is selected again
//   ticks    other items to select again
//   problem  { text, html, again }: what went wrong, more about it, and a function that makes the job to try again
//   undo     { job }, a function that makes the job to put it back, or { cant }, why there's none
//   more     the words on the button that undoes the change before it, when it has no undo of its own
// }
//
// S.undo has the changes that can be undone, the last one last. Each is there
// from the moment it's asked for, so that Undo never reaches past it to an
// older one:
// {
//   of, items  the job it came from, or the one that job tried again, and what that changes
//   job, cant  as in the result's undo, once the change is made
//   ticked     what to select again
//   taken      whether an undo of it is on the way
// }
const queue = [];
let running = null;
let idle = Promise.resolve(); // settles once nothing is running or waiting
// Changes claude.ai has accepted, which its next list of chats has to show:
// '<kind>:<chat id>' -> { kind, c, holds, wrong }.
const unchecked = new Map();

// Runs a job once the ones before it are done. What it was asked for leaves
// the selection at once, so the next ones can be picked. `asked` can hold
// items that already are as the job would make them.
export function later(job, asked = job.items) {
  const picks = asked.length ? picksOf(asked) : null;
  job.ticked = job.keep ? [] : asked.filter(c => picks.delete(c.uuid));
  if (job.items.length && !job.undoes) S.undo.push(job.change = { of: job.of || job, items: job.items });
  S.before = null;
  queue.push(job);
  if (!S.busy) idle = work();
  renderSelection();
  renderLine();
}

export function whenIdle() {
  return idle;
}

// The jobs that items are on their way in, by id. Their rows say so.
export function onTheWay() {
  return new Map([running, ...queue].filter(Boolean).flatMap(job => job.items.map(c => [c.uuid, job])));
}

// Undoes the last change, or else the one a job made. One that's still on its
// way is undone once it's made.
export function undoLast(job = null) {
  const change = S.undo.findLast(u => !u.taken && (!job || u.of === job));
  if (change) return undo(change);
  if (!job) return;
  S.problems = S.problems.filter(p => p.of !== job);
  renderLine();
}

function undo(change) {
  assert(S.undo.includes(change) && !change.taken, 'a change is undone once');
  change.taken = true;
  S.problems = S.problems.filter(p => p.undoes !== change);
  later({
    doing: 'Undoing the last change',
    items: change.items,
    kind: change.of?.kind,
    to: 'Undoing…',
    cell: change.of?.cell,
    undoes: change,
    run: async progress => {
      const more = 'Undo one more';
      if (change.of) S.problems = S.problems.filter(p => p.of !== change.of); // what it didn't change isn't wanted now either
      if (!change.job) return { text: change.cant || 'Nothing was changed, so there’s nothing to undo.', quiet: true, more };
      const result = await change.job().run(progress);
      const { left = [], quiet } = result;
      for (const c of change.items) S.passed.delete(c.uuid); // going through them one by one shows them again
      return { ...result, undo: null, more: left.length ? 'Undo the rest' : more, ticks: quiet ? [] : change.ticked.filter(c => !left.some(x => x.uuid === c.uuid)) };
    },
  }, []);
}

// Notes that the last change is one Undo can't take back, and why.
export function noUndo(why) {
  S.undo.push({ items: [], cant: why });
  S.result = null; // that's of the change before it
  renderLine();
}

function forget(change) {
  S.undo = S.undo.filter(u => u !== change);
}

// Has claude.ai's next list of chats checked for a change it accepted.
// `holds` tells whether a chat as listed has it, and `wrong` words what's
// wrong with the ones that don't. A change that isn't `worth` reading the
// list for only takes the place of an earlier one that is.
export function expect(kind, chats, holds, wrong, worth = true) {
  for (const c of chats) {
    const key = `${kind}:${c.uuid}`;
    if (worth || unchecked.has(key)) unchecked.set(key, { kind, c, holds, wrong });
  }
}

// Compares a fresh list of chats with the changes made since the last one.
export function checkChanges() {
  const wrong = [...unchecked.values()].filter(({ c, holds }) => !holds(chatById(c.uuid)));
  unchecked.clear();
  for (const words of new Set(wrong.map(x => x.wrong))) {
    const group = wrong.filter(x => x.wrong === words);
    const items = group.map(x => x.c);
    addProblem({ text: `${plural(items.length, 'chat')} ${words}.`, html: whyHtml(items.map(item => ({ item }))), kind: group[0].kind, items });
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
    if (!same) renderLater();
    renderSelection();
    renderLine();
    refreshPreview();
  } catch (e) {
    if (stale()) return;
    S.problems = S.problems.filter(p => !p.retry);
    addProblem({ text: `Couldn’t check the last changes with claude.ai’s list. ${e.message}`, retry: () => checkSoon(0) });
  }
}

// Adds something that went wrong: { text, html, again } as in a result, with
// the items it's about and what kind of change they still need. `retry` is
// for one that isn't about a job.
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
  if (!btn || btn.disabled) return;
  const i = Number(btn.closest('[data-i]')?.dataset.i);
  const problem = S.problems[i];
  switch (btn.dataset.act) {
    case 'undo': undo(S.result.change); break;
    case 'stop': running?.progress.stop(); return refocus(); // it's disabled now
    case 'hide-result': S.result = null; break;
    case 'why': return void guard(() => tell(problem.text, problem.html));
    case 'select':
      S.before = picksOf(problem.items).size ? new Set(picksOf(problem.items)) : null;
      picksOf(problem.items).clear();
      tick(problem.items);
      renderSelection();
      break;
    case 'hide-problem':
      S.problems.splice(i, 1);
      if (problem.undoes) forget(problem.undoes); // or Undo would try this one again, and never the ones before it
      break;
    case 'again':
      S.problems.splice(i, 1);
      if (problem.undoes) undo(problem.undoes);
      else if (problem.again) later({ ...problem.again(), of: problem.of });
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
      result = { left: job.items, problem: { text: `${job.doing} didn’t work. ${e.message}`, again: () => ({ ...job }) } };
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

function settle(job, { text = '', quiet = false, left = [], stopped = false, ticks = [], problem = null, undo = null, more = '' }) {
  const out = new Set(left.map(c => c.uuid));
  const of = job.of || job;
  const { change, undoes } = job;
  of.left = left;
  if (undo) Object.assign(change, undo, { ticked: job.ticked.filter(c => !out.has(c.uuid)) });
  else if (change) forget(change); // it changed nothing
  if (undoes) {
    undoes.taken = false;
    if (!left.length) forget(undoes);
  }
  S.result = text ? { text, quiet, undo: undo?.job ? 'Undo' : more, change: undo?.job ? change : S.undo.findLast(u => !u.taken) } : null;
  dropSolved(job, out);
  if (problem) S.problems.push({ ...problem, of, undoes, kind: job.kind, items: left.length ? left : null });
  // Only after the person pressed Stop or Undo, and not once they've started on
  // another selection: it could go along with that unnoticed.
  const again = stopped ? job.ticked.filter(c => out.has(c.uuid)) : ticks;
  if (again.length && !picksOf(again).size) tick(again);
  renderLater(job);
  refreshPreview();
}

// A problem is over for the items that a later change of the kind worked for, and for the ones that are gone.
function dropSolved(job, out) {
  const done = new Set(job.items.map(c => c.uuid).filter(id => !out.has(id)));
  for (const p of S.problems) if (p.items) p.items = p.items.filter(c => current(c) && !(p.kind === job.kind && done.has(c.uuid)));
  S.problems = S.problems.filter(p => !p.items || p.items.length);
}

// Selects these, as far as they're still listed and nothing is on the way for them.
function tick(items) {
  const list = { chat: S.chats, thread: S.threads, artifact: S.artifacts }[nounFor(items)];
  const ids = new Set(items.map(c => c.uuid));
  const going = onTheWay();
  for (const c of list) if (ids.has(c.uuid) && !going.has(c.uuid)) picksOf(items).add(c.uuid);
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
    + (p.html ? '<button type="button" class="soft" data-act="why">See why</button>' : '')
    + (p.items && nounFor(p.items) === viewKind() ? `<button type="button" class="soft" data-act="select">Select ${p.items.length === 1 ? 'it' : 'them'}</button>` : '') + `<span class="grow"></span>${hide('hide-problem', 'problem')}</div>`);
  const next = queue.length ? `Next: ${queue[0].doing}${queue.length > 1 ? `, and ${queue.length - 1} more` : ''}` : '';
  const status = running ? `<div class="lrow"><i class="lbar"></i><span class="cut"><b>${esc(running.doing)}</b> <span class="lnum muted"></span> <span class="lnote muted"></span></span>`
      + `<span class="grow"></span><span class="muted cut">${esc(next)}</span><button type="button" class="soft" data-act="stop" hidden>Stop</button></div>`
    : S.result ? `<div class="lrow">${S.result.quiet ? '' : icon('check', '', 'ok')}<span class="cut" title="${esc(S.result.text)}">${esc(S.result.text)}</span>`
      + (S.result.undo && S.undo.includes(S.result.change) ? `<button type="button" class="soft" data-act="undo">${S.result.undo} <kbd>${UNDO_KEYS}</kbd></button>` : '') + `<span class="grow"></span>${hide('hide-result', 'message')}</div>` : '';
  ui.line.innerHTML = (problems.length ? `<div class="problems">${problems.join('')}</div>` : '') + status;
  const box = ui.line.querySelector('.problems');
  if (box) box.scrollTop = box.scrollHeight; // the newest
  ui.app.style.setProperty('--under', `${ui.line.offsetHeight}px`); // what a preview over the list leaves free
  running?.progress.draw();
  holdLine();
  // Once the organizer is closed, this is all there is to see of it.
  const waiting = queue.length + (running ? 1 : 0);
  ui.left.textContent = waiting ? `${plural(waiting, 'change')} to go` : S.problems.length ? plural(S.problems.length, 'problem') : '';
}

// Keeps changes from being started in the line while an action is on.
export function holdLine() {
  for (const btn of ui.line.querySelectorAll('[data-act=undo], [data-act=again]')) btn.disabled = S.held;
}
