// The launch button, and opening and closing the organizer.

import { S, ui } from './state.js';
import { applyStyles, isDark } from './util.js';
import { buildApp } from './app.js';
import css from './styles.css';
import { start } from './load.js';
import { closeMenu } from './menu.js';
import { finishPass } from './pass.js';
import { closePicker } from './picker.js';
import { refocus } from './preview.js';

function main() {
  const host = document.createElement('div');
  host.id = 'claude-chat-tidy';
  const attach = () => { if (!host.isConnected) (document.body || document.documentElement).appendChild(host); };
  attach();
  setInterval(attach, 3000); // claude.ai's page code may replace the body
  const root = host.attachShadow({ mode: 'open' });
  applyStyles(root, css);
  const launch = document.createElement('button');
  launch.className = 'launch';
  launch.type = 'button';
  const left = document.createElement('span'); // what line.js says of changes on their way
  launch.append('Organize chats', left);
  launch.title = 'Open Claude Chat Tidy (Alt+Shift+O)';
  launch.addEventListener('click', open);
  root.appendChild(launch);

  function open() {
    attach();
    host.dataset.theme = isDark() ? 'dark' : 'light';
    if (!ui.app) {
      Object.assign(ui, buildApp(root), { left });
      start();
    }
    ui.app.hidden = false;
    launch.hidden = true;
    ui.q.focus();
  }
  function close() {
    if (!ui.app || S.held) return; // changes in the line go on
    closeMenu();
    closePicker();
    if (S.pass) finishPass();
    ui.app.hidden = true;
    launch.hidden = false;
  }
  S.close = close;

  // Changes that wait for their turn are gone with the page.
  window.addEventListener('beforeunload', e => { if (S.busy || S.onWait) e.preventDefault(); });
  if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Organize chats', open);
  document.addEventListener('keydown', e => {
    if (e.altKey && e.shiftKey && e.code === 'KeyO') {
      e.preventDefault();
      if (ui.app && !ui.app.hidden) close(); else open();
    } else if (ui.app && !ui.app.hidden && (!document.activeElement || document.activeElement === document.body)) {
      // The browser gives the keyboard to the page when the control that had
      // it goes away. While the organizer is open, the keys are still for it.
      e.stopPropagation();
      refocus();
      if (!ui.app.dispatchEvent(new KeyboardEvent('keydown', e))) e.preventDefault();
    }
  }, true);
}

main();
