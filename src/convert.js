// Converting projects into Cowork projects.

import { CONVERT_REFUSALS, CONVERT_RUNNING, CONVERT_STEPS, CONVERT_WAIT_MS } from './constants.js';
import { S } from './state.js';
import { assert, esc, plural, sleep } from './util.js';
import { channelPath, convertible } from './lookup.js';
import { api, fetchProjects } from './api.js';
import { begin } from './actions.js';
import { progressDialog, showDialog } from './dialogs.js';
import { noUndo } from './line.js';
import { renderAll } from './list.js';
import { loadChannels, readChannels } from './load.js';
import { runSteps, summaryHtml } from './run.js';

// Converts a classic project into a Cowork project with claude.ai's own
// conversion: a dry run, the person's go-ahead, then the conversion,
// followed until claude.ai says it has finished.
export async function convertProject(p) {
  assert(p && convertible(p) && p.is_private !== false, 'convert needs an open, private project and the Cowork API');
  await begin();
  const check = await runSteps({ title: `Checking “${p.name}” with claude.ai`, steps: [p], label: x => x.name, work: checkConvert });
  if (check.cancelled || check.stopReason || check.failed.length) {
    await check.ui.finish(summaryHtml(['Nothing was converted.'], check));
    return;
  }
  const r = check.ok[0].result;
  const name = esc(p.name);
  const openProject = `<a href="/project/${esc(p.uuid)}" target="_blank" rel="noopener">Open “${name}” in claude.ai ↗</a>`;
  if (r.refused) {
    await check.ui.finish(`<p>claude.ai won't convert “${name}”: ${esc(r.refused)}.</p>`);
    return;
  }
  if (r.exists !== undefined) {
    const link = r.exists ? ` <a href="${esc(channelPath(r.exists))}" target="_blank" rel="noopener">Open the Cowork project ↗</a>` : '';
    await check.ui.finish(`<p>claude.ai says “${name}” was converted already.${link}</p>`);
    return;
  }
  if (r.ask) {
    await check.ui.finish(`<p>“${name}” needs claude.ai's own conversion, which explains what changes and asks first. ${openProject}</p>`
      + `<ul class="titles">${r.ask.map(a => `<li>${esc(a)}</li>`).join('')}</ul>`);
    return;
  }

  const n = S.chats.filter(c => c.project_uuid === p.uuid).length;
  const copies = r.carries.length > 1 ? `${r.carries.slice(0, -1).join(', ')} and ${r.carries.at(-1)}` : r.carries[0];
  const ok = await showDialog({
    title: `Convert “${p.name}” into a Cowork project?`,
    html: `<p>claude.ai makes a new Cowork project from it${copies ? `, copies over ${esc(copies)}` : ''}`
      + `${n ? `, attaches its ${plural(n, 'chat')}` : ''} and archives “${name}”.</p>`
      + `<p>Its chats aren't moved or deleted: they stay in your chat list, under the archived project. To undo, restore “${name}” from its page in claude.ai; the new Cowork project stays until you delete it there.</p>`,
    confirmLabel: 'Convert project',
  });
  if (!ok) return;
  await begin();

  const prog = progressDialog(`Converting “${p.name}”`, 1);
  prog.set(0, p.name);
  S.onWait = ms => prog.note(`claude.ai asked to slow down. Waiting ${Math.ceil(ms / 1000)} s…`);
  let outcome;
  try {
    outcome = await followConversion(p, prog);
    if (!/_(FAILED|CANCELLED)$/.test(outcome.conv.state)) noUndo('A conversion isn’t undone from here. To undo it, restore the project from its page in claude.ai.');
  } catch (e) {
    outcome = { error: e.reason ? convertReason(e.reason) : e.message };
  } finally {
    S.onWait = null;
  }
  prog.set(1, '');
  prog.note('Checking the result with claude.ai…');
  S.projects = await fetchProjects(S.org);
  await loadChannels();
  readChannels();
  renderAll();
  await prog.finish(conversionSummary(p, outcome, S.projects.find(x => x.uuid === p.uuid)));
}

// What claude.ai's dry run says about a project: { carries }, the parts it
// would copy, when it would convert it without warning about anything;
// { refused } with the reason it won't; { exists } when it was converted
// already; or { ask } with what its own conversion would warn about first.
async function checkConvert(p) {
  let res;
  try {
    res = await api.convertCheck(S.org, p.uuid);
  } catch (e) {
    if (e.reason) return { refused: convertReason(e.reason) };
    throw e;
  }
  if (!res || typeof res !== 'object') throw new Error('The conversion check came back in an unexpected shape.');
  if (res.already_exists === true) return { exists: res.conversion?.channel_id || '' };
  const f = res.preflight_summary;
  if (!f || typeof f !== 'object') return { ask: ["claude.ai didn't say what the conversion would carry over"] };
  const count = v => (Array.isArray(v) ? v.length : Number(v) || 0);
  const ask = [];
  if (f.instructions_locked) ask.push("its instructions are locked, so they wouldn't be copied");
  else if (f.instructions_truncated) ask.push('its instructions would be cut short');
  if (count(f.oversize_file_count)) ask.push(`${plural(count(f.oversize_file_count), 'file')} would be left out as too large`);
  if (count(f.paused_tasks)) ask.push(`${plural(count(f.paused_tasks), 'scheduled task')} would be paused`);
  if (count(f.github_repos)) ask.push(`it has ${count(f.github_repos)} GitHub ${count(f.github_repos) === 1 ? 'repository' : 'repositories'}`);
  if (count(f.other_source_count)) ask.push(`it has ${plural(count(f.other_source_count), 'other synced source')}`);
  if (ask.length) return { ask };
  const files = count(f.knowledge_file_count);
  return {
    carries: [
      count(f.instructions_bytes) && 'its instructions',
      files && plural(files, 'knowledge file'),
      f.memory_present === true && 'its memory',
    ].filter(Boolean),
  };
}

// Starts the conversion and follows it, at the pace claude.ai's own page
// asks, until it settles, the person stops waiting, or CONVERT_WAIT_MS passes.
async function followConversion(p, prog) {
  const started = Date.now();
  let conv = conversionOf(await api.convertProject(S.org, p.uuid));
  for (let polls = 1; CONVERT_RUNNING.has(conv.state); polls++) {
    if (prog.cancelled()) return { conv, waiting: 'stopped' };
    if (Date.now() - started > CONVERT_WAIT_MS) return { conv, waiting: 'timeout' };
    if (!/^pcnv_[A-Za-z0-9_]{1,120}$/.test(conv.id)) throw new Error("claude.ai didn't say which conversion to follow.");
    const step = CONVERT_STEPS[conv.steps.find(s => s?.state === 'PROJECT_CONVERSION_STEP_STATE_RUNNING')?.name];
    prog.note(`claude.ai is converting it${step ? `: ${step}` : ''}…`);
    await sleep(polls <= 3 ? 1000 : Math.min(2000 * Math.ceil(polls / 3), 10000));
    conv = conversionOf(await api.conversion(S.org, conv.id));
  }
  return { conv };
}

function conversionOf(res) {
  const conv = res?.conversion;
  if (!conv || typeof conv.state !== 'string' || !Array.isArray(conv.steps)) throw new Error('The conversion came back in an unexpected shape.');
  return conv;
}

function conversionSummary(p, { conv, waiting, error }, now) {
  const name = esc(p.name);
  const openProject = `<a href="/project/${esc(p.uuid)}" target="_blank" rel="noopener">Open “${name}” in claude.ai ↗</a>`;
  const channel = conv?.channel_id || now?.moved_to;
  const openChannel = channel ? ` <a href="${esc(channelPath(channel))}" target="_blank" rel="noopener">Open the Cowork project ↗</a>` : '';
  if (error) {
    return `<p class="err">claude.ai didn't convert “${name}”: ${esc(error)}.</p>`
      + (now?.moved_to ? `<p class="warn">Its project list shows “${name}” as moved to Cowork all the same.${openChannel}</p>` : '');
  }
  if (waiting) {
    return `<p class="warn">claude.ai is still converting “${name}”${waiting === 'stopped' ? '. The organizer stopped waiting' : ''}. Check on it in claude.ai. ${openProject}</p>`;
  }
  const why = conv.error_code ? `: ${esc(convertReason(conv.error_code))}` : '';
  switch (conv.state) {
    case 'PROJECT_CONVERSION_STATE_DONE':
    case 'PROJECT_CONVERSION_STATE_DONE_WITH_WARNINGS': {
      const failed = conv.steps.filter(s => s?.state === 'PROJECT_CONVERSION_STEP_STATE_FAILED')
        .map(s => `${CONVERT_STEPS[s.name] || s.name}${s.error_code ? ` (${s.error_code})` : ''}`);
      const warned = failed.length || conv.state === 'PROJECT_CONVERSION_STATE_DONE_WITH_WARNINGS';
      return `<p>“${name}” is now a Cowork project.${openChannel}</p>`
        + (warned ? `<p class="warn">claude.ai finished with warnings${failed.length ? `. These parts failed: ${esc(failed.join(', '))}` : ''}. Check the Cowork project in claude.ai.</p>` : '')
        + (now?.archived ? '<p>claude.ai archived the original project. Its chats stay in your chat list.</p>'
          : `<p class="warn">claude.ai says it has finished, but its project list doesn't show “${name}” as archived yet.</p>`);
    }
    case 'PROJECT_CONVERSION_STATE_PAUSED':
      return `<p class="warn">claude.ai paused converting “${name}”${why}. ${openProject}</p>`;
    case 'PROJECT_CONVERSION_STATE_FAILED':
    case 'PROJECT_CONVERSION_STATE_CANCELLED':
      return `<p class="err">claude.ai ${conv.state.endsWith('CANCELLED') ? 'cancelled' : "couldn't finish"} converting “${name}”${why}.</p>`
        + (channel ? `<p>It may have made the Cowork project already.${openChannel}</p>` : '');
    default:
      return `<p class="warn">claude.ai reported an unexpected state for the conversion (${esc(conv.state)}). ${openProject}</p>`;
  }
}

function convertReason(code) {
  return CONVERT_REFUSALS[code] || (code.startsWith('routines_unsupported') ? 'one of its routines can’t move to Cowork' : `claude.ai refused (${code})`);
}
