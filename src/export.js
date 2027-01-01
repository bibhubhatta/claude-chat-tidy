// Exports and backups: Markdown, JSON and the .zip they come in.

import { CLAUDE_URL, TOOL_RESULT_CHARS } from './constants.js';
import { ui } from './state.js';
import { assert, clip, fmtStamp } from './util.js';
import { channelName, itemPath, projectName, speaker, title } from './lookup.js';
import { threadAsChat } from './api.js';
import { stepLabel } from './run.js';

// conversations: [{ step: chat, result: conversation }]
export function buildZip(conversations, format, failed = []) {
  assert(['md', 'json', 'both'].includes(format), `unknown export format ${format}`);
  const files = [];
  for (const { step: chat, result: conv } of conversations) {
    const base = fileBase(chat);
    if (format !== 'json') files.push({ name: (format === 'both' ? 'markdown/' : '') + base + '.md', data: conversationMarkdown(chat.thread ? threadAsChat(conv, chat) : conv, chat) });
    if (format !== 'md') files.push({ name: (format === 'both' ? 'json/' : '') + base + '.json', data: JSON.stringify(conv, null, 2) });
  }
  if (failed.length) {
    files.push({ name: 'not-exported.txt', data: failed.map(f => `${stepLabel(f.step)}\t${f.step.uuid || ''}\t${f.error.message}`).join('\n') + '\n' });
  }
  return makeZip(files);
}

function conversationMarkdown(conv, chat) {
  const lines = [`# ${conv.name || title(chat)}`, ''];
  const meta = [
    ['Link', CLAUDE_URL + itemPath(chat)],
    chat.thread ? ['Cowork project', channelName(chat)] : ['Project', chat.project_uuid ? projectName(chat) : ''],
    ['Started', fmtStamp(conv.created_at)],
    ['Last used', fmtStamp(conv.updated_at)],
    ['Model', conv.model],
  ];
  for (const [k, v] of meta) if (v) lines.push(`- ${k}: ${v}`);
  lines.push('', '---', '');
  for (const m of currentBranch(conv)) {
    lines.push(`### ${speaker(m)}${m.created_at ? ' · ' + fmtStamp(m.created_at) : ''}`, '');
    lines.push(messageMarkdown(m) || '_(empty)_', '');
  }
  return lines.join('\n');
}

// The messages on the chat's current branch (edits and retries create
// branches). Falls back to the order claude.ai sent if there's no tree.
export function currentBranch(conv) {
  const msgs = Array.isArray(conv?.chat_messages) ? conv.chat_messages : [];
  const byId = new Map(msgs.map(m => [m.uuid, m]));
  const leaf = byId.get(conv?.current_leaf_message_uuid);
  if (leaf && msgs.some(m => m.parent_message_uuid)) {
    const chain = [];
    const seen = new Set();
    for (let m = leaf; m && !seen.has(m.uuid); m = byId.get(m.parent_message_uuid)) {
      seen.add(m.uuid);
      chain.push(m);
    }
    return chain.reverse();
  }
  return [...msgs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
}

export function messageMarkdown(m) {
  const blocks = Array.isArray(m.content) && m.content.length ? m.content : m.text ? [{ type: 'text', text: m.text }] : [];
  const parts = [];
  for (const b of blocks) {
    if (b.type === 'text') {
      if (b.text) parts.push(b.text);
    } else if (b.type === 'thinking') {
      if (b.thinking) parts.push(`<details><summary>Thinking</summary>\n\n${b.thinking}\n\n</details>`);
    } else if (b.type === 'tool_use') {
      const input = b.input || {};
      parts.push(typeof input.content === 'string'
        ? `**${input.title || b.name || 'Tool output'}**\n\n${fence(input.content, input.language || '')}`
        : `Tool call: \`${b.name || 'tool'}\`\n\n${fence(JSON.stringify(input, null, 2), 'json')}`);
    } else if (b.type === 'tool_result') {
      const text = typeof b.content === 'string' ? b.content
        : Array.isArray(b.content) ? b.content.map(x => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean).join('\n') : '';
      parts.push(`Tool result${b.name ? ` (${b.name})` : ''}:\n\n${fence(clip(text, TOOL_RESULT_CHARS))}`);
    } else {
      parts.push(`_[${b.type || 'unknown'} block not shown; see the JSON export]_`);
    }
  }
  const files = new Set();
  for (const list of [m.attachments, m.files, m.files_v2]) {
    if (Array.isArray(list)) for (const f of list) if (f?.file_name) files.add(f.file_name);
  }
  if (files.size) parts.push(`Attached: ${[...files].join(', ')}`);
  return parts.join('\n\n');
}

function fence(text, lang = '') {
  const runs = String(text).match(/`+/g) || [];
  const ticks = '`'.repeat(Math.max(2, ...runs.map(r => r.length)) + 1);
  return `${ticks}${lang}\n${text}\n${ticks}`;
}

function fileBase(chat) {
  const name = title(chat).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
  // Thread ids in one Cowork project all start alike, so theirs is told apart by its end.
  const id = chat.thread ? chat.uuid.slice(-8) : chat.uuid.slice(0, 8);
  return `${(chat.created_at || '').slice(0, 10)} ${name} ${id}`.trim();
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.hidden = true;
  ui.app.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// A minimal ZIP writer (stored, uncompressed), enough for text exports.
function makeZip(files) {
  assert(files.length < 0xffff, 'too many files for a basic zip');
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // names are UTF-8
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  assert(offset < 0xffffffff, 'export too large for a basic zip');
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

function crc32(bytes) {
  if (!crc32.table) {
    crc32.table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc32.table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crc32.table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
