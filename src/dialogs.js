// Dialogs, and the window that shows progress.

import { S, ui } from './state.js';
import { esc } from './util.js';
import { projectName, title } from './lookup.js';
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

export function showDialog({ title: heading, html, confirmLabel, danger = false, wire }) {
  return new Promise(resolve => {
    const d = ui.dialog;
    d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div>`
      + `<div class="dfoot"><button type="button" data-d="cancel">Cancel</button>`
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
    ok.addEventListener('click', () => {
      if (ok.disabled) return;
      const value = getValue ? getValue() : true;
      if (value !== null && value !== undefined) finish(value);
    });
    // A key press meant for something else must not confirm a delete.
    (d.querySelector('[autofocus]') || (danger ? cancel : ok)).focus();
  });
}

export function progressDialog(heading, total) {
  const d = ui.dialog;
  S.closeModal = null; // Esc does nothing while work is running; use Stop
  d.innerHTML = `<h2>${esc(heading)}</h2><div class="bar"><div></div></div><p class="ptext"></p>`
    + `<p class="pnote muted"></p><ul class="plog titles" hidden></ul>`
    + `<div class="dfoot"><button type="button" data-p="stop">Stop</button></div>`;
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
    finish(html) {
      return new Promise(resolve => {
        d.innerHTML = `<h2>${esc(heading)}</h2><div class="dbody">${html}</div><div class="dfoot"><button type="button" class="primary" data-p="done">Done</button></div>`;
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
    },
  };
}

export function titleList(chats, showProject = true) {
  return `<ul class="titles">${chats.map(c => `<li>${esc(title(c))}${c.artifact ? ` <span class="muted">· ${esc(c.typeName)}</span>` : showProject && c.project_uuid ? ` <span class="muted">· ${esc(projectName(c))}</span>` : ''}</li>`).join('')}</ul>`;
}
