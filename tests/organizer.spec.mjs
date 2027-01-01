import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import {
  startMockServer, TEAM_ORG, PERSONAL_ORG, PROJECT, CHANNEL, TEAM_CHAT_COUNT,
  BRANCHED_CHAT, UNTITLED_CHAT, DUPLICATE_TITLE_CHATS, FILES_LEFT_OUT_CHAT, ROUTINES_CHAT, NEVER_ANSWERED, ARTIFACT_CHAT, DELETE_DAYS, SIDEBAR, PINS,
  ARTIFACT, THEIRS, TYPE, FOLDER, artifactPath, chatId, linkText, memberId, shareWithMe,
} from './mock-server.mjs';

const DAY = 86_400_000;
let mock;

test.beforeEach(async ({ page }) => {
  mock = await startMockServer();
  await page.goto(mock.url);
  await page.getByRole('button', { name: 'Organize chats' }).click();
  await loaded(page);
});

test.afterEach(async () => {
  await mock.close();
});

// ---------------------------------------------------------------- helpers

const teamChats = () => [...mock.org(TEAM_ORG).chats.values()];
const titleOf = c => c.name || 'Untitled chat';
// Chats matching pred, in the organizer's default order (newest updated first).
const ordered = pred => teamChats().filter(pred).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
const projectless = () => ordered(c => !c.project_uuid);
const row = (page, id) => page.locator(`.row[data-id="${id}"]`);
const check = (page, id) => row(page, id).locator('input[type=checkbox]').click();
const selectChats = async (page, ids) => { for (const id of ids) await check(page, id); };
const action = (page, name) => page.locator(`.selbar button[data-act=${name}]`);
const clearSelection = page => page.locator('#clear').click();
// Once the organizer has read everything. The number on the Chats tab is how many chats it has.
const loaded = async (page, chats = TEAM_CHAT_COUNT) => {
  await expect(page.locator('#status')).toContainText('Loaded');
  await expect(chatTab(page)).toHaveText(`Chats ${chats}`);
};
const chatTab = page => page.locator('#tabs [data-tab=chats]');
const artifactTab = page => page.locator('#tabs [data-tab=artifacts]');
// An action that's only in the selection's menu, or in the menu of the open project, Cowork project or folder.
const fromMore = async (page, name) => {
  await action(page, 'more').click();
  await page.locator('#menu').getByRole('menuitem', { name }).click();
};
const fromPlace = async (page, name) => {
  await page.locator('#placeacts').click();
  await page.locator('#menu').getByRole('menuitem', { name }).click();
};
const line = page => page.locator('#line');
const problem = page => page.locator('#line .lrow.bad');
const picker = page => page.locator('#picker');
// Moves what's selected to a place in the picker.
const pickPlace = async (page, name) => {
  await action(page, 'move').click();
  await page.locator('#picker .op', { hasText: name }).first().click();
};
// Ticks what a problem is about. That doesn't happen by itself, where it could go along with the next change.
const selectFailed = async (page, count) => {
  await expect(page.locator('#count')).toHaveText('');
  await problem(page).getByRole('button', { name: count === 1 ? 'Select it' : 'Select them' }).click();
  await expect(page.locator('#count')).toHaveText(`${count} selected`);
};
const dialog = page => page.locator('#modal .dialog');
const confirm = page => page.locator('#modal [data-d=ok]');
const deletes = () => mock.log.filter(e => e.method === 'DELETE');
const listGets = () => mock.log.filter(e => e.method === 'GET' && e.path.endsWith('/chat_conversations_v2'));
const rowTitle = async loc => (await loc.locator('.t').innerText()).replace(/^★\s*/, '').trim();

async function finishDialog(page) {
  await page.locator('#modal [data-p=done]').click();
  await expect(page.locator('#modal')).toBeHidden();
}

async function openDelete(page, ids) {
  await selectChats(page, ids);
  await action(page, 'delete').click();
  await expect(dialog(page).locator('h2')).toHaveText(`Delete ${ids.length} chats?`);
}

function readZip(buf) {
  const entries = [];
  let pos = 0;
  while (pos + 4 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const method = buf.readUInt16LE(pos + 8);
    const crc = buf.readUInt32LE(pos + 14);
    const size = buf.readUInt32LE(pos + 18);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
    const start = pos + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + size);
    expect(method, `${name} must be stored`).toBe(0);
    expect(crc32(data) >>> 0, `CRC of ${name}`).toBe(crc >>> 0);
    entries.push({ name, text: data.toString('utf8') });
    pos = start + size;
  }
  return entries;
}

async function readDownloadZip(download) {
  return readZip(await readFile(await download.path()));
}

// ---------------------------------------------------------------- tests

// The sidebar's project entries: those under the Projects heading, before any Cowork projects.
const projectEntries = page => page.locator('#side .navhead:has([data-act=newproject]) ~ .navrow:not(.navhead:has-text("Cowork projects") ~ .navrow) .nav');
// A fact about what's previewed.
const fact = (page, name) => page.locator(`#preview .facts dt:text-is("${name}") + dd`);

test('1. load', async ({ page }) => {
  await loaded(page, TEAM_CHAT_COUNT);
  await expect(projectEntries(page)).toHaveCount(3);
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  await expect(page.locator('#org')).toBeVisible();
  await expect(page.locator('#org')).toHaveValue(TEAM_ORG);
  await expect(nav(page, PROJECT.shared).getByRole('img', { name: 'Shared' })).toBeVisible();
  const gets = listGets();
  expect(gets.every(g => g.query.limit === '100')).toBe(true);
  expect(gets.map(g => Number(g.query.offset))).toEqual([0, 100, 200]);
  expect(mock.writes()).toEqual([]);
});

test('2. account switch', async ({ page }) => {
  await page.locator('#org').selectOption(PERSONAL_ORG);
  await loaded(page, 3);
  await expect(projectEntries(page)).toHaveCount(1);
  await expect(page.locator('.row')).toHaveCount(3);
});

test('3. filters, sort and sidebar views', async ({ page }) => {
  const vim = teamChats().filter(c => c.name.includes('Vim'));
  await page.locator('#q').fill('vim');
  await expect(page.locator('.row')).toHaveCount(vim.length);
  for (const t of await page.locator('.row .t').allTextContents()) expect(t).toContain('Vim');

  await page.locator('#q').fill('');
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);

  const cutoff = Date.now() - 180 * DAY;
  const old = teamChats().filter(c => Date.parse(c.updated_at) < cutoff);
  expect(old.length).toBeGreaterThan(0);
  expect(old.length).toBeLessThan(TEAM_CHAT_COUNT);
  await page.locator('#age').selectOption('180');
  await expect(page.locator('.row')).toHaveCount(old.length);
  await page.locator('#age').selectOption('0');
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);

  await page.locator('#sort').selectOption('title');
  const firstTitle = teamChats().map(titleOf).sort((a, b) => a.localeCompare(b))[0];
  await expect.poll(() => rowTitle(page.locator('.row').first())).toBe(firstTitle);
  await page.locator('#sort').selectOption('updated');

  const views = [
    ['none', teamChats().filter(c => !c.project_uuid)],
    [PROJECT.private, teamChats().filter(c => c.project_uuid === PROJECT.private)],
    [PROJECT.shared, teamChats().filter(c => c.project_uuid === PROJECT.shared)],
    ['pinned', teamChats().filter(c => c.is_starred)],
  ];
  for (const [view, chats] of views) {
    const nav = page.locator(`.nav[data-view="${view}"]`);
    await nav.click();
    await expect(page.locator('.row')).toHaveCount(chats.length);
    await expect(nav.locator('.nc')).toHaveText(String(chats.length));
    const shown = await page.locator('.row').evaluateAll(els => els.map(e => e.dataset.id));
    expect(new Set(shown)).toEqual(new Set(chats.map(c => c.uuid)));
  }
  await page.locator('.nav[data-view="all"]').click();
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
});

test('4. selection', async ({ page }) => {
  const rows = page.locator('.row');
  const noActions = async () => {
    for (const a of ['move', 'rename', 'export', 'delete', 'more']) await expect(action(page, a)).toBeHidden();
    await expect(page.locator('#clear')).toBeHidden();
  };
  // An item of the selection's menu, checked and then closed again.
  const inMore = async (name, offered) => {
    await action(page, 'more').click();
    await expect(menuItem(page, 'Move to…')).toBeVisible();
    await expect(menuItem(page, name)).toHaveCount(offered ? 1 : 0);
    if (offered) await expect(menuItem(page, name)).toBeEnabled();
    await page.keyboard.press('Escape');
  };
  await noActions();

  await rows.nth(2).locator('input[type=checkbox]').click();
  await rows.nth(7).locator('input[type=checkbox]').click({ modifiers: ['Shift'] });
  await expect(page.locator('#count')).toHaveText('6 selected');

  await rows.nth(11).locator('.t').click({ modifiers: ['Control'] });
  await expect(page.locator('#count')).toHaveText('7 selected');
  await rows.nth(11).locator('.t').click({ modifiers: ['Control'] });
  await expect(page.locator('#count')).toHaveText('6 selected');
  await expect(page.locator('#preview')).toBeHidden();

  await clearSelection(page);
  await expect(page.locator('#count')).toHaveText('');
  await noActions();

  // select-all only covers rows shown by the search
  const vim = teamChats().filter(c => c.name.includes('Vim')).length;
  await page.locator('#q').fill('vim');
  await expect(page.locator('.row')).toHaveCount(vim);
  await expect(page.locator('#allLabel')).toHaveText(`Select all ${vim}`);
  await expect(page.locator('#total')).toHaveText(`of ${TEAM_CHAT_COUNT}`);
  await expect(page.locator('#showall')).toBeVisible();
  await page.locator('#all').check();
  await expect(page.locator('#count')).toHaveText(`${vim} selected`);
  await page.locator('#q').fill('docker');
  await expect(page.locator('#count')).toHaveText(`${vim} selected (${vim} not shown)`);
  await page.locator('#q').fill('');
  await expect(page.locator('#count')).toHaveText(`${vim} selected`);
  await clearSelection(page);
  await expect(page.locator('#count')).toHaveText('');

  // toolbar states
  const free = projectless()[0];
  const inProject = ordered(c => c.project_uuid)[0];
  await check(page, free.uuid);
  await expect(action(page, 'rename')).toBeEnabled();
  await inMore('Remove from project', false);
  await expect(action(page, 'move')).toBeEnabled();
  await check(page, inProject.uuid);
  await expect(action(page, 'rename')).toBeDisabled();
  await inMore('Remove from project', true);
  await check(page, free.uuid);
  await expect(page.locator('#count')).toHaveText('1 selected');
  await expect(action(page, 'rename')).toBeEnabled();
  await inMore('Remove from project', true);
});

test('5. preview', async ({ page }) => {
  await row(page, chatId(BRANCHED_CHAT)).locator('.t').click();
  await expect(page.locator('#preview')).toContainText('CURRENT BRANCH reply.');
  await expect(page.locator('#preview')).not.toContainText('OLD BRANCH');
  await expect(fact(page, 'Messages')).toHaveText('4');
  const gets = mock.log.filter(e => e.method === 'GET' && e.path.endsWith(`/chat_conversations/${chatId(BRANCHED_CHAT)}`));
  expect(gets.length).toBeGreaterThan(0);
  expect(gets.every(g => g.query.tree === 'True')).toBe(true);
  expect(mock.writes()).toEqual([]);
});

test('6. move 3 chats to a private project', async ({ page }) => {
  const ids = projectless().slice(0, 3).map(c => c.uuid);
  await selectChats(page, ids);
  await pickPlace(page, 'Field Management app');
  // A private project needs no confirming.
  await expect(page.locator('#picker')).toBeHidden();
  await expect(page.locator('#modal')).toBeHidden();
  await expect(line(page)).toContainText('3 chats moved to “Field Management app”.');
  const moves = mock.writes().filter(w => w.path.endsWith('/chat_conversations/move_many'));
  expect(moves).toHaveLength(1);
  expect(moves[0].body.project_uuid).toBe(PROJECT.private);
  expect([...moves[0].body.conversation_uuids].sort()).toEqual([...ids].sort());
  expect(mock.writes()).toHaveLength(1);
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.get(id).project_uuid).toBe(PROJECT.private);
  const moveIdx = mock.log.indexOf(moves[0]);
  await expect.poll(() => mock.log.slice(moveIdx + 1).some(e => e.method === 'GET' && e.path.endsWith('/chat_conversations_v2'))).toBe(true);
  await expect(page.locator('#count')).toHaveText('');
});

test('7. move 45 chats is batched by 20', async ({ page }) => {
  const ids = projectless().slice(0, 45).map(c => c.uuid);
  await selectChats(page, ids);
  await expect(page.locator('#count')).toHaveText('45 selected');
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('45 chats moved to “Field Management app”.', { timeout: 30_000 });
  const moves = mock.writes().filter(w => w.path.endsWith('/chat_conversations/move_many'));
  expect(moves.map(m => m.body.conversation_uuids.length)).toEqual([20, 20, 5]);
  const sent = moves.flatMap(m => m.body.conversation_uuids);
  expect(sent).toHaveLength(45);
  expect(new Set(sent)).toEqual(new Set(ids));
});

test('8. shared project shows a warning', async ({ page }) => {
  await check(page, projectless()[0].uuid);
  await pickPlace(page, 'Contracts');
  const ask = page.locator('#picker .ask');
  await expect(ask.locator('[data-f=sharedwarn]')).toBeVisible();
  await expect(ask.locator('[data-act=yes]')).toHaveText('Move to shared project');
  await ask.locator('[data-act=back]').click();
  await expect(ask).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#picker')).toBeHidden();
  expect(mock.writes()).toEqual([]);
});

test('9. new project', async ({ page }) => {
  const id = projectless()[0].uuid;
  await check(page, id);
  await action(page, 'move').click();
  await page.locator('#picker').getByRole('combobox').fill('Test Project');
  const make = page.locator('#picker').getByRole('option', { name: 'New project “Test Project”' });
  await expect(make).toContainText('Private');
  // Enter never makes something new.
  await page.keyboard.press('Enter');
  await expect(make).toBeVisible();
  expect(mock.writes()).toEqual([]);
  await make.click();
  await expect(page.locator('[data-f=sharedwarn]')).toHaveCount(0);
  await expect(line(page)).toContainText('1 chat moved to “Test Project”.');
  const writes = mock.writes();
  const post = writes.find(w => w.method === 'POST' && w.path.endsWith('/projects'));
  expect(post.body).toMatchObject({ name: 'Test Project', is_private: true });
  const created = [...mock.org(TEAM_ORG).projects.values()].find(p => p.name === 'Test Project');
  expect(created).toBeTruthy();
  const move = writes.find(w => w.path.endsWith('/chat_conversations/move_many'));
  expect(move.body).toMatchObject({ project_uuid: created.uuid, conversation_uuids: [id] });
  await expect(page.locator('#side .nl', { hasText: 'Test Project' })).toBeVisible();
});

test('10. remove from project', async ({ page }) => {
  await page.locator(`.nav[data-view="${PROJECT.shared}"]`).click();
  const ids = (await page.locator('.row').evaluateAll(els => els.map(e => e.dataset.id))).slice(0, 2);
  expect(ids).toHaveLength(2);
  await selectChats(page, ids);
  await fromMore(page, 'Remove from project');
  await expect(page.locator('#modal')).toBeHidden();
  await expect(line(page)).toContainText('2 chats taken out of their projects.');
  const moves = mock.writes().filter(w => w.path.endsWith('/chat_conversations/move_many'));
  expect(moves).toHaveLength(1);
  expect(moves[0].body.project_uuid).toBeNull();
  expect([...moves[0].body.conversation_uuids].sort()).toEqual([...ids].sort());
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.get(id).project_uuid ?? null).toBeNull();
});

test('11. rename', async ({ page }) => {
  const id = chatId(12);
  await check(page, id);
  await action(page, 'rename').click();
  await page.locator('[data-f=name]').fill('Renamed chat');
  await confirm(page).click();
  await expect(row(page, id).locator('.t')).toContainText('Renamed chat');
  const puts = mock.writes();
  expect(puts).toHaveLength(1);
  expect(puts[0].method).toBe('PUT');
  expect(puts[0].path.endsWith(`/chat_conversations/${id}`)).toBe(true);
  expect(puts[0].body).toEqual({ name: 'Renamed chat' });
});

test('12. export', async ({ page }) => {
  const ns = [BRANCHED_CHAT, ...DUPLICATE_TITLE_CHATS];
  await selectChats(page, ns.map(n => chatId(n)));
  await action(page, 'export').click();
  await expect(page.locator('input[name=fmt][value=both]')).toBeChecked();
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/^claude-chats-.*\.zip$/);
  const entries = await readDownloadZip(download);
  const md = entries.filter(e => e.name.startsWith('markdown/') && e.name.endsWith('.md'));
  const js = entries.filter(e => e.name.startsWith('json/') && e.name.endsWith('.json'));
  expect(md).toHaveLength(3);
  expect(js).toHaveLength(3);
  expect(new Set(entries.map(e => e.name)).size).toBe(entries.length);
  const chat2 = mock.org(TEAM_ORG).chats.get(chatId(BRANCHED_CHAT));
  const base = `${chat2.created_at.slice(0, 10)} ${titleOf(chat2)} ${chat2.uuid.slice(0, 8)}`;
  const text = md.find(e => e.name === `markdown/${base}.md`)?.text;
  expect(text, `markdown/${base}.md present`).toBeTruthy();
  expect(text).toContain('CURRENT BRANCH reply.');
  expect(text).toContain('notes.txt');
  expect(text).toContain('Example artifact');
  expect(text).toMatch(/`{4,}/);
  expect(text).not.toContain('OLD BRANCH');
  for (const e of js) expect(Array.isArray(JSON.parse(e.text).chat_messages)).toBe(true);
  expect(mock.writes()).toEqual([]);
});

test('13. delete with backup', async ({ page }) => {
  const ids = [12, 13, 14, 15].map(n => chatId(n));
  await openDelete(page, ids);
  await expect(dialog(page).locator('.titles li')).toHaveCount(4);
  await expect(page.locator('[data-f=backup]')).toBeChecked();
  await expect(confirm(page)).toHaveText('Delete 4 chats');
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/^claude-chats-backup-.*\.zip$/);
  const entries = await readDownloadZip(download);
  expect(entries.filter(e => e.name.startsWith('markdown/'))).toHaveLength(4);
  expect(entries.filter(e => e.name.startsWith('json/'))).toHaveLength(4);
  await expect(line(page)).toContainText('4 chats deleted. The backup is in your downloads.');
  await expect(page.locator('#modal')).toBeHidden();
  const deleted = deletes().map(d => d.path.split('/').pop());
  expect([...deleted].sort()).toEqual([...ids].sort());
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.has(id)).toBe(false);
  await loaded(page, 226);
});

test('70. a stray Enter or Space does not confirm a delete', async ({ page }) => {
  await openDelete(page, [12, 13].map(n => chatId(n)));
  for (const key of ['Enter', 'Space']) {
    await expect(page.locator('#modal [data-d=cancel]')).toBeFocused();
    await page.keyboard.press(key);
    await expect(page.locator('#modal')).toBeHidden();
    await action(page, 'delete').click();
  }
  expect(mock.writes()).toEqual([]);
});

test('14. backup failure leaves the chat alone', async ({ page }) => {
  const ids = [12, 13, 14].map(n => chatId(n));
  mock.fail({ method: 'GET', path: ids[1], status: 500 });
  await openDelete(page, ids);
  await confirm(page).click();
  await expect(problem(page)).toContainText('1 chat couldn’t be backed up, so it was left alone.');
  await expect(line(page)).toContainText('2 chats deleted.');
  const deleted = deletes().map(d => d.path.split('/').pop());
  expect([...deleted].sort()).toEqual([ids[0], ids[2]].sort());
  expect(mock.org(TEAM_ORG).chats.has(ids[1])).toBe(true);
  expect(mock.org(TEAM_ORG).chats.has(ids[0])).toBe(false);
  expect(mock.org(TEAM_ORG).chats.has(ids[2])).toBe(false);
});

test('15. delete without backup', async ({ page }) => {
  const ids = [12, 13, 14].map(n => chatId(n));
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await openDelete(page, ids);
  await page.locator('[data-f=backup]').uncheck();
  await expect(confirm(page)).toHaveText('Delete 3 chats');
  await confirm(page).click();
  await expect(line(page)).toContainText('3 chats deleted.');
  const gets = mock.log.filter(e => e.method === 'GET' && ids.some(id => e.path.endsWith(`/chat_conversations/${id}`)));
  expect(gets).toEqual([]);
  expect(downloads).toBe(0);
  const deleted = deletes().map(d => d.path.split('/').pop());
  expect([...deleted].sort()).toEqual([...ids].sort());
});

test('16. rate limit is retried', async ({ page }) => {
  const ids = [12, 13].map(n => chatId(n));
  mock.fail({ method: 'DELETE', path: '/chat_conversations/', status: 429, retryAfter: 1 });
  await openDelete(page, ids);
  await page.locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await expect(line(page)).toContainText('2 chats deleted.', { timeout: 15_000 });
  expect(deletes()).toHaveLength(3);
  expect(deletes().filter(d => d.status === 429)).toHaveLength(1);
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.has(id)).toBe(false);
});

test('17. signed out stops the run', async ({ page }) => {
  const ids = [12, 13, 14].map(n => chatId(n));
  mock.fail({ method: 'DELETE', path: '/chat_conversations/', status: 401 });
  await openDelete(page, ids);
  await page.locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await expect(problem(page)).toContainText('refused the request (401');
  expect(deletes()).toHaveLength(1);
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.has(id)).toBe(true);
});

test('18. stop', async ({ page }) => {
  const ids = [12, 13, 14, 15, 16, 17].map(n => chatId(n));
  mock.delay({ method: 'DELETE', path: '/chat_conversations/', ms: 800 });
  await openDelete(page, ids);
  await page.locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  const stop = line(page).locator('[data-act=stop]');
  await stop.click();
  await expect(stop).toHaveText('Stopping…');
  await expect(line(page)).toContainText(/Stopped: the other \d (is|are) unchanged\./, { timeout: 15_000 });
  const attempted = new Set(deletes().map(d => d.path.split('/').pop()));
  expect(attempted.size).toBeLessThan(6);
  for (const id of ids) {
    if (!attempted.has(id)) expect(mock.org(TEAM_ORG).chats.has(id), `${id} was not attempted`).toBe(true);
  }
});

test('19. moving chats already in the target', async ({ page }) => {
  const ids = ordered(c => c.project_uuid === PROJECT.private).slice(0, 2).map(c => c.uuid);
  await selectChats(page, ids);
  await action(page, 'move').click();
  const there = page.locator('#picker .op', { hasText: 'Field Management app' });
  await expect(there).toContainText('Already there');
  await expect(there).toBeDisabled();
  expect(mock.writes().filter(w => w.path.endsWith('/move_many'))).toEqual([]);
});

test('20. escape', async ({ page }) => {
  const launcher = page.getByRole('button', { name: 'Organize chats' });
  await expect(launcher).toBeHidden();
  await openDelete(page, [chatId(12)].slice(0, 1).concat([chatId(13)]));
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes()).toEqual([]);
  await expect(page.locator('#q')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(launcher).toBeVisible();
  await expect(page.locator('#q')).toBeHidden();
});

// ---------------------------------------------------------------- delete project

const PROJECT_NAME = 'Field Management app';
const projectChats = () => teamChats().filter(c => c.project_uuid === PROJECT.private);
const projectNav = (page, uuid) => page.locator(`.nav[data-view="${uuid}"]`);
const body = page => page.locator('#modal .dbody');
const moveManys = () => mock.writes().filter(w => w.path.endsWith('/chat_conversations/move_many'));
const projectDeletes = () => deletes().filter(d => /\/projects\/[^/]+$/.test(d.path));

async function openProjectDelete(page, uuid = PROJECT.private, name = PROJECT_NAME) {
  await projectNav(page, uuid).click();
  await fromPlace(page, 'Delete project…');
  await expect(dialog(page).locator('h2')).toHaveText(`Delete project “${name}”?`);
}

test('21. project actions', async ({ page }) => {
  await projectNav(page, PROJECT.private).click();
  const actions = page.locator('#placeacts');
  await expect(actions).toBeVisible();
  await expect(actions).toHaveText('Project actions');
  await expect(page.locator('#q')).toHaveAttribute('placeholder', `Search titles in ${PROJECT_NAME}`);
  await expect(projectNav(page, PROJECT.private).locator('.nc')).toHaveText('23');
  await expect(page.locator('#allLabel')).toHaveText('Select all 23');
  await actions.click();
  await expect(menuItem(page, 'Delete project…')).toBeEnabled();
  await expect(menuItem(page, 'Delete project…')).toHaveText('Delete project…');
  await expect(menuItem(page, 'Open in claude.ai')).toHaveAttribute('href', new RegExp(`/project/${PROJECT.private}$`));
  await page.keyboard.press('Escape');

  await projectNav(page, PROJECT.shared).click();
  await expect(actions).toBeVisible();
  await actions.click();
  await expect(menuItem(page, 'Delete project…')).toBeDisabled();
  await page.keyboard.press('Escape');

  await page.locator('.nav[data-view="all"]').click();
  await expect(actions).toBeHidden();
});

test('22. delete project dialog and cancel', async ({ page }) => {
  await openProjectDelete(page);
  await expect(dialog(page)).toContainText('3 knowledge files');
  await expect(dialog(page).locator('.titles li')).toHaveCount(23);
  await expect(page.locator('input[name=chats][value=keep]')).toBeChecked();
  await expect(page.locator('[data-f=backuprow]')).toBeHidden();
  await expect(confirm(page)).toHaveText('Delete project');
  await page.locator('input[name=chats][value=delete]').check();
  await expect(page.locator('[data-f=backuprow]')).toBeVisible();
  await expect(page.locator('[data-f=backup]')).toBeChecked();
  await expect(confirm(page)).toHaveText('Delete project and 23 chats');
  await page.locator('#modal [data-d=cancel]').click();
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes()).toEqual([]);
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(true);
});

test('23. delete project, keep chats', async ({ page }) => {
  const ids = projectChats().map(c => c.uuid);
  expect(ids).toHaveLength(23);
  await openProjectDelete(page);
  await confirm(page).click();
  await expect(body(page)).toContainText('Project “Field Management app” deleted.');
  await expect(body(page)).toContainText('23 chats moved to “No project”.');
  const moves = moveManys();
  expect(moves.every(m => m.body.project_uuid === null)).toBe(true);
  expect(moves.map(m => m.body.conversation_uuids.length)).toEqual([20, 3]);
  const sent = moves.flatMap(m => m.body.conversation_uuids);
  expect(sent).toHaveLength(23);
  expect(new Set(sent)).toEqual(new Set(ids));
  const dels = deletes();
  expect(dels).toHaveLength(1);
  expect(dels[0].path.endsWith(`/projects/${PROJECT.private}`)).toBe(true);
  expect(mock.log.indexOf(dels[0])).toBeGreaterThan(mock.log.indexOf(moves[moves.length - 1]));
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(false);
  for (const id of ids) {
    const chat = mock.org(TEAM_ORG).chats.get(id);
    expect(chat, `chat ${id} exists`).toBeTruthy();
    expect(chat.project_uuid ?? null).toBeNull();
  }
  await finishDialog(page);
  await loaded(page, 230);
  await expect(projectEntries(page)).toHaveCount(2);
  await expect(projectNav(page, PROJECT.private)).toHaveCount(0);
  await expect(page.locator('.nav[data-view="all"]')).toHaveClass(/\bon\b/);
  await expect(page.locator('#placeacts')).toBeHidden();
});

test('24. delete project and chats with backup', async ({ page }) => {
  const ids = projectChats().map(c => c.uuid);
  await openProjectDelete(page);
  await page.locator('input[name=chats][value=delete]').check();
  await expect(page.locator('[data-f=backup]')).toBeChecked();
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/^claude-chats-backup-.*\.zip$/);
  const entries = await readDownloadZip(download);
  expect(entries.filter(e => e.name.startsWith('markdown/') && e.name.endsWith('.md'))).toHaveLength(23);
  expect(entries.filter(e => e.name.startsWith('json/') && e.name.endsWith('.json'))).toHaveLength(23);
  await expect(body(page)).toContainText('Backup of 23 chats downloaded.');
  await expect(body(page)).toContainText('23 chats deleted with it.');
  expect(deletes().filter(d => d.path.includes('/chat_conversations/'))).toEqual([]);
  expect(projectDeletes()).toHaveLength(1);
  expect(deletes()).toHaveLength(1);
  expect(moveManys()).toEqual([]);
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(false);
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.has(id)).toBe(false);
  await finishDialog(page);
  await loaded(page, 207);
  await expect(projectEntries(page)).toHaveCount(2);
});

test('25. project backup failure blocks everything', async ({ page }) => {
  const ids = projectChats().map(c => c.uuid);
  mock.fail({ method: 'GET', path: ids[5], status: 500 });
  await openProjectDelete(page);
  await page.locator('input[name=chats][value=delete]').check();
  await confirm(page).click();
  // Backing up 23 chats takes about 5 s, the default wait.
  await expect(body(page)).toContainText("The project wasn't deleted", { timeout: 15_000 });
  await expect(body(page)).toContainText("couldn't be backed up");
  expect(deletes()).toEqual([]);
  expect(moveManys()).toEqual([]);
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(true);
  for (const id of ids) expect(mock.org(TEAM_ORG).chats.has(id)).toBe(true);
});

test('26. chat added since loading blocks the delete (keep mode)', async ({ page }) => {
  mock.org(TEAM_ORG).chats.get(chatId(12)).project_uuid = PROJECT.private;
  await openProjectDelete(page);
  await expect(dialog(page).locator('.titles li')).toHaveCount(23);
  await confirm(page).click();
  await expect(body(page)).toContainText("The project wasn't deleted");
  await expect(body(page)).toContainText('Rust sum types 012');
  const sent = moveManys().flatMap(m => m.body.conversation_uuids);
  expect(sent).toHaveLength(23);
  expect(sent).not.toContain(chatId(12));
  expect(deletes()).toEqual([]);
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(true);
  expect(mock.org(TEAM_ORG).chats.has(chatId(12))).toBe(true);
});

test('27. chat added since loading blocks the delete (delete mode, no backup)', async ({ page }) => {
  mock.org(TEAM_ORG).chats.get(chatId(12)).project_uuid = PROJECT.private;
  await openProjectDelete(page);
  await page.locator('input[name=chats][value=delete]').check();
  await page.locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await expect(body(page)).toContainText("The project wasn't deleted");
  expect(deletes()).toEqual([]);
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(true);
  expect(projectChats()).toHaveLength(24);
  expect(teamChats()).toHaveLength(230);
});

test('28. shared project with no chats', async ({ page }) => {
  await page.locator('.navhead button[data-act=newproject]').click();
  await page.locator('[data-f=name]').fill('Team space');
  await page.locator('[data-f=private]').uncheck();
  await confirm(page).click();
  await expect(page.locator('#side .nl', { hasText: 'Team space' })).toBeVisible();
  const created = [...mock.org(TEAM_ORG).projects.values()].find(p => p.name === 'Team space');
  expect(created).toBeTruthy();
  await projectNav(page, created.uuid).click();
  await expect(projectNav(page, created.uuid).getByRole('img', { name: 'Shared' })).toBeVisible();
  await expect(projectNav(page, created.uuid).locator('.nc')).toHaveText('0');
  await fromPlace(page, 'Delete project…');
  await expect(dialog(page).locator('h2')).toHaveText('Delete project “Team space”?');
  await expect(page.locator('[data-f=sharedwarn]')).toBeVisible();
  await expect(page.locator('input[name=chats]')).toHaveCount(0);
  await expect(confirm(page)).toHaveText('Delete project');
  await confirm(page).click();
  await expect(body(page)).toContainText('Project “Team space” deleted.');
  expect(deletes()).toHaveLength(1);
  expect(deletes()[0].path.endsWith(`/projects/${created.uuid}`)).toBe(true);
  expect(moveManys()).toEqual([]);
  expect(mock.org(TEAM_ORG).projects.has(created.uuid)).toBe(false);
});

test('29. server refuses the project delete', async ({ page }) => {
  const ids = projectChats().map(c => c.uuid);
  mock.fail({ method: 'DELETE', path: '/projects/', status: 403 });
  await openProjectDelete(page);
  await confirm(page).click();
  await expect(body(page)).toContainText('refused the request (403');
  await expect(body(page)).toContainText("The project wasn't deleted");
  expect(mock.org(TEAM_ORG).projects.has(PROJECT.private)).toBe(true);
  for (const id of ids) {
    const chat = mock.org(TEAM_ORG).chats.get(id);
    expect(chat, `chat ${id} exists`).toBeTruthy();
    expect(chat.project_uuid ?? null).toBeNull();
  }
});

test('30. a failed re-read after a move leaves the organizer usable', async ({ page }) => {
  const id = projectless()[0].uuid;
  await selectChats(page, [id]);
  mock.fail({ method: 'GET', path: '/chat_conversations_v2', status: 500 });
  await pickPlace(page, 'Field Management app');
  await expect(problem(page)).toContainText('Couldn’t check the last changes with claude.ai’s list. claude.ai answered 500');
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.org(TEAM_ORG).chats.get(id).project_uuid).toBe(PROJECT.private);
  await page.locator('#reload').click();
  await loaded(page, 230);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Organize chats' })).toBeVisible();
});

// ---------------------------------------------------------------- drag and drop

const nav = (page, view) => page.locator(`.nav[data-view="${view}"]`);

test('31. drag an unselected chat onto a project moves only that chat', async ({ page }) => {
  const [dragged, other] = projectless().slice(0, 2).map(c => c.uuid);
  await check(page, other);
  await row(page, dragged).hover();
  await page.mouse.down();
  await nav(page, PROJECT.private).hover();
  await nav(page, PROJECT.private).hover({ position: { x: 20, y: 10 } });
  await expect(nav(page, PROJECT.private)).toHaveClass(/\bdrop\b/);
  await expect(row(page, dragged)).toHaveClass(/\bdragging\b/);
  await expect(row(page, other)).not.toHaveClass(/\bdragging\b/);
  await page.mouse.up();
  await expect(line(page)).toContainText('1 chat moved to “Field Management app”.');
  await expect(page.locator('#modal')).toBeHidden();
  expect(moveManys()).toHaveLength(1);
  expect(moveManys()[0].body).toEqual({ conversation_uuids: [dragged], project_uuid: PROJECT.private });
  expect(mock.org(TEAM_ORG).chats.get(dragged).project_uuid).toBe(PROJECT.private);
  expect(mock.org(TEAM_ORG).chats.get(other).project_uuid).toBeNull();
  await expect(page.locator('#count')).toHaveText('1 selected');
  await expect(page.locator('.nav.drop, .row.dragging')).toHaveCount(0);
});

test('32. dragging a selected chat moves the whole selection', async ({ page }) => {
  const ids = projectless().slice(0, 3).map(c => c.uuid);
  const hidden = ordered(c => c.project_uuid === PROJECT.shared)[0].uuid;
  await selectChats(page, [...ids, hidden]);
  await nav(page, 'none').click();
  await expect(page.locator('#count')).toHaveText('4 selected (1 not shown)');
  await row(page, ids[1]).dragTo(nav(page, PROJECT.private));
  await expect(line(page)).toContainText('4 chats moved to “Field Management app”.');
  expect(moveManys()).toHaveLength(1);
  expect([...moveManys()[0].body.conversation_uuids].sort()).toEqual([...ids, hidden].sort());
  await expect(page.locator('#count')).toHaveText('');
});

test('33. dropping onto a shared project asks first', async ({ page }) => {
  const id = projectless()[0].uuid;
  await row(page, id).dragTo(nav(page, PROJECT.shared));
  await expect(dialog(page).locator('h2')).toHaveText('Move 1 chat to “Contracts”?');
  await expect(page.locator('[data-f=sharedwarn]')).toBeVisible();
  await expect(confirm(page)).toHaveText('Move to shared project');
  await page.locator('#modal [data-d=cancel]').click();
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes()).toEqual([]);

  await row(page, id).dragTo(nav(page, PROJECT.shared));
  await confirm(page).click();
  await expect(line(page)).toContainText('1 chat moved to “Contracts”.');
  expect(mock.org(TEAM_ORG).chats.get(id).project_uuid).toBe(PROJECT.shared);
});

test('34. dropping onto No project removes chats from their projects', async ({ page }) => {
  await nav(page, PROJECT.private).click();
  const id = await page.locator('.row').first().getAttribute('data-id');
  await row(page, id).dragTo(nav(page, 'none'));
  await expect(line(page)).toContainText('1 chat taken out of its project.');
  expect(moveManys()[0].body).toEqual({ conversation_uuids: [id], project_uuid: null });
  expect(mock.org(TEAM_ORG).chats.get(id).project_uuid).toBeNull();
  await expect(row(page, id)).toHaveCount(0);
});

test('35. drops that would move nothing are refused', async ({ page }) => {
  const free = projectless()[0].uuid;
  const inPrivate = ordered(c => c.project_uuid === PROJECT.private)[0].uuid;
  for (const [id, view] of [[free, 'all'], [free, 'pinned'], [free, PROJECT.archived], [free, 'none'], [inPrivate, PROJECT.private]]) {
    await row(page, id).dragTo(nav(page, view));
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('.nav.drop, .row.dragging')).toHaveCount(0);
    await expect(line(page)).toBeEmpty();
  }
  expect(mock.writes()).toEqual([]);
});

// ---------------------------------------------------------------- context menu

const menu = page => page.locator('#menu');
const menuItem = (page, name) => menu(page).getByRole('menuitem', { name });

test('36. context menu on an unselected chat acts on that chat only', async ({ page }) => {
  const [target, other] = projectless().slice(0, 2);
  await check(page, other.uuid);
  await row(page, target.uuid).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator('.mhead')).toHaveText(titleOf(target));
  await expect(row(page, target.uuid)).toHaveClass(/\bctx\b/);
  await expect(menuItem(page, 'Open in new tab')).toHaveAttribute('href', `/chat/${target.uuid}`);
  await expect(menuItem(page, 'Rename…')).toBeEnabled();
  await expect(menuItem(page, 'Remove from project')).toHaveCount(0);
  await menuItem(page, 'Move to…').click();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#picker .ttl')).toHaveText('Move 1 chat to');
  await page.locator('#picker .op', { hasText: 'Field Management app' }).click();
  await expect(row(page, target.uuid)).not.toHaveClass(/\bctx\b/);
  await expect(line(page)).toContainText('1 chat moved to “Field Management app”.');
  expect(moveManys().map(m => m.body)).toEqual([{ conversation_uuids: [target.uuid], project_uuid: PROJECT.private }]);
  await expect(page.locator('#count')).toHaveText('1 selected');
  await expect(row(page, other.uuid)).toHaveClass(/\bsel\b/);
});

test('37. context menu on a selected chat acts on the whole selection', async ({ page }) => {
  const ids = projectless().slice(0, 3).map(c => c.uuid);
  const hidden = ordered(c => c.project_uuid === PROJECT.shared)[0].uuid;
  await selectChats(page, [...ids, hidden]);
  await nav(page, 'none').click();
  await row(page, ids[2]).click({ button: 'right' });
  await expect(menu(page).locator('.mhead')).toHaveText('4 selected chats (1 not shown)');
  await expect(menuItem(page, 'Open in new tab')).toHaveCount(0);
  await expect(menuItem(page, 'Rename…')).toBeDisabled();
  await expect(menuItem(page, 'Remove from project')).toBeEnabled();
  await menuItem(page, 'Delete 4 chats…').click();
  await expect(dialog(page).locator('h2')).toHaveText('Delete 4 chats?');
  await expect(dialog(page).locator('.titles li')).toHaveCount(4);
  await page.locator('#modal [data-d=cancel]').click();
  expect(mock.writes()).toEqual([]);
});

test('38. closing the context menu', async ({ page }) => {
  const id = projectless()[0].uuid;
  await row(page, id).click({ button: 'right' });
  await expect(menuItem(page, 'Open in new tab')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menuItem(page, 'Move to…')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menuItem(page, 'Import into Cowork project…')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menuItem(page, 'Rename…')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp'); // wraps around
  await expect(menuItem(page, 'Delete…')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#q')).toBeVisible(); // Esc closed the menu, not the organizer

  await row(page, id).click({ button: 'right' });
  await page.locator('#q').click();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('.ctx')).toHaveCount(0);

  // the ↗ link keeps the browser's own menu
  await row(page, id).hover(); // it shows only on the row under the pointer
  await row(page, id).locator('a.open').click({ button: 'right' });
  await expect(menu(page)).toBeHidden();
  // so does All chats, which isn't a project
  await nav(page, 'all').click({ button: 'right' });
  await expect(menu(page)).toBeHidden();

  // the arrows skip a disabled item: Rename, for two chats
  await selectChats(page, projectless().slice(0, 2).map(c => c.uuid));
  await row(page, id).click({ button: 'right' });
  await expect(menuItem(page, 'Rename…')).toBeDisabled();
  await menuItem(page, 'Import into Cowork project…').focus();
  await page.keyboard.press('ArrowDown');
  await expect(menuItem(page, 'Pin')).toBeFocused();
  expect(mock.writes()).toEqual([]);
});

test('39. context menu on a project', async ({ page }) => {
  await nav(page, PROJECT.shared).click({ button: 'right' });
  await expect(menu(page).locator('.mhead')).toHaveText('Contracts');
  await expect(menuItem(page, 'Delete project…')).toBeDisabled();
  await page.keyboard.press('Escape');

  await nav(page, PROJECT.private).click({ button: 'right' });
  await expect(menuItem(page, 'Open in claude.ai')).toHaveAttribute('href', `/project/${PROJECT.private}`);
  await menuItem(page, 'Delete project…').click();
  await expect(dialog(page).locator('h2')).toHaveText(`Delete project “${PROJECT_NAME}”?`);
  await confirm(page).click();
  await expect(body(page)).toContainText(`Project “${PROJECT_NAME}” deleted.`);
  expect(projectDeletes()).toHaveLength(1);
  await finishDialog(page);
  await loaded(page, 230);
  await expect(projectEntries(page)).toHaveCount(2);
  await expect(nav(page, 'all')).toHaveClass(/\bon\b/);
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
});

// ---------------------------------------------------------------- Cowork projects

const channelGets = () => mock.log.filter(e => e.method === 'GET' && e.path === '/v1/code/channels');

test('40. Cowork projects show in the sidebar', async ({ page }) => {
  const gets = channelGets();
  expect(gets).toHaveLength(1);
  expect(gets[0].query).toMatchObject({ scope: 'joined', include_archived: 'true', include_members: 'true' });
  expect(gets[0].headers).toEqual({
    'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01',
    'anthropic-client-feature': 'ccr', 'x-organization-uuid': TEAM_ORG,
  });
  const entries = page.locator('#side .navhead:has-text("Cowork projects") ~ .navrow .nav');
  await expect(entries.locator('.nl')).toHaveText(['Research notes', 'Team launch', 'Old Cowork project']);
  await expect(entries.locator('.nc')).toHaveText(['4', '1', '0']); // their threads, counted
  await expect(nav(page, CHANNEL.team).getByRole('img', { name: 'Shared' })).toBeVisible();
  await expect(nav(page, CHANNEL.research).getByRole('img')).toHaveCount(0);
  await expect(nav(page, CHANNEL.archived).getByRole('img', { name: 'Archived' })).toBeVisible();
  await loaded(page);
  await expect(projectEntries(page)).toHaveCount(3);

  await nav(page, CHANNEL.research).click();
  await expect(nav(page, CHANNEL.research)).toHaveClass(/\bon\b/);
  await expect(page.locator('#q')).toHaveAttribute('placeholder', 'Search titles in Research notes');
  await page.locator('#placeacts').click();
  await expect(menuItem(page, 'Open in claude.ai')).toHaveAttribute('href', `/code/project/${CHANNEL.research}`);
  await expect(menuItem(page, 'Delete project…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.row')).toHaveCount(4); // its threads, not chats

  // Reload keeps the Cowork project open.
  await page.locator('#reload').click();
  await loaded(page);
  await expect(nav(page, CHANNEL.research)).toHaveClass(/\bon\b/);

  await nav(page, CHANNEL.team).click({ button: 'right' });
  await expect(menu(page).locator('.mhead')).toHaveText('Team launch');
  await expect(menuItem(page, 'Open in claude.ai')).toHaveAttribute('href', `/code/project/${CHANNEL.team}`);
  await page.keyboard.press('Escape');

  expect(mock.writes()).toEqual([]);
});

test('41. accounts without Cowork projects show no Cowork section', async ({ page }) => {
  await page.locator('#org').selectOption(PERSONAL_ORG);
  await loaded(page, 3);
  await expect(projectEntries(page)).toHaveCount(1);
  expect(channelGets().at(-1).headers['x-organization-uuid']).toBe(PERSONAL_ORG);
  await expect(page.locator('#side')).not.toContainText('Cowork');
});

test('42. a Cowork project list failure leaves a note and the rest working', async ({ page }) => {
  await nav(page, CHANNEL.research).click();
  mock.fail({ method: 'GET', path: /^\/v1\/code\/channels$/, status: 500 }); // not one of the reads of their threads
  await page.locator('#reload').click();
  await loaded(page);
  await expect(projectEntries(page)).toHaveCount(3);
  await expect(page.locator('#side .navnote')).toContainText("Couldn't load Cowork projects. claude.ai answered 500: Injected 500.");
  await expect(page.locator('#banner')).toBeHidden();
  await expect(nav(page, 'all')).toHaveClass(/\bon\b/); // the open Cowork project is gone, so All chats opens
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);

  await page.locator('#reload').click();
  await expect(page.locator('#side .navnote')).toHaveCount(0);
  await expect(nav(page, CHANNEL.research)).toBeVisible();
});

// ---------------------------------------------------------------- importing into Cowork projects

const checks = () => mock.log.filter(e => e.method === 'POST' && e.path === '/v1/code/channels/thread_import_check');
const imports = () => mock.log.filter(e => e.method === 'POST' && e.path.endsWith('/threads:import'));
const importSelection = page => fromMore(page, 'Import into Cowork project…');
// Projectless chats whose import check raises nothing.
const importable = () => projectless().filter(c => ![FILES_LEFT_OUT_CHAT, ROUTINES_CHAT].includes(c.n));
const pickChannel = (page, name) => page.locator('label.pick', { hasText: name }).locator('input[type=radio]').check();
const CODE_HEADERS = {
  'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01',
  'anthropic-client-feature': 'ccr', 'x-organization-uuid': TEAM_ORG,
};

test('43. import chats into a Cowork project from the toolbar', async ({ page }) => {
  const plain = importable().slice(0, 2);
  const files = teamChats().find(c => c.n === FILES_LEFT_OUT_CHAT);
  const routines = teamChats().find(c => c.n === ROUTINES_CHAT);
  const inProject = ordered(c => c.project_uuid === PROJECT.private)[0];
  const picked = [...plain, files, routines, inProject];
  await selectChats(page, picked.map(c => c.uuid));
  await importSelection(page);
  await expect(dialog(page).locator('h2')).toHaveText('Import 2 chats into a Cowork project');
  expect(checks().map(e => e.body.source.conversation_id).sort()).toEqual(picked.map(c => c.uuid).sort());
  expect(checks().every(e => e.body.source.type === 'chat')).toBe(true);
  expect(checks()[0].headers).toEqual(CODE_HEADERS);

  await expect(dialog(page).locator('label.pick .pn')).toHaveText(['Research notes', 'Team launch']);
  await expect(confirm(page)).toBeDisabled();
  await expect(confirm(page)).toHaveText('Import 2 chats');
  await expect(confirm(page)).toHaveClass(/\bdanger\b/);
  await pickChannel(page, 'Team launch');
  await expect(page.locator('[data-f=sharedwarn]')).toBeVisible();
  await pickChannel(page, 'Research notes');
  await expect(page.locator('[data-f=sharedwarn]')).toBeHidden();
  await expect(body(page)).toContainText(`deletes it after ${DELETE_DAYS} days`);
  await expect(body(page)).toContainText("The organizer can't undo this");
  await expect(body(page).locator('.titles').first().locator('li .cut')).toHaveText(plain.map(titleOf));
  await expect(body(page)).toContainText("1 chat can't be imported:");
  await expect(body(page)).toContainText(`${titleOf(inProject)} in a project; remove it from the project first`);
  await expect(body(page)).toContainText("2 chats need claude.ai's own import");
  await expect(body(page)).toContainText(`${titleOf(files)} 2 files would be left out`);
  await expect(body(page)).toContainText(`${titleOf(routines)} its routines would be turned off`);
  expect(imports()).toEqual([]);

  const downloaded = page.waitForEvent('download');
  await confirm(page).click();
  const zip = await readDownloadZip(await downloaded);
  expect(zip.filter(e => e.name.startsWith('markdown/'))).toHaveLength(2);
  await expect(body(page)).toContainText('2 chats imported into “Research notes”.');
  await expect(body(page).getByRole('link', { name: 'Open it in claude.ai' })).toHaveAttribute('href', `/code/project/${CHANNEL.research}`);
  await expect(body(page)).toContainText(`claude.ai deletes the original chats after ${DELETE_DAYS} days.`);
  await expect(body(page)).toContainText('Backup of 2 chats downloaded.');
  await expect(body(page)).toContainText('3 chats were left alone, as listed before you confirmed.');

  expect(imports().map(e => e.path)).toEqual(plain.map(() => `/v1/code/channels/${CHANNEL.research}/threads:import`));
  expect(imports().map(e => e.body)).toEqual(plain.map(c => ({
    conversation_id: c.uuid, original_delete_days_shown: DELETE_DAYS, blocked_files: 'ask', waits_longer: true,
  })));
  expect(imports()[0].headers).toEqual(CODE_HEADERS);
  const lastBackupRead = mock.log.findLastIndex(e => e.method === 'GET' && e.path.includes('/chat_conversations/'));
  expect(mock.log.indexOf(imports()[0])).toBeGreaterThan(lastBackupRead);
  expect(mock.log.some(e => e.path.includes('thread_import_report'))).toBe(false);
  expect(mock.org(TEAM_ORG).channels.get(CHANNEL.research).threads.map(t => t.conversation_id).filter(Boolean)).toEqual(plain.map(c => c.uuid));

  await finishDialog(page);
  await loaded(page, TEAM_CHAT_COUNT - 2);
  for (const c of plain) await expect(row(page, c.uuid)).toHaveCount(0);
  await expect(page.locator('#count')).toHaveText('3 selected');
});

test('44. dropping chats onto a Cowork project imports them after confirming', async ({ page }) => {
  const id = importable()[0].uuid;
  await row(page, id).dragTo(nav(page, CHANNEL.archived));
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes()).toEqual([]);

  await row(page, id).dragTo(nav(page, CHANNEL.team));
  await expect(dialog(page).locator('h2')).toHaveText('Import 1 chat into “Team launch”?');
  await expect(dialog(page).locator('input[name=channel]')).toHaveCount(0);
  await expect(page.locator('[data-f=sharedwarn]')).toBeVisible();
  await page.locator('#modal [data-d=cancel]').click();
  await expect(page.locator('#modal')).toBeHidden();
  expect(checks()).toHaveLength(1);
  expect(imports()).toEqual([]);

  await row(page, id).dragTo(nav(page, CHANNEL.research));
  await expect(dialog(page).locator('h2')).toHaveText('Import 1 chat into “Research notes”?');
  await expect(page.locator('[data-f=sharedwarn]')).toBeHidden();
  await dialog(page).locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await expect(body(page)).toContainText('1 chat imported into “Research notes”.');
  await expect(body(page)).toContainText(`claude.ai deletes the original chat after ${DELETE_DAYS} days.`);
  expect(imports().map(e => e.path)).toEqual([`/v1/code/channels/${CHANNEL.research}/threads:import`]);
  await finishDialog(page);
  await expect(row(page, id)).toHaveCount(0);

  // The chat is a thread there now.
  await nav(page, CHANNEL.research).click();
  await expect(page.locator('.row .t', { hasText: titleOf(mock.org(TEAM_ORG).chats.get(id)) })).toHaveCount(1);
  await nav(page, CHANNEL.archived).click();
  await expect(page.locator('#list .empty')).toContainText('This Cowork project has no threads.');
  await expect(page.locator('#list .empty')).not.toContainText('To import chats');
});

test('45. the context menu imports one chat, and only where there are Cowork projects', async ({ page }) => {
  const [target, other] = importable();
  await check(page, other.uuid);
  await row(page, target.uuid).click({ button: 'right' });
  await menuItem(page, 'Import into Cowork project…').click();
  await expect(dialog(page).locator('h2')).toHaveText('Import 1 chat into a Cowork project');
  expect(checks().map(e => e.body.source.conversation_id)).toEqual([target.uuid]);
  await expect(dialog(page).locator('input[name=channel]').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal')).toBeHidden();
  await expect(page.locator('#q')).toBeVisible(); // Esc closed the dialog, not the organizer
  expect(imports()).toEqual([]);
  await expect(page.locator('#count')).toHaveText('1 selected');

  await page.locator('#org').selectOption(PERSONAL_ORG);
  await loaded(page, 3);
  await expect(projectEntries(page)).toHaveCount(1);
  await page.locator('.row').first().locator('input[type=checkbox]').click();
  await action(page, 'more').click();
  await expect(menuItem(page, 'Move to…')).toBeVisible();
  await expect(menuItem(page, 'Import into Cowork project…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('.row').first().click({ button: 'right' });
  await expect(menuItem(page, 'Move to…')).toBeVisible();
  await expect(menuItem(page, 'Import into Cowork project…')).toHaveCount(0);
});

test('46. when no chat can be imported, nothing is offered', async ({ page }) => {
  const files = teamChats().find(c => c.n === FILES_LEFT_OUT_CHAT);
  const inProject = ordered(c => c.project_uuid === PROJECT.shared)[0];
  // Imported earlier, but still in the chat list.
  const moved = importable()[0];
  mock.org(TEAM_ORG).chats.get(moved.uuid).moved_to = CHANNEL.research;
  await selectChats(page, [files.uuid, inProject.uuid, moved.uuid]);
  await importSelection(page);
  await expect(body(page)).toContainText('Nothing can be imported.');
  await expect(dialog(page).locator('h2')).toHaveText('Checking 3 chats with claude.ai');
  await expect(body(page)).toContainText("2 chats can't be imported:");
  await expect(body(page)).toContainText(`${titleOf(moved)} already imported into a Cowork project`);
  await expect(body(page)).toContainText(`${titleOf(inProject)} in a project; remove it from the project first`);
  await expect(body(page)).toContainText(`${titleOf(files)} 2 files would be left out`);
  await expect(confirm(page)).toHaveCount(0);
  await finishDialog(page);
  expect(imports()).toEqual([]);
  await expect(page.locator('#count')).toHaveText('3 selected');
});

test('47. import failures are reported, and the chat list is checked afterwards', async ({ page }) => {
  const chats = importable().slice(0, 4);
  await selectChats(page, chats.map(c => c.uuid));
  mock.fail({ method: 'POST', path: 'thread_import_check', status: 500 });
  mock.fail({ method: 'POST', path: 'threads:import', status: 500 });
  // claude.ai accepts the next one, but the chat stays in the list.
  mock.fail({ method: 'POST', path: 'threads:import', status: 200, body: {} });
  await importSelection(page);
  await expect(dialog(page).locator('h2')).toHaveText('Import 3 chats into a Cowork project');
  await expect(body(page)).toContainText("1 chat couldn't be checked:");
  await expect(body(page)).toContainText(`${titleOf(chats[0])} claude.ai answered 500: Injected 500.`);
  await pickChannel(page, 'Research notes');
  await dialog(page).locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await expect(body(page)).toContainText('1 chat imported into “Research notes”.');
  await expect(body(page)).toContainText('1 step failed:');
  await expect(body(page)).toContainText(`${titleOf(chats[1])} claude.ai answered 500: Injected 500.`);
  await expect(body(page)).toContainText("1 chat still shows in claude.ai's chat list, so it may not have been imported:");
  await expect(body(page).locator('.titles').last().locator('li .cut')).toHaveText([titleOf(chats[2])]);
  await expect(body(page)).toContainText('1 chat was left alone');
  expect(imports()).toHaveLength(3);
  await finishDialog(page);
  await expect(row(page, chats[3].uuid)).toHaveCount(0);
  for (const c of chats.slice(0, 3)) await expect(row(page, c.uuid)).toHaveCount(1);
});

// ---------------------------------------------------------------- converting projects into Cowork projects

const conversionPosts = () => mock.log.filter(e => e.method === 'POST' && e.path === '/v1/code/project-conversions');
const conversionReads = () => mock.log.filter(e => e.method === 'GET' && e.path.startsWith('/v1/code/project-conversions/'));
const conversionPlan = () => mock.org(TEAM_ORG).conversion.get(PROJECT.private);
// claude.ai's id for PROJECT.private, worked out the way its web app does.
const PRIVATE_PROJECT_TAGGED = 'claude_proj_011CiPUyF1BYRpETdDyFaQHW';

async function startConvert(page) {
  await nav(page, PROJECT.private).click({ button: 'right' });
  await menuItem(page, 'Convert to Cowork project…').click();
}

async function convertNow(page) {
  await startConvert(page);
  await expect(dialog(page).locator('h2')).toHaveText(`Convert “${PROJECT_NAME}” into a Cowork project?`);
  await confirm(page).click();
}

test('48. convert a project into a Cowork project', async ({ page }) => {
  const chats = projectChats();
  conversionPlan().polls = 2; // claude.ai answers while it's still converting
  await projectNav(page, PROJECT.private).click();
  await fromPlace(page, 'Convert to Cowork project…');
  await expect(dialog(page).locator('h2')).toHaveText(`Convert “${PROJECT_NAME}” into a Cowork project?`);
  expect(conversionPosts().map(e => e.body)).toEqual([{
    source: { chat_project_id: PRIVATE_PROJECT_TAGGED }, validate_only: true, include_availability: true, options: { shows_paused_tasks: true },
  }]);
  expect(conversionPosts()[0].headers).toEqual(CODE_HEADERS);
  await expect(body(page)).toContainText(`copies over its instructions, 3 knowledge files and its memory, attaches its ${chats.length} chats and archives “${PROJECT_NAME}”.`);
  await expect(body(page)).toContainText(`To undo, restore “${PROJECT_NAME}” from its page in claude.ai`);
  await expect(confirm(page)).toHaveText('Convert project');
  await expect(confirm(page)).toHaveClass(/\bprimary\b/);

  await confirm(page).click();
  await expect(page.locator('#modal .pnote')).toContainText('claude.ai is converting it: knowledge files…');
  await expect(body(page)).toContainText(`“${PROJECT_NAME}” is now a Cowork project.`);
  const posts = conversionPosts();
  expect(posts.map(e => e.body)).toEqual([posts[0].body, {
    source: { chat_project_id: PRIVATE_PROJECT_TAGGED }, validate_only: false, options: { shows_paused_tasks: true },
  }]);
  expect(posts[1].headers).toEqual(CODE_HEADERS);
  const [conv] = mock.org(TEAM_ORG).conversions.values();
  expect(conversionReads().map(e => e.path)).toEqual([`/v1/code/project-conversions/${conv.id}`, `/v1/code/project-conversions/${conv.id}`]);
  expect(conversionReads()[0].headers).toEqual(CODE_HEADERS);
  const channel = mock.org(TEAM_ORG).channels.get(conv.channel_id);
  expect(channel.name).toBe(PROJECT_NAME);
  await expect(body(page).getByRole('link', { name: 'Open the Cowork project' })).toHaveAttribute('href', `/code/project/${channel.id}`);
  await expect(body(page)).toContainText('claude.ai archived the original project. Its chats stay in your chat list.');
  await expect(body(page).locator('.warn, .err')).toHaveCount(0);
  await finishDialog(page);

  // The project shows as moved, with a link to the Cowork project the sidebar now lists.
  await expect(projectNav(page, PROJECT.private).getByRole('img', { name: 'Moved to Cowork' })).toBeVisible();
  await page.locator('#placeacts').click();
  await expect(menuItem(page, 'Open its Cowork project')).toHaveAttribute('href', `/code/project/${channel.id}`);
  await expect(menuItem(page, 'Convert to Cowork project…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(nav(page, channel.id)).toBeVisible();
  await expect(page.locator('.row')).toHaveCount(chats.length);
  await projectNav(page, PROJECT.private).click({ button: 'right' });
  await expect(menuItem(page, 'Open its Cowork project')).toHaveAttribute('href', `/code/project/${channel.id}`);
  await expect(menuItem(page, 'Convert to Cowork project…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(mock.writes().map(w => w.path)).toEqual(['/v1/code/project-conversions', '/v1/code/project-conversions']);
});

test('49. projects claude.ai would refuse or warn about are left alone', async ({ page }) => {
  // Shared projects are offered but disabled; archived ones aren't offered.
  await nav(page, PROJECT.shared).click({ button: 'right' });
  await expect(menuItem(page, 'Convert to Cowork project…')).toBeDisabled();
  await page.keyboard.press('Escape');
  await nav(page, PROJECT.shared).click();
  await page.locator('#placeacts').click();
  await expect(menuItem(page, 'Convert to Cowork project…')).toBeDisabled();
  await page.keyboard.press('Escape');
  await nav(page, PROJECT.archived).click();
  await page.locator('#placeacts').click();
  await expect(menuItem(page, 'Delete project…')).toBeVisible();
  await expect(menuItem(page, 'Convert to Cowork project…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await nav(page, PROJECT.archived).click({ button: 'right' });
  await expect(menuItem(page, 'Convert to Cowork project…')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The dry run refuses.
  conversionPlan().refuse = 'project_too_large';
  await startConvert(page);
  await expect(dialog(page).locator('h2')).toHaveText(`Checking “${PROJECT_NAME}” with claude.ai`);
  await expect(body(page)).toHaveText(`claude.ai won't convert “${PROJECT_NAME}”: it’s too large.`);
  await finishDialog(page);

  // The dry run raises what claude.ai's own conversion explains and asks about.
  delete conversionPlan().refuse;
  const plain = conversionPlan().preflight;
  conversionPlan().preflight = { ...plain, instructions_locked: true, oversize_file_count: 1, paused_tasks: [{ routine_id: 'trig_1' }, { routine_id: 'trig_2' }] };
  await startConvert(page);
  await expect(body(page)).toContainText(`“${PROJECT_NAME}” needs claude.ai's own conversion, which explains what changes and asks first.`);
  await expect(body(page).locator('li')).toHaveText([
    "its instructions are locked, so they wouldn't be copied", '1 file would be left out as too large', '2 scheduled tasks would be paused',
  ]);
  await expect(body(page).getByRole('link', { name: `Open “${PROJECT_NAME}” in claude.ai` })).toHaveAttribute('href', `/project/${PROJECT.private}`);
  await finishDialog(page);

  // A dry run that fails converts nothing.
  conversionPlan().preflight = plain;
  mock.fail({ method: 'POST', path: '/v1/code/project-conversions', status: 500 });
  await startConvert(page);
  await expect(body(page)).toContainText('Nothing was converted.');
  await expect(body(page)).toContainText(`${PROJECT_NAME} claude.ai answered 500: Injected 500.`);
  await finishDialog(page);

  // Cancelling the confirmation converts nothing.
  await startConvert(page);
  await page.locator('#modal [data-d=cancel]').click();
  await expect(page.locator('#modal')).toBeHidden();

  expect(conversionPosts().every(e => e.body.validate_only)).toBe(true);
  expect(mock.org(TEAM_ORG).projects.get(PROJECT.private).archived_at).toBeNull();

  // Without the Cowork API, nothing is offered.
  mock.fail({ method: 'GET', path: /\/v1\/code\/channels$/, status: 500 });
  await page.locator('#reload').click();
  await expect(page.locator('#side .navnote')).toBeVisible();
  await nav(page, PROJECT.private).click({ button: 'right' });
  await expect(menuItem(page, 'Delete project…')).toBeVisible();
  await expect(menuItem(page, 'Convert to Cowork project…')).toHaveCount(0);
});

test('50. conversion problems are reported', async ({ page }) => {
  // claude.ai refuses when asked to convert, after a clean dry run.
  conversionPlan().reject = 'archive_not_permitted';
  await convertNow(page);
  await expect(body(page).locator('.err')).toHaveText(`claude.ai didn't convert “${PROJECT_NAME}”: claude.ai isn’t allowed to archive the original project.`);
  await finishDialog(page);
  delete conversionPlan().reject;

  // It pauses.
  Object.assign(conversionPlan(), { state: 'PROJECT_CONVERSION_STATE_PAUSED', error_code: 'awaiting_next_release' });
  await convertNow(page);
  await expect(body(page)).toContainText(`claude.ai paused converting “${PROJECT_NAME}”: claude.ai will finish it in a later release.`);
  await expect(body(page).getByRole('link', { name: `Open “${PROJECT_NAME}” in claude.ai` })).toHaveAttribute('href', `/project/${PROJECT.private}`);
  await finishDialog(page);

  // It fails.
  Object.assign(conversionPlan(), { state: 'PROJECT_CONVERSION_STATE_FAILED', error_code: 'retries_exhausted' });
  await convertNow(page);
  await expect(body(page).locator('.err')).toHaveText(`claude.ai couldn't finish converting “${PROJECT_NAME}”: claude.ai gave up after several tries.`);
  await finishDialog(page);
  await expect(projectNav(page, PROJECT.private).getByRole('img')).toHaveCount(0);

  // The person stops waiting while it runs.
  Object.assign(conversionPlan(), { state: undefined, error_code: undefined, polls: 50 });
  await convertNow(page);
  await expect(page.locator('#modal .pnote')).toContainText('claude.ai is converting it');
  await page.locator('#modal [data-p=stop]').click();
  await expect(body(page)).toContainText(`claude.ai is still converting “${PROJECT_NAME}”. The organizer stopped waiting. Check on it in claude.ai.`);
  await finishDialog(page);

  // It finishes with a warning.
  Object.assign(conversionPlan(), { polls: 0, state: 'PROJECT_CONVERSION_STATE_DONE_WITH_WARNINGS', failedStep: ['PROJECT_CONVERSION_STEP_NAME_COPY_MEMORY', 'memory_copy_failed'] });
  await convertNow(page);
  await expect(body(page)).toContainText(`“${PROJECT_NAME}” is now a Cowork project.`);
  await expect(body(page).locator('.warn')).toHaveText('claude.ai finished with warnings. These parts failed: memory (memory_copy_failed). Check the Cowork project in claude.ai.');
  await finishDialog(page);
  await expect(projectNav(page, PROJECT.private).getByRole('img', { name: 'Moved to Cowork' })).toBeVisible();
});

// ---------------------------------------------------------------- threads in Cowork projects

const channel = id => mock.org(TEAM_ORG).channels.get(id);
const threadNamed = (channelId, text) => channel(channelId).threads.find(t => (t.title || t.messages[0].body).startsWith(text));
const threadPath = (channelId, t) => `/v1/code/channels/${channelId}/threads/${t.id}`;
const threadLists = () => mock.log.filter(e => e.method === 'GET' && /\/channels\/[^/]+\/threads$/.test(e.path));
const threadRows = async page => (await page.locator('.row .t').allTextContents()).map(t => t.trim());

// Wait for the counts in the sidebar, which are read in the background.
const counted = page => expect(page.locator('#side .nc', { hasText: /^$/ })).toHaveCount(0);

async function openChannel(page, id) {
  await nav(page, id).click();
  await expect(page.locator('.row')).toHaveCount(channel(id).threads.length);
}

test('51. a Cowork project lists its threads', async ({ page }) => {
  await counted(page);
  mock.log.length = 0;
  await openChannel(page, CHANNEL.research);
  expect(await threadRows(page)).toEqual(['Compare floor plans', 'Draft the schedule', 'Old vendor list', 'Summarize the site visit']);
  await expect(nav(page, CHANNEL.research).locator('.nc')).toHaveText('4');
  await expect(page.locator('#allLabel')).toHaveText('Select all 4');
  expect(threadLists()).toHaveLength(1); // one read covers every status
  expect(threadLists()[0].headers).toEqual(CODE_HEADERS);

  const plans = threadNamed(CHANNEL.research, 'Compare');
  await expect(row(page, plans.id).locator('.place')).toHaveText('Needs input');
  await expect(row(page, threadNamed(CHANNEL.research, 'Draft').id).locator('.place')).toHaveText('Working');
  await expect(row(page, threadNamed(CHANNEL.research, 'Old').id).locator('.place')).toHaveText('Resolved');
  await expect(row(page, threadNamed(CHANNEL.research, 'Summarize').id).locator('.place')).toHaveText('');
  await expect(row(page, plans.id).locator('a.open')).toHaveAttribute('href', `/code/project/${CHANNEL.research}?thread=${plans.id}`);

  // The filters above the list work on threads too.
  await page.locator('#q').fill('schedule');
  await expect(page.locator('.row')).toHaveCount(1);
  await page.locator('#q').fill('nothing like this');
  await expect(page.locator('#list .empty')).toHaveText('No threads match. Search looks at titles, not at what’s in them.');
  await page.locator('#q').fill('');
  await page.locator('#age').selectOption('180');
  await expect(page.locator('.row .t')).toHaveText(['Summarize the site visit']);
  await page.locator('#age').selectOption('0');

  await nav(page, CHANNEL.archived).click();
  await expect(page.locator('#list .empty')).toHaveText('This Cowork project has no threads.');
  await nav(page, 'all').click();
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  expect(mock.writes()).toEqual([]);
});

test('52. a long thread list is read page by page', async ({ page }) => {
  await counted(page);
  mock.log.length = 0;
  mock.pageSize.threads = 2;
  for (let n = 1; n <= 5; n++) mock.addThread(CHANNEL.research, { title: `Extra ${n}`, body: 'Hi' });
  await openChannel(page, CHANNEL.research); // 9 threads, 6 of them idle
  const idle = threadLists().filter(e => e.query.status === 'idle');
  expect(idle.map(e => e.query.cursor)).toEqual([undefined, '2', '4']);
  expect(new Set(threadLists().map(e => e.query.status))).toEqual(new Set([undefined, 'needs_input', 'failed', 'working', 'idle', 'resolved', 'archived']));
});

test('53. a thread list failure shows in the list', async ({ page }) => {
  await counted(page);
  mock.fail({ method: 'GET', path: `${CHANNEL.research}/threads`, status: 500 });
  await nav(page, CHANNEL.research).click();
  await expect(page.locator('#list .empty')).toHaveText("Couldn't load its threads. claude.ai answered 500: Injected 500.");
  await expect(nav(page, CHANNEL.research).locator('.nc')).not.toHaveText('0');
  await openChannel(page, CHANNEL.team);
  await openChannel(page, CHANNEL.research); // opening it again reads it again
});

test('54. a slow answer for one Cowork project never shows in another', async ({ page }) => {
  await counted(page);
  mock.delay({ method: 'GET', path: `${CHANNEL.research}/threads`, ms: 600 });
  const late = page.waitForResponse(r => r.url().includes(`${CHANNEL.research}/threads`));
  await nav(page, CHANNEL.research).click();
  await expect(page.locator('#list .empty')).toHaveText('Loading…');
  await openChannel(page, CHANNEL.team);
  await late;
  await expect(page.locator('.row .t')).toHaveText(['Launch checklist']);
});

test('55. chats and threads have separate selections', async ({ page }) => {
  await selectChats(page, [chatId(12), chatId(13)]);
  await openChannel(page, CHANNEL.research);
  await expect(page.locator('#count')).toHaveText('');
  await expect(action(page, 'delete')).toBeHidden();
  await check(page, threadNamed(CHANNEL.research, 'Old').id);
  await expect(page.locator('#count')).toHaveText('1 selected');
  await expect(action(page, 'move')).toBeHidden();
  for (const act of ['rename', 'export', 'delete']) await expect(action(page, act)).toBeVisible();
  await action(page, 'more').click();
  await expect(menuItem(page, 'Delete…')).toBeVisible();
  for (const name of ['Move to…', 'Remove from project', 'Import into Cowork project…']) await expect(menuItem(page, name)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await nav(page, 'all').click();
  await expect(page.locator('#count')).toHaveText('2 selected');
  await expect(action(page, 'move')).toBeVisible();
  await openChannel(page, CHANNEL.team);
  await expect(page.locator('#count')).toHaveText('');
});

test('56. preview a thread', async ({ page }) => {
  mock.pageSize.messages = 2; // the thread takes two pages
  await openChannel(page, CHANNEL.research);
  await row(page, threadNamed(CHANNEL.research, 'Compare').id).locator('.t').click();
  const preview = page.locator('#preview');
  await expect(fact(page, 'In')).toHaveText('Research notes');
  await expect(fact(page, 'Status')).toHaveText('Needs input');
  await expect(fact(page, 'Messages')).toHaveText('4');
  await expect(preview.locator('.who')).toHaveText([/^You/, /^Claude/, /^Claude/, /^You/]);
  await expect(preview.locator('.txt').nth(0)).toContainText('plans.pdf');
  await expect(preview.locator('.txt').nth(1)).toContainText('✓ Read the PDF');
  await expect(preview).not.toContainText('"kind"');

  // Opening another project closes it.
  await openChannel(page, CHANNEL.team);
  await expect(preview).toBeHidden();
  await page.locator('.row .t').click();
  await expect(preview.locator('.who')).toHaveText([/^Another member/, /^Claude/, /^You/]);
  expect(mock.writes()).toEqual([]);
});

test('57. rename a thread', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const t = threadNamed(CHANNEL.research, 'Summarize');
  await row(page, t.id).click({ button: 'right' });
  await menuItem(page, 'Rename…').click();
  await expect(dialog(page).locator('h2')).toHaveText('Rename thread');
  await expect(page.locator('[data-f=name]')).toHaveValue('Summarize the site visit');
  await page.locator('[data-f=name]').fill('Site visit');
  await confirm(page).click();
  await expect(row(page, t.id).locator('.t')).toHaveText('Site visit');
  expect(mock.writes().map(w => [w.method, w.path, w.body])).toEqual([['PATCH', threadPath(CHANNEL.research, t), { display_name: 'Site visit' }]]);
  await page.locator('#reload').click();
  await expect(row(page, t.id).locator('.t')).toHaveText('Site visit');
});

test('58. the thread menu offers no move, and threads do not drag', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const [a, b] = channel(CHANNEL.research).threads;
  await expect(row(page, a.id)).toHaveAttribute('draggable', 'false');
  await row(page, a.id).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText([/^Open in new tab/, 'Rename…', 'Pin', 'Mark as unread', 'Resolve', 'Export…', 'Delete…']);
  await page.keyboard.press('Escape');

  await selectChats(page, [a.id, b.id]);
  await row(page, a.id).click({ button: 'right' });
  await expect(menu(page).locator('.mhead')).toHaveText('2 selected threads');
  await expect(menuItem(page, 'Rename…')).toBeDisabled();
  await expect(menuItem(page, 'Delete 2 threads…')).toBeEnabled();
});

test('59. export threads', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  await page.locator('#all').click();
  await action(page, 'export').click();
  await expect(dialog(page).locator('h2')).toHaveText('Export 4 threads');
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/^claude-threads-.*\.zip$/);
  const entries = await readDownloadZip(download);
  expect(entries.filter(e => e.name.startsWith('markdown/'))).toHaveLength(4);
  expect(entries.filter(e => e.name.startsWith('json/'))).toHaveLength(4);
  expect(new Set(entries.map(e => e.name)).size).toBe(entries.length);
  const t = threadNamed(CHANNEL.research, 'Compare');
  const md = entries.find(e => e.name.startsWith('markdown/') && e.name.includes('Compare floor plans')).text;
  expect(md).toContain('Research notes');
  expect(md).toContain(`https://claude.ai/code/project/${CHANNEL.research}?thread=${t.id}`);
  expect(md).toContain('plans.pdf');
  expect(md).toContain('Plan B wastes less space.');
  const old = entries.find(e => e.name.startsWith('markdown/') && e.name.includes('Old vendor list')).text;
  expect(old).toContain('\nResolved this thread');
  expect(old).not.toContain('set_thread_resolved');
  expect(old).toContain('{"kind":"other","text":"JSON someone wrote"}'); // not a note, so left as written
  const json = JSON.parse(entries.find(e => e.name.startsWith('json/') && e.name.includes('Compare floor plans')).text);
  expect(json.messages.map(m => m.id)).toEqual(t.messages.map(m => m.id));
  await expect(body(page)).toContainText('Exported 4 threads.');
  expect(mock.writes()).toEqual([]);
});

test('60. delete threads with a backup', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const doomed = ['Draft', 'Old'].map(name => threadNamed(CHANNEL.research, name));
  await selectChats(page, doomed.map(t => t.id));
  await action(page, 'delete').click();
  await expect(dialog(page).locator('h2')).toHaveText('Delete 2 threads?');
  await expect(dialog(page).locator('.titles li')).toHaveCount(2);
  await expect(body(page)).toContainText('Claude is still working in 1 thread.');
  await expect(page.locator('[data-f=sharedwarn]')).toHaveCount(0);
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/^claude-threads-backup-.*\.zip$/);
  expect(await readDownloadZip(download)).toHaveLength(4);
  await expect(line(page)).toContainText('2 threads deleted. The backup is in your downloads.');
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes().map(w => [w.method, w.path]).sort()).toEqual(doomed.map(t => ['DELETE', threadPath(CHANNEL.research, t)]).sort());
  await expect(page.locator('.row')).toHaveCount(2);
  await expect(nav(page, CHANNEL.research).locator('.nc')).toHaveText('2');
  await expect(page.locator('#allLabel')).toHaveText('Select all 2');
  await loaded(page);
});

test('61. a thread whose backup fails is not deleted', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const [kept, doomed] = ['Compare', 'Old'].map(name => threadNamed(CHANNEL.research, name));
  mock.fail({ method: 'GET', path: kept.id, status: 500 });
  await selectChats(page, [kept.id, doomed.id]);
  await action(page, 'delete').click();
  await confirm(page).click();
  await expect(problem(page).filter({ hasText: 'backed up' })).toContainText('1 thread couldn’t be backed up, so it was left alone.');
  await expect(line(page)).toContainText('1 thread deleted.');
  expect(deletes().map(d => d.path)).toEqual([threadPath(CHANNEL.research, doomed)]);
});

test('62. a thread deleted elsewhere counts as deleted', async ({ page }) => {
  await openChannel(page, CHANNEL.team);
  const [t] = channel(CHANNEL.team).threads;
  await check(page, t.id);
  await action(page, 'delete').click();
  await expect(page.locator('[data-f=sharedwarn]')).toBeVisible();
  await page.locator('[data-f=backup]').uncheck();
  channel(CHANNEL.team).threads.length = 0;
  await confirm(page).click();
  await expect(line(page)).toContainText('1 thread deleted.');
  await expect(problem(page)).toHaveCount(0);
  await expect(page.locator('#modal')).toBeHidden();
  await expect(page.locator('.row')).toHaveCount(0);
});

// ---------------------------------------------------------------- managing Cowork projects

const channelWrites = () => mock.writes().map(w => [w.method, w.path, w.body]);
// An icon that says something about an entry.
const mark = (loc, name) => loc.getByRole('img', { name });
// The status of a thread, or the folder of an artifact, as its row shows it.
const placeOf = (page, id) => row(page, id).locator('.place .pl');
const places = page => page.locator('.row .place .pl');
const moveTo = page => page.getByRole('combobox', { name: 'Move to' });
// Puts away what the line says was done, so that the same words can be waited for again.
const dismiss = page => line(page).getByRole('button', { name: 'Dismiss this message' }).click();

// The list of what failed, each title with its reason.
async function seeWhy(page, ...reasons) {
  await problem(page).getByRole('button', { name: 'See why' }).click();
  for (const text of reasons) await expect(body(page)).toContainText(text);
  await finishDialog(page);
}

async function openChannelDelete(page, id) {
  await openChannel(page, id);
  await fromPlace(page, 'Delete Cowork project…');
  await expect(dialog(page).locator('h2')).toHaveText(`Delete Cowork project “${channel(id).name}”?`);
}

test('63. create, rename, archive and restore a Cowork project', async ({ page }) => {
  await page.getByRole('button', { name: 'New Cowork project' }).click();
  await expect(confirm(page)).toBeDisabled();
  await page.locator('[data-f=name]').fill('  Garden plans ');
  await confirm(page).click();
  const entry = page.locator('#side .nav', { hasText: 'Garden plans' });
  await expect(entry).toBeVisible();
  const id = await entry.getAttribute('data-view');

  await entry.click();
  await fromPlace(page, 'Rename…');
  await page.locator('[data-f=name]').fill('Garden');
  await confirm(page).click();
  await expect(page.locator('#q')).toHaveAttribute('placeholder', 'Search titles in Garden');

  await fromPlace(page, 'Archive…');
  await expect(dialog(page).locator('h2')).toHaveText('Archive “Garden”?');
  await confirm(page).click();
  await expect(mark(nav(page, id), 'Archived')).toBeVisible();
  await nav(page, id).click({ button: 'right' });
  await menuItem(page, 'Restore').click();
  await expect(nav(page, id).getByRole('img')).toHaveCount(0);

  const path = `/v1/code/channels/${id}`;
  expect(channelWrites()).toEqual([
    ['POST', '/v1/code/channels', { name: 'Garden plans', visibility: 'private' }],
    ['PATCH', path, { name: 'Garden' }],
    ['POST', `${path}/archive`, {}],
    ['POST', `${path}/unarchive`, {}],
  ]);
});

test('64. delete a Cowork project with a backup of its threads', async ({ page }) => {
  await openChannelDelete(page, CHANNEL.research);
  await expect(dialog(page).locator('.titles li')).toHaveCount(4);
  await expect(confirm(page)).toHaveText('Delete project and 4 threads');
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  expect(await readDownloadZip(await dl)).toHaveLength(8);
  await expect(body(page)).toContainText('Cowork project “Research notes” deleted.');
  expect(mock.writes().map(w => [w.method, w.path])).toEqual([['DELETE', `/v1/code/channels/${CHANNEL.research}`]]);
  await finishDialog(page);
  await expect(nav(page, CHANNEL.research)).toHaveCount(0);
  await expect(nav(page, 'all')).toHaveClass(/\bon\b/);
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
});

test('65. a failed thread backup keeps the Cowork project', async ({ page }) => {
  mock.fail({ method: 'GET', path: threadNamed(CHANNEL.research, 'Old').id, status: 500 });
  await openChannelDelete(page, CHANNEL.research);
  await confirm(page).click();
  await expect(body(page)).toContainText("The Cowork project wasn't deleted, because 1 thread couldn't be backed up. Nothing was deleted.");
  expect(mock.writes()).toEqual([]);
});

for (const [n, what, change] of [
  [66, 'added', () => mock.addThread(CHANNEL.research, { title: 'Just added', body: 'Hi' })],
  [67, 'answered', () => mock.addReply(threadNamed(CHANNEL.research, 'Draft'), 'Here is the schedule.')],
]) {
  test(`${n}. a thread ${what} since confirming stops the delete of its Cowork project`, async ({ page }) => {
    await openChannelDelete(page, CHANNEL.research);
    await page.locator('[data-f=backup]').uncheck();
    change();
    await confirm(page).click();
    await expect(body(page)).toContainText("The Cowork project wasn't deleted.");
    await expect(body(page)).toContainText("1 thread changed since you confirmed, so it wasn't deleted.");
    await expect(body(page).locator('.titles').last()).toContainText(what === 'added' ? 'Just added' : 'Draft the schedule');
    expect(mock.writes()).toEqual([]);
    await finishDialog(page);
    await expect(nav(page, CHANNEL.research)).toBeVisible();
  });
}

test('68. shared Cowork projects warn, and only owners can change them', async ({ page }) => {
  await openChannelDelete(page, CHANNEL.team);
  await expect(page.locator('[data-f=sharedwarn]')).toContainText('deletes it for everyone');
  await page.locator('#modal [data-d=cancel]').click();

  channel(CHANNEL.team).owner = false;
  await page.locator('#reload').click();
  await loaded(page);
  await page.locator('#placeacts').click();
  for (const name of ['Rename…', 'Archive…', 'Delete Cowork project…']) await expect(menuItem(page, name)).toBeDisabled();
  await page.keyboard.press('Escape');
  await nav(page, CHANNEL.team).click({ button: 'right' });
  for (const name of ['Rename…', 'Archive…', 'Delete Cowork project…']) await expect(menuItem(page, name)).toBeDisabled();
  await expect(menuItem(page, 'Open in claude.ai')).toBeEnabled();
  expect(mock.writes()).toEqual([]);
});

test('69. an empty Cowork project is deleted without a backup', async ({ page }) => {
  await openChannelDelete(page, CHANNEL.archived);
  await expect(body(page)).toContainText('It has no threads.');
  await expect(page.locator('[data-f=backup]')).toHaveCount(0);
  await confirm(page).click();
  await expect(body(page)).toContainText('Cowork project “Old Cowork project” deleted.');
  expect(channel(CHANNEL.archived)).toBeUndefined();
});

// ---------------------------------------------------------------- thread counts in the sidebar

const count = (page, id) => nav(page, id).locator('.nc');

test('71. thread counts follow deletes, new projects and imports', async ({ page }) => {
  await expect(count(page, CHANNEL.research)).toHaveText('4');
  await openChannel(page, CHANNEL.research);
  await check(page, threadNamed(CHANNEL.research, 'Old').id);
  await action(page, 'delete').click();
  await page.locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await expect(line(page)).toContainText('1 thread deleted.');
  await expect(count(page, CHANNEL.research)).toHaveText('3');

  await page.getByRole('button', { name: 'New Cowork project' }).click();
  await page.locator('[data-f=name]').fill('Garden');
  await confirm(page).click();
  await expect(page.locator('#side .nav', { hasText: 'Garden' }).locator('.nc')).toHaveText('0');

  await nav(page, 'all').click();
  await row(page, importable()[0].uuid).dragTo(nav(page, CHANNEL.team));
  await page.locator('[data-f=backup]').uncheck();
  await confirm(page).click();
  await finishDialog(page);
  await expect(count(page, CHANNEL.team)).toHaveText('2');
});

test('72. a long thread list is counted in full', async ({ page }) => {
  await counted(page);
  mock.pageSize.threads = 2;
  for (let n = 1; n <= 5; n++) mock.addThread(CHANNEL.research, { title: `Extra ${n}`, body: 'Hi' });
  await page.locator('#reload').click();
  await expect(count(page, CHANNEL.research)).toHaveText('9');
});

test('73. a count that fails stays blank and the others still show', async ({ page }) => {
  await counted(page);
  mock.fail({ method: 'GET', path: `${CHANNEL.research}/threads`, status: 403 });
  await page.locator('#reload').click();
  await expect(count(page, CHANNEL.team)).toHaveText('1');
  await expect(count(page, CHANNEL.archived)).toHaveText('0');
  await expect(count(page, CHANNEL.research)).toHaveText('');
  await expect(page.locator('#banner')).toBeHidden();
  await openChannel(page, CHANNEL.research); // opening it reads it again
  await expect(count(page, CHANNEL.research)).toHaveText('4');
});

test('74. counting waits while chats are being changed', async ({ page }) => {
  await counted(page);
  mock.delay({ method: 'GET', path: `${CHANNEL.research}/threads`, ms: 700 }); // the second one counted
  await page.locator('#reload').click();
  await loaded(page);
  await openDelete(page, [12, 13, 14, 15, 16].map(n => chatId(n))); // enough to outlast that read
  await page.locator('[data-f=backup]').uncheck();
  mock.log.length = 0;
  await confirm(page).click();
  await expect(line(page)).toContainText('5 chats deleted.');
  const first = mock.log.findIndex(e => e.method === 'DELETE');
  const last = mock.log.findLastIndex(e => e.method === 'DELETE');
  const during = mock.log.slice(first, last).filter(e => threadLists().includes(e));
  expect(during).toEqual([]); // no read starts while the chats are going
  await counted(page);
});

// ---------------------------------------------------------------- resolving threads

const threadPatches = () => mock.writes().map(w => [w.method, w.path, w.body]);

test('75. resolve and reopen threads from the toolbar', async ({ page }) => {
  await check(page, chatId(12));
  await expect(action(page, 'resolve')).toBeHidden(); // chats have no such state
  await openChannel(page, CHANNEL.research);
  const [plans, draft, old] = ['Compare', 'Draft', 'Old'].map(name => threadNamed(CHANNEL.research, name));
  await expect(action(page, 'resolve')).toBeHidden(); // nothing is ticked
  await check(page, old.id);
  await expect(action(page, 'resolve')).toBeDisabled(); // it's resolved already
  await expect(action(page, 'reopen')).toBeEnabled();
  await selectChats(page, [plans.id, draft.id]);

  await action(page, 'resolve').click(); // leaves the one already resolved alone
  await expect(line(page)).toContainText('2 threads resolved.');
  expect(threadPatches().sort()).toEqual([plans, draft].map(t => ['PATCH', threadPath(CHANNEL.research, t), { resolved: true }]).sort());
  await expect(places(page)).toHaveText(['Resolved', 'Resolved', 'Resolved', '']);
  await expect(page.locator('#count')).toHaveText('');

  await check(page, old.id);
  await action(page, 'reopen').click();
  await expect(line(page)).toContainText('1 thread reopened.');
  expect(threadPatches().at(-1)).toEqual(['PATCH', threadPath(CHANNEL.research, old), { resolved: false }]);
  await expect(placeOf(page, old.id)).toHaveText('');
});

test('76. resolve and reopen from the context menu', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const [plans, draft, old] = ['Compare', 'Draft', 'Old'].map(name => threadNamed(CHANNEL.research, name));
  await row(page, plans.id).locator('.t').click();
  await expect(fact(page, 'Status')).toHaveText('Needs input');
  await row(page, plans.id).click({ button: 'right' });
  await expect(menuItem(page, 'Reopen')).toHaveCount(0);
  await menuItem(page, 'Resolve').click();
  await expect(line(page)).toContainText('1 thread resolved.');
  await expect(fact(page, 'Status')).toHaveText('Resolved');

  await selectChats(page, [plans.id, draft.id, old.id]);
  await row(page, old.id).click({ button: 'right' });
  await expect(menuItem(page, 'Resolve 1 thread')).toBeVisible();
  await menuItem(page, 'Reopen 2 threads').click();
  await expect(line(page)).toContainText('2 threads reopened.');
  await expect(places(page)).toHaveText(['', 'Working', '', '']);
});

test('77. a thread that could not be resolved is reported', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const [plans, draft] = ['Compare', 'Draft'].map(name => threadNamed(CHANNEL.research, name));
  mock.fail({ method: 'PATCH', path: plans.id, status: 500 });
  await selectChats(page, [plans.id, draft.id]);
  await action(page, 'resolve').click();
  await expect(line(page)).toContainText('1 thread resolved.');
  await expect(problem(page)).toContainText('1 thread wasn’t resolved. claude.ai answered 500');
  await seeWhy(page, 'Compare floor plans claude.ai answered 500');
  await expect(placeOf(page, plans.id)).toHaveText('Needs input');
  await selectFailed(page, 1);
});

// ---------------------------------------------------------------- pinning chats

const pinWrites = () => mock.writes().map(w => [w.method, w.path.split('/').pop(), w.body]);
const pinsShown = page => page.locator('.row .star');

test('78. pin and unpin one chat', async ({ page }) => {
  const id = chatId(12);
  const before = teamChats().filter(c => c.is_starred).length;
  await check(page, id);
  await expect(action(page, 'pin')).toHaveText('Pin');
  await action(page, 'pin').click();
  await expect(row(page, id).locator('.star')).toBeVisible();
  await expect(page.locator('#modal')).toBeHidden(); // nothing to confirm or close
  await expect(nav(page, 'pinned').locator('.nc')).toHaveText(String(before + 1));

  await nav(page, 'pinned').click();
  await row(page, id).click({ button: 'right' });
  await menuItem(page, 'Unpin').click();
  await expect(row(page, id)).toHaveCount(0);
  await expect(page.locator('#count')).toHaveText('');
  expect(pinWrites()).toEqual([['PUT', id, { is_starred: true }], ['PUT', id, { is_starred: false }]]);
});

test('79. pin and unpin a selection', async ({ page }) => {
  const already = ordered(c => c.is_starred)[0].uuid;
  const ids = [12, 13].map(n => chatId(n));
  await selectChats(page, [already]);
  await expect(action(page, 'pin')).toHaveText('Unpin');
  await selectChats(page, ids);
  await expect(action(page, 'pin')).toHaveText('Pin'); // only some are pinned
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('2 chats pinned.');
  expect(pinWrites().sort()).toEqual(ids.map(id => ['PUT', id, { is_starred: true }]).sort());

  await expect(page.locator('#count')).toHaveText('');
  await selectChats(page, [already, ...ids]);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('3 chats unpinned.');
  await expect(pinsShown(page)).toHaveCount(teamChats().filter(c => c.is_starred).length);
  for (const id of [already, ...ids]) expect(mock.org(TEAM_ORG).chats.get(id).is_starred).toBe(false);
});

test('80. a chat that could not be pinned is reported', async ({ page }) => {
  const ids = [12, 13].map(n => chatId(n));
  mock.fail({ method: 'PUT', path: ids[0], status: 500, times: 2 });
  await check(page, ids[0]);
  await action(page, 'pin').click();
  await expect(problem(page)).toContainText('1 chat wasn’t pinned. claude.ai answered 500');
  await expect(row(page, ids[0]).locator('.star')).toHaveCount(0);

  await check(page, ids[1]);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('1 chat pinned.');
  await expect(problem(page)).toHaveCount(1); // about the first, until that's pinned or the problem dismissed
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).not.toContainText('1 chat pinned.');
  await expect(problem(page)).toContainText('1 chat wasn’t pinned. claude.ai answered 500');
  await selectFailed(page, 1);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('1 chat pinned.');
  await expect(problem(page)).toHaveCount(0);
});

// Kept in claude.ai's sidebar settings, unlike a chat's pin.
test('81. pin and unpin threads', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const [plans, draft, old] = ['Compare', 'Draft', 'Old'].map(name => threadNamed(CHANNEL.research, name));
  const pin = t => `${CHANNEL.research}:thread:${t.id}`;
  await row(page, plans.id).click({ button: 'right' });
  await menuItem(page, 'Pin').click(); // the first pin: claude.ai has no entry for them yet
  await expect(row(page, plans.id).locator('.star')).toBeVisible();
  expect(mock.setting(PINS)).toMatchObject({ state: { starredIds: [pin(plans)] }, version: 0 });

  mock.changeSetting(PINS, { starredIds: ['chan_other:thread:cmsg_other', pin(plans)] });
  await selectChats(page, [plans.id, draft.id, old.id]);
  await action(page, 'pin').click();
  await expect(pinsShown(page)).toHaveCount(3);
  await expect(page.locator('#modal')).toBeHidden();
  await expect(page.locator('#count')).toHaveText(''); // the one that was pinned already leaves the selection too
  expect(mock.setting(PINS).state.starredIds.toSorted()).toEqual(['chan_other:thread:cmsg_other', ...[plans, draft, old].map(pin)].toSorted());

  await selectChats(page, [plans.id, draft.id]);
  await expect(action(page, 'pin')).toHaveText('Unpin');
  await action(page, 'pin').click();
  await expect(pinsShown(page)).toHaveCount(1);
  expect(mock.setting(PINS).state.starredIds).toEqual(['chan_other:thread:cmsg_other', pin(old)]);
  await page.locator('#reload').click(); // and it's still so when read again
  await expect(row(page, old.id).locator('.star')).toBeVisible();
});

// ---------------------------------------------------------------- reading state and the More button

const calls = () => mock.writes().map(w => [w.method, w.path.split('/').slice(-2).join('/'), w.body]);
const dot = (page, id) => row(page, id).locator('.dot');

async function more(page, name) {
  await action(page, 'more').click();
  await menuItem(page, name).click();
}

test('82. mark one chat as unread and read again', async ({ page }) => {
  const id = chatId(12);
  await expect(page.locator('.row .dot')).toHaveCount(0);
  await expect(action(page, 'more')).toBeHidden();
  await check(page, id);
  await more(page, 'Mark as unread');
  await expect(dot(page, id)).toBeVisible();
  await expect(page.locator('#modal')).toBeHidden(); // nothing to confirm or close
  await page.locator('#reload').click(); // and claude.ai's list agrees
  await expect(dot(page, id)).toBeVisible();
  await row(page, id).click({ button: 'right' });
  await menuItem(page, 'Mark as read').click();
  await expect(dot(page, id)).toHaveCount(0);
  expect(calls()).toEqual([['POST', `${id}/read_state`, { state: 'unread' }], ['POST', `${id}/read_state`, { state: 'read' }]]);
});

test('83. a chat pinned just now is not shown as unread', async ({ page }) => {
  const id = chatId(12);
  mock.org(TEAM_ORG).chats.get(id).updated_at = new Date().toISOString(); // as pinning and moving do
  await page.locator('#reload').click();
  await expect(page.locator('.row').first()).toHaveAttribute('data-id', id);
  await expect(page.locator('.row .dot')).toHaveCount(0);
});

test('84. mark a selection as unread, leaving out chats that cannot be marked', async ({ page }) => {
  const never = chatId(NEVER_ANSWERED);
  await row(page, never).click({ button: 'right' });
  await expect(menuItem(page, 'Mark as unread')).toBeDisabled();
  await page.keyboard.press('Escape');

  const ids = [12, 13].map(n => chatId(n));
  await selectChats(page, [...ids, never]);
  await more(page, 'Mark as unread');
  await expect(line(page)).toContainText('2 chats marked as unread.');
  await expect(page.locator('.row .dot')).toHaveCount(2);
  expect(calls().map(([, path]) => path).sort()).toEqual(ids.map(id => `${id}/read_state`).sort());

  await selectChats(page, ids);
  await more(page, 'Mark as read'); // all that can be marked are unread
  await expect(line(page)).toContainText('2 chats marked as read.');
  await expect(page.locator('.row .dot')).toHaveCount(0);
});

test('85. mark threads as unread', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const [plans, draft, old] = ['Compare', 'Draft', 'Old'].map(name => threadNamed(CHANNEL.research, name));
  await row(page, plans.id).click({ button: 'right' });
  await menuItem(page, 'Mark as unread').click();
  await expect(dot(page, plans.id)).toBeVisible();
  const [write] = mock.writes();
  expect([write.method, write.path]).toEqual(['POST', `/v1/code/channels/${CHANNEL.research}/mark_read`]);
  expect(write.body).toEqual({ thread_id: plans.id, last_read_message_id: plans.id, allow_rewind: true });
  await row(page, plans.id).click({ button: 'right' });
  await menuItem(page, 'Mark as read').click();
  await expect(dot(page, plans.id)).toHaveCount(0);
  expect(mock.writes().at(-1).body).toEqual({ thread_id: plans.id });

  await selectChats(page, [old.id, draft.id]); // Draft has no replies, so it can't be unread
  await more(page, 'Mark as unread');
  await expect(line(page)).toContainText('1 thread marked as unread.');
  await expect(problem(page)).toContainText("1 thread wasn’t marked as unread. claude.ai didn't mark this thread.");
  await seeWhy(page, "Draft the schedule claude.ai didn't mark this thread.");
  await expect(dot(page, old.id)).toBeVisible();
  await selectFailed(page, 1);
});

test('86. the More button opens the menu for the whole selection', async ({ page }) => {
  await selectChats(page, [12, 13].map(n => chatId(n)));
  await action(page, 'more').focus();
  await page.keyboard.press('Enter');
  await expect(menu(page).locator('.mhead')).toHaveText('2 selected chats');
  await expect(menuItem(page, 'Move to…')).toBeFocused();
  const box = await menu(page).boundingBox();
  const btn = await action(page, 'more').boundingBox();
  expect(Math.abs(box.y - (btn.y + btn.height))).toBeLessThan(10);
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  expect(mock.writes()).toEqual([]);
});

// ---------------------------------------------------------------- archiving chats

test('87. archive chats', async ({ page }) => {
  const ids = [12, 13].map(n => chatId(n));
  await row(page, ids[0]).locator('.t').click();
  await expect(page.locator('#preview')).toBeVisible();
  await selectChats(page, ids);
  await action(page, 'archive').click();
  await expect(dialog(page).locator('h2')).toHaveText('Archive 2 chats?');
  await expect(dialog(page)).toContainText('Your library');
  await page.locator('#modal [data-d=cancel]').click();
  expect(mock.writes()).toEqual([]);

  await action(page, 'archive').click();
  await confirm(page).click();
  await expect(line(page)).toContainText('2 chats archived.');
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT - 2);
  await expect(page.locator('#preview')).toBeHidden();
  await expect(page.locator('#count')).toHaveText('');
  expect(calls().sort()).toEqual(ids.map(id => ['PUT', `chat_conversations/${id}`, { is_archived: true }]).sort());
  expect(ids.every(id => mock.org(TEAM_ORG).chats.get(id).archived)).toBe(true); // archived, not deleted
});

test('88. a chat that could not be archived can be selected again, and threads have no archive', async ({ page }) => {
  const ids = [12, 13].map(n => chatId(n));
  mock.fail({ method: 'PUT', path: ids[0], status: 500 });
  await selectChats(page, ids);
  await row(page, ids[0]).click({ button: 'right' });
  await menuItem(page, 'Archive 2 chats…').click();
  await confirm(page).click();
  await expect(line(page)).toContainText('1 chat archived.');
  await expect(problem(page)).toContainText('1 chat wasn’t archived. claude.ai answered 500');
  await selectFailed(page, 1);
  await openChannel(page, CHANNEL.research);
  await check(page, threadNamed(CHANNEL.research, 'Compare').id);
  await expect(action(page, 'delete')).toBeVisible();
  await expect(action(page, 'archive')).toBeHidden();
});

// ---------------------------------------------------------------- sections of claude.ai's sidebar

const sidebar = () => mock.setting(SIDEBAR).state;
const starredNow = id => mock.org(TEAM_ORG).chats.get(id).is_starred;
const sectionNav = (page, name) => page.locator('#side .nav[data-view^="cg-"]', { hasText: name });
const starPuts = () => mock.writes().filter(w => w.method === 'PUT' && w.body.is_starred !== undefined).map(w => [w.path.split('/').pop(), w.body.is_starred]);

// Move the chats to a section, new or not, by typing its name in the picker.
async function intoSection(page, ids, name) {
  await selectChats(page, ids);
  await action(page, 'move').click();
  await moveTo(page).fill(name);
  await picker(page).locator('.op', { hasText: name }).filter({ hasNotText: 'New project' }).click();
}

test('89. move chats into a new section, then another, then out', async ({ page }) => {
  const ids = [12, 13].map(n => chatId(n));
  const before = mock.setting(SIDEBAR);
  const others = mock.org(TEAM_ORG).settings.entries['ccd/dframe-starred-code'];
  await expect(page.locator('#side')).not.toContainText('Sections');
  await intoSection(page, ids, 'Taxes');
  await expect(line(page)).toContainText('2 chats moved to “Taxes”.');
  await expect(page.locator('#count')).toHaveText('');
  await expect(sectionNav(page, 'Taxes').locator('.nc')).toHaveText('2');
  await expect(row(page, ids[0]).locator('.sec')).toHaveText('Taxes');
  // As claude.ai stores it: the chats are starred, noted as starred by filing, and not shown as pinned.
  const [group] = sidebar().customGroups;
  expect(group).toEqual({ id: expect.stringMatching(/^cg-[0-9a-f-]{36}$/), name: 'Taxes', mode: 'cowork' });
  const keys = ids.map(id => `chat:${id}`);
  expect(sidebar().customGroupAssignments).toEqual({ [keys[0]]: group.id, [keys[1]]: group.id });
  expect(sidebar().customGroupOrder[group.id].toSorted()).toEqual(keys);
  expect(sidebar().customGroupFilingStars.toSorted()).toEqual(keys);
  expect(ids.map(starredNow)).toEqual([true, true]);
  await expect(row(page, ids[0]).locator('.star')).toHaveCount(0);
  // Everything else in the settings is as it was.
  const { customGroups, customGroupAssignments, customGroupOrder, customGroupFilingStars, ...rest } = sidebar();
  expect({ ...rest, customGroups: [], customGroupAssignments: {}, customGroupOrder: {} }).toEqual(before.state);
  expect(mock.setting(SIDEBAR).version).toBe(before.version);
  expect(mock.org(TEAM_ORG).settings.entries['ccd/dframe-starred-code']).toBe(others);

  await sectionNav(page, 'Taxes').click();
  await expect(page.locator('.row')).toHaveCount(2);
  mock.log.length = 0;
  await intoSection(page, [ids[0]], 'House');
  await expect(line(page)).toContainText('1 chat moved to “House”.');
  expect(starPuts()).toEqual([]); // starred already
  await expect(page.locator('.row')).toHaveCount(1);
  expect(sidebar().customGroupOrder).toEqual({ [group.id]: [keys[1]], [sidebar().customGroups[1].id]: [keys[0]] });

  await nav(page, 'all').click();
  await selectChats(page, ids);
  await more(page, 'Remove from section');
  await expect(line(page)).toContainText('2 chats taken out of their sections.');
  expect(starPuts().sort()).toEqual(ids.map(id => [id, false]).sort());
  expect(sidebar()).toMatchObject({ customGroupAssignments: {}, customGroupOrder: {}, customGroupFilingStars: [] });
  expect(sidebar().customGroups).toHaveLength(2); // the sections stay
  await expect(sectionNav(page, 'Taxes').locator('.nc')).toHaveText('0');
});

test('90. drag chats onto a section', async ({ page }) => {
  const [a, b] = [12, 13].map(n => chatId(n));
  await intoSection(page, [a], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await dismiss(page);
  await row(page, b).dragTo(sectionNav(page, 'Taxes'));
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  mock.log.length = 0;
  await row(page, a).dragTo(sectionNav(page, 'Taxes')); // already there
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes()).toEqual([]);
});

test('91. a chat is pinned or in a section, not both', async ({ page }) => {
  const pinned = ordered(c => c.is_starred)[0].uuid;
  await intoSection(page, [pinned], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await expect(row(page, pinned).locator('.star')).toHaveCount(0);
  expect(sidebar().customGroupFilingStars).toEqual([]); // it was starred before

  await row(page, pinned).click({ button: 'right' });
  await menuItem(page, 'Pin').click();
  await expect(row(page, pinned).locator('.star')).toBeVisible();
  await expect(row(page, pinned).locator('.sec')).toHaveCount(0);
  expect(sidebar().customGroupAssignments).toEqual({});
  expect(starredNow(pinned)).toBe(true);

  await intoSection(page, [pinned], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await selectChats(page, [pinned, chatId(12)]);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('2 chats pinned.');
  expect(sidebar().customGroupAssignments).toEqual({});
  await expect(row(page, pinned).locator('.star')).toBeVisible();
});

test('92. a change made meanwhile in claude.ai is kept', async ({ page }) => {
  mock.delay({ method: 'PUT', path: 'user_settings', ms: 400 });
  await intoSection(page, [chatId(12)], 'Taxes');
  await expect.poll(() => mock.writes().filter(w => w.path.endsWith('user_settings')).length, { intervals: [20] }).toBe(1);
  mock.changeSetting(SIDEBAR, { recentsStatusFilter: 'all', customGroups: [{ id: 'cg-other', name: 'From claude.ai' }], customGroupAssignments: { 'chat:other': 'cg-other' } });
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  expect(mock.writes().filter(w => w.path.endsWith('user_settings')).map(w => w.status)).toEqual([412, 200]);
  expect(sidebar().recentsStatusFilter).toBe('all');
  expect(sidebar().customGroups.map(g => g.name)).toEqual(['From claude.ai', 'Taxes']);
  expect(sidebar().customGroupAssignments['chat:other']).toBe('cg-other');
});

test('93. when the sidebar cannot be saved, nothing changes', async ({ page }) => {
  mock.fail({ method: 'PUT', path: 'user_settings', status: 500 });
  const before = mock.setting(SIDEBAR);
  await intoSection(page, [chatId(12), chatId(13)], 'Taxes');
  await expect(problem(page)).toContainText('Moving 2 chats to “Taxes” didn’t work. claude.ai answered 500');
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.setting(SIDEBAR)).toEqual(before);
  expect([12, 13].map(n => starredNow(chatId(n)))).toEqual([false, false]);
  await selectFailed(page, 2);
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).toContainText('2 chats moved to “Taxes”.');
  await expect(problem(page)).toHaveCount(0);
});

test('94. a chat that could not be starred stays out of the section', async ({ page }) => {
  const ids = [12, 13].map(n => chatId(n));
  mock.fail({ method: 'PUT', path: ids[0], status: 500 });
  await intoSection(page, ids, 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await expect(problem(page)).toContainText('1 chat wasn’t moved to “Taxes”. claude.ai answered 500');
  expect(Object.keys(sidebar().customGroupAssignments)).toEqual([`chat:${ids[1]}`]);
});

test('95. sections of the Code sidebar are left alone', async ({ page }) => {
  mock.changeSetting(SIDEBAR, { customGroups: [{ id: 'cg-code', name: 'Repos', mode: 'code' }, { id: 'cg-chat', name: 'Shared one' }], customGroupAssignments: { 'code:s1': 'cg-code' }, customGroupOrder: { 'cg-code': ['code:s1'] } });
  await page.locator('#reload').click();
  await expect(sectionNav(page, 'Shared one')).toBeVisible();
  await expect(page.locator('#side')).not.toContainText('Repos');
  await intoSection(page, [chatId(12)], 'Shared one');
  await expect(line(page)).toContainText('1 chat moved to “Shared one”.');
  expect(sidebar().customGroups).toHaveLength(2);
  expect(sidebar().customGroupAssignments).toEqual({ 'code:s1': 'cg-code', [`chat:${chatId(12)}`]: 'cg-chat' });
  expect(sidebar().customGroupOrder['cg-code']).toEqual(['code:s1']);
});

test('96. without readable sidebar settings, only sections are off', async ({ page }) => {
  mock.fail({ method: 'GET', path: 'user_settings', status: 500 });
  await page.locator('#reload').click();
  await expect(page.locator('.navnote')).toContainText("Couldn't load the sections of claude.ai's sidebar.");
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  await row(page, chatId(12)).click({ button: 'right' });
  await menuItem(page, 'Move to…').click();
  await expect(picker(page).locator('p', { hasText: 'Sections can’t be picked.' })).toContainText("The sidebar settings couldn't be read.");
  await expect(picker(page).locator('.oh')).toHaveText(['Projects']);
  await moveTo(page).fill('Zzz');
  await expect(picker(page).locator('.op')).toHaveText([/^New project “Zzz”/]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await row(page, chatId(12)).click({ button: 'right' });
  await menuItem(page, 'Pin').click();
  await expect(row(page, chatId(12)).locator('.star')).toBeVisible();

  await page.locator('#org').selectOption(PERSONAL_ORG); // never had settings saved
  await loaded(page, 3);
  await expect(page.locator('.navnote')).toHaveCount(0);
  await page.locator('.row').first().click({ button: 'right' });
  await menuItem(page, 'Move to…').click();
  await expect(picker(page).locator('p', { hasText: 'Sections can’t be picked.' })).toContainText(/Make a section in claude\.ai once/);
  await expect(picker(page).locator('.oh', { hasText: 'Sections' })).toHaveCount(0);
});

test('97. a thread that could not be pinned is reported', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  const plans = threadNamed(CHANNEL.research, 'Compare');
  mock.fail({ method: 'PUT', path: 'user_settings', status: 500 });
  await check(page, plans.id);
  await action(page, 'pin').click();
  await expect(problem(page)).toContainText('Pinning 1 thread didn’t work. claude.ai answered 500');
  await expect(pinsShown(page)).toHaveCount(0);
  await selectFailed(page, 1);

  mock.fail({ method: 'GET', path: 'user_settings', status: 500 });
  await page.locator('#reload').click();
  await expect(page.locator('.navnote')).toBeVisible();
  await expect(page.locator('#count')).toHaveText('1 selected');
  await expect(action(page, 'pin')).toBeDisabled();
});

// ---------------------------------------------------------------- artifacts

const artifacts = () => mock.org(TEAM_ORG).artifacts;
const rowTitles = page => page.locator('.row .t').evaluateAll(els => els.map(e => e.textContent.replace(/^★/, '')));

async function openArtifacts(page, view = 'artifacts') {
  await artifactTab(page).click();
  await nav(page, view).click();
  await expect(page.locator('.row .c-type').first()).toBeVisible();
}

// The chats' places, which the sidebar shows on their own tab.
async function openAllChats(page) {
  await chatTab(page).click();
  await nav(page, 'all').click();
}

test('98. list artifacts by type', async ({ page }) => {
  await artifactTab(page).click();
  await expect(nav(page, 'artifacts').locator('.nc')).toHaveText('7');
  await expect(page.locator('#side .nav[data-view^="artifacts:type:"] .nl')).toHaveText(['Docs', 'Pages', 'Sheets', 'Slides', 'Whiteboard']);
  await openArtifacts(page);
  // Last opened or changed first.
  const titles = ['Site visit notes', 'Kitchen budget', 'Floor plan ideas', 'Launch deck', 'Tile calculator', 'Untitled artifact', 'Paint colors'];
  expect(await rowTitles(page)).toEqual(titles);
  await expect(row(page, ARTIFACT.budget).locator('.c-type, .place .pl, .c-open')).toHaveText(['Sheets', '', 'Anyone']);
  await expect(row(page, ARTIFACT.deck).locator('.c-type, .place .pl, .c-open')).toHaveText(['Slides', '', 'Organization']);
  await expect(row(page, ARTIFACT.tiles).locator('.c-type, .place .pl, .c-open')).toHaveText(['Pages', 'House / Kitchen', '']);

  await openArtifacts(page, `artifacts:type:${TYPE.docs}`);
  expect(await rowTitles(page)).toEqual(['Site visit notes', 'Paint colors']);
  await openArtifacts(page, 'artifacts:type:page');
  expect(await rowTitles(page)).toEqual(['Tile calculator', 'Untitled artifact']);
  expect(mock.writes()).toEqual([]);
});

test('99. search, age and sort work on artifacts, and each list keeps its own selection', async ({ page }) => {
  await check(page, chatId(12));
  await openArtifacts(page);
  await expect(page.locator('#count')).toHaveText('');
  await page.locator('#q').fill('plan');
  expect(await rowTitles(page)).toEqual(['Floor plan ideas']);
  await page.locator('#q').fill('nothing like it');
  await expect(page.locator('#list')).toContainText('No artifacts match.');
  await page.locator('#q').fill('');
  await page.locator('#sort').selectOption('title');
  expect((await rowTitles(page))[0]).toBe('Floor plan ideas');
  await page.locator('#age').selectOption('180');
  await expect(page.locator('.row')).toHaveCount([...artifacts().values()].filter(a => Date.parse(a.last_viewed_at || a.updated_at) < Date.now() - 180 * DAY).length);
  await page.locator('#age').selectOption('0');

  await selectChats(page, [ARTIFACT.paint, ARTIFACT.deck]);
  await expect(page.locator('#count')).toHaveText('2 selected');
  for (const act of ['export', 'archive', 'resolve', 'reopen']) await expect(action(page, act)).toBeHidden();
  await action(page, 'move').click(); // folders only, no projects
  await expect(picker(page).locator('.oh')).toHaveText(['Take out', 'Folders']);
  await page.keyboard.press('Escape');
  await action(page, 'more').click();
  await expect(menuItem(page, 'Move to…')).toBeVisible();
  for (const name of ['Remove from project', 'Import into Cowork project…', 'Export…', 'Archive 2 chats…']) await expect(menuItem(page, name)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await openAllChats(page);
  await expect(page.locator('#count')).toHaveText('1 selected');
  await expect(action(page, 'move')).toBeVisible();
});

test('100. preview an artifact and open it from the menu', async ({ page }) => {
  await openArtifacts(page);
  await row(page, ARTIFACT.visit).locator('.t').click();
  await expect(page.locator('#preview')).toContainText('Site visit notes');
  await expect(page.locator('#preview')).toContainText('What we saw on <site>.');
  await expect(page.locator('#preview .phead')).toContainText('Docs');
  await expect(fact(page, 'Can open it')).toHaveText('Only you');
  await expect(fact(page, 'Created')).toBeVisible();
  for (const name of ['Project', 'Cowork']) await expect(fact(page, name)).toHaveCount(0);
  await expect(page.locator('#preview .picture')).toBeVisible();
  await row(page, ARTIFACT.untitled).locator('.t').click();
  await expect(page.locator('#preview')).toContainText('no picture');
  await row(page, ARTIFACT.budget).click({ button: 'right' });
  await expect(menu(page).locator('.mhead')).toHaveText('Kitchen budget');
  await expect(menuItem(page, 'Open in new tab')).toHaveAttribute('href', artifactPath(ARTIFACT.budget));
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Open in new tab ↗', 'Move to…', 'Add to project…', 'Rename…', 'Pin', 'Duplicate', 'Delete…']);
});

test('101. artifacts are read page by page', async ({ page }) => {
  mock.pageSize.artifacts = 3;
  await page.locator('#reload').click();
  await expect.poll(() => artifactLists('mine').map(e => e.query.page_token)).toEqual([undefined, undefined, '3', '6']);
  await openArtifacts(page);
  await expect(page.locator('.row')).toHaveCount(7);
});

test('102. artifacts that cannot be read leave the rest working', async ({ page }) => {
  mock.fail({ method: 'GET', path: '/api/frame/artifacts', status: 404, body: { error: 'not found' } });
  await page.locator('#reload').click();
  await artifactTab(page).click();
  await expect(page.locator('.navnote')).toContainText("Couldn't load artifacts.");
  await chatTab(page).click();
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  await page.locator('#reload').click();
  await loaded(page);
  await artifactTab(page).click();
  await expect(page.locator('.navnote')).toHaveCount(0);

  // The last doc is gone, so its entry goes too.
  await openArtifacts(page, `artifacts:type:${TYPE.sheets}`);
  artifacts().delete(ARTIFACT.budget);
  await page.locator('#reload').click();
  await expect(nav(page, `artifacts:type:${TYPE.sheets}`)).toHaveCount(0);
  await expect(page.locator('.row')).toHaveCount(6);
  await page.locator('#org').selectOption(PERSONAL_ORG);
  await loaded(page, 3);
  await artifactTab(page).click();
  await expect(nav(page, 'artifacts').locator('.nc')).toHaveText('0');
});

// The changes made to artifacts, without the common start of their paths.
const frameWrites = () => mock.writes().map(w => [w.method, w.path.replace('/api/frame/', ''), ...(w.body === undefined ? [] : [w.body])]);

test('103. rename an artifact', async ({ page }) => {
  await openArtifacts(page);
  await row(page, ARTIFACT.visit).locator('.t').click();
  await check(page, ARTIFACT.visit);
  await fromMore(page, 'Rename…'); // beside the preview there's no room for its button
  await expect(dialog(page).locator('h2')).toHaveText('Rename artifact');
  await page.locator('[data-f=name]').fill('Second visit');
  await confirm(page).click();
  await expect(row(page, ARTIFACT.visit)).toContainText('Second visit');
  await expect(page.locator('#preview')).toContainText('Second visit');
  expect(frameWrites()).toEqual([['POST', `retitle/${ARTIFACT.visit}`, { title: 'Second visit' }]]);

  mock.fail({ method: 'POST', path: 'retitle', status: 403, body: { error: 'no', reason: 'content_refused' } });
  await fromMore(page, 'Rename…');
  await page.locator('[data-f=name]').fill('Third visit');
  await confirm(page).click();
  await expect(problem(page)).toContainText('1 artifact wasn’t renamed to “Third visit”. claude.ai refused: ask Claude to update it with the new name instead.');
  await expect(row(page, ARTIFACT.visit)).toContainText('Second visit');
});

test('104. pin and unpin artifacts', async ({ page }) => {
  await artifactTab(page).click();
  await expect(nav(page, 'artifacts:pinned').locator('.nc')).toHaveText('1');
  await openArtifacts(page);
  await expect(row(page, ARTIFACT.ideas).locator('.star')).toBeVisible();
  await selectChats(page, [ARTIFACT.ideas, ARTIFACT.paint, ARTIFACT.tiles]);
  await expect(action(page, 'pin')).toHaveText('Pin');
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('2 artifacts pinned.');
  expect(frameWrites().sort()).toEqual([['POST', `favorite/${ARTIFACT.paint}`], ['POST', `favorite/${ARTIFACT.tiles}`]]);
  await openArtifacts(page, 'artifacts:pinned');
  await expect(page.locator('.row')).toHaveCount(3);

  await row(page, ARTIFACT.ideas).click({ button: 'right' });
  await menuItem(page, 'Unpin').click();
  await expect(page.locator('.row')).toHaveCount(2);
  expect(artifacts().get(ARTIFACT.ideas).starred).toBe(false);
  expect(teamChats().filter(c => c.is_starred)).toHaveLength(Math.floor(TEAM_CHAT_COUNT / 25)); // chats keep their pins
});

test('105. duplicate artifacts', async ({ page }) => {
  await openArtifacts(page);
  await selectChats(page, [ARTIFACT.visit, ARTIFACT.budget]);
  mock.fail({ method: 'POST', path: `duplicate/${ARTIFACT.budget}`, status: 403, body: { error: 'no', reason: 'something_new' } });
  await action(page, 'duplicate').click();
  await expect(line(page)).toContainText('1 artifact duplicated.');
  await expect(problem(page)).toContainText('1 artifact wasn’t duplicated. claude.ai refused: something_new.');
  await seeWhy(page, 'Kitchen budget claude.ai refused: something_new.');
  await expect(page.locator('.row')).toHaveCount(8);
  await expect(page.locator('.row', { hasText: 'Site visit notes (Copy)' })).toBeVisible();
  await selectFailed(page, 1);
});

test('106. delete artifacts for good', async ({ page }) => {
  await openArtifacts(page);
  await row(page, ARTIFACT.budget).locator('.t').click();
  await selectChats(page, [ARTIFACT.budget, ARTIFACT.paint]);
  await action(page, 'delete').click();
  await expect(dialog(page).locator('h2')).toHaveText('Delete 2 artifacts?');
  await expect(dialog(page)).toContainText('This can’t be undone.');
  await expect(dialog(page)).toContainText('save a copy first');
  await expect(page.locator('[data-f=sharedwarn]')).toContainText('1 of these artifacts is shared');
  await expect(dialog(page).locator('.titles li')).toHaveText([/^Kitchen budget Sheets, \S/, /^Paint colors Docs, House, \S/]);
  await page.locator('#modal [data-d=cancel]').click();
  expect(mock.writes()).toEqual([]);

  artifacts().delete(ARTIFACT.paint); // deleted meanwhile in claude.ai
  await action(page, 'delete').click();
  await confirm(page).click();
  await expect(line(page)).toContainText('2 artifacts deleted.');
  await expect(page.locator('.row')).toHaveCount(5);
  await expect(page.locator('#preview')).toBeHidden();
  await expect(page.locator('#count')).toHaveText('');
  expect(frameWrites()).toEqual([['DELETE', ARTIFACT.budget], ['DELETE', ARTIFACT.paint]]);
});

test('107. where Trash is on, deleted artifacts go there', async ({ page }) => {
  mock.org(TEAM_ORG).trash.on = true;
  await openArtifacts(page);
  await row(page, ARTIFACT.tiles).click({ button: 'right' });
  await menuItem(page, 'Delete…').click();
  await expect(dialog(page)).toContainText('deletes it for good after 14 days');
  await expect(dialog(page)).not.toContainText('can’t be undone');
  await expect(page.locator('[data-f=sharedwarn]')).toHaveCount(0);
  await expect(confirm(page)).toHaveText('Move 1 artifact to Trash');
  await confirm(page).click();
  await expect(line(page)).toContainText('1 artifact moved to claude.ai’s Trash.');
  expect(frameWrites()).toEqual([['POST', `trash/artifacts/${ARTIFACT.tiles}`]]);
  expect(mock.org(TEAM_ORG).trash.artifacts).toHaveLength(1);
});

test('108. nothing is deleted while Trash cannot be read', async ({ page }) => {
  await openArtifacts(page);
  await check(page, ARTIFACT.tiles);
  mock.fail({ method: 'GET', path: '/api/frame/trash', status: 500 });
  await action(page, 'delete').click();
  await expect(page.locator('#banner')).toContainText('claude.ai answered 500');
  await expect(page.locator('#modal')).toBeHidden();

  // Trash turned off between reading it and deleting: never falls back to deleting for good.
  mock.org(TEAM_ORG).trash.on = true;
  await action(page, 'delete').click();
  await expect(confirm(page)).toHaveText('Move 1 artifact to Trash');
  mock.fail({ method: 'POST', path: 'trash/artifacts', status: 409, body: { error: 'off', reason: 'trash_off' } });
  await confirm(page).click();
  await expect(problem(page)).toContainText('1 artifact wasn’t moved to claude.ai’s Trash. claude.ai refused: trash_off.');
  expect(deletes()).toEqual([]);
  expect(artifacts().has(ARTIFACT.tiles)).toBe(true);
});

test('109. make a new artifact', async ({ page }) => {
  await openChannel(page, CHANNEL.research);
  await artifactTab(page).click();
  await page.getByRole('button', { name: 'New artifact' }).click();
  await expect(page.locator('label.pick')).toHaveText(['Docs', 'Sheets', 'Slides', 'Whiteboard']); // no Widgets, as in claude.ai's menu
  await expect(confirm(page)).toBeDisabled();
  await page.locator('[data-f=name]').fill('Garden sketch');
  await expect(confirm(page)).toBeDisabled();
  await page.locator('label.pick', { hasText: 'Whiteboard' }).locator('input').check();
  await confirm(page).click();
  await expect(page.locator('#preview h2')).toHaveText('Garden sketch');
  await expect(page.locator('#preview .phead')).toContainText('Whiteboard');
  await expect(fact(page, 'Can open it')).toHaveText('Only you');
  await expect(page.locator('.row')).toHaveCount(8);
  await expect(nav(page, `artifacts:type:${TYPE.whiteboard}`).locator('.nc')).toHaveText('2');
  expect(frameWrites()).toEqual([['POST', `types/${TYPE.whiteboard}/create`, { title: 'Garden sketch' }]]);

  // From a type's own list, that type is chosen already.
  await openArtifacts(page, `artifacts:type:${TYPE.docs}`);
  await page.getByRole('button', { name: 'New artifact' }).click();
  await expect(page.locator('label.pick', { hasText: 'Docs' }).locator('input')).toBeChecked();
  mock.fail({ method: 'POST', path: '/create', status: 400, body: { error: 'bad', reason: 'title_invalid' } });
  await page.locator('[data-f=name]').fill('x');
  await confirm(page).click();
  await expect(page.locator('#banner')).toContainText('that title can’t be used');
  await expect(page.locator('#modal')).toBeHidden();
});

const folders = () => mock.org(TEAM_ORG).folders;
const folderView = id => `artifacts:folder:${id}`;
const moves = () => frameWrites().filter(w => w[1] === 'folders/moves').map(w => w[2]);

test('110. browse artifact folders', async ({ page }) => {
  await artifactTab(page).click();
  const entries = page.locator('#side .nav[data-view^="artifacts:folder:"]');
  await expect(entries.locator('.nl')).toHaveText(['House', 'House / Kitchen', 'Team plans']);
  await expect(entries.locator('.nc')).toHaveText(['1', '1', '0']);
  await expect(mark(nav(page, folderView(FOLDER.team)), 'Shared')).toBeVisible();
  await openArtifacts(page, folderView(FOLDER.kitchen));
  expect(await rowTitles(page)).toEqual(['Tile calculator']);
  await expect(page.locator('#q')).toHaveAttribute('placeholder', 'Search titles in House / Kitchen');
  await expect(page.locator('#allLabel')).toHaveText('Select all 1');
  await page.locator('#placeacts').click();
  await expect(menuItem(page, 'Open in claude.ai')).toHaveAttribute('href', `/artifacts?folder=${FOLDER.kitchen}`);
  await page.keyboard.press('Escape');
  await nav(page, folderView(FOLDER.team)).click();
  await expect(page.locator('#list')).toHaveText('No artifacts here.');
  await page.locator('#placeacts').click();
  await expect(menuItem(page, 'Delete folder…')).toBeDisabled();
  await expect(menuItem(page, 'Delete folder…')).toHaveAttribute('title', /shared/);
  await page.keyboard.press('Escape');
  await nav(page, folderView(FOLDER.house)).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Open in claude.ai ↗', 'Rename…', 'Delete folder…']);

  // An account without folders shows none of this.
  await page.keyboard.press('Escape');
  mock.org(PERSONAL_ORG).artifacts.set(ARTIFACT.visit, mock.org(TEAM_ORG).artifacts.get(ARTIFACT.visit)); // one to tick
  await page.locator('#org').selectOption(PERSONAL_ORG);
  await loaded(page, 3);
  await openArtifacts(page);
  await expect(page.locator('#side .navhead', { hasText: 'Folders' })).toHaveCount(0);
  await expect(page.locator('#side .nav[data-view^="artifacts:folder:"], #side .nav[data-view="artifacts:none"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New folder' })).toHaveCount(0);
  await check(page, ARTIFACT.visit);
  await expect(action(page, 'delete')).toBeVisible();
  await expect(action(page, 'move')).toBeHidden();
  expect(mock.writes()).toEqual([]);
});

test('111. move artifacts to a folder and out again', async ({ page }) => {
  await openArtifacts(page);
  await selectChats(page, [ARTIFACT.visit, ARTIFACT.tiles, ARTIFACT.paint]);
  await action(page, 'move').click();
  await expect(picker(page).locator('.op')).toHaveText(['No folder', 'House', 'House / Kitchen']); // not the shared one
  await expect(picker(page)).toContainText('Shared folders aren’t listed');
  expect(mock.writes()).toEqual([]); // nothing moves until a place is picked
  await picker(page).locator('.op', { hasText: 'Kitchen' }).click();
  await expect(line(page)).toContainText('2 artifacts moved to “House / Kitchen”. 1 artifact was already there.');
  expect(moves().sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { kind: 'frame', id: ARTIFACT.visit, to: FOLDER.kitchen, from: null },
    { kind: 'frame', id: ARTIFACT.paint, to: FOLDER.kitchen, from: FOLDER.house },
  ]);
  await expect(row(page, ARTIFACT.visit).locator('.c-type, .place .pl')).toHaveText(['Docs', 'House / Kitchen']);

  // Taking one out works at once too.
  await row(page, ARTIFACT.visit).locator('.t').click();
  await expect(fact(page, 'Folder')).toHaveText('House / Kitchen');
  await row(page, ARTIFACT.visit).click({ button: 'right' });
  await menuItem(page, 'Remove from folder').click();
  await expect(line(page)).toContainText('1 artifact taken out of its folder.');
  await expect(row(page, ARTIFACT.visit).locator('.c-type, .place .pl')).toHaveText(['Docs', '']);
  await expect(fact(page, 'Folder')).toHaveText('None');
  expect(artifacts().get(ARTIFACT.visit).folder).toBe(null);
});

test('112. move artifacts to a new folder', async ({ page }) => {
  await openArtifacts(page);
  await selectChats(page, [ARTIFACT.visit, ARTIFACT.budget]);
  mock.fail({ method: 'POST', path: 'folders/moves', status: 409, body: { error: 'no', reason: 'move_preview_required' } });
  await action(page, 'move').click();
  await moveTo(page).fill('Garden');
  await picker(page).locator('.op', { hasText: 'New folder “Garden”' }).click();
  await expect(line(page)).toContainText('1 artifact moved to “Garden”.');
  await expect(problem(page)).toContainText('the move changes who can open it, so move it in claude.ai');
  const garden = [...folders().values()].find(f => f.name === 'Garden');
  await expect(nav(page, folderView(garden.id)).locator('.nc')).toHaveText('1');
  await selectFailed(page, 1);
});

test('113. drag artifacts onto a folder', async ({ page }) => {
  await openArtifacts(page);
  await selectChats(page, [ARTIFACT.visit, ARTIFACT.budget]);
  await row(page, ARTIFACT.visit).dragTo(nav(page, folderView(FOLDER.house)));
  await expect(line(page)).toContainText('2 artifacts moved to “House”.');
  // Nothing happens on a shared folder, a type, or the folder it's in. Projects aren't there to drop on.
  for (const view of [PROJECT.private, CHANNEL.research]) await expect(nav(page, view)).toHaveCount(0);
  for (const view of [folderView(FOLDER.team), `artifacts:type:${TYPE.docs}`, folderView(FOLDER.house)]) {
    await row(page, ARTIFACT.paint).dragTo(nav(page, view));
  }
  await openAllChats(page);
  await expect(nav(page, folderView(FOLDER.house))).toHaveCount(0); // nor can a chat go to a folder
  await expect(page.locator('#modal')).toBeHidden();
  expect(mock.writes()).toHaveLength(2);
});

test('114. make and rename folders', async ({ page }) => {
  await artifactTab(page).click();
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.locator('[data-f=name]').fill('Attic');
  await confirm(page).click();
  await expect(page.locator('#side .nav[data-view^="artifacts:folder:"] .nl')).toHaveText(['Attic', 'House', 'House / Kitchen', 'Team plans']);

  await openArtifacts(page, folderView(FOLDER.house));
  await fromPlace(page, 'Rename…');
  await page.locator('[data-f=name]').fill('Home');
  await confirm(page).click();
  await expect(page.locator('#q')).toHaveAttribute('placeholder', 'Search titles in Home');
  await expect(nav(page, folderView(FOLDER.kitchen)).locator('.nl')).toHaveText('Home / Kitchen');
  expect(mock.writes().at(-1).headers).toEqual({ 'if-match': '1' });

  folders().get(FOLDER.house).etag++; // changed meanwhile in claude.ai
  await fromPlace(page, 'Rename…');
  await page.locator('[data-f=name]').fill('Our house');
  await confirm(page).click();
  await expect(page.locator('#banner')).toContainText('the folder changed meanwhile; reload and try again');
  expect(folders().get(FOLDER.house).name).toBe('Home');
});

test('115. deleting a folder keeps what is in it', async ({ page }) => {
  await openArtifacts(page, folderView(FOLDER.kitchen));
  await fromPlace(page, 'Delete folder…');
  await expect(dialog(page).locator('h2')).toHaveText('Delete folder “House / Kitchen”?');
  await expect(dialog(page)).toContainText('Nothing in it is deleted: claude.ai moves its 1 artifact to “House”.');
  await page.locator('#modal [data-d=cancel]').click();
  expect(mock.writes()).toEqual([]);
  await fromPlace(page, 'Delete folder…');
  await confirm(page).click();
  await expect(nav(page, folderView(FOLDER.kitchen))).toHaveCount(0);
  await expect(nav(page, 'artifacts')).toHaveClass(/on/);
  await expect(page.locator('.row')).toHaveCount(7);
  await expect(nav(page, folderView(FOLDER.house)).locator('.nc')).toHaveText('2');
  expect(mock.writes().map(w => [w.method, w.path, w.query.contents])).toEqual([['DELETE', `/api/frame/folders/${FOLDER.kitchen}`, 'up']]);

  await nav(page, folderView(FOLDER.house)).click({ button: 'right' });
  await menuItem(page, 'Delete folder…').click();
  await expect(dialog(page)).toContainText('claude.ai moves its 2 artifacts out of the folder.');
  await confirm(page).click();
  await expect(nav(page, folderView(FOLDER.house))).toHaveCount(0);
  await expect(page.locator('.row')).toHaveCount(7);
});

// ---------------------------------------------------------------- the projects of artifacts

const projectTags = (page, id) => row(page, id).locator('.c-proj .pl span');
const fileLists = () => mock.log.filter(e => e.path.endsWith('/files:list'));

test('116. artifacts show the projects they are in', async ({ page }) => {
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.paint)).toHaveText(['Research notes']); // from the project's files
  await expect(projectTags(page, ARTIFACT.deck)).toHaveText(['Team launch']); // from a thread
  await expect(projectTags(page, ARTIFACT.ideas)).toHaveText(['Research notes', 'Field Management app']); // from a thread and a chat
  await expect(projectTags(page, ARTIFACT.ideas).first()).toHaveAttribute('title', 'Cowork project');
  await expect(projectTags(page, ARTIFACT.ideas).last()).toHaveAttribute('title', 'Project');
  await expect(projectTags(page, ARTIFACT.visit)).toHaveCount(0);
  await expect(page.locator('.navnote')).toHaveCount(0);
  await row(page, ARTIFACT.ideas).locator('.t').click();
  await expect(page.locator('#preview .phead')).toContainText('Whiteboard');
  await expect(fact(page, 'Can open it')).toHaveText('Only you');
  await expect(fact(page, 'Cowork')).toHaveText('Research notes');
  await expect(fact(page, 'Project')).toHaveText('Field Management app');
  await expect(fact(page, 'Created')).toBeVisible();
  await expect.poll(() => fileLists().map(e => e.body)).toEqual(Object.values(CHANNEL).map(() => ({ recursive: true, limit: 500 })));
  expect(mock.writes()).toEqual([]);

  // Out of the project, the chat no longer links the artifact to it.
  await openAllChats(page);
  await check(page, chatId(ARTIFACT_CHAT));
  await fromMore(page, 'Remove from project');
  await expect(line(page)).toContainText('1 chat taken out of its project.');
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.ideas)).toHaveText(['Research notes']);
});

test('117. projects appear on artifacts already showing, once read', async ({ page }) => {
  await expect.poll(() => fileLists().length).toBe(3);
  mock.delay({ method: 'POST', path: `${CHANNEL.research}/files:list`, ms: 1500 });
  await page.locator('#reload').click();
  await openArtifacts(page);
  await row(page, ARTIFACT.paint).locator('.t').click();
  await check(page, ARTIFACT.paint);
  await expect(page.locator('#preview .phead')).toContainText('Docs');
  await expect(fact(page, 'Can open it')).toHaveText('Only you');
  await expect(fact(page, 'Folder')).toHaveText('House');
  await expect(fact(page, 'Cowork')).toHaveCount(0);
  await expect(projectTags(page, ARTIFACT.paint)).toHaveCount(0);
  await expect(projectTags(page, ARTIFACT.paint)).toHaveText(['Research notes']);
  await expect(fact(page, 'Cowork')).toHaveText('Research notes');
  await expect(fact(page, 'Folder')).toHaveText('House');
  await expect(row(page, ARTIFACT.paint).locator('input')).toBeChecked();
});

test('118. long lists of project files are read page by page', async ({ page }) => {
  await expect.poll(() => fileLists().length).toBe(3);
  mock.log.length = 0;
  mock.pageSize.files = 1;
  await page.locator('#reload').click();
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.paint)).toHaveText(['Research notes']);
  expect(fileLists().filter(e => e.path.includes(CHANNEL.research)).map(e => e.body.cursor)).toEqual([undefined, '1']);
});

test('119. the sidebar says when a Cowork project could not be read', async ({ page }) => {
  await expect.poll(() => fileLists().length).toBe(3);
  mock.fail({ method: 'POST', path: `${CHANNEL.research}/files:list`, status: 500 });
  mock.fail({ method: 'GET', path: `${CHANNEL.team}/threads`, status: 500 });
  await page.locator('#reload').click();
  await artifactTab(page).click();
  await expect(page.locator('.navnote')).toHaveText("Couldn't read all of 2 Cowork projects, so some artifacts may not show their project.");
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.ideas)).toHaveCount(2); // the threads of Research notes were read
  await expect(projectTags(page, ARTIFACT.paint)).toHaveCount(0);
  await chatTab(page).click();
  await openChannel(page, CHANNEL.team); // opening it reads its threads again
  await openArtifacts(page);
  await expect(page.locator('.navnote')).toContainText('all of 1 Cowork project,');
  await expect(projectTags(page, ARTIFACT.deck)).toHaveText(['Team launch']);
  await page.locator('#reload').click();
  await expect(projectTags(page, ARTIFACT.paint)).toHaveText(['Research notes']);
  await expect(page.locator('.navnote')).toHaveCount(0);
});

// ---------------------------------------------------------------- hiding what's shared

const hideShared = page => page.getByRole('checkbox', { name: 'Hide shared' });
const openView = page => page.locator('#side .nav.on');

test('120. hide shared projects, folders and artifacts', async ({ page }) => {
  // Private, but in a shared folder, so others can open it.
  artifacts().get(ARTIFACT.tiles).folder = FOLDER.team;
  await page.locator('#reload').click();
  await openArtifacts(page);
  await expect(nav(page, folderView(FOLDER.team)).locator('.nc')).toHaveText('1');
  await expect(mark(page.locator('#side'), 'Shared')).toHaveCount(1);
  await selectChats(page, [ARTIFACT.budget, ARTIFACT.paint]);
  await hideShared(page).check();
  expect(await rowTitles(page)).toEqual(['Site visit notes', 'Floor plan ideas', 'Untitled artifact', 'Paint colors']);
  await expect(page.locator('#count')).toHaveText('2 selected (1 not shown)');
  await expect(nav(page, 'artifacts').locator('.nc')).toHaveText('4');
  await expect(page.locator('#side .nav[data-view^="artifacts:type:"] .nl')).toHaveText(['Docs', 'Pages', 'Whiteboard']);
  await expect(page.locator('#side .nav[data-view^="artifacts:folder:"] .nl')).toHaveText(['House', 'House / Kitchen']);
  await expect(mark(page.locator('#side'), 'Shared')).toHaveCount(0);

  // The person's own chats stay, and the pickers leave out what's hidden.
  await openAllChats(page);
  for (const id of [PROJECT.shared, CHANNEL.team]) await expect(nav(page, id)).toHaveCount(0);
  for (const id of [PROJECT.private, PROJECT.archived, CHANNEL.research, CHANNEL.archived]) await expect(nav(page, id)).toBeVisible();
  await expect(mark(page.locator('#side'), 'Shared')).toHaveCount(0);
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  await check(page, importable()[0].uuid);
  await action(page, 'move').click();
  await expect(picker(page).locator('.op')).toHaveText(['Field Management app']);
  await moveTo(page).fill('Zzz');
  await expect(picker(page).locator('.op', { hasText: 'New project “Zzz”' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await fromMore(page, 'Import into Cowork project…');
  await expect(page.locator('label.pick .pn')).toHaveText(['Research notes']);
  await page.keyboard.press('Escape');

  await hideShared(page).uncheck();
  for (const id of [PROJECT.shared, CHANNEL.team]) await expect(nav(page, id)).toBeVisible();
  await artifactTab(page).click();
  await expect(nav(page, folderView(FOLDER.team))).toBeVisible();
  await expect(nav(page, 'artifacts').locator('.nc')).toHaveText('7');
  expect(mock.writes().filter(w => !w.path.endsWith('/thread_import_check'))).toEqual([]);
});

test('121. hiding what is open shows the full list', async ({ page }) => {
  for (const [view, list] of [
    [PROJECT.shared, 'all'], [CHANNEL.team, 'all'], [folderView(FOLDER.team), 'artifacts'], [`artifacts:type:${TYPE.sheets}`, 'artifacts'],
    [PROJECT.private, PROJECT.private], [`artifacts:type:${TYPE.docs}`, `artifacts:type:${TYPE.docs}`],
  ]) {
    await (view.startsWith('artifacts') ? artifactTab : chatTab)(page).click();
    await nav(page, view).click();
    await hideShared(page).check();
    await expect(openView(page)).toHaveAttribute('data-view', list);
    await expect(page.locator('#placeacts')).toBeVisible({ visible: list === PROJECT.private });
    await hideShared(page).uncheck();
  }
});

test('122. the setting is remembered, and hides new shared projects', async ({ page }) => {
  await hideShared(page).check();
  await page.reload();
  await page.getByRole('button', { name: 'Organize chats' }).click();
  await loaded(page);
  await expect(hideShared(page)).toBeChecked();
  await expect(nav(page, PROJECT.shared)).toHaveCount(0);

  await page.locator('[data-act=newproject]').click();
  await page.locator('[data-f=name]').fill('Open house');
  await page.locator('[data-f=private]').uncheck();
  await confirm(page).click();
  await expect(page.locator('#status')).toHaveText('Created “Open house”. It’s shared, so “Hide shared” leaves it out.');
  await expect(page.locator('#side')).not.toContainText('Open house');
  await hideShared(page).uncheck();
  await expect(page.locator('#side')).toContainText('Open house');
});

test('123. with every Cowork project hidden, a new one can still be made', async ({ page }) => {
  for (const id of [CHANNEL.research, CHANNEL.archived]) mock.org(TEAM_ORG).channels.get(id).members = 2;
  await page.locator('#reload').click();
  await expect(mark(nav(page, CHANNEL.research), 'Shared')).toBeVisible();
  await hideShared(page).check();
  await expect(page.locator(`#side .nav[data-view^="chan_"]`)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New Cowork project' })).toBeVisible();
  await check(page, importable()[0].uuid);
  await action(page, 'more').click();
  await expect(menuItem(page, 'Move to…')).toBeVisible();
  await expect(menuItem(page, 'Import into Cowork project…')).toHaveCount(0);
});

// ---------------------------------------------------------------- groups

const groupMenu = page => page.getByRole('combobox', { name: 'Group', exact: true });
const groupHeads = page => page.locator('.ghead');
// Each heading's name, what kind it is, and how many are in it.
const headCounts = page => groupHeads(page).evaluateAll(heads => heads.map(h => [...h.querySelectorAll('.gname, .tag, svg[role=img] title, .nc')].map(e => e.textContent).join('')));
// The list as [heading, titles] pairs.
const groupsShown = page => page.locator('.group').evaluateAll(groups => groups.map(g => [
  g.querySelector('.gname').textContent, [...g.querySelectorAll('.t')].map(t => t.textContent.replace(/^[●★]+/, '')),
]));
const linkFile = (channel, id) => mock.org(TEAM_ORG).channels.get(channel).files.push(`${id}.${id}.link`);

test('124. group artifacts by project', async ({ page }) => {
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.paint)).toHaveCount(1);
  await groupMenu(page).selectOption('project');
  const none = ['No project found', ['Site visit notes', 'Kitchen budget', 'Tile calculator', 'Untitled artifact']];
  expect(await groupsShown(page)).toEqual([
    ['Field Management app', ['Floor plan ideas']], ['Research notes', ['Floor plan ideas', 'Paint colors']], ['Team launch', ['Launch deck']], none,
  ]);
  await expect.poll(() => headCounts(page)).toEqual(['Field Management app1', 'Research notesCowork2', 'Team launchCowork1', 'No project found4']);

  // The sort order, search and sidebar entries work inside the groups.
  await page.locator('#sort').selectOption('oldest');
  expect((await groupsShown(page))[1]).toEqual(['Research notes', ['Paint colors', 'Floor plan ideas']]);
  await page.locator('#sort').selectOption('updated');
  await page.locator('#q').fill('co');
  expect(await groupsShown(page)).toEqual([['Research notes', ['Paint colors']]]);
  await page.locator('#q').fill('nothing like it');
  await expect(page.locator('#list')).toHaveText('No artifacts match. Search looks at titles, not at what’s in them.');
  await page.locator('#q').fill('');
  await openArtifacts(page, `artifacts:type:${TYPE.docs}`);
  expect(await groupsShown(page)).toEqual([['Research notes', ['Paint colors']], ['No project found', ['Site visit notes']]]);

  // Chats have a setting of their own, and each is remembered.
  await openAllChats(page);
  await expect(groupHeads(page)).toHaveCount(0);
  await expect(groupMenu(page)).toHaveValue('');
  await page.reload();
  await page.getByRole('button', { name: 'Organize chats' }).click();
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  await openArtifacts(page);
  await expect(groupMenu(page)).toHaveValue('project');
  await expect(groupHeads(page)).toHaveCount(4);
  await groupMenu(page).selectOption('');
  await expect(groupHeads(page)).toHaveCount(0);
  await expect(page.locator('.row')).toHaveCount(7);
  expect(mock.writes()).toEqual([]);
});

test('125. an artifact in several projects is listed under each, and counted once', async ({ page }) => {
  for (const channel of [CHANNEL.research, CHANNEL.team]) linkFile(channel, ARTIFACT.visit);
  await page.locator('#reload').click();
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.visit)).toHaveText(['Research notes', 'Team launch']);
  await groupMenu(page).selectOption('project');
  expect(await groupsShown(page)).toEqual([
    ['Field Management app', ['Floor plan ideas']], ['Research notes', ['Site visit notes', 'Floor plan ideas', 'Paint colors']],
    ['Team launch', ['Site visit notes', 'Launch deck']], ['No project found', ['Kitchen budget', 'Tile calculator', 'Untitled artifact']],
  ]);
  await expect(page.locator('#allLabel')).toHaveText('Select all 7');

  const visit = row(page, ARTIFACT.visit).locator('input');
  await visit.last().click();
  await expect(page.locator('#count')).toHaveText('1 selected');
  for (const box of await visit.all()) await expect(box).toBeChecked();
  // The range starts at the row that was clicked, not at the artifact's first one.
  await row(page, ARTIFACT.deck).locator('input').click({ modifiers: ['Shift'] });
  await expect(page.locator('#count')).toHaveText('2 selected');
  await visit.last().click({ modifiers: ['Shift'] });
  await expect(page.locator('#count')).toHaveText('');

  await page.locator('#all').check();
  await expect(page.locator('#count')).toHaveText('7 selected');
  await expect(page.locator('#all')).toBeChecked();
  await visit.first().click();
  await expect(page.locator('#count')).toHaveText('6 selected');
  await expect(page.locator('#all')).toHaveJSProperty('indeterminate', true);
  await row(page, ARTIFACT.visit).last().locator('.t').click();
  await expect(page.locator('.row.cur')).toHaveCount(2);
});

test('126. groups fill in as Cowork projects are read, but not during a drag', async ({ page }) => {
  await expect.poll(() => fileLists().length).toBe(3);
  await openArtifacts(page);
  await groupMenu(page).selectOption('project');
  mock.delay({ method: 'POST', path: `${CHANNEL.research}/files:list`, ms: 1500 });
  await page.locator('#reload').click();
  await expect.poll(() => fileLists().length).toBe(4); // under way, and slow to answer
  expect((await groupsShown(page)).at(-1)[1]).toContain('Paint colors');
  await row(page, ARTIFACT.paint).locator('input').focus();
  await row(page, ARTIFACT.paint).dispatchEvent('dragstart', { dataTransfer: await page.evaluateHandle(() => new DataTransfer()) });
  await expect(row(page, ARTIFACT.paint)).toHaveClass(/dragging/);
  await page.waitForTimeout(2000); // the answer is in by now
  expect((await groupsShown(page)).at(-1)[1]).toContain('Paint colors');
  await row(page, ARTIFACT.paint).dispatchEvent('dragend');
  await expect.poll(async () => (await groupsShown(page)).find(g => g[0] === 'Research notes')[1]).toEqual(['Floor plan ideas', 'Paint colors']);
  await expect(row(page, ARTIFACT.paint).locator('input')).toBeFocused();
});

// ---------------------------------------------------------------- artifacts others shared

const artifactLists = rel => mock.log.filter(e => e.path === '/api/frame/artifacts' && e.query.rel === rel);

async function openShared(page, view) {
  shareWithMe(mock.org(TEAM_ORG));
  await artifactTab(page).click();
  await page.locator('#reload').click();
  await expect(nav(page, 'artifacts:shared')).toBeVisible();
  await openArtifacts(page, view);
}

test('127. list artifacts others shared, to view only', async ({ page }) => {
  await artifactTab(page).click();
  await expect(nav(page, 'artifacts')).toBeVisible();
  await expect(nav(page, 'artifacts:shared')).toHaveCount(0); // nothing is shared yet
  await openShared(page);
  await expect(nav(page, 'artifacts').locator('.nc')).toHaveText('10');
  await expect(nav(page, `artifacts:type:${TYPE.docs}`).locator('.nc')).toHaveText('3');
  await expect(row(page, THEIRS.crew).locator('.c-type, .c-open')).toHaveText(['Sheets', 'From Zoe Third']);

  // They can't be selected, one by one, in a range or all at once.
  await expect(row(page, THEIRS.safety).locator('input')).toHaveCount(0);
  await row(page, THEIRS.safety).locator('.t').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('#count')).toHaveText('');
  await expect(page.locator('#allLabel')).toHaveText('Select all 7 of yours');
  await row(page, ARTIFACT.visit).locator('input').click();
  await row(page, ARTIFACT.paint).locator('input').click({ modifiers: ['Shift'] });
  await expect(page.locator('#count')).toHaveText('7 selected');
  await expect(page.locator('#all')).toBeChecked();
  await expect(row(page, THEIRS.crew)).toHaveAttribute('draggable', 'false');

  await row(page, THEIRS.safety).locator('.t').click();
  await expect(page.locator('#preview .phead')).toContainText('Docs');
  await expect(fact(page, 'From')).toHaveText('Another Person');
  await expect(fact(page, 'Can open it')).toHaveText('Specific people');
  await expect(fact(page, 'Created')).toBeVisible();
  await expect(page.locator('#preview').getByRole('button', { name: 'Rename' })).toHaveCount(0);
  await row(page, THEIRS.safety).click({ button: 'right' });
  await expect(page.locator('#menu [role=menuitem]')).toHaveText(['Open in new tab ↗']);
  await page.keyboard.press('Escape');

  await openArtifacts(page, 'artifacts:shared');
  expect(await rowTitles(page)).toEqual(['Safety checklist', 'Crew schedule', 'Open day poster']);
  await expect(row(page, THEIRS.poster).locator('.c-type, .c-open')).toHaveText(['Pages', 'From someone else']);
  await expect(page.locator('#allLabel')).toHaveText('View only');
  await hideShared(page).check();
  await expect(openView(page)).toHaveAttribute('data-view', 'artifacts');
  await expect(nav(page, 'artifacts:shared')).toHaveCount(0);
  await expect(page.locator('.row')).toHaveCount(5);
  expect(mock.writes()).toEqual([]);
});

test('128. artifacts others shared are read page by page, and apart from the person\'s own', async ({ page }) => {
  mock.pageSize.artifacts = 2;
  mock.log.length = 0;
  await openShared(page, 'artifacts:shared');
  await expect(page.locator('.row')).toHaveCount(3);
  expect(artifactLists('shared').map(e => e.query.page_token)).toEqual([undefined, '2']);

  mock.org(TEAM_ORG).sharedArtifacts = null; // claude.ai answers with an error
  await page.locator('#reload').click();
  await expect(page.locator('.navnote')).toContainText("Couldn't load the artifacts others shared with you.");
  await expect(openView(page)).toHaveAttribute('data-view', 'artifacts');
  await expect(page.locator('.row')).toHaveCount(7);
});

const group = (page, name) => page.locator('.group').filter({ has: page.locator('.gname', { hasText: new RegExp(`^${name}$`) }) });
const heading = (page, name) => group(page, name).locator('.ghead button');
const headings = page => page.locator('.gname').allTextContents();

test('129. collapse and expand groups', async ({ page }) => {
  await openArtifacts(page);
  await expect(page.locator('#foldall')).toBeHidden();
  await groupMenu(page).selectOption('project');
  await expect(projectTags(page, ARTIFACT.paint)).toHaveText(['Research notes']);
  await check(page, ARTIFACT.paint);

  await heading(page, 'Research notes').click();
  await expect(heading(page, 'Research notes')).toHaveAttribute('aria-expanded', 'false');
  await expect(heading(page, 'Research notes')).toBeFocused();
  await expect.poll(() => headCounts(page)).toEqual(['Field Management app1', 'Research notesCowork2', 'Team launchCowork1', 'No project found4']);
  await expect(row(page, ARTIFACT.paint)).toHaveCount(0);
  await expect(row(page, ARTIFACT.ideas)).toHaveCount(1); // still in its other project

  // What a closed group holds isn't shown, so "Select all" leaves it alone.
  await expect(page.locator('#count')).toHaveText('1 selected (1 not shown)');
  await clearSelection(page);
  await expect(page.locator('#allLabel')).toHaveText('Select all 6');
  await page.locator('#back').click();
  await page.locator('#all').check();
  await expect(page.locator('#count')).toHaveText('7 selected (1 not shown)');
  await page.locator('#all').uncheck();
  await expect(page.locator('#count')).toHaveText('1 selected (1 not shown)');

  // It stays closed in the other artifact lists, and the keyboard opens it.
  await openArtifacts(page, `artifacts:type:${TYPE.docs}`);
  await expect(page.locator('.row')).toHaveCount(1);
  await heading(page, 'Research notes').press('Enter');
  await expect(row(page, ARTIFACT.paint).locator('input')).toBeChecked();

  await openArtifacts(page);
  await expect(page.locator('#foldall')).toBeHidden(); // not while something is ticked
  await clearSelection(page);
  await page.locator('#foldall').click();
  await expect(page.locator('.row')).toHaveCount(0);
  await expect(groupHeads(page)).toHaveCount(4);
  await expect(page.locator('#allLabel')).toHaveText('Select all 0');
  await expect(page.locator('#all')).not.toBeChecked();
  await heading(page, 'Team launch').click();
  await expect(page.locator('#foldall')).toHaveText('Close all groups');
  await page.locator('#foldall').click();
  await expect(page.locator('#foldall')).toHaveText('Open all groups');
  await page.locator('#foldall').click();
  await expect(page.locator('.row')).toHaveCount(8);

  await groupMenu(page).selectOption('type'); // another grouping has groups of its own
  await expect(page.locator('#foldall')).toHaveText('Close all groups');
});

test('130. closing a group from further down keeps its heading in view', async ({ page }) => {
  await groupMenu(page).selectOption('project');
  expect(await headings(page)).toEqual(['Contracts', 'Field Management app', 'Old archived project', 'No project']);
  await expect(page.locator('.row')).toHaveCount(TEAM_CHAT_COUNT);
  const list = page.locator('#list');
  await list.evaluate(el => { el.scrollTop = 1200; });
  const top = async name => Math.round((await group(page, name).boundingBox()).y - (await list.boundingBox()).y);
  expect(await top('Field Management app')).toBeLessThan(0);
  await expect(heading(page, 'Field Management app')).toBeInViewport(); // its heading sticks to the top
  // Clicked where it is. A locator's click would scroll the list by a few pixels first.
  const at = await heading(page, 'Field Management app').boundingBox();
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  expect(await top('Field Management app')).toBeCloseTo(0);
  await expect(heading(page, 'Field Management app')).toBeInViewport();
  await expect(heading(page, 'Old archived project')).toBeInViewport();
});

test.describe('groups by time', () => {
  test.use({ timezoneId: 'America/Chicago', locale: 'en-US' });
  const NOW = '2026-12-15T12:00:00-06:00';

  test('131. group chats and artifacts by time', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await openArtifacts(page);
    await groupMenu(page).selectOption('used');
    const recent = [['Yesterday', ['Site visit notes']], ['Previous 7 days', ['Kitchen budget']], ['Previous 30 days', ['Floor plan ideas', 'Launch deck']]];
    const months = [['October 2026', ['Tile calculator', 'Untitled artifact']], ['May 2026', ['Paint colors']]];
    expect(await groupsShown(page)).toEqual([...recent, ...months]);
    await page.locator('#sort').selectOption('oldest'); // the oldest group comes first too
    expect(await headings(page)).toEqual([...recent, ...months].map(g => g[0]).reverse());
    await page.locator('#sort').selectOption('updated');

    await openAllChats(page);
    for (const [by, field] of [['used', 'updated_at'], ['created', 'created_at']]) {
      await groupMenu(page).selectOption(by);
      const expected = new Map();
      for (const c of teamChats().sort((a, b) => b[field].localeCompare(a[field]))) {
        const day = new Date(c[field]).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }); // 2026-12-15
        const name = day >= '2026-12-15' ? 'Today' : day === '2026-12-14' ? 'Yesterday' : day >= '2026-12-08' ? 'Previous 7 days' : day >= '2026-11-15' ? 'Previous 30 days'
          : new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        expected.set(name, (expected.get(name) || 0) + 1);
      }
      expect([...expected.keys()]).toContain('November 2026'); // its first half; the rest is in the previous 30 days
      expect((await groupsShown(page)).map(([name, titles]) => [name, titles.length])).toEqual([...expected]);
    }
  });
});

test('132. group chats by section', async ({ page }) => {
  for (const [ns, name] of [[[12, 13], 'Work'], [[14], 'Garden']]) {
    await intoSection(page, ns.map(n => chatId(n)), name);
    await expect(line(page)).toContainText(`moved to “${name}”.`);
  }
  await nav(page, 'all').click();
  await groupMenu(page).selectOption('section');
  expect(await headings(page)).toEqual(['Work', 'Garden', 'No section']); // as in claude.ai's sidebar
  await expect(group(page, 'Work').locator('.row')).toHaveCount(2);
  await expect(group(page, 'No section').locator('.row')).toHaveCount(TEAM_CHAT_COUNT - 3);
});

const nameLookups = () => mock.log.filter(e => e.path.endsWith('/members/display_info'));

test('133. group threads by status and by who started them', async ({ page }) => {
  const start = (name, id) => Object.assign(threadNamed(CHANNEL.research, name).messages[0], { author_account_id: id });
  start('Draft', memberId(1));
  start('Old', memberId(2));
  await openChannel(page, CHANNEL.research);
  await expect(groupMenu(page).locator('option')).toHaveText(['No groups', 'By last used', 'By date created', 'By status', 'By who started it']);
  await groupMenu(page).selectOption('status');
  expect(await groupsShown(page)).toEqual([
    ['Needs input', ['Compare floor plans']], ['Working', ['Draft the schedule']], ['Idle', ['Summarize the site visit']], ['Resolved', ['Old vendor list']],
  ]);
  expect(nameLookups()).toEqual([]); // names are read only when they're needed
  await groupMenu(page).selectOption('person');
  await expect.poll(() => groupsShown(page)).toEqual([
    ['You', ['Compare floor plans', 'Summarize the site visit']], ['Another Person', ['Draft the schedule']], ['Zoe Third', ['Old vendor list']],
  ]);
  expect(nameLookups()).toHaveLength(1);

  // Without names, the other members share a group. Claude has its own.
  start('Compare', undefined);
  mock.fail({ method: 'GET', path: '/members/display_info', status: 403 });
  await page.locator('#reload').click();
  await expect.poll(() => groupsShown(page)).toEqual([
    ['You', ['Summarize the site visit']], ['Another member', ['Draft the schedule', 'Old vendor list']], ['Claude', ['Compare floor plans']],
  ]);
  await expect(page.locator('#banner')).toBeHidden();
  await openArtifacts(page);
  await expect(groupMenu(page)).toHaveValue('');
});

test('134. group artifacts by who shared them, who can open them, type and folder', async ({ page }) => {
  artifacts().get(ARTIFACT.tiles).folder = FOLDER.team; // private, but in a shared folder
  await openShared(page);
  await groupMenu(page).selectOption('person');
  const mine = ['Site visit notes', 'Floor plan ideas', 'Untitled artifact', 'Paint colors'];
  expect(await groupsShown(page)).toEqual([
    ['Another Person', ['Safety checklist']], ['Zoe Third', ['Crew schedule']], ['Someone else', ['Open day poster']],
    ['You', ['Kitchen budget', 'Launch deck', 'Tile calculator']], ['Not shared', mine],
  ]);
  await groupMenu(page).selectOption('access');
  expect(await groupsShown(page)).toEqual([
    ['Anyone with the link', ['Kitchen budget', 'Open day poster']], ['Your organization', ['Crew schedule', 'Launch deck']],
    ['Specific people', ['Safety checklist']], ['People who can open its folder', ['Tile calculator']], ['Only you', mine],
  ]);
  mock.org(TEAM_ORG).sharedArtifacts.get(THEIRS.safety).audience = undefined; // claude.ai doesn't say
  await page.locator('#reload').click();
  await expect.poll(() => headings(page)).toEqual(['Anyone with the link', 'Your organization', 'People who can open its folder', 'Shared', 'Only you']);
  await expect(row(page, THEIRS.safety).locator('.c-open')).toHaveText('From Another Person');
  await groupMenu(page).selectOption('type');
  expect(await headings(page)).toEqual(['Docs', 'Pages', 'Sheets', 'Slides', 'Whiteboard']);
  await groupMenu(page).selectOption('folder');
  await expect.poll(() => headCounts(page)).toEqual(['House1', 'Team plansShared1', 'No folder8']);
  await hideShared(page).check();
  await groupMenu(page).selectOption('person');
  expect(await groupsShown(page)).toEqual([['Not shared', mine]]);
  expect(mock.writes()).toEqual([]);
});

// ---------------------------------------------------------------- undo, the line and the keyboard

const undoButton = page => line(page).locator('[data-act=undo]');
const option = (page, name) => picker(page).getByRole('option', { name });
const placed = id => mock.org(TEAM_ORG).chats.get(id).project_uuid || null;
const ticked = page => page.locator('.row.sel').evaluateAll(rows => rows.map(r => r.dataset.id).sort());
const moveCalls = () => moveManys().map(w => [w.body.project_uuid, [...w.body.conversation_uuids].sort()]);

test('135. undo puts moved chats back where each was, and ticks them again', async ({ page }) => {
  const [filed] = projectChats().map(c => c.uuid);
  const loose = projectless().slice(0, 2).map(c => c.uuid);
  const ids = [filed, ...loose].sort();
  await selectChats(page, ids);
  await action(page, 'move').click();
  await picker(page).getByRole('combobox').fill('Garden');
  await option(page, 'New project “Garden”').click();
  await expect(line(page)).toContainText('3 chats moved to “Garden”.');
  await expect(page.locator('#count')).toHaveText('');
  const [garden] = new Set(ids.map(placed));
  expect([PROJECT.private, null]).not.toContain(garden);
  mock.log.length = 0;

  await undoButton(page).click();
  await expect(line(page)).toContainText('3 chats moved back. The new project “Garden” stays.');
  expect(moveCalls()).toEqual(expect.arrayContaining([[PROJECT.private, [filed]], [null, loose.sort()]]));
  expect(ids.map(placed).filter(Boolean)).toEqual([PROJECT.private]);
  expect(await ticked(page)).toEqual(ids);
  await expect(undoButton(page)).toHaveCount(0); // nothing before it
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(100);
  expect(moveCalls()).toHaveLength(2);
});

test('136. undo goes back one change at a time, and leaves alone what moved since', async ({ page }) => {
  const [a, b] = projectless().slice(0, 2).map(c => c.uuid);
  await selectChats(page, [a, b]);
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('2 chats moved to “Field Management app”.');
  await row(page, a).locator('[data-act=place]').click();
  await picker(page).getByRole('combobox').fill('Spare');
  await option(page, 'New project “Spare”').click();
  await expect(line(page)).toContainText('1 chat moved to “Spare”.');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('1 chat moved back.');
  expect(placed(a)).toBe(PROJECT.private);

  // Chat b goes elsewhere in another tab, and the organizer finds out on a reload.
  mock.org(TEAM_ORG).chats.get(b).project_uuid = null;
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(row(page, b).locator('.pl')).toHaveText('');
  mock.log.length = 0;
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 chat moved back. 1 chat was left alone, because it has moved since.');
  expect(moveCalls()).toEqual([[null, [a]]]);
});

test('137. undo takes a chat back to its section and its pin', async ({ page }) => {
  const [a, b] = [12, 13].map(n => chatId(n));
  const pinned = ordered(c => c.is_starred)[0].uuid;
  await intoSection(page, [a, b], 'Taxes');
  await expect(line(page)).toContainText('2 chats moved to “Taxes”.');
  const filedState = sidebar();

  // Pinning takes a chat out of its section, and undoing that files it again.
  await check(page, a);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('1 chat pinned.');
  expect(sidebar().customGroupAssignments[`chat:${a}`]).toBeUndefined();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('1 chat moved back.');
  await expect(row(page, a).locator('.sec')).toHaveText('Taxes');
  expect(sidebar().customGroupAssignments).toEqual(filedState.customGroupAssignments);
  expect(starredNow(a)).toBe(true);

  // Filing a pinned chat and undoing that leaves it pinned.
  await clearSelection(page);
  await intoSection(page, [pinned], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await expect(row(page, pinned).locator('.star')).toHaveCount(0);
  await undoButton(page).click();
  await expect(row(page, pinned).locator('.star')).toHaveCount(1);
  expect(starredNow(pinned)).toBe(true);

  // Taking both out of the section unstars them, and undoing that stars them again.
  await clearSelection(page);
  await selectChats(page, [a, b]);
  await more(page, 'Remove from section');
  await expect(line(page)).toContainText('2 chats taken out of their sections.');
  expect([a, b].map(starredNow)).toEqual([false, false]);
  await undoButton(page).click();
  await expect(line(page)).toContainText('2 chats moved back.');
  expect([a, b].map(starredNow)).toEqual([true, true]);
  expect(sidebar().customGroupAssignments).toEqual(filedState.customGroupAssignments);
});

test('138. undo renames, marks, pins and folders too', async ({ page }) => {
  const id = chatId(12);
  const name = titleOf(mock.org(TEAM_ORG).chats.get(id));
  await check(page, id);
  await action(page, 'rename').click();
  await page.locator('[data-f=name]').fill('Taxes 2026');
  await confirm(page).click();
  await expect(line(page)).toContainText('1 chat renamed to “Taxes 2026”.');
  await undoButton(page).click();
  await expect(row(page, id).locator('.t')).toHaveText(name);
  expect(mock.org(TEAM_ORG).chats.get(id).name).toBe(name);

  await more(page, 'Mark as unread');
  await expect(line(page)).toContainText('1 chat marked as unread.');
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 chat marked as read.');
  await expect(row(page, id).locator('.dot')).toHaveCount(0);

  await openArtifacts(page);
  await check(page, ARTIFACT.tiles);
  await pickPlace(page, 'House');
  await expect(line(page)).toContainText('1 artifact moved to “House”.');
  await undoButton(page).click();
  await expect(placeOf(page, ARTIFACT.tiles)).toHaveText('House / Kitchen');
  expect(moves().map(m => [m.from, m.to])).toEqual([[FOLDER.kitchen, FOLDER.house], [FOLDER.house, FOLDER.kitchen]]);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('1 artifact pinned.');

  // Undo works from the other tab as well.
  await chatTab(page).click();
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 artifact unpinned.');
  expect(artifacts().get(ARTIFACT.tiles).starred).toBe(false);
});

test('139. changes wait for their turn while the person goes on', async ({ page }) => {
  const ids = projectless().slice(0, 5).map(c => c.uuid);
  mock.delay({ method: 'PUT', path: '/chat_conversations/', ms: 150 });
  await selectChats(page, ids.slice(0, 3));
  await action(page, 'archive').click();
  await confirm(page).click();
  await expect(line(page).locator('b')).toHaveText('Archiving 3 chats');
  await expect(page.locator('.row.going')).toHaveCount(3);
  await expect(page.locator('#count')).toHaveText('');
  await expect(page.locator('#reload')).toBeDisabled();

  await selectChats(page, ids.slice(3));
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('Next: Moving 2 chats to “Field Management app”');
  await expect(page.locator('.row.going')).toHaveCount(5);
  expect(moveManys()).toEqual([]); // not before the archiving is done
  await expect(line(page)).toContainText('2 chats moved to “Field Management app”.');
  await expect(page.locator('.row.going')).toHaveCount(0);
  await expect(chatTab(page)).toHaveText(`Chats ${TEAM_CHAT_COUNT - 3}`);
  await expect(page.locator('#reload')).toBeEnabled();

  // Undo reaches the move, then says that archiving has none.
  await undoButton(page).click();
  await expect(line(page)).toContainText('2 chats moved back.');
  await undoButton(page).click();
  await expect(line(page)).toContainText('Archiving isn’t undone from here.');
  expect(mock.writes().filter(w => w.body?.is_archived !== undefined)).toHaveLength(3);
  await line(page).getByRole('button', { name: 'Dismiss this message' }).click();
  await expect(line(page)).toBeEmpty();
});

test('140. undo right after a move undoes that move, not the one before', async ({ page }) => {
  const [a, b] = projectless().slice(0, 2).map(c => c.uuid);
  await check(page, a);
  await pickPlace(page, 'Field Management app');
  await expect(undoButton(page)).toBeVisible();
  mock.delay({ method: 'POST', path: 'move_many', ms: 200 });
  await check(page, b);
  await pickPlace(page, 'Field Management app');
  await page.keyboard.press('ControlOrMeta+z'); // the second move is still under way
  await expect(line(page)).toContainText('1 chat moved back.');
  expect([a, b].map(placed)).toEqual([PROJECT.private, null]);
});

test('141. stop leaves the rest as it was, and it can be tried again', async ({ page }) => {
  const ids = projectless().slice(0, 45).map(c => c.uuid);
  await nav(page, 'none').click();
  await selectChats(page, ids.slice(0, 1));
  await row(page, ids[44]).locator('input').click({ modifiers: ['Shift'] });
  await expect(page.locator('#count')).toHaveText('45 selected');
  mock.delay({ method: 'POST', path: 'move_many', ms: 600 });
  await pickPlace(page, 'Field Management app');
  await line(page).getByRole('button', { name: 'Stop' }).click();
  await expect(line(page)).toContainText('20 chats moved to “Field Management app”. Stopped: the other 25 are unchanged.');
  expect(moveManys()).toHaveLength(1);
  await expect(page.locator('#count')).toHaveText('25 selected');

  mock.fail({ method: 'POST', path: 'move_many', status: 500, times: 1 });
  await pickPlace(page, 'Field Management app');
  await expect(problem(page)).toContainText('20 chats weren’t moved to “Field Management app”.');
  await expect(line(page)).toContainText('5 chats moved to “Field Management app”.');
  await problem(page).getByRole('button', { name: 'See why' }).click();
  await expect(body(page).locator('li')).toHaveCount(20);
  await expect(body(page).locator('li').first()).toContainText('claude.ai answered 500');
  await finishDialog(page);
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).toContainText('20 chats moved to “Field Management app”.');
  await expect(problem(page)).toHaveCount(0);
  expect(ids.map(placed)).toEqual(ids.map(() => PROJECT.private));
});

test('142. failed chats are not added to a selection made meanwhile', async ({ page }) => {
  const [a, b] = projectless().slice(0, 2).map(c => c.uuid);
  mock.delay({ method: 'POST', path: 'move_many', ms: 600 });
  mock.org(TEAM_ORG).chats.delete(a); // in another tab
  await check(page, a);
  await pickPlace(page, 'Field Management app');
  await check(page, b);
  await expect(problem(page)).toContainText('1 chat wasn’t moved to “Field Management app”. claude.ai refused to move 1 chat.');
  expect(await ticked(page)).toEqual([b]);
});

test('143. sort chats with the keyboard alone', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await page.locator('#q').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, ids[0])).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('m');
  await expect(picker(page)).toContainText('Move 1 chat to');
  await page.keyboard.type('field');
  await page.keyboard.press('Enter');
  await expect(row(page, ids[1])).toHaveCount(0);
  await expect(row(page, ids[2])).toBeFocused(); // the row that took its place
  expect(moveCalls()).toEqual([[PROJECT.private, [ids[1]]]]);

  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+Space');
  expect(await ticked(page)).toEqual([ids[2], ids[3]].sort());
  await page.keyboard.press('m');
  await expect(picker(page)).toContainText('Move 2 chats to');
  await page.keyboard.press('Escape');
  await expect(picker(page)).toBeHidden();
  await expect(row(page, ids[3])).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#preview h2')).toHaveText(titleOf(mock.org(TEAM_ORG).chats.get(ids[3])));
  await page.keyboard.press('ArrowDown'); // the preview follows
  await expect(page.locator('#preview h2')).toHaveText(titleOf(mock.org(TEAM_ORG).chats.get(ids[4])));
  await page.keyboard.press('ControlOrMeta+z');
  await expect(row(page, ids[1])).toBeVisible();
  // In the search field those keys are for typing.
  await page.keyboard.press('/');
  await page.keyboard.type('m');
  await expect(page.locator('#q')).toHaveValue('m');
  await expect(picker(page)).toBeHidden();
});

test('144. the picker makes nothing out of a typo, and a shared project asks first', async ({ page }) => {
  const id = projectless()[0].uuid;
  await row(page, id).locator('[data-act=place]').click();
  await expect(option(page, 'No project')).toHaveCount(0); // it's in none
  await expect(option(page, 'Old archived project')).toHaveCount(0);
  const field = picker(page).getByRole('combobox');
  await field.fill('Fielt');
  await expect(picker(page).getByRole('option')).toHaveText(['New project “Fielt”Private', 'New section “Fielt”']);
  await page.keyboard.press('Enter');
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape'); // clears the search first
  await expect(field).toHaveValue('');

  await field.fill('contr');
  await page.keyboard.press('Enter');
  await expect(picker(page).locator('[data-f=sharedwarn]')).toContainText('Others in your organization may be able to see this chat');
  await expect(picker(page).getByRole('button', { name: 'Back' })).toBeFocused();
  await page.keyboard.press('Enter'); // a second Enter goes back, not ahead
  await expect(field).toBeFocused();
  expect(mock.writes()).toEqual([]);
  await page.keyboard.press('Enter');
  await picker(page).getByRole('button', { name: 'Move to shared project' }).click();
  await expect(row(page, id).locator('.pl')).toHaveText('Contracts');
  expect(moveCalls()).toEqual([[PROJECT.shared, [id]]]);

  await row(page, id).locator('[data-act=place]').click();
  await expect(option(page, 'Contracts')).toBeDisabled();
  await expect(option(page, 'Contracts')).toContainText('Already there');
  await option(page, 'No project').dblclick(); // the second click lands on nothing
  await expect(line(page)).toContainText('1 chat taken out of its project.');
  expect(placed(id)).toBe(null);
});

test('145. the list is checked once things are quiet, not while changes go on', async ({ page }) => {
  const [a, b] = projectless().slice(0, 2).map(c => c.uuid);
  mock.log.length = 0;
  await check(page, a);
  await pickPlace(page, 'Field Management app');
  await expect(row(page, a).locator('.pl')).toHaveText('Field Management app');
  await check(page, b);
  await pickPlace(page, 'Field Management app');
  await expect(row(page, b).locator('.pl')).toHaveText('Field Management app');
  expect(listGets()).toEqual([]);
  // Both are taken out again before the check, as if claude.ai hadn't moved them.
  for (const id of [a, b]) mock.org(TEAM_ORG).chats.get(id).project_uuid = null;
  await expect(problem(page)).toHaveText(/^2 chats didn’t move, according to claude\.ai’s list\./);
  expect(listGets()).toHaveLength(3);
  await expect(row(page, a).locator('.pl')).toHaveText('');
  await selectFailed(page, 2);
  expect(await ticked(page)).toEqual([a, b].sort());
  await problem(page).getByRole('button', { name: 'Dismiss this problem' }).click();
  await expect(problem(page)).toHaveCount(0);
});

test('146. a dialog waits for the line, and can be called off', async ({ page }) => {
  const ids = projectless().slice(0, 4).map(c => c.uuid);
  mock.delay({ method: 'PUT', path: '/chat_conversations/', ms: 400 });
  await selectChats(page, ids.slice(0, 3));
  await action(page, 'archive').click();
  await confirm(page).click();
  await check(page, ids[3]);
  await action(page, 'export').click();
  await confirm(page).click();
  await expect(dialog(page)).toContainText('Another change is still running.');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#modal')).toBeHidden();
  await action(page, 'export').click();
  const dl = page.waitForEvent('download');
  await confirm(page).click();
  await dl;
  await finishDialog(page);
  await expect(chatTab(page)).toHaveText(`Chats ${TEAM_CHAT_COUNT - 3}`);
  await expect(page.locator('#banner')).toBeHidden();
});

// ---------------------------------------------------------------- going through one by one

const passLink = page => page.locator('#onebyone');
const passHead = page => page.locator('#passbar');
const file = page => page.locator('#file');
const findPlace = page => file(page).getByRole('combobox');
const undoStep = page => file(page).getByRole('button', { name: 'Undo' });
const slot = (page, name) => file(page).getByRole('option', { name });
const keyOf = (page, name) => slot(page, name).locator('kbd').innerText();
const showing = page => page.locator('.row.cur').getAttribute('data-id');
// A press that soon after the last decision counts as meant for the item before.
const press = async (page, key) => { await page.waitForTimeout(320); await page.keyboard.press(key); };
const outcome = (page, id) => row(page, id).locator('.cell');

test('147. go through chats one by one with the keyboard', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await expect(passLink(page)).toHaveText('Go through one by one');
  await passLink(page).click();
  await expect(passHead(page)).toContainText(`1 of ${ids.length}`);
  await expect(page.locator('#preview h2')).toHaveText(titleOf(mock.org(TEAM_ORG).chats.get(ids[0])));
  await expect(page.locator('#preview .msg')).not.toHaveCount(0);
  await expect(findPlace(page)).toBeFocused();
  const field = await keyOf(page, 'Field Management app');

  await page.keyboard.press(field);
  await expect.poll(() => showing(page)).toBe(ids[1]);
  await expect(outcome(page, ids[0])).toHaveText('Field Management app');
  expect(placed(ids[0])).toBe(PROJECT.private);
  await press(page, '0');
  await expect(outcome(page, ids[1])).toHaveText('To archive');
  await press(page, 'ArrowRight');
  await expect(outcome(page, ids[2])).toHaveText('Left as it is');
  await expect(passHead(page)).toContainText('1 filed, 1 to archive at the end, 1 left as it is');
  await press(page, 'ArrowLeft'); // to look at the last one again, which decides nothing
  await expect.poll(() => showing(page)).toBe(ids[2]);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => showing(page)).toBe(ids[3]);
  await expect(passHead(page)).toContainText('1 filed, 1 to archive at the end, 1 left as it is');
  await expect(line(page)).toHaveText(/./); // kept for after
  await expect(line(page).locator('.lrow')).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(passHead(page)).toBeHidden();
  await expect(file(page)).toBeHidden();
  await expect(page.locator('#preview')).toBeHidden();
  await expect(line(page)).toContainText('1 chat filed. The one you marked is ticked: press Archive to archive it.');
  expect(await ticked(page)).toEqual([ids[1]]);
  expect(mock.writes()).toHaveLength(1); // the mark archives nothing by itself

  // It goes on where it stopped.
  await clearSelection(page);
  await expect(passLink(page)).toHaveText('Continue one by one');
  await passLink(page).click();
  await expect.poll(() => showing(page)).toBe(ids[3]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('1 chat moved back.');
  expect(placed(ids[0])).toBe(null);
  await passLink(page).click(); // what was put back comes up again
  await expect.poll(() => showing(page)).toBe(ids[0]);
});

test('148. undo in a pass takes back one decision at a time', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await passLink(page).click();
  const field = await keyOf(page, 'Field Management app');
  await expect(undoStep(page)).toBeDisabled();
  for (const key of [field, 'ArrowRight', field, '0']) await press(page, key);
  await expect.poll(() => showing(page)).toBe(ids[4]);
  await expect.poll(() => placed(ids[2])).toBe(PROJECT.private);

  await page.keyboard.press('ControlOrMeta+z'); // the mark
  await expect.poll(() => showing(page)).toBe(ids[3]);
  expect(placed(ids[2])).toBe(PROJECT.private);
  await undoStep(page).click(); // the second move
  await expect.poll(() => showing(page)).toBe(ids[2]);
  await expect.poll(() => placed(ids[2])).toBe(null);
  expect(placed(ids[0])).toBe(PROJECT.private);
  await expect(passHead(page)).toContainText('1 filed, 0 to archive at the end, 1 left as it is');
  await page.keyboard.press('ControlOrMeta+z'); // having left one
  await expect.poll(() => showing(page)).toBe(ids[1]);

  // The right key straight after undoing the wrong one waits for the chat to be back.
  mock.delay({ method: 'POST', path: 'move_many', ms: 400 });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => showing(page)).toBe(ids[0]);
  await page.keyboard.press(field);
  await expect.poll(() => showing(page)).toBe(ids[1]);
  await expect(outcome(page, ids[0])).toHaveText('Field Management app');
  expect(placed(ids[0])).toBe(PROJECT.private);
  expect(moveCalls().slice(-2)).toEqual([[null, [ids[0]]], [PROJECT.private, [ids[0]]]]);
  await expect(undoStep(page)).toBeEnabled();
});

test('149. a pass asks before a shared project', async ({ page }) => {
  await nav(page, 'none').click();
  const [id, next] = projectless().map(c => c.uuid);
  await passLink(page).click();
  const shared = file(page).locator('.op:has([role=img])');
  const name = await shared.locator('.cut').innerText();
  const key = await shared.locator('kbd').innerText();
  await page.keyboard.press(key);
  await expect(file(page).locator('[data-f=sharedwarn]')).toContainText('this chat');
  await expect(file(page).getByRole('button', { name: 'Back' })).toBeFocused();
  await page.keyboard.press(key); // the keys of the places are off
  await page.keyboard.press('Escape');
  await expect(findPlace(page)).toBeFocused();
  expect(await showing(page)).toBe(id);
  expect(moveCalls()).toEqual([]);
  await page.keyboard.press(key);
  await file(page).getByRole('button', { name: 'Move to shared project' }).click();
  await expect.poll(() => showing(page)).toBe(next);
  await expect(outcome(page, id)).toHaveText(name);
  expect(placed(id)).toBe(PROJECT.shared);
  await expect(findPlace(page)).toBeFocused();
});

test('150. find or make a place in a pass', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await passLink(page).click();
  await page.keyboard.type('zebra');
  await expect(slot(page, 'New project “zebra”')).toBeVisible();
  await page.keyboard.press('Enter'); // makes nothing out of a typo
  expect(await showing(page)).toBe(ids[0]);
  await page.keyboard.press('Escape');
  await expect(findPlace(page)).toHaveValue('');
  await page.keyboard.type('Garden 2');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => showing(page)).toBe(ids[1]);
  await expect(findPlace(page)).toHaveValue('');
  await expect(outcome(page, ids[0])).toHaveText('Garden 2');

  // It has a number from now on.
  await press(page, await keyOf(page, 'Garden 2'));
  await expect(outcome(page, ids[1])).toHaveText('Garden 2');
  expect(placed(ids[1])).toBe(placed(ids[0]));
  await page.keyboard.type('field');
  await page.keyboard.press('Enter');
  await expect(outcome(page, ids[2])).toHaveText('Field Management app');
  expect(placed(ids[2])).toBe(PROJECT.private);
  expect(mock.writes().filter(w => w.path.endsWith('/projects'))).toHaveLength(1);
});

test('151. making the same place twice in a row makes it once', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  mock.delay({ method: 'POST', path: '/projects', ms: 500 });
  await passLink(page).click();
  for (const id of ids.slice(0, 2)) {
    await expect.poll(() => showing(page)).toBe(id);
    await findPlace(page).fill('Garden');
    await slot(page, 'New project “Garden”').click();
  }
  await expect(outcome(page, ids[1])).toHaveText('Garden');
  expect(placed(ids[1])).toBe(placed(ids[0]));
  expect(mock.writes().filter(w => w.path.endsWith('/projects'))).toHaveLength(1);
});

test('152. a chat that fails to move in a pass says so and comes up again', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await passLink(page).click();
  const field = await keyOf(page, 'Field Management app');
  mock.fail({ method: 'POST', path: 'move_many', status: 500, times: 1 });
  await page.keyboard.press(field);
  await expect(outcome(page, ids[0])).toHaveText('Not moved');
  await expect(problem(page)).toContainText('1 chat wasn’t moved to “Field Management app”.');
  await expect(passHead(page)).toContainText('1 not moved');
  await press(page, field);
  await expect(outcome(page, ids[1])).toHaveText('Field Management app');

  // Undoing both leaves no trace, and doesn't touch what was moved before.
  await undoStep(page).click();
  await expect.poll(() => placed(ids[1])).toBe(null);
  await undoStep(page).click();
  await expect(problem(page)).toHaveCount(0);
  expect(moveCalls()).toHaveLength(3);

  mock.fail({ method: 'POST', path: 'move_many', status: 500, times: 1 });
  await press(page, field);
  await expect(outcome(page, ids[0])).toHaveText('Not moved');
  await page.keyboard.press('Escape');
  await expect(line(page)).toContainText('Nothing was changed.');
  await passLink(page).click();
  await expect.poll(() => showing(page)).toBe(ids[0]);
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => placed(ids[0])).toBe(PROJECT.private);
  await expect(problem(page)).toHaveCount(0);
  await expect(fact(page, 'Project')).toHaveText('Field Management app');
});

test('153. go through a selection, and keep what’s left of it', async ({ page }) => {
  const ids = ordered(() => true).slice(0, 6).filter(c => !c.project_uuid).slice(0, 3).map(c => c.uuid);
  expect(ids).toHaveLength(3);
  await selectChats(page, ids.toReversed());
  await action(page, 'pass').click();
  await expect(passHead(page)).toContainText('1 of 3');
  await expect(page.locator('.row')).toHaveCount(3);
  expect(await showing(page)).toBe(ids[0]); // in the order of the list
  const field = await keyOf(page, 'Field Management app');
  await page.keyboard.press(field);
  await expect.poll(() => showing(page)).toBe(ids[1]);
  await page.keyboard.press('Escape');
  await expect(line(page)).toContainText('1 chat filed.');
  expect(await ticked(page)).toEqual(ids.slice(1).sort());

  // The last one ends it. What's marked is all that's ticked then.
  await fromMore(page, 'Go through one by one');
  await expect(passHead(page)).toContainText('1 of 2');
  await press(page, '0');
  await press(page, field);
  await expect(passHead(page)).toBeHidden();
  await expect(line(page)).toContainText('1 chat filed. The one you marked is ticked');
  expect(await ticked(page)).toEqual([ids[1]]);
  await action(page, 'archive').click();
  await confirm(page).click();
  await expect(line(page)).toContainText('1 chat archived.');
});

test('154. a second press or click that comes too soon files nothing', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await passLink(page).click();
  const field = await keyOf(page, 'Field Management app');
  await page.keyboard.press(field);
  await page.keyboard.press(field);
  await expect.poll(() => placed(ids[0])).toBe(PROJECT.private);
  expect(await showing(page)).toBe(ids[1]);
  await page.waitForTimeout(320);
  await page.keyboard.down(field);
  await page.waitForTimeout(320);
  await page.keyboard.down(field); // held down, so it repeats
  await page.keyboard.up(field);
  await expect.poll(() => placed(ids[1])).toBe(PROJECT.private);
  expect(await showing(page)).toBe(ids[2]);
  await slot(page, 'Field Management app').dblclick();
  await expect.poll(() => placed(ids[2])).toBe(PROJECT.private);
  expect(await showing(page)).toBe(ids[3]);
  expect(placed(ids[3])).toBe(null);
  await row(page, ids[5]).click();
  await expect.poll(() => showing(page)).toBe(ids[5]);
  await expect(findPlace(page)).toBeFocused();
});

test('155. go through artifacts one by one', async ({ page }) => {
  await openArtifacts(page);
  const theirs = await page.locator('.row:not(:has([data-pick]))').evaluateAll(rows => rows.map(r => r.dataset.id));
  const mine = await page.locator('.row:has([data-pick])').evaluateAll(rows => rows.map(r => r.dataset.id));
  await passLink(page).click();
  await expect(passHead(page)).toContainText(`1 of ${mine.length}`);
  for (const id of theirs) await expect(row(page, id)).toHaveCount(0);
  await expect(file(page)).not.toContainText('Mark to archive');
  await page.keyboard.press('0');
  expect(await showing(page)).toBe(mine[0]);
  const at = mine.indexOf(ARTIFACT.budget);
  await row(page, ARTIFACT.budget).click();
  await press(page, await keyOf(page, 'House / Kitchen'));
  await expect(outcome(page, ARTIFACT.budget)).toHaveText('House / Kitchen');
  await page.keyboard.press('Escape');
  await expect(line(page)).toContainText('1 artifact filed.');
  await expect(placeOf(page, ARTIFACT.budget)).toHaveText('House / Kitchen');
  expect(at).toBeGreaterThanOrEqual(0);
});

test('156. a pass ends when another place, tab or the page is opened', async ({ page }) => {
  await nav(page, 'none').click();
  for (const leave of [() => nav(page, 'all').click(), () => artifactTab(page).click(), () => page.locator('#close').click()]) {
    await passLink(page).click();
    await expect(passHead(page)).toBeVisible();
    await expect(page.locator('#reload')).toBeHidden();
    await leave();
    await expect(passHead(page)).toBeHidden();
  }
  await page.getByRole('button', { name: 'Organize chats' }).click();
  await expect(passHead(page)).toBeHidden();
  await expect(line(page)).toBeEmpty(); // nothing was decided
});

test('157. a chat deleted elsewhere during a pass is passed over', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await passLink(page).click();
  await page.keyboard.press(await keyOf(page, 'Field Management app'));
  await expect.poll(() => showing(page)).toBe(ids[1]);
  mock.org(TEAM_ORG).chats.delete(ids[1]); // before the list is read again in the background
  await expect.poll(() => showing(page)).toBe(ids[2]);
  await expect(row(page, ids[1])).toHaveCount(0);
  await expect(page.locator('#preview')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => showing(page)).toBe(ids[0]);
});

// ---------------------------------------------------------------- working on while changes run

test('158. select all leaves out what a change is on the way for', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  mock.delay({ method: 'POST', path: 'move_many', ms: 500 });
  await selectChats(page, ids.slice(0, 2));
  await pickPlace(page, 'Field Management app');
  await expect(row(page, ids[0]).locator('[data-pick]')).toBeDisabled();
  await expect(page.locator('#allLabel')).toHaveText(`Select all ${ids.length - 2}`);
  await page.locator('#all').click();
  await expect(page.locator('#count')).toHaveText(`${ids.length - 2} selected`);
  await expect(page.locator('#all')).toBeChecked();
  await expect(line(page)).toContainText('2 chats moved to “Field Management app”.');
  await expect(row(page, ids[0])).toHaveCount(0);
  await expect(page.locator('#count')).toHaveText(`${ids.length - 2} selected`);
});

test('159. rows stay where they are while the pointer is busy in the list', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  mock.delay({ method: 'POST', path: 'move_many', ms: 300 });
  await check(page, ids[0]);
  await pickPlace(page, 'Field Management app');
  const box = await row(page, ids[3]).locator('.tick').boundingBox();
  for (let i = 0; !(await line(page).innerText()).includes('1 chat moved'); i++) {
    await page.mouse.move(box.x + 10 + (i % 2), box.y + 10);
    await page.waitForTimeout(30);
  }
  await expect(nav(page, 'none').locator('.nc')).toHaveText(String(ids.length - 1)); // everything else is up to date
  await expect(row(page, ids[0])).toHaveClass(/\bgoing\b/);
  await page.mouse.click(box.x + 10, box.y + 10);
  expect(await ticked(page)).toEqual([ids[3]]);
  await expect(row(page, ids[0])).toHaveCount(0); // once it rests
  expect(await ticked(page)).toEqual([ids[3]]);
});

test('160. a pass says so when a chat on its way somewhere can’t go elsewhere', async ({ page }) => {
  await nav(page, 'none').click();
  const [id, next] = projectless().map(c => c.uuid);
  mock.delay({ method: 'POST', path: 'move_many', ms: 700 });
  await passLink(page).click();
  const field = await keyOf(page, 'Field Management app');
  await findPlace(page).fill('Garden');
  await slot(page, 'New project “Garden”').click();
  await expect.poll(() => moveCalls().length).toBe(1);
  mock.fail({ method: 'POST', path: 'move_many', status: 500 });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press(field); // the first move is still under way
  await expect.poll(() => showing(page)).toBe(next);
  expect(moveCalls()).toHaveLength(1);
  await expect(outcome(page, id)).toHaveText('Not moved');
  await expect(passHead(page)).toContainText('0 filed');
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(outcome(page, id)).toHaveText('Field Management app');
  expect(placed(id)).toBe(PROJECT.private);
});

test('161. a run that stops by itself counts everything it left', async ({ page }) => {
  const ids = projectless().slice(0, 6).map(c => c.uuid);
  mock.fail({ method: 'PUT', path: '/chat_conversations/', status: 403, times: 9 });
  await selectChats(page, ids.slice(0, 5));
  await action(page, 'archive').click();
  await confirm(page).click();
  await expect(problem(page)).toContainText('5 chats weren’t archived.');
  expect(mock.writes()).toHaveLength(1);
});

test('162. the keys work again after the control that had the keyboard is gone', async ({ page }) => {
  const ids = ordered(() => true).map(c => c.uuid);
  const search = page.locator('#q');
  await check(page, ids[0]);
  await clearSelection(page);
  await page.waitForTimeout(100); // until the browser has dropped the hidden button's focus
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await row(page, ids[1]).locator('[data-act=place]').click();
  await page.locator('#list').hover();
  await page.mouse.wheel(0, 40); // closes the picker
  await expect(picker(page)).toBeHidden();
  await page.waitForTimeout(100);
  await page.keyboard.press('/');
  await expect(search).toBeFocused();

  // The preview gives the keyboard back to its row, and a row that leaves to the one after it.
  await page.mouse.wheel(0, -400);
  await nav(page, 'none').click();
  const loose = projectless().map(c => c.uuid);
  await page.keyboard.press('/');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('#preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(page, loose[1])).toBeFocused();
  await page.keyboard.press(' ');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press(' ');
  await page.keyboard.press('m');
  await page.keyboard.type('field');
  await page.keyboard.press('Enter');
  await expect(line(page)).toContainText('2 chats moved to “Field Management app”.');
  await expect(row(page, loose[2])).toBeFocused();
});

test('163. a problem goes away once it’s solved another way', async ({ page }) => {
  const ids = projectless().slice(0, 2).map(c => c.uuid);
  mock.fail({ method: 'POST', path: 'move_many', status: 500 });
  await selectChats(page, ids);
  await pickPlace(page, 'Field Management app');
  await expect(problem(page)).toContainText('2 chats weren’t moved');
  await check(page, ids[0]);
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('1 chat moved to');
  await expect(problem(page)).toHaveCount(1); // the other one still isn't
  await selectFailed(page, 1);
  await pickPlace(page, 'Field Management app');
  await expect(problem(page)).toHaveCount(0);
});

test('164. every click on Leave it counts', async ({ page }) => {
  await nav(page, 'none').click();
  const ids = projectless().map(c => c.uuid);
  await passLink(page).click();
  await file(page).getByRole('button', { name: 'Leave it' }).click({ clickCount: 3, delay: 20 });
  await expect.poll(() => showing(page)).toBe(ids[3]);
});

test('165. a preview over the list leaves the line under it free', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  const [id] = projectless().map(c => c.uuid);
  await row(page, id).locator('.t').click();
  await page.locator('#preview').getByRole('button', { name: 'Move to…' }).click();
  await option(page, 'Field Management app').click();
  await undoButton(page).click(); // a click on what's covered would fail
  await expect(line(page)).toContainText('1 chat moved back.');
});

// A project made in another tab, which the organizer has once it's read everything again.
async function addProject(page, name) {
  const res = await fetch(`${mock.url}/api/organizations/${TEAM_ORG}/projects`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, is_private: true }),
  });
  await readAll(page);
  return (await res.json()).uuid;
}

async function readAll(page) {
  await page.locator('#reload').click();
  await expect(page.locator('#reload')).toBeEnabled();
  await expect(page.locator('#status')).toContainText('Loaded');
}

// Once the organizer has compared its changes with claude.ai's list.
async function listChecked(page) {
  const before = listGets().length;
  await expect.poll(() => listGets().length - before, { timeout: 10_000 }).toBe(3); // three pages
  await page.waitForTimeout(200);
}

test('166. undoing a change that fails leaves the one before it alone', async ({ page }) => {
  const [a, b] = projectless().slice(0, 2).map(c => c.uuid);
  await check(page, a);
  await pickPlace(page, 'Field Management app');
  await expect(undoButton(page)).toBeVisible();
  mock.delay({ method: 'POST', path: 'move_many', ms: 400 });
  await check(page, b);
  mock.org(TEAM_ORG).chats.delete(b); // claude.ai refuses to move it
  await pickPlace(page, 'Field Management app');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('Nothing was changed, so there’s nothing to undo.');
  await expect(problem(page)).toHaveCount(0);
  expect(placed(a)).toBe(PROJECT.private);
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 chat moved back.');
  expect(placed(a)).toBe(null);
});

test('167. an undo that fails is tried again, before any other', async ({ page }) => {
  const ids = projectless().slice(0, 3).map(c => c.uuid);
  for (const id of ids) {
    await check(page, id);
    await pickPlace(page, 'Field Management app');
    await expect(row(page, id).locator('.pl')).toHaveText('Field Management app');
  }
  const failUndo = async () => {
    mock.fail({ method: 'POST', path: 'move_many', status: 500 });
    await page.keyboard.press('ControlOrMeta+z');
    await expect(problem(page)).toContainText('1 chat wasn’t moved back.');
  };
  await failUndo();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('1 chat moved back.');
  await expect(problem(page)).toHaveCount(0);
  expect(ids.map(placed)).toEqual([PROJECT.private, PROJECT.private, null]);

  await failUndo();
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).toContainText('1 chat moved back.');
  await expect(problem(page)).toHaveCount(0);
  expect(ids.map(placed)).toEqual([PROJECT.private, null, null]);

  // With the problem dismissed, that change stays as it is.
  await failUndo();
  await problem(page).getByRole('button', { name: 'Dismiss' }).click();
  const calls = moveCalls().length;
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(200);
  expect(moveCalls()).toHaveLength(calls);
  expect(placed(ids[0])).toBe(PROJECT.private);
});

test('168. an undo stopped halfway goes on from there', async ({ page }) => {
  const ids = projectless().slice(0, 25).map(c => c.uuid);
  await nav(page, 'none').click();
  await check(page, ids[0]);
  await row(page, ids[24]).locator('input').click({ modifiers: ['Shift'] });
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('25 chats moved to “Field Management app”.');
  mock.delay({ method: 'POST', path: 'move_many', ms: 600 });
  await undoButton(page).click();
  await line(page).getByRole('button', { name: 'Stop' }).click();
  await expect(line(page)).toContainText('20 chats moved back. Stopped: the other 5 are unchanged.');
  await line(page).getByRole('button', { name: 'Undo the rest' }).click();
  await expect(line(page)).toContainText('5 chats moved back.');
  expect(ids.map(placed)).toEqual(ids.map(() => null));
  await expect(undoButton(page)).toHaveCount(0);
});

test('169. undoing a section whose save is refused can be tried again', async ({ page }) => {
  const [a, b] = [12, 13].map(n => chatId(n));
  await intoSection(page, [a], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await check(page, b);
  await pickPlace(page, 'Taxes');
  await expect(row(page, b).locator('.sec')).toHaveText('Taxes');
  mock.fail({ method: 'PUT', path: '/user_settings', status: 500 });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(problem(page)).toContainText('Undoing the last change didn’t work. claude.ai answered 500');
  await expect(row(page, b).locator('.sec')).toHaveText('Taxes');
  expect(starredNow(b)).toBe(true);
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).toContainText('1 chat moved back.');
  expect(Object.keys(sidebar().customGroupAssignments)).toContain(`chat:${a}`);
  expect(Object.keys(sidebar().customGroupAssignments)).not.toContain(`chat:${b}`);
  expect(starredNow(b)).toBe(false);
});

test('170. a chat on its way out of a project stays out of the project’s delete', async ({ page }) => {
  const quarry = await addProject(page, 'Quarry');
  const [a, ...others] = projectChats().map(c => c.uuid);
  await nav(page, PROJECT.private).click();
  mock.delay({ method: 'POST', path: 'move_many', ms: 1500 });
  await check(page, a);
  await pickPlace(page, 'Quarry');
  await fromPlace(page, 'Delete project…');
  await confirm(page).click();
  await expect(page.locator('#modal [data-p=done]')).toHaveText('Done', { timeout: 20_000 });
  await expect(body(page)).toContainText('Project “Field Management app” deleted.');
  await expect(body(page)).toContainText(`${others.length} chats moved to “No project”.`);
  expect(placed(a)).toBe(quarry);
  expect(others.map(placed)).toEqual(others.map(() => null));
  await finishDialog(page);
  await expect(problem(page)).toHaveCount(0);
});

test('171. changing threads leaves the Cowork project opened since as it is', async ({ page }) => {
  await counted(page);
  await openChannel(page, CHANNEL.research);
  const n = await page.locator('.row').count();
  mock.delay({ method: 'POST', path: '/mark_read', ms: 400 });
  await page.locator('#all').check();
  await more(page, 'Mark as unread');
  await nav(page, CHANNEL.team).click();
  await expect(page.locator('.row')).toHaveCount(1);
  const shown = await threadRows(page);
  await expect(line(page)).toContainText('marked as unread', { timeout: 15_000 });
  await page.waitForTimeout(200);
  expect(await threadRows(page)).toEqual(shown);
  await expect(count(page, CHANNEL.research)).toHaveText(String(n));

  // And they can be changed back from there.
  const unread = () => channel(CHANNEL.research).threads.filter(t => t.unread).length;
  const marked = unread();
  await undoButton(page).click();
  await expect(line(page)).toContainText('marked as read', { timeout: 15_000 });
  expect(unread()).toBeLessThan(marked);
  expect(await threadRows(page)).toEqual(shown);
});

test('172. undo reopens a thread of a Cowork project that isn’t open any more', async ({ page }) => {
  await counted(page);
  await openChannel(page, CHANNEL.research);
  const thread = threadNamed(CHANNEL.research, 'Compare');
  await page.locator('.row', { hasText: 'Compare floor plans' }).locator('input').click();
  await action(page, 'resolve').click();
  await expect(line(page)).toContainText('1 thread resolved.');
  expect(thread.status).toBe('resolved');
  await nav(page, CHANNEL.team).click();
  await expect(page.locator('.row')).toHaveCount(1);
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 thread reopened.');
  expect(thread.status).not.toBe('resolved');
});

test('173. “the 1 shown” stays the one it was when the question came', async ({ page }) => {
  const [a, b] = projectless().slice(0, 2).map(c => c.uuid);
  await nav(page, 'none').click();
  await check(page, b);
  await pickPlace(page, 'Field Management app');
  await expect(row(page, b)).toHaveCount(0);
  await nav(page, 'all').click();
  await selectChats(page, [a, b]);
  await nav(page, 'none').click();
  for (const verb of ['archive', 'delete']) {
    mock.delay({ method: 'POST', path: 'move_many', ms: 800 });
    await page.keyboard.press('ControlOrMeta+z'); // brings b back into the list
    await action(page, verb).click();
    await expect(page.locator('#modal [data-d=alt]')).toContainText('the 1 shown');
    await expect(line(page)).toContainText('moved back');
    if (verb === 'archive') {
      await page.keyboard.press('Escape');
      await nav(page, 'all').click();
      await expect(page.locator('#count')).toHaveText('2 selected');
      await clearSelection(page);
      await check(page, b);
      await pickPlace(page, 'Field Management app');
      await expect(row(page, b).locator('.pl')).toHaveText('Field Management app');
      await selectChats(page, [a, b]);
      await nav(page, 'none').click();
    }
  }
  await page.locator('[data-f=backup]').uncheck();
  await page.locator('#modal [data-d=alt]').click();
  await expect(line(page)).toContainText('1 chat deleted.');
  expect(deletes()).toHaveLength(1);
  expect(mock.org(TEAM_ORG).chats.has(b)).toBe(true);
});

test('174. a change that can’t be checked still counts as made', async ({ page }) => {
  const cantRead = () => mock.fail({ method: 'GET', path: '/api/frame/artifacts', status: 500 });
  const unread = problem(page).filter({ hasText: 'The change is made, but the artifacts couldn’t be read again to check it.' });
  const where = () => [ARTIFACT.visit, ARTIFACT.budget, ARTIFACT.ideas].map(id => folders().get(artifacts().get(id).folder)?.name);
  await openArtifacts(page);
  await check(page, ARTIFACT.visit);
  await pickPlace(page, 'House');
  await expect(line(page)).toContainText('1 artifact moved to “House”.');
  const before = where();
  await selectChats(page, [ARTIFACT.budget, ARTIFACT.ideas]);
  cantRead();
  await pickPlace(page, 'Kitchen');
  await expect(line(page)).toContainText('2 artifacts moved to “House / Kitchen”.');
  await expect(unread).toBeVisible();
  await expect(placeOf(page, ARTIFACT.budget)).toHaveText('House / Kitchen');
  await undoButton(page).click();
  await expect(line(page)).toContainText('2 artifacts moved back.');
  expect(where()).toEqual(before);
  await expect(unread).toHaveCount(0); // it has been read since

  await clearSelection(page);
  const n = artifacts().size;
  await selectChats(page, [ARTIFACT.budget, ARTIFACT.ideas]);
  cantRead();
  await action(page, 'duplicate').click();
  await expect(line(page)).toContainText('2 artifacts duplicated.');
  await expect(problem(page)).toHaveCount(1);
  expect(artifacts().size).toBe(n + 2);
  const rows = await page.locator('.row').count();
  await unread.getByRole('button', { name: 'Try again' }).click();
  await expect(unread).toHaveCount(0);
  await expect(page.locator('.row')).toHaveCount(rows + 2);

  cantRead();
  await selectChats(page, [ARTIFACT.budget, ARTIFACT.ideas]);
  await action(page, 'delete').click();
  await confirm(page).click();
  await expect(line(page)).toContainText('2 artifacts deleted.');
  await expect(unread).toBeVisible();
  await expect(page.locator('.row')).toHaveCount(rows);
});

test('175. a section that can’t be read after the save keeps what was saved', async ({ page }) => {
  const [a, b, c] = [12, 13, 14].map(n => chatId(n));
  await intoSection(page, [a], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await selectChats(page, [b, c]);
  let saved = false;
  await page.route('**/user_settings', route => {
    if (route.request().method() === 'PUT') saved = true;
    else if (saved) return route.fulfill({ status: 500, body: '{}' });
    return route.continue();
  });
  await pickPlace(page, 'Taxes');
  await expect(line(page)).toContainText('2 chats moved to “Taxes”.');
  await expect(problem(page)).toHaveCount(0);
  await expect(sectionNav(page, 'Taxes').locator('.nc')).toHaveText('3');
});

test('176. a star that can’t be put back is told about', async ({ page }) => {
  const b = chatId(13);
  await intoSection(page, [chatId(12)], 'Taxes');
  await expect(line(page)).toContainText('1 chat moved to “Taxes”.');
  await check(page, b);
  let stars = 0;
  await page.route('**/user_settings', route => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
  await page.route(`**/chat_conversations/${b}`, route => (route.request().method() === 'PUT' && ++stars === 2 ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
  await pickPlace(page, 'Taxes');
  await expect(problem(page)).toContainText('1 chat ended up pinned, and that couldn’t be put back.');
  expect(starredNow(b)).toBe(true);
  await expect(row(page, b).locator('.star')).toHaveCount(1);
});

test('177. changing one chat back is no reason for an alarm', async ({ page }) => {
  const [a, b] = [12, 13].map(n => chatId(n));
  const change = async (id, name, done) => {
    await row(page, id).locator('[data-act=rowmenu]').click();
    await menuItem(page, name).click();
    await expect(line(page)).toContainText(done);
  };
  await selectChats(page, [a, b]);
  await action(page, 'pin').click();
  await expect(line(page)).toContainText('2 chats pinned.');
  await change(a, 'Unpin', '1 chat unpinned.');
  await listChecked(page);
  await expect(problem(page)).toHaveCount(0);

  await selectChats(page, [a, b]);
  await more(page, 'Mark as unread');
  await expect(line(page)).toContainText('2 chats marked as unread.');
  await change(a, 'Mark as read', '1 chat marked as read.');
  await listChecked(page);
  await expect(problem(page)).toHaveCount(0);
});

test('178. nothing in the line starts while everything is read again', async ({ page }) => {
  const [a] = projectless().map(c => c.uuid);
  await check(page, a);
  await pickPlace(page, 'Field Management app');
  await expect(undoButton(page)).toBeEnabled();
  mock.delay({ method: 'GET', path: '/chat_conversations_v2', ms: 400 });
  await page.locator('#reload').click();
  await expect(undoButton(page)).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#reload')).toBeEnabled();
  await expect(undoButton(page)).toBeEnabled();
  expect(moveCalls()).toHaveLength(1);
});

test('179. undo leaves a title alone that was changed since', async ({ page }) => {
  const id = chatId(12);
  await check(page, id);
  await action(page, 'rename').click();
  await page.locator('[data-f=name]').fill('Taxes 2026');
  await confirm(page).click();
  await expect(line(page)).toContainText('1 chat renamed to “Taxes 2026”.');
  mock.org(TEAM_ORG).chats.get(id).name = 'Taxes 2026, final'; // in another tab
  await readAll(page);
  await undoButton(page).click();
  await expect(line(page)).toContainText('It has another title by now, so it was left alone.');
  expect(mock.org(TEAM_ORG).chats.get(id).name).toBe('Taxes 2026, final');
});

test('180. undo is offered only where there’s a way back', async ({ page }) => {
  await nav(page, PROJECT.archived).click();
  const old = await page.locator('.row').first().getAttribute('data-id');
  await check(page, old);
  await more(page, 'Remove from project');
  await expect(line(page)).toContainText('1 chat taken out of its project.');
  await expect(undoButton(page)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('There’s no way back from here: its old project is archived or gone.');

  // One of two comes from a project that can’t take it back.
  await nav(page, 'all').click();
  const shut = ordered(c => c.project_uuid === PROJECT.archived)[0].uuid;
  const loose = projectless()[0].uuid;
  await selectChats(page, [shut, loose]);
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('2 chats moved to “Field Management app”.');
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 chat moved back. 1 chat was left alone, because its old project is archived or gone.');
  expect([shut, loose].map(placed)).toEqual([PROJECT.private, null]);
});

test('181. an action that failed isn’t one to undo', async ({ page }) => {
  const [a] = projectless().map(c => c.uuid);
  await check(page, a);
  await pickPlace(page, 'Field Management app');
  await expect(undoButton(page)).toBeVisible();
  const make = async name => {
    await page.locator('#side [data-act=newproject]').click();
    await page.locator('[data-f=name]').fill(name);
    await confirm(page).click();
  };
  await make('Garden');
  await expect(nav(page, PROJECT.private).locator('.nl')).toBeVisible();
  await expect(undoButton(page)).toHaveCount(0); // it would be the new project's
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('A new project isn’t undone from here.');
  mock.fail({ method: 'POST', path: /\/projects$/, status: 500 });
  await make('Quarry');
  await expect(page.locator('#banner')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(line(page)).toContainText('1 chat moved back.');
  expect(placed(a)).toBe(null);
});

test('182. the keyboard stays on the row it was on, of the several an artifact has', async ({ page }) => {
  for (const id of [CHANNEL.research, CHANNEL.team]) linkFile(id, ARTIFACT.visit);
  await readAll(page);
  await openArtifacts(page);
  await expect(projectTags(page, ARTIFACT.visit)).toHaveText(['Research notes', 'Team launch']);
  await groupMenu(page).selectOption('project');
  const second = group(page, 'Team launch').locator(`.row[data-id="${ARTIFACT.visit}"]`);
  await second.focus();
  await page.keyboard.press('m');
  await page.keyboard.press('Escape');
  await expect(second).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(second).toBeFocused();
  await page.keyboard.press('m');
  await page.keyboard.type('hou');
  await page.keyboard.press('Enter');
  await expect(line(page)).toContainText('1 artifact moved to “House”.');
  await expect(second).toBeFocused();
});

test('183. a pass can send a chat back while it’s on its way', async ({ page }) => {
  await addProject(page, 'Quarry');
  await nav(page, PROJECT.private).click();
  await passLink(page).click();
  const id = await showing(page);
  const [quarry, home] = [await keyOf(page, 'Quarry'), await keyOf(page, 'Field Management app')];
  mock.delay({ method: 'POST', path: 'move_many', ms: 1000 });
  await press(page, quarry);
  await press(page, 'ArrowLeft');
  await press(page, home);
  await expect.poll(() => moveCalls().length, { timeout: 10_000 }).toBe(2);
  await expect(outcome(page, id)).toHaveText('Field Management app');
  expect(placed(id)).toBe(PROJECT.private);
});

test('184. leaving the page with changes on their way asks first', async ({ page }) => {
  const ids = projectless().slice(0, 3).map(c => c.uuid);
  const launch = page.getByRole('button', { name: 'Organize chats' });
  const asked = [];
  page.on('dialog', d => { asked.push(d.type()); return d.dismiss(); });
  mock.delay({ method: 'POST', path: 'move_many', ms: 700 });
  mock.fail({ method: 'POST', path: 'move_many', status: 500 });
  for (const id of ids) {
    await check(page, id);
    await pickPlace(page, 'Field Management app');
  }
  await page.locator('#close').click();
  await expect(launch).toHaveText(/3 changes to go|2 changes to go/);
  await page.evaluate(() => location.reload());
  await expect.poll(() => asked).toEqual(['beforeunload']);
  await expect(launch).toHaveText('Organize chats1 problem');
  expect(ids.map(placed)).toEqual([null, PROJECT.private, PROJECT.private]);
  await page.reload(); // nothing is lost now
  await expect(launch).toHaveText('Organize chats');
  expect(asked).toHaveLength(1);
});

test('185. giving up on the rest of an undo leaves the change before it alone', async ({ page }) => {
  const ids = projectless().slice(0, 26).map(c => c.uuid);
  await nav(page, 'none').click();
  await check(page, ids[25]);
  await pickPlace(page, 'Field Management app');
  await expect(row(page, ids[25])).toHaveCount(0);
  await check(page, ids[0]);
  await row(page, ids[24]).locator('input').click({ modifiers: ['Shift'] });
  await pickPlace(page, 'Field Management app');
  await expect(line(page)).toContainText('25 chats moved to “Field Management app”.');
  mock.fail({ method: 'POST', path: 'move_many', status: 500 });
  await undoButton(page).click();
  await expect(problem(page)).toContainText('20 chats weren’t moved back.');
  await expect(line(page)).toContainText('5 chats moved back.');
  await expect(undoButton(page)).toContainText('Undo the rest');
  await problem(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(line(page)).toContainText('5 chats moved back.');
  await expect(undoButton(page)).toHaveCount(0); // it would be of the change before
  expect(placed(ids[25])).toBe(PROJECT.private);
});

test('186. headings are over their columns, or left out', async ({ page }) => {
  // How far each heading is from its column, or null without headings.
  const offsets = () => page.evaluate(() => {
    const root = document.querySelector('#claude-chat-tidy').shadowRoot;
    const left = el => el.getBoundingClientRect().left;
    const heads = [...root.querySelectorAll('#cols span')].filter(el => el.offsetWidth).map(left);
    const cells = [...root.querySelector('.row').children].slice(3).filter(el => el.offsetWidth).map(left);
    return heads.length ? cells.map((x, i) => Math.round(Math.abs(x - heads[i]))) : null;
  });
  const aligned = list => list === null || list.every(d => d <= 1);
  await openArtifacts(page);
  for (const width of [1440, 1280, 1180, 1000, 800]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(async () => (await offsets())?.every(d => d <= 1), `artifacts at ${width}`).toBe(true);
  }
  await page.locator('#q').fill('e');
  await groupMenu(page).selectOption('type');
  for (const width of [1440, 1280, 1180, 1000, 800]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(async () => aligned(await offsets()), `a search in groups at ${width}`).toBe(true);
  }
  await chatTab(page).click();
  for (const width of [1440, 1280, 1000, 800]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(async () => aligned(await offsets()), `chats at ${width}`).toBe(true);
  }
});

// ---------------------------------------------------------------- artifacts in Cowork projects

const linkOf = id => `artifact.${id}.link`;
const projectCell = (page, id) => row(page, id).locator('.c-proj');
const roleIn = (id, ch) => artifacts().get(id).roles.get(channel(ch).claude);
// What was sent to claude.ai, short: "PUT agent-space" gives access, "POST files:write" adds the link.
const sent = () => mock.writes().map(w => `${w.method} ${w.path.match(/files:\w+|agent-space/)?.[0] ?? w.path}`);
const filesRead = async page => {
  await expect.poll(() => fileLists().length).toBe(Object.keys(CHANNEL).length);
  await expect(projectTags(page, ARTIFACT.paint)).toHaveText(['Research notes']);
};

test('187. add an artifact to a Cowork project from its row, and undo it', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit } = ARTIFACT;
  mock.delay({ method: 'POST', path: 'files:write', ms: 400 });
  await projectCell(page, visit).click();
  await expect(picker(page).locator('.ttl')).toHaveText('Cowork projects of 1 artifact');
  await expect(picker(page).locator('.oh')).toHaveText(['Add to']);
  await expect(picker(page).locator('.op')).toHaveText(['Research notes', /Team launch/]); // not the archived one
  await expect(picker(page)).toContainText('The project’s Claude gets access too');
  expect(mock.writes()).toEqual([]);
  await option(page, 'Research notes').click();
  await expect(projectCell(page, visit)).toHaveAttribute('data-to', '→ Research notes');
  await expect(row(page, visit).locator('.place')).not.toHaveAttribute('data-to');
  await expect(line(page)).toContainText('1 artifact added to “Research notes”.');
  await expect(projectTags(page, visit)).toHaveText(['Research notes']);
  // As claude.ai does it: access for the project's Claude, then a link among its files.
  const [share, write] = mock.writes();
  expect([share.method, share.path, share.body]).toEqual(['PUT', `/api/frame/agent-space/${visit}/${channel(CHANNEL.research).claude}`, { role: 'editor' }]);
  expect([write.method, write.path, write.body.files.length, write.body.files[0].path, write.body.files[0].overwrite])
    .toEqual(['POST', `/v1/code/channels/${CHANNEL.research}/files:write`, 1, linkOf(visit), false]);
  expect(Buffer.from(write.body.files[0].content, 'base64').toString()).toBe(linkText(channel(CHANNEL.research), linkOf(visit)));
  expect(mock.writes()).toHaveLength(2);

  await undoButton(page).click();
  await expect(line(page)).toContainText('1 artifact taken out of “Research notes”.');
  await expect(projectTags(page, visit)).toHaveCount(0);
  expect(sent().slice(2)).toEqual(['POST files:delete', 'DELETE agent-space']);
  expect(channel(CHANNEL.research).files).not.toContain(linkOf(visit));
  expect(roleIn(visit, CHANNEL.research)).toBeUndefined();
});

test('188. take an artifact out of a Cowork project, and undo it', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { paint } = ARTIFACT;
  const path = channel(CHANNEL.research).files[1];
  await row(page, paint).locator('.t').click();
  await expect(fact(page, 'Cowork')).toHaveText('Research notes');
  await row(page, paint).click({ button: 'right' });
  await menuItem(page, 'Remove from “Research notes”').click();
  await expect(line(page)).toContainText('1 artifact taken out of “Research notes”.');
  await expect(projectTags(page, paint)).toHaveCount(0);
  await expect(fact(page, 'Cowork')).toHaveCount(0);
  expect(channel(CHANNEL.research).files).toEqual(['UPGRADE-NOTES.md']);
  expect(roleIn(paint, CHANNEL.research)).toBeUndefined();
  expect(artifacts().has(paint)).toBe(true);
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 artifact put back in “Research notes”.');
  await expect(projectTags(page, paint)).toHaveText(['Research notes']);
  expect(channel(CHANNEL.research).files).toEqual(['UPGRADE-NOTES.md', path]); // where it was, with the access it had
  expect(roleIn(paint, CHANNEL.research)).toBe('editor');
});

test('189. several artifacts go to a Cowork project at once, and some may be there', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit, budget, paint, ideas } = ARTIFACT;
  await selectChats(page, [visit, budget, paint, ideas]);
  await action(page, 'project').click();
  await expect(picker(page).locator('.oh')).toHaveText(['Take out of', 'Add to']);
  await expect(picker(page).locator('.op')).toHaveText(['Research notesTake out', 'Research notes', /Team launch/]);
  await picker(page).locator('.op').nth(1).click();
  await expect(line(page)).toContainText('2 artifacts added to “Research notes”. 2 artifacts were already there.');
  await expect(page.locator('#count')).toHaveText('');
  for (const id of [visit, budget]) await expect(projectTags(page, id)).toHaveText(['Research notes']);

  // All of them can be taken out but the one that was made there.
  await selectChats(page, [visit, budget, paint, ideas]);
  await fromMore(page, 'Remove from “Research notes”');
  await expect(line(page)).toContainText('3 artifacts taken out of “Research notes”.');
  for (const id of [visit, budget, paint]) await expect(projectTags(page, id)).toHaveCount(0);
  await expect(projectTags(page, ideas)).toHaveText(['Research notes', 'Field Management app']);
  expect(channel(CHANNEL.research).files).toEqual(['UPGRADE-NOTES.md']);
  await undoButton(page).click();
  await expect(line(page)).toContainText('3 artifacts put back in “Research notes”.');
  await undoButton(page).click();
  await expect(line(page)).toContainText('2 artifacts taken out of “Research notes”.');
  for (const id of [visit, budget]) await expect(projectTags(page, id)).toHaveCount(0);
  await expect(projectTags(page, paint)).toHaveText(['Research notes']);
});

test('190. adding to a shared Cowork project asks first', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit, deck } = ARTIFACT;
  await projectCell(page, visit).click();
  await option(page, 'Team launch').click();
  await expect(picker(page).locator('[data-f=sharedwarn]')).toContainText('may be able to see this artifact once it’s in it');
  await picker(page).getByRole('button', { name: 'Back' }).click();
  expect(mock.writes()).toEqual([]);
  await option(page, 'Team launch').click();
  await picker(page).getByRole('button', { name: 'Add to shared project' }).click();
  await expect(line(page)).toContainText('1 artifact added to “Team launch”.');
  await expect(projectTags(page, visit)).toHaveText(['Team launch']);
  // It's in several at once.
  await projectCell(page, visit).click();
  await option(page, 'Research notes').click();
  await expect(projectTags(page, visit)).toHaveText(['Research notes', 'Team launch']);
  await row(page, visit).click({ button: 'right' });
  await menuItem(page, 'Remove from project…').click();
  await expect(picker(page).locator('.op')).toHaveText(['Research notesTake out', 'Team launchTake out']);
  await page.keyboard.press('Escape');

  // The one made there stays there, and hidden projects aren't offered.
  await projectCell(page, deck).click();
  await expect(option(page, 'Team launch')).toBeDisabled();
  await expect(picker(page).locator('.oh')).toHaveText(['Add to']);
  await page.keyboard.press('Escape');
  await hideShared(page).check();
  await projectCell(page, visit).click();
  await expect(picker(page).locator('.op')).toHaveText(['Research notesTake out']);
});

test('191. add artifacts to a new Cowork project', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit, budget } = ARTIFACT;
  mock.delay({ method: 'POST', path: '/v1/code/channels', ms: 300 });
  for (const id of [visit, budget]) { // the second finds the one that the first makes
    await projectCell(page, id).click();
    await page.keyboard.type('Garden');
    await expect(picker(page).locator('.op')).toHaveText(['New Cowork project “Garden”Private']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
  }
  for (const id of [visit, budget]) await expect(projectTags(page, id)).toHaveText(['Garden']);
  const made = [...mock.org(TEAM_ORG).channels.values()].filter(ch => ch.name === 'Garden');
  expect(made.map(ch => ch.files)).toEqual([[linkOf(visit), linkOf(budget)]]);
  await undoButton(page).click();
  await expect(line(page)).toContainText('1 artifact taken out of “Garden”. The new Cowork project “Garden” stays.');
  await expect(projectTags(page, budget)).toHaveCount(0);
  await expect(projectTags(page, visit)).toHaveText(['Garden']);
  await chatTab(page).click();
  await expect(nav(page, made[0].id)).toBeVisible();
});

test('192. what fails on the way in or out of a Cowork project is put right', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit, paint } = ARTIFACT;
  // The link isn't accepted, so the access that was given goes again.
  mock.fail({ method: 'POST', path: 'files:write', status: 200, body: { results: [{ path: linkOf(visit), error_reason: 'project_files_full' }] } });
  await projectCell(page, visit).click();
  await option(page, 'Research notes').click();
  await expect(problem(page)).toContainText('1 artifact wasn’t added to “Research notes”. claude.ai didn’t put it in the project (project_files_full).');
  expect(sent()).toEqual(['PUT agent-space', 'POST files:write', 'DELETE agent-space']);
  expect(roleIn(visit, CHANNEL.research)).toBeUndefined();
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).toContainText('1 artifact added to “Research notes”.');
  await expect(problem(page)).toHaveCount(0);
  expect(roleIn(visit, CHANNEL.research)).toBe('editor');

  // The access can't be taken, so the link goes back.
  const { files } = channel(CHANNEL.research);
  const before = [...files].sort();
  mock.fail({ method: 'DELETE', path: 'agent-space', status: 500 });
  await projectCell(page, paint).click();
  await option(page, 'Research notes').click();
  await expect(problem(page)).toContainText('1 artifact wasn’t taken out of “Research notes”.');
  expect([...files].sort()).toEqual(before);
  await expect(projectTags(page, paint)).toHaveText(['Research notes']);
  await problem(page).getByRole('button', { name: 'Try again' }).click();
  await expect(line(page)).toContainText('1 artifact taken out of “Research notes”.');
  expect(roleIn(paint, CHANNEL.research)).toBeUndefined();
});

test('193. the project’s Claude gets only the access it lacks, and loses only what it was given', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit, budget, tiles, untitled } = ARTIFACT;
  const { sharing } = mock.org(TEAM_ORG);
  const addTo = async id => {
    mock.log.length = 0;
    await projectCell(page, id).click();
    await option(page, 'Research notes').click();
    await expect(projectTags(page, id)).toHaveText(['Research notes']);
    await expect(line(page)).toContainText('1 artifact added to “Research notes”.');
  };
  artifacts().get(visit).roles.set(channel(CHANNEL.research).claude, 'reader');
  await addTo(visit);
  expect(sent()).toEqual(['POST files:write']);
  await undoButton(page).click();
  await expect(projectTags(page, visit)).toHaveCount(0);
  expect(sent()).toEqual(['POST files:write', 'POST files:delete']);
  expect(roleIn(visit, CHANNEL.research)).toBe('reader');

  sharing.editors = false;
  await addTo(budget);
  expect(roleIn(budget, CHANNEL.research)).toBe('reader');
  sharing.denied = true;
  await addTo(tiles);
  expect(sent()).toEqual(['POST files:write']);
  sharing.on = false;
  await addTo(untitled);
  expect(sent()).toEqual(['POST files:write']);
});

test('194. a file that isn’t claude.ai’s own link stays', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { paint } = ARTIFACT;
  const { files, texts } = channel(CHANNEL.research);
  texts.set(files[1], 'My own notes about it');
  await projectCell(page, paint).click();
  await option(page, 'Research notes').click();
  await expect(problem(page)).toContainText('claude.ai keeps it there in a way this script doesn’t know. Take it out in claude.ai.');
  expect(mock.writes()).toEqual([]);
  expect(files).toHaveLength(2);
  expect(roleIn(paint, CHANNEL.research)).toBe('editor');

  // One that was added from elsewhere meanwhile is left as it is, and so is it by Undo.
  files.push(linkOf(ARTIFACT.visit));
  await projectCell(page, ARTIFACT.visit).click();
  await option(page, 'Research notes').click();
  await expect(projectTags(page, ARTIFACT.visit)).toHaveText(['Research notes']);
  await undoButton(page).click();
  await expect(line(page)).toContainText('Nothing was taken out: it was in the project before.');
  expect(files).toContain(linkOf(ARTIFACT.visit));
});

test('195. the dropdown for projects is there where it’s of use', async ({ page }) => {
  await openArtifacts(page);
  for (const [width, shown] of [[1440, true], [1180, true], [1000, true], [700, false]]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(projectCell(page, ARTIFACT.visit)).toBeVisible({ visible: shown });
    await expect(page.locator('#cols .c-proj')).toBeVisible({ visible: shown });
  }
  await row(page, ARTIFACT.visit).click({ button: 'right' }); // the menu has it at any width
  await expect(menuItem(page, 'Add to project…')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 720 });

  // Other people's artifacts only show theirs, and so does everything without a Cowork project to add to.
  shareWithMe(mock.org(TEAM_ORG));
  channel(CHANNEL.team).files.push(linkOf(THEIRS.safety));
  await page.locator('#reload').click();
  await expect(projectTags(page, THEIRS.safety)).toHaveText(['Team launch']);
  await expect(row(page, THEIRS.safety).getByRole('button', { name: /project/ })).toHaveCount(0);
  await page.setViewportSize({ width: 700, height: 720 });
  await expect(projectCell(page, THEIRS.safety)).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  mock.fail({ method: 'GET', path: '/v1/code/channels', status: 500 });
  await page.locator('#reload').click();
  await expect(projectTags(page, THEIRS.safety)).toHaveCount(0);
  await expect(projectTags(page, ARTIFACT.ideas)).toHaveText(['Field Management app']);
  await expect(page.locator('button.c-proj')).toHaveCount(0);
  await check(page, ARTIFACT.visit);
  await expect(action(page, 'project')).toBeHidden();
  await expect(action(page, 'move')).toBeVisible();
});

test('196. projects can be picked with the keyboard, which takes nothing out by accident', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  const { visit, paint } = ARTIFACT;
  await projectCell(page, visit).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Add to project' })).toBeFocused();
  await page.keyboard.type('rese');
  await page.keyboard.press('Enter');
  await expect(line(page)).toContainText('1 artifact added to “Research notes”.');
  await expect(row(page, visit)).toBeFocused();
  await projectCell(page, paint).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('rese');
  await expect(picker(page).locator('.op')).toHaveText(['Research notesTake out', 'New Cowork project “rese”Private']);
  await expect(picker(page).locator('.op.hi')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(line(page)).toContainText('1 artifact taken out of “Research notes”.');
});

test('197. a list of files read before a change doesn’t hide it', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let reads = 0;
  await page.route(`**/${CHANNEL.research}/files:list`, async route => {
    const response = await route.fetch(); // as it is now
    if (++reads === 1) await held;
    await route.fulfill({ response });
  });
  await page.locator('#reload').click();
  await expect.poll(() => reads).toBe(1);
  await projectCell(page, ARTIFACT.visit).click();
  await option(page, 'Research notes').click();
  await expect(projectTags(page, ARTIFACT.visit)).toHaveText(['Research notes']);
  release();
  await expect.poll(() => fileLists().filter(e => e.path.includes(CHANNEL.archived)).length).toBe(2); // it went on to the next
  await openArtifacts(page, 'artifacts:none'); // draws the rows from what's known now
  await expect(projectTags(page, ARTIFACT.visit)).toHaveText(['Research notes']);
});

test('198. an artifact moves between groups as its projects change', async ({ page }) => {
  await openArtifacts(page);
  await filesRead(page);
  await groupMenu(page).selectOption('project');
  await group(page, 'No project found').locator(`.row[data-id="${ARTIFACT.visit}"] .c-proj`).click();
  await option(page, 'Research notes').click();
  await expect(group(page, 'Research notes').locator(`.row[data-id="${ARTIFACT.visit}"]`)).toBeVisible();
  await expect(group(page, 'No project found').locator(`.row[data-id="${ARTIFACT.visit}"]`)).toHaveCount(0);
  await undoButton(page).click();
  await expect(group(page, 'No project found').locator(`.row[data-id="${ARTIFACT.visit}"]`)).toBeVisible();
});

test('199. dates fit their column, year included, in every list and width', async ({ page }) => {
  // By how much the widest date there is overflows, whatever dates the list has.
  const overflow = () => page.locator('.row .date').first().evaluate(cell => {
    const was = cell.textContent;
    const over = Array.from({ length: 365 }, (_, i) => {
      cell.textContent = new Date(2026, 0, i + 1).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      return cell.scrollWidth - cell.clientWidth;
    });
    cell.textContent = was;
    return Math.max(...over);
  });
  const lists = {
    chats: () => openAllChats(page),
    project: () => nav(page, PROJECT.private).click(),
    threads: () => openChannel(page, CHANNEL.research),
    artifacts: () => openArtifacts(page),
  };
  const cut = [];
  for (const [name, open] of Object.entries(lists)) {
    await page.setViewportSize({ width: 1440, height: 720 });
    await open();
    for (const width of [1440, 1280, 1000, 860, 720, 560, 400]) {
      await page.setViewportSize({ width, height: 720 });
      const over = await overflow();
      if (over > 0) cut.push(`${name} at ${width}: ${over}px`);
    }
  }
  expect(cut).toEqual([]);
});
