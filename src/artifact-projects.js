// Adding artifacts to Cowork projects, and taking them out.
//
// As claude.ai does it, a small file among the project's files links to the
// artifact, and the project's Claude gets access to the artifact. One can be
// in several projects.

import { CLAUDE_URL } from './constants.js';
import { S } from './state.js';
import { assert, isGone, plural } from './util.js';
import { artifactId, closed, filedIn, inChannel } from './lookup.js';
import { api, ApiError, fetchFileArtifacts } from './api.js';
import { changeJob } from './bulk.js';
import { createChannel } from './channels.js';

// The job for a place the picker lists: it adds these to a Cowork project, or
// to a new one, or takes out the ones that are in it.
export function projectJob(place, artifacts) {
  if (place.make) return newProjectJob(place.name, artifacts);
  const ch = S.channels.find(x => x.id === place.id);
  assert(ch, 'the picker lists only loaded Cowork projects');
  if (place.out) return takeOutJob(artifacts.filter(a => filedIn(a, ch)), ch);
  const todo = artifacts.filter(a => !inChannel(a, ch));
  const there = artifacts.length - todo.length;
  return addJob(todo, ch, { note: there ? `${plural(there, 'artifact')} ${there === 1 ? 'was' : 'were'} already there.` : '' });
}

// Makes the project first. A job before this one may have done that by then,
// and a second project with the name is no use.
function newProjectJob(name, artifacts) {
  const job = {
    doing: `Adding ${plural(artifacts.length, 'artifact')} to “${name}”`,
    items: artifacts,
    to: `→ ${name}`,
    cell: '.c-proj',
    run: async progress => {
      const ch = S.channels.find(x => !closed(x) && x.name.toLowerCase() === name.toLowerCase()) || await createChannel(name);
      const adding = addJob(artifacts, ch);
      job.kind = adding.kind;
      const result = await adding.run(progress);
      const { undo } = result;
      return { ...result, undo: undo && { job: () => saying(undo.job(), `The new Cowork project “${name}” stays.`) } };
    },
  };
  return job;
}

// A job whose result says one thing more.
function saying(job, more) {
  return { ...job, run: async progress => {
    const result = await job.run(progress);
    return { ...result, text: [result.text, more].filter(Boolean).join(' ') };
  } };
}

// `back` has how each was in the project before, when this puts them back.
function addJob(artifacts, ch, { back = null, note = '' } = {}) {
  const added = new Map(); // id -> how it's in the project now, as add() answers it
  return changeJob(artifacts, {
    ...wordsFor(ch),
    doing: back ? 'Putting back' : 'Adding',
    where: ` ${back ? 'in' : 'to'} “${ch.name}”`,
    to: `→ ${ch.name}`,
    did: () => `${back ? 'put back in' : 'added to'} “${ch.name}”`,
    note,
    work: async a => {
      const how = await add(a, ch, back?.get(a.uuid));
      if (how.isNew) added.set(a.uuid, how);
    },
    holds: a => !!filesOf(ch)?.has(a.uuid),
    apply: a => filesOf(ch)?.set(a.uuid, [linkPath(a)]),
    // One that turned out to be there already stays.
    undo: done => {
      const mine = done.filter(a => added.has(a.uuid));
      return mine.length ? takeOutJob(mine, ch, added) : { run: async () => ({ text: 'Nothing was taken out: it was in the project before.', quiet: true }) };
    },
  });
}

// `added` has how each was added, when this undoes that: access the project's
// Claude had before stays.
function takeOutJob(artifacts, ch, added = null) {
  const was = new Map(); // id -> how it was in the project, as takeOut() answers it
  return changeJob(artifacts, {
    ...wordsFor(ch),
    doing: 'Taking out',
    where: ` of “${ch.name}”`,
    did: () => `taken out of “${ch.name}”`,
    first: () => readFiles(ch), // where the links are now
    work: async a => was.set(a.uuid, await takeOut(a, ch, !added || added.get(a.uuid).role !== null)),
    holds: a => !filesOf(ch).has(a.uuid),
    apply: a => filesOf(ch).delete(a.uuid),
    undo: done => addJob(done, ch, { back: was }),
  });
}

// What both jobs say, and how their result is checked.
function wordsFor(ch) {
  return { kind: `cowork:${ch.id}`, cell: '.c-proj', check: true, reread: () => readFiles(ch) };
}

function filesOf(ch) {
  return S.fileArtifacts.get(ch.id);
}

async function readFiles(ch) {
  S.fileArtifacts.set(ch.id, await fetchFileArtifacts(S.org, ch.id));
}

// Puts one artifact in the project. Answers the link's path, whether it's new,
// and the role this gave the project's Claude, or null if it gave none.
async function add(a, ch, { path = linkPath(a), role } = {}) {
  const { claude, role: has, best } = await accessOf(a, ch);
  const gives = claude && !has && role !== null ? role || best : null;
  if (gives) await api.shareArtifact(S.org, a.uuid, claude, gives);
  try {
    return { path, role: gives, isNew: await writeLink(a, ch, path) };
  } catch (e) {
    if (gives) {
      await api.unshareArtifact(S.org, a.uuid, claude).catch(() => {
        throw new Error(`${e.message} The project’s Claude can open it, though, and that couldn’t be taken back.`);
      });
    }
    throw e;
  }
}

// Takes one artifact out of the project. Answers where its link was, and the
// role this took from the project's Claude, or null if it took none.
async function takeOut(a, ch, unshare) {
  const { claude, role } = await accessOf(a, ch);
  const links = [];
  for (const path of filesOf(ch).get(a.uuid)) if (await isLink(a, ch, path)) links.push(path);
  if (!links.length) throw new Error('claude.ai keeps it there in a way this script doesn’t know. Take it out in claude.ai.');
  for (const path of links) await api.deleteFile(S.org, ch.id, path);
  const [path] = links;
  if (!unshare || !role || role === 'origin') return { path, role: null };
  try {
    await api.unshareArtifact(S.org, a.uuid, claude);
  } catch (e) {
    await writeLink(a, ch, path).catch(() => {
      throw new Error(`${e.message} It’s out of the project, but the project’s Claude can still open it.`);
    });
    throw e;
  }
  return { path, role };
}

// What the project's Claude can do with an artifact: { claude, role, best },
// with the id claude.ai knows that Claude by, the role it has ('origin' where
// it made the artifact, '' for none) and the one claude.ai would give it.
// Without an id, there's nobody to give access to: the account doesn't have
// that, or an organization's rules are against it.
async function accessOf(a, ch) {
  const access = await api.artifactAccess(S.org, a.uuid);
  if (!access || typeof access !== 'object') throw new ApiError(200, 'claude.ai didn’t say who can open it.');
  if (access.projectsEnabled !== true || access.compartment) return { claude: null, role: '', best: '' };
  const found = await api.projectClaude(S.org, a.uuid, ch.id);
  if (found?.outcome === 'denied') return { claude: null, role: '', best: '' };
  const claude = found?.outcome === 'granted' ? artifactId(found.agent_uuid) : '';
  if (!claude) throw new ApiError(200, 'claude.ai didn’t say who works on that project.');
  const isIn = list => Array.isArray(list) && list.some(id => artifactId(id) === claude);
  const role = isIn([access.origin_agent_space, access.owner_agent?.agent_uuid]) ? 'origin'
    : isIn(access.agent_space_writers) ? (isIn(access.agent_space_editors) ? 'editor' : 'writer')
    : isIn(access.agent_space_readers) ? (isIn(access.agent_space_viewers) ? 'viewer' : 'reader')
    : '';
  return { claude, role, best: access.spaceEditorsEnabled === true ? 'editor' : 'reader' };
}

function linkPath(a) {
  return `artifact.${a.uuid}.link`;
}

// The file's text, to the letter as claude.ai writes it: that's how it tells its own links from other files.
function linkText(a, ch) {
  return `${JSON.stringify({ type: 'claude-artifact-link', version: 1, url: `${CLAUDE_URL}/code/artifact/${a.uuid}`, project: { id: ch.id } }, null, 2)}\n`;
}

async function isLink(a, ch, path) {
  try {
    return (await api.openFile(S.org, ch.id, path))?.content === linkText(a, ch);
  } catch (e) {
    if (isGone(e)) return false;
    throw e;
  }
}

// Answers whether the link is new. claude.ai doesn't write over a file, so one that's there already is checked.
async function writeLink(a, ch, path) {
  const written = (await api.writeFile(S.org, ch.id, path, linkText(a, ch)))?.results?.[0];
  const why = written?.error_reason;
  if (written?.entry && !why) return true;
  if (why === 'project_file_write_rejected' && await isLink(a, ch, path)) return false;
  throw new Error(`claude.ai didn’t put it in the project${why ? ` (${why})` : ''}.`);
}
