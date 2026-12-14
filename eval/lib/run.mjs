// Runs tasks against a hub as a signed-in test account, the way its page would: it sets the board up
// (restores a version from the history, takes gallery starters, places the task's tiles, writes
// their data), starts a fresh conversation, sends the message, waits for the run to end, and reads
// back the answer, the published board, the tiles' data and pages, and the board's problems.
//
// The board of each task is made once per invocation and kept as a commit of the board's history
// (the "baseline"); every repetition starts by restoring it. At the end the board is restored to
// what it was before. The tiles' data, which lives at the hub and not in the history, is written
// before every repetition.

import { randomUUID } from 'node:crypto';
import { dateIn } from '../../gallery/render.mjs';
import { HubError } from './hub.mjs';
import { resolveTask } from './tasks.mjs';
import { runChecks } from './checks.mjs';

const ENDED = ['done', 'failed', 'cancelled'];

/** The names of every tile placed on a board, the tiles of its folders included, and each folder as `folder:<key>`. */
export function pinnedNames(pinned) {
  const out = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      if (typeof value.widget === 'string') out.add(value.widget);
      if (typeof value.folder === 'string') out.add(`folder:${value.folder}`);
      Object.values(value).forEach(walk);
    }
  };
  walk(pinned);
  return out;
}

/** What a board shows, to compare: its placed tiles and its widgets' revisions. */
const shape = (board) => JSON.stringify({ pinned: [...pinnedNames(board.board?.pinned)].sort(), widgets: Object.entries(board.widgets ?? {}).map(([n, w]) => `${n}@${w.revision}`).sort() });

/**
 * The account, today in its time zone, the board as it was before anything was changed, and an
 * empty board to start every task from. Nothing is placed on the empty board; the folders of the
 * tiles that were there stay in the workspace. A layout edit from the page is committed by the
 * runner up to a minute later (runner/src/board-edit.ts), so this waits for that commit once.
 */
export async function openSession(hub, log) {
  const me = await hub.get('/api/me');
  const timeZone = me.timezone ?? 'UTC';
  await hub.openEvents();
  const history = await hub.get('/api/history');
  if (!history.workspace?.online) throw new Error('the account\'s workspace is not connected; start it first (a run needs its runner)');
  const before = history.head;
  if (!before) throw new Error('the board has no history yet; open it once in the browser first');
  log(`Board before: ${before.slice(0, 7)}; today is ${dateIn(timeZone)} (${timeZone}).`);
  // The account's language is the one its agents answer in; every task sets its own (`lang`).
  const session = { me, timeZone, before, empty: before, baselines: new Map(), language: me.language ?? null, languageBefore: me.language ?? null };
  const board = await hub.get('/api/board');
  const there = Object.keys(board.widgets ?? {});
  if (there.length > 0) log(`The account already has tiles (${there.join(', ')}). Their folders and data stay in the workspace during every task, and an agent reads them: a tile of the kind a task asks about changes the result.`);
  if (board.board.pinned.length > 0) {
    log('Clearing the board (the runner commits a layout edit within a minute) …');
    await hub.paced(() => hub.triggered('PUT', '/api/layout', { pinned: [] }, 'clearing the board'));
    session.empty = await hub.untilHead((head) => head !== before, 120_000, 'the commit of the cleared board');
    await hub.untilBoard('published', (b) => pinnedNames(b.board?.pinned).size === 0, 'the cleared board');
  }
  return session;
}

/** Puts the board back to the commit `sha` and waits until the published board is `expected` (a shape). */
async function restore(hub, sha, expected) {
  await hub.paced(() => hub.triggered('POST', '/api/history/restore', { sha }, `restoring ${sha.slice(0, 7)}`));
  await hub.settledHead();
  if (expected) await hub.untilBoard('published', (b) => shape(b) === expected, `the board of ${sha.slice(0, 7)}`);
}

/**
 * The board a task starts from: made once per invocation (the empty board, then the task's
 * starters taken and placed), kept as a commit, and restored before every repetition that follows
 * a change of the board's files.
 */
async function baselineFor(hub, session, task, log) {
  const tiles = Object.entries(task.tiles);
  const key = tiles.map(([k, t]) => `${k}=${t.starter}`).sort().join(',') + `|${task.lang}`;
  const known = session.baselines.get(key);
  if (known) return known;
  log(`Setting up the board: ${tiles.length === 0 ? 'empty' : tiles.map(([, t]) => t.starter).join(', ')} (${task.lang}).`);
  await restore(hub, session.empty);
  const names = {};
  for (const [tileKey, tile] of tiles) {
    const id = `st_${tile.starter}`;
    const entry = await hub.get(`/api/library/${id}?lang=${task.lang}`);
    const outcome = await hub.paced(() => hub.triggered('POST', `/api/library/${id}/take?lang=${task.lang}`, { version: entry.version, place: true }, `taking the starter ${tile.starter}`));
    if (!outcome.widget) throw new Error(`taking the starter ${tile.starter} named no tile`);
    names[tileKey] = outcome.widget;
  }
  const placed = Object.values(names);
  const board = await hub.untilBoard('published', (b) => placed.every((name) => pinnedNames(b.board?.pinned).has(name)), 'the taken tiles');
  const baseline = { sha: await hub.settledHead(), names, shape: shape(board) };
  session.baselines.set(key, baseline);
  return baseline;
}

/** A tile as it is now: its data, the revision and page of the published board, and whether it is placed. */
async function observeTile(hub, board, name) {
  const widget = board.widgets?.[name];
  if (!widget) return null;
  let data = null;
  let updatedAt = null;
  try {
    ({ data, updatedAt } = await hub.get(`/api/data/${encodeURIComponent(name)}`));
  } catch (error) {
    if (!(error instanceof HubError && error.status === 404)) throw error;
  }
  let html = null;
  try {
    if (widget.url) html = await hub.text(widget.url);
  } catch {
    // A page that does not load is a problem of the board, which a check sees.
  }
  return { data, updatedAt, revision: widget.revision, html, pinned: pinnedNames(board.board?.pinned).has(name) };
}

/**
 * The line the page's "Build something new anyway" puts before the original request, under the
 * builder's offer of library entries. It is the product's `LIBRARY_BUILD_NEW_LINE`
 * (hub/src/shared/types.ts); a test compares the two.
 */
export const BUILD_NEW_LINE = 'Build something new: the user saw what the library has and wants a widget of its own. Do not search the library for this request.';

/** How much of the first answer a result keeps, when the builder offered the library first. */
const FIRST_ANSWER_KEPT = 500;

/**
 * Sends the message in a fresh conversation and waits for its run to end or the task's time to run
 * out (then the run is cancelled). What the hub tells of the run: its status, error, agent, the
 * model of its answer, and how many activity lines (tool uses) it showed.
 *
 * A builder that offers library entries instead of building (manual/library.md) gets what a person
 * who wants a tile of their own sends: the page's "Build something new anyway", once, in the same
 * conversation. The task is judged after that second run. Each run has the task's time limit; the
 * time and the activity lines are those of both runs together. Offering again after that is the
 * agent's failure (`offeredAgain`; nothing more is sent).
 */
export async function converse(hub, task, log) {
  const conversation = task.job;
  await hub.call('POST', '/api/chat/new', { conversation });
  // Everything of the conversation's runs, by run id: the events of a short run can come before
  // the answer to the message that started it.
  const runs = new Map();
  const of = (id) => runs.get(id) ?? (runs.set(id, { run: null, answer: null, model: null, offers: [], activity: 0 }), runs.get(id));
  const listener = (event, data) => {
    if (event !== 'chat' || data?.conversation !== conversation) return;
    if (data.message && data.message.role === 'agent' && data.message.run) {
      of(data.message.run).answer = data.message.text;
      of(data.message.run).model = data.message.model ?? null;
      of(data.message.run).offers = data.message.offers ?? [];
    } else if (data.run && typeof data.run === 'object' && data.run.id) of(data.run.id).run = data.run;
    else if (typeof data.run === 'string' && data.event?.type === 'activity') of(data.run).activity += 1;
  };
  hub.listeners.add(listener);
  try {
    const first = await oneRun(hub, conversation, task.message, task.limitSeconds, of, log);
    const offered = first.offers.map((offer) => offer.entry);
    if (task.job !== 'builder' || first.run.status !== 'done' || offered.length === 0) {
      const { offers: _offers, ...rest } = first;
      return rest;
    }
    log(`  the builder offered ${offered.join(', ')} first: "Build something new anyway"`);
    const second = await oneRun(hub, conversation, `${BUILD_NEW_LINE}\n\n${task.message}`, task.limitSeconds, of, log);
    const again = second.offers.map((offer) => offer.entry);
    return {
      startedAt: first.startedAt,
      ms: second.ms === null ? first.ms : first.ms + second.ms,
      run: { ...second.run, ...(typeof second.run.activity === 'number' ? { activity: first.run.activity + second.run.activity } : {}) },
      answer: second.answer,
      offered,
      firstAnswer: first.answer.slice(0, FIRST_ANSWER_KEPT),
      ...(again.length > 0 ? { offeredAgain: again } : {}),
    };
  } finally {
    hub.listeners.delete(listener);
  }
}

/** One message of the conversation and its run, to its end; `of(runId)` is what the events told of a run. */
async function oneRun(hub, conversation, text, limitSeconds, of, log) {
  const started = Date.now();
  let startedAt = new Date(started).toISOString();
  let answer;
  try {
    const sent = await hub.call('POST', '/api/chat/messages', { text, conversation, key: randomUUID().replace(/-/g, '') });
    answer = sent.body;
    // A tile's data is "written in the run" by the hub's clock, not this machine's.
    if (sent.date && !Number.isNaN(Date.parse(sent.date))) startedAt = new Date(Date.parse(sent.date)).toISOString();
  } catch (error) {
    if (!(error instanceof HubError)) throw error;
    return { startedAt, ms: null, run: { status: 'refused', refused: error.code, error: { kind: error.code, message: error.message } }, answer: '', offers: [] };
  }
  if (!answer?.run) return { startedAt, ms: null, run: { status: 'refused', refused: 'command', error: null }, answer: '', offers: [] };
  const runId = answer.run.id;
  const seen = of(runId);
  seen.run ??= answer.run;
  const limit = started + limitSeconds * 1000;
  let timedOut = false;
  let polled = Date.now();
  while (!ENDED.includes(seen.run.status)) {
    // Should the event stream have dropped an event: the chat as the page loads it, now and then.
    if (Date.now() - polled > 5000) {
      polled = Date.now();
      const chat = await hub.get(`/api/chat?conversation=${conversation}`);
      if (chat.run?.id === runId) seen.run = { ...seen.run, status: chat.run.status };
      else {
        const last = chat.messages.find((m) => m.run === runId && (m.role === 'agent' || ['failed', 'cancelled', 'unavailable'].includes(m.notice)));
        if (last) seen.run = { ...seen.run, status: last.role === 'agent' ? 'done' : last.notice === 'cancelled' ? 'cancelled' : 'failed' };
      }
      if (ENDED.includes(seen.run.status)) break;
    }
    if (Date.now() > limit && !timedOut) {
      timedOut = true;
      log(`  over its ${limitSeconds} s: cancelling the run`);
      try {
        await hub.call('POST', `/api/chat/runs/${encodeURIComponent(runId)}/cancel`);
      } catch {
        // Ended meanwhile.
      }
    }
    if (Date.now() > limit + 60_000) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const ms = Date.now() - started;
  // The answer is a message of its own, which may come just after the run's end; else it is read back.
  for (let i = 0; i < 20 && seen.answer === null && seen.run.status === 'done'; i++) await new Promise((resolve) => setTimeout(resolve, 250));
  if (seen.answer === null) {
    const chat = await hub.get(`/api/chat?conversation=${conversation}`);
    const message = chat.messages.find((m) => m.run === runId && m.role === 'agent');
    if (message) {
      seen.answer = message.text;
      seen.model = message.model ?? null;
      seen.offers = message.offers ?? [];
    }
  }
  const run = {
    status: timedOut ? 'timeout' : seen.run.status,
    error: seen.run.error ? { kind: seen.run.error.kind, message: String(seen.run.error.message ?? '').slice(0, 300) } : null,
    agent: seen.run.agent ?? null,
    model: seen.model,
    activity: seen.activity,
  };
  return { startedAt, ms, run, answer: seen.answer ?? '', offers: seen.offers };
}

/** One repetition of one task: set up, send, wait, observe, check. Never throws for the task's own failure. */
export async function runTask(hub, session, rawTask, rep, log) {
  const task = resolveTask(rawTask, dateIn(session.timeZone));
  const base = { task: task.id, job: task.job, rep };
  let baseline;
  try {
    // The agents answer in the account's language (the page saves the browser's at the first
    // sign-in): a task is asked as a person of its language would ask it.
    if (session.language !== task.lang) {
      await hub.call('PUT', '/api/me', { language: task.lang });
      session.language = task.lang;
    }
    baseline = await baselineFor(hub, session, task, log);
    // An assistant leaves the board's files as they were; after a builder, or another task's
    // board, the baseline is restored.
    const [published, draft] = [await hub.get('/api/board?view=published'), await hub.get('/api/board')];
    if (shape(published) !== baseline.shape || draft.hasUnpublishedChanges) await restore(hub, baseline.sha, baseline.shape);
    for (const [key, tile] of Object.entries(task.tiles)) {
      if (tile.data !== null) await hub.call('PUT', `/api/data/${encodeURIComponent(baseline.names[key])}`, JSON.stringify(tile.data), { raw: true });
    }
  } catch (error) {
    return { ...base, passed: false, failed: `setup: ${error.message}`, notRun: 'setup', ms: null, run: null, answer: '', checks: [] };
  }
  const boardBefore = await hub.get('/api/board?view=published');
  const tilesBefore = {};
  for (const [key, name] of Object.entries(baseline.names)) tilesBefore[key] = await observeTile(hub, boardBefore, name);

  const talk = await converse(hub, task, log);
  // A builder's commit, its snapshot and its history arrive after the run's end.
  if (task.job === 'builder') {
    hub.lastCommitAt = Date.now();
    await hub.quiet();
  }
  const boardAfter = await hub.get('/api/board?view=published');

  const tiles = {};
  for (const [key, name] of Object.entries(baseline.names)) {
    tiles[key] = { name, before: tilesBefore[key], after: await observeTile(hub, boardAfter, name) };
  }
  const added = Object.keys(boardAfter.widgets ?? {}).filter((name) => !(name in (boardBefore.widgets ?? {})));
  const placed = pinnedNames(boardAfter.board?.pinned);
  const fresh = added.find((name) => placed.has(name)) ?? added[0];
  if (fresh) tiles.new = { name: fresh, before: null, after: await observeTile(hub, boardAfter, fresh) };
  const seen = {
    run: talk.run,
    answer: talk.answer,
    startedAt: talk.startedAt,
    ...(talk.offeredAgain ? { offeredAgain: talk.offeredAgain } : {}),
    tiles,
    added,
    problems: { before: boardBefore.problems ?? [], after: boardAfter.problems ?? [] },
  };
  const verdict = runChecks(task, seen);
  return {
    ...base,
    passed: verdict.passed,
    failed: verdict.failed,
    // The hub did not start the run (the workspace offline, the agent signed out or paused): nothing of the agent's.
    ...(talk.run.status === 'refused' ? { notRun: 'refused' } : {}),
    ms: talk.ms,
    run: talk.run,
    answer: talk.answer.slice(0, 4000),
    // The builder offered the library first and was answered as "Build something new anyway" does.
    ...(talk.offered ? { offered: talk.offered, firstAnswer: talk.firstAnswer } : {}),
    ...(talk.offeredAgain ? { offeredAgain: talk.offeredAgain } : {}),
    added,
    checks: verdict.checks,
  };
}

/** Back to the board as it was before; the history keeps every step. */
export async function closeSession(hub, session, log) {
  try {
    if (session.languageBefore && session.language !== session.languageBefore) await hub.call('PUT', '/api/me', { language: session.languageBefore });
    await restore(hub, session.before);
    await hub.quiet();
    log(`Board restored to ${session.before.slice(0, 7)}.`);
  } catch (error) {
    log(`Could not restore the board to ${session.before.slice(0, 7)}: ${error.message}`);
  }
  hub.closeEvents();
}
