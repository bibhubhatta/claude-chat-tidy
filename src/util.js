// Helpers that know nothing about the organizer.

import { BASE58 } from './constants.js';

export function readSetting(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return ''; // storage is blocked
  }
}

export function saveSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch { /* storage is blocked, so the setting lasts until the page is reloaded */ }
}

// Whether an error means the thing is already gone. The Claude Code API
// answers 400 with a reason for a thread it can't find.
export function isGone(e) {
  return e.status === 404 || e.reason === 'message_not_found';
}

// The id claude.ai's Claude Code API uses for a classic project or account:
// the prefix, "_01", and the uuid in base58 padded to 22 characters, as the
// web app builds it.
export function taggedId(prefix, uuid) {
  const hex = String(uuid).replace(/-/g, '');
  assert(/^[0-9a-f]{32}$/i.test(hex), 'tagged ids are built from uuids');
  let n = BigInt(`0x${hex}`);
  let s = '';
  for (; n > 0n; n /= 58n) s = BASE58[Number(n % 58n)] + s;
  return `${prefix}_01${s.padStart(22, '1')}`;
}

// The uuid in a tagged id, or '' for an id that isn't one.
export function untagged(prefix, id) {
  const digits = id.startsWith(`${prefix}_01`) ? id.slice(prefix.length + 3) : '';
  if (digits.length !== 22 || [...digits].some(d => !BASE58.includes(d))) return '';
  const hex = [...digits].reduce((n, d) => n * 58n + BigInt(BASE58.indexOf(d)), 0n).toString(16).padStart(32, '0');
  return hex.length === 32 ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : '';
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function dedupe(list) {
  const seen = new Set();
  return list.filter(x => x.uuid && !seen.has(x.uuid) && seen.add(x.uuid));
}

export function clip(text, n) {
  return text.length > n ? text.slice(0, n) + ' …' : text;
}

export function fmtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// A date the way a list shows it: Today, Yesterday, or without the year when it's this one.
export function fmtDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const midnight = x => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((midnight(now) - midnight(d)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}

export function fmtStamp(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fileStamp() {
  return fmtStamp(new Date().toISOString()).replace(' ', '-').replace(':', '');
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

export function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

export function isDark() {
  const h = document.documentElement;
  const mode = (h.dataset.mode || h.dataset.theme || '').toLowerCase();
  if (h.classList.contains('dark') || mode === 'dark') return true;
  if (h.classList.contains('light') || mode === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}

// Constructed stylesheets are used where possible: page style policies
// don't apply to them. Falls back to a <style> element.
export function applyStyles(root, css) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = css;
    root.appendChild(style);
  }
}

export function assert(cond, message) {
  if (!cond) throw new Error(`Chat Tidy bug: ${message}`);
}
