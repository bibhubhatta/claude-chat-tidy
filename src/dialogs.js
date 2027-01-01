// Dialogs, and the window that shows progress.

import { S, SORTS, ui } from './state.js';
import { icon } from './icons.js';
import { esc, fmtDay } from './util.js';
import { placeText, title } from './lookup.js';
import { refocus } from './preview.js';

// Asks for a new name. Answers null when cancelled.
export function askName(heading, current, confirmLabel = 'Rename') {
  return showDialog({
    title: heading,
    html: `<input class="full" data-f="name" maxlength="500" value="${esc(current)}" autofocus aria-label="New name">`,
    confirmLabel,
    wire: (d, ok) => {
      const input = d.querySelector('[data-f=name]');
      const check = () => { ok.disabled = !input.value.trim(); };
      input.addEventListener('input', check);
      input.addEventListener('keydown', e => { if (e.key === 'Enter' && !ok.disabled) ok.click(); });
      input.select();
      check();
      return () => input.value.trim() || null;
    },
  });
}

// Asks before going on. Answers null when cancelled, and otherwise what the
// function `wire` returns says, or true. `alt` names a second way to confirm,
// which that function gets told about.
export function showDialog({ title: heading, html, confirmLabel, alt = '', danger = false, wire }) {
  return new Promise(resolve => {
    const d = ui.dialog;
    d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div>`
      + `<div class="dfoot"><button type="button" class="soft" data-d="cancel">Cancel</button>${alt ? `<button type="button" class="soft" data-d="alt">${esc(alt)}</button>` : ''}`
      + `<button type="button" data-d="ok" class="${danger ? 'danger' : 'primary'}">${esc(confirmLabel)}</button></div>`;
    ui.modal.hidden = false;
    const ok = d.querySelector('[data-d=ok]');
    const finish = value => {
      S.closeModal = null;
      ui.modal.hidden = true;
      d.innerHTML = '';
      refocus();
      resolve(value);
    };
    S.closeModal = () => finish(null);
    const cancel = d.querySelector('[data-d=cancel]');
    cancel.addEventListener('click', () => finish(null));
    const getValue = wire ? wire(d, ok) : null;
    const confirm = byAlt => {
      if (ok.disabled) return;
      const value = getValue ? getValue(byAlt) : true;
      if (value !== null && value !== undefined) finish(value);
    };
    ok.addEventListener('click', () => confirm(false));
    d.querySelector('[data-d=alt]')?.addEventListener('click', () => confirm(true));
    // A key press meant for something else must not confirm a delete.
    (d.querySelector('[autofocus]') || (danger ? cancel : ok)).focus();
  });
}

export function progressDialog(heading, total) {
  const d = ui.dialog;
  S.closeModal = null; // Esc does nothing while work is running; use Stop
  d.innerHTML = `<h2>${esc(heading)}</h2><div class="bar"><div></div></div><p class="ptext"></p>`
    + `<p class="pnote muted"></p><ul class="plog titles why" hidden></ul>`
    + `<div class="dfoot"><button type="button" class="soft" data-p="stop">Stop</button></div>`;
  ui.modal.hidden = false;
  const bar = d.querySelector('.bar > div');
  const text = d.querySelector('.ptext');
  const note = d.querySelector('.pnote');
  const log = d.querySelector('.plog');
  const stop = d.querySelector('[data-p=stop]');
  let cancelled = false;
  stop.addEventListener('click', () => {
    cancelled = true;
    stop.disabled = true;
    stop.textContent = 'Stopping after this step…';
  });
  stop.focus();
  return {
    cancelled: () => cancelled,
    set(done, current) {
      bar.style.width = `${total ? Math.round((done / total) * 100) : 100}%`;
      text.textContent = `${done} of ${total}${current ? ` · ${current}` : ''}`;
    },
    note(t) { note.textContent = t; },
    log(t) {
      log.hidden = false;
      const li = document.createElement('li');
      li.textContent = t;
      log.appendChild(li);
    },
    finish: html => tell(heading, html),
    close() {
      ui.modal.hidden = true;
      d.innerHTML = '';
      refocus();
    },
  };
}

// Shows something to read, until it's closed.
export function tell(heading, html, button = 'Done') {
  return new Promise(resolve => {
    const d = ui.dialog;
    d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div><div class="dfoot"><button type="button" class="primary" data-p="done">${button}</button></div>`;
    ui.modal.hidden = false;
    const done = () => {
      S.closeModal = null;
      ui.modal.hidden = true;
      d.innerHTML = '';
      refocus();
      resolve();
    };
    S.closeModal = done;
    const btn = d.querySelector('[data-p=done]');
    btn.addEventListener('click', done);
    btn.focus();
  });
}

// The titles of these items, most recently used first, each with where it is and its date.
export function titleList(items, showPlace = true) {
  return `<ul class="titles">${[...items].sort(SORTS.updated).map(c => `<li><span class="cut" title="${esc(title(c))}">${esc(title(c))}</span> `
    + `<span class="muted small">${esc([c.artifact && c.typeName, showPlace && placeText(c), fmtDay(c.updated_at)].filter(Boolean).join(', '))}</span></li>`).join('')}</ul>`;
}

// What to see before items go: whether some aren't on screen, and how
// recently they were used.
export function leavingHtml(items) {
  const shown = onScreen(items).length;
  const off = items.length - shown;
  const recent = items.filter(c => Date.now() - Date.parse(c.updated_at) < 30 * 864e5).length;
  return (off ? `<p class="warn" data-f="offscreen">${shown ? `Only ${shown} of them ${shown === 1 ? 'is' : 'are'} on screen.` : items.length === 1 ? 'It isn’t on screen.' : 'None of them are on screen.'} A filter, a closed group or another view hides ${shown ? `the other ${off}` : items.length === 1 ? 'it' : 'them'}.</p>` : '')
    + (items.length > 1 ? `<p>${recent ? `${recent} ${recent === 1 ? 'was' : 'were'} used in the last 30 days. ` : ''}Most recently used first:</p>` : '')
    + titleList(items);
}

// The ones among these that the list shows.
export function onScreen(items) {
  return items.filter(c => S.visible.includes(c.uuid));
}

// "Archive the 9 shown", when the list shows only some of these.
export function onlyShown(verb, items) {
  const n = onScreen(items).length;
  return n && n < items.length ? `${verb} the ${n} shown` : '';
}

export function forGood(text) {
  return `<p class="gone">${icon('alert')}<span><b>This can’t be undone.</b> ${text}</span></p>`;
}
