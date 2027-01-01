// Filing chats in projects and sections, and artifacts in folders.

import { MOVE_BATCH, SIDEBAR_ENTRY, WRITE_GAP_MS } from './constants.js';
import { S } from './state.js';
import { assert, chunk, plural, sleep } from './util.js';
import { current, isPinned, nounFor, openFolders, sectionById, sectionOf, title } from './lookup.js';
import { api, changeSettings, fileInState } from './api.js';
import { expect } from './line.js';
import { loadSidebar, readAgain } from './load.js';
import { report, runSteps } from './run.js';

// The three ways to file something. `at` tells where an item is now, as an id
// or null for nowhere, `open` whether items can go to a place, `shut` says why
// not to one they were in, `out` words leaving one, and `put` sends changes to claude.ai and answers the run and
// what failed. In claude.ai's sidebar a chat is in a section, pinned, or
// neither, so there "pinned" is a place too.
export const WAYS = {
  project: {
    at: c => c.project_uuid || null,
    open: id => S.projects.some(p => p.uuid === id && !p.archived),
    shut: n => `${n === 1 ? 'its old project is' : 'their old projects are'} archived or gone`,
    out: n => `taken out of ${n === 1 ? 'its project' : 'their projects'}`,
    put: putInProjects,
  },
  sidebar: {
    at: c => sectionOf(c)?.id || (isPinned(c) ? 'pinned' : null),
    open: id => id === 'pinned' || !!sectionById(id),
    shut: n => `${n === 1 ? 'its old section is' : 'their old sections are'} gone`,
    out: n => `taken out of ${n === 1 ? 'its section' : 'their sections'}`,
    put: putInSidebar,
  },
  folder: {
    at: a => a.folder || null,
    open: id => openFolders().some(f => f.id === id),
    shut: n => `${n === 1 ? 'its old folder is' : 'their old folders are'} shared or gone`,
    out: n => `taken out of ${n === 1 ? 'its folder' : 'their folders'}`,
    put: putInFolders,
  },
};

// The job that files items. Each change is { c, to }, with the id of a place
// or null for none. `name` is that place's. `make` makes the place first and
// answers its id. `doing` and `did` word it in place of "Moving" and "moved to “name”".
export function fileJob(way, changes, { name = '', make = null, doing = '', did = null } = {}) {
  assert(changes.length > 0, 'filing needs something to file');
  const { at, out, put } = WAYS[way];
  const items = changes.map(x => x.c);
  const noun = nounFor(items);
  const goes = changes[0].to !== null;
  const words = did || (goes ? () => `moved to “${name}”` : out);
  return {
    doing: doing ? `${doing} ${plural(items.length, noun)}` : goes ? `Moving ${plural(items.length, noun)} to “${name}”` : `Taking out ${plural(items.length, noun)}`,
    items,
    kind: way,
    to: doing ? `${doing}…` : `→ ${goes ? name : `No ${way === 'sidebar' ? 'section' : way}`}`,
    run: async progress => {
      const made = make ? await make() : undefined;
      const now = changes.map(x => ({ c: current(x.c), to: x.to === undefined ? made : x.to })).filter(x => x.c);
      const todo = now.filter(x => at(x.c) !== x.to);
      const there = now.length - todo.length;
      const note = there ? `${plural(there, noun)} ${there === 1 ? 'was' : 'were'} already there.` : '';
      if (!todo.length) return { text: note || `${items.length === 1 ? 'It isn’t' : 'They aren’t'} in claude.ai’s list any more.`, quiet: true };
      const before = new Map(todo.map(x => [x.c.uuid, at(x.c)]));
      const { run, done, failures } = await put(todo, progress, name);
      const filed = done.map(x => ({ ...x, from: before.get(x.c.uuid) }));
      return report({
        items: todo.map(x => x.c), done: done.map(x => x.c), failures, run, did: words, note,
        again: left => {
          const to = new Map(todo.map(x => [x.c.uuid, x.to]));
          return fileJob(way, left.map(c => ({ c, to: to.get(c.uuid) })), { name, doing, did });
        },
        undo: filed.some(x => canReturn(way, x)) ? { job: () => putBack(way, filed, make && `The new ${way === 'sidebar' ? 'section' : way} “${name}” stays.`) }
          : { cant: `There’s no way back from here: ${WAYS[way].shut(filed.length)}.` },
      });
    },
  };
}

function canReturn(way, { from }) {
  return from === null || WAYS[way].open(from);
}

// The job that undoes filing, for the items that are still where they were put.
function putBack(way, filed, kept) {
  const { at, shut } = WAYS[way];
  const still = filed.filter(({ c, to }) => current(c) && at(current(c)) === to);
  const back = still.filter(x => canReturn(way, x));
  const alone = (n, why) => (n ? `${plural(n, nounFor([filed[0].c]))} ${n === 1 ? 'was' : 'were'} left alone, because ${why}.` : '');
  const moved = filed.length - still.length;
  const stuck = still.length - back.length;
  const note = [alone(moved, `${moved === 1 ? 'it has' : 'they have'} moved since`), alone(stuck, shut(stuck))].filter(Boolean).join(' ');
  if (!back.length) return { run: async () => ({ text: `Nothing was moved back. ${note}`, quiet: true }) };
  const job = fileJob(way, back.map(({ c, from }) => ({ c, to: from })), { doing: 'Moving back', did: () => 'moved back' });
  return { ...job, run: async progress => {
    const result = await job.run(progress);
    return { ...result, text: [result.text, kept, note].filter(Boolean).join(' ') };
  } };
}

// Chats go in batches, one project at a time. claude.ai names the ones it
// didn't move, and its next list of chats shows whether the rest did.
async function putInProjects(changes, progress) {
  const targets = [...new Set(changes.map(x => x.to))];
  const steps = targets.flatMap(to => chunk(changes.filter(x => x.to === to), MOVE_BATCH));
  const refused = new Set();
  const run = await runSteps({
    ui: progress,
    steps,
    size: s => s.length,
    label: s => plural(s.length, 'chat'),
    gap: WRITE_GAP_MS,
    work: async batch => {
      for (const id of await moveBatch(batch.map(x => x.c), batch[0].to)) refused.add(id);
    },
  });
  const sent = run.ok.flatMap(r => r.step);
  const done = sent.filter(x => !refused.has(x.c.uuid));
  for (const { c, to } of done) {
    c.project_uuid = to;
    c.project_name = to && S.projects.find(p => p.uuid === to)?.name || null;
    expect('project', [c], now => !now || (now.project_uuid || null) === to, 'didn’t move, according to claude.ai’s list');
  }
  return {
    run,
    done,
    failures: [
      ...run.failed.flatMap(f => f.step.map(x => ({ item: x.c, error: f.error }))),
      ...sent.filter(x => refused.has(x.c.uuid)).map(x => ({ item: x.c, error: new Error('claude.ai refused to move it.') })),
    ],
  };
}

// One move_many call. Answers the ids of the chats claude.ai says it didn't
// move. When that's all of them, the call counts as failed.
export async function moveBatch(batch, targetId) {
  const res = await api.move(S.org, batch.map(c => c.uuid), targetId);
  const failed = Array.isArray(res?.failed) ? res.failed.map(x => (typeof x === 'string' ? x : x?.uuid)).filter(Boolean) : [];
  if (failed.length === batch.length) throw new Error(`claude.ai refused to move ${plural(failed.length, 'chat')}.`);
  return failed;
}

// As claude.ai does it, a chat in a section is starred, which keeps it in the
// sidebar however old it is, and so is a pinned one. One change to the
// settings then files them all.
async function putInSidebar(changes, progress, name) {
  const starred = [];
  const run = await runSteps({
    ui: progress,
    steps: changes,
    label: x => title(x.c),
    gap: 0,
    work: async x => {
      const star = x.to !== null;
      if (x.c.is_starred === star) return;
      await api.star(S.org, x.c.uuid, star);
      starred.push({ c: x.c, was: !star });
      if (changes.length > 1) await sleep(WRITE_GAP_MS);
    },
  });
  const sent = run.ok.map(r => r.step);
  const filed = sent.filter(x => sectionOf(x.c) || (x.to !== null && x.to !== 'pinned'));
  if (filed.length) {
    const section = id => (id === null || id === 'pinned' ? null : sectionById(id) || { id, name });
    let saved;
    try {
      saved = await changeSettings(SIDEBAR_ENTRY, state => [...new Set(filed.map(x => x.to))].reduce((s, to) => {
        const chats = filed.filter(x => x.to === to).map(x => x.c);
        return fileInState(s, chats, section(to), starred.map(x => x.c).filter(c => chats.includes(c)));
      }, state));
    } catch (e) {
      throw new Error([e.message, ...await restoreStars(starred)].join(' '));
    }
    await loadSidebar(saved);
  }
  for (const { c, to } of sent) {
    c.is_starred = to !== null;
    expect('sidebar', [c], now => !now || !!now.is_starred === (to !== null), 'still show as before in claude.ai’s list', changes.length > 1);
  }
  const done = sent.filter(x => WAYS.sidebar.at(x.c) === x.to);
  return {
    run,
    done,
    failures: [
      ...run.failed.map(f => ({ item: f.step.c, error: f.error })),
      ...sent.filter(x => !done.includes(x)).map(x => ({ item: x.c, error: new Error('claude.ai’s sidebar doesn’t show the change.') })),
    ],
  };
}

// The chats didn't move after all, so their stars go back to what they were.
// Answers what there is to say about the ones that don't.
async function restoreStars(starred) {
  const stuck = [];
  for (const { c, was } of starred) {
    await api.star(S.org, c.uuid, was).catch(() => {
      c.is_starred = !was;
      stuck.push(c);
    });
  }
  return [true, false].map(on => [on, stuck.filter(c => c.is_starred === on).length]).filter(([, n]) => n)
    .map(([on, n]) => `${plural(n, 'chat')} ended up ${on ? 'pinned' : 'unpinned'}, and that couldn’t be put back.`);
}

async function putInFolders(changes, progress) {
  const run = await runSteps({
    ui: progress,
    steps: changes,
    label: x => title(x.c),
    gap: WRITE_GAP_MS,
    work: x => api.fileArtifact(S.org, x.c, x.to),
  });
  const sent = run.ok.map(r => r.step);
  for (const { c, to } of sent) c.folder = to;
  const fresh = changes.length > 1 && sent.length ? await readAgain(changes.map(x => x.c)) : null;
  const done = fresh ? sent.filter(x => !fresh.has(x.c.uuid) || WAYS.folder.at(fresh.get(x.c.uuid)) === x.to) : sent;
  return {
    run,
    done,
    failures: [
      ...run.failed.map(f => ({ item: f.step.c, error: f.error })),
      ...sent.filter(x => !done.includes(x)).map(x => ({ item: x.c, error: new Error('claude.ai’s list doesn’t show the change.') })),
    ],
  };
}
