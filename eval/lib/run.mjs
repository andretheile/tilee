// Runs tasks against a hub as a signed-in test account, the way its page would: it sets the board up
// (restores a version from the history, takes gallery starters, places the task's tiles, writes
// their data), starts a fresh conversation, sends the message, waits for the run to end, and reads
// back the answer, the published board, the tiles' data and pages, and the board's problems.
//
// The board of each task is made once per invocation and kept as a commit of the board's history
// (the "baseline"); every repetition ends by restoring it, which takes away the tiles the run added
// (their folders: the page can delete a tile only on a board that lives on the hub), and by deleting
// the routines the run added, as the page deletes one. At the end the board is restored to what it
// was before. The tiles' data, which lives at the hub and not in the history, is written before
// every repetition.

import { randomUUID } from 'node:crypto';
import { dateIn } from './dates.mjs';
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
 * runner up to a minute later (crates/runner/src/board/changes/edits.rs), so this waits for that commit once.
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

/** The address of a tile's page in a language, as the page's frame asks for it (`locale=`). */
const inLanguage = (url, locale) => `${url}${url.includes('?') ? '&' : '?'}locale=${locale}`;

/**
 * A tile as it is now: its data, the revision, manifest and page of the published board, and whether
 * it is placed; with `languages`, also its page as served to a person who reads English and one who
 * reads German.
 */
async function observeTile(hub, board, name, { languages = false } = {}) {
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
  let pages;
  if (languages && widget.url) {
    pages = {};
    for (const [lang, locale] of [['en', 'en-GB'], ['de', 'de-DE']]) pages[lang] = await hub.text(inLanguage(widget.url, locale)).catch(() => null);
  }
  return { data, updatedAt, revision: widget.revision, manifest: widget.manifest ?? null, html, ...(pages ? { pages } : {}), pinned: pinnedNames(board.board?.pinned).has(name) };
}

/**
 * The line the page's "Build something new anyway" puts before the original request, under the
 * builder's offer of library entries. It is the product's `LIBRARY_BUILD_NEW_LINE`
 * (shell/src/gallery/rules.ts); a test compares the two.
 */
export const BUILD_NEW_LINE = 'Build something new: the user saw what the library has and wants a widget of its own. Do not search the library for this request.';

/** How much of the first answer a result keeps, when the builder offered the library first. */
const FIRST_ANSWER_KEPT = 500;

/**
 * Sends the task's messages in a fresh conversation, one after another, each once the run before it
 * ended, and waits for each run to end or its time to run out (then the run is cancelled). The time
 * limit is per message; the task's time is the sum. What the hub tells of the last run: its status,
 * error, agent, the model of its answer, how many activity lines (tool uses) all runs showed, and in how many of them
 * the builder looked at a tile (`bin/board see`);
 * of the first run, how long it took to its first event and to the first words of its answer.
 * A run that does not end as done sends nothing more. With `names` (tiles by key), what these tiles hold after each message.
 *
 * A builder that offers library entries instead of building (manual/library.md) gets what a person
 * who wants a tile of their own sends: the page's "Build something new anyway", once, in the same
 * conversation. The message is judged after that second run, whose time and activity lines count
 * with the first's. Offering again after that is the agent's failure (`offeredAgain`; nothing more is
 * sent).
 */
export async function converse(hub, task, log, names = {}) {
  const conversation = task.job;
  await hub.call('POST', '/api/chat/new', { conversation });
  // Everything of the conversation's runs, by run id: the events of a short run can come before
  // the answer to the message that started it.
  const runs = new Map();
  const of = (id) => runs.get(id) ?? (runs.set(id, { run: null, answer: null, model: null, offers: [], activity: 0, looks: 0, firstEventAt: null, firstWordsAt: null }), runs.get(id));
  const listener = (event, data) => {
    if (event !== 'chat' || data?.conversation !== conversation) return;
    if (data.message && data.message.role === 'agent' && data.message.run) {
      const seen = of(data.message.run);
      seen.answer = data.message.text;
      seen.model = data.message.model ?? null;
      seen.offers = data.message.offers ?? [];
      if (String(data.message.text ?? '').trim()) seen.firstWordsAt ??= Date.now();
    } else if (data.run && typeof data.run === 'object' && data.run.id) of(data.run.id).run = data.run;
    else if (typeof data.run === 'string' && data.event) {
      // A run's progress, as the page's chat shows it: activity lines and the answer's words as they come.
      const seen = of(data.run);
      seen.firstEventAt ??= Date.now();
      if (data.event.type === 'activity') {
        seen.activity += 1;
        if (data.event.labelSaid?.code === 'activity.looking') seen.looks += 1;
      } else if (data.event.type === 'text' && String(data.event.text ?? '').trim()) seen.firstWordsAt ??= Date.now();
    }
  };
  hub.listeners.add(listener);
  try {
    const messages = task.messages ?? [task.message];
    const exchanges = [];
    const held = [];
    for (const [i, text] of messages.entries()) {
      if (messages.length > 1) log(`  message ${i + 1} of ${messages.length}`);
      const exchange = await oneMessage(hub, task, conversation, text, of, log);
      exchanges.push(exchange);
      if (Object.keys(names).length > 0) held.push(Object.fromEntries(await Promise.all(Object.entries(names).map(async ([key, name]) => [key, (await hub.get(`/api/data/${encodeURIComponent(name)}`)).data]))));
      if (exchange.run.status !== 'done' || exchange.offeredAgain) break;
    }
    const first = exchanges[0];
    const last = exchanges.at(-1);
    const timed = exchanges.filter((e) => e.ms !== null);
    const offered = exchanges.flatMap((e) => e.offered ?? []);
    return {
      startedAt: first.startedAt,
      ms: timed.length === 0 ? null : timed.reduce((sum, e) => sum + e.ms, 0),
      firstEventMs: first.firstEventMs,
      firstWordsMs: first.firstWordsMs,
      run: { ...last.run, ...usesOf(exchanges) },
      answer: last.answer,
      ...(messages.length > 1 ? { messages: exchanges.map((e) => ({ ms: e.ms, status: e.run.status, firstEventMs: e.firstEventMs, firstWordsMs: e.firstWordsMs, answer: e.answer.slice(0, 1000) })) } : {}),
      ...(held.length > 0 ? { held } : {}),
      ...(offered.length > 0 ? { offered, firstAnswer: exchanges.find((e) => e.firstAnswer).firstAnswer } : {}),
      ...(last.offeredAgain ? { offeredAgain: last.offeredAgain } : {}),
    };
  } finally {
    hub.listeners.delete(listener);
  }
}

/** The tool uses and the looks of all these runs, of which the last may not have started. */
const usesOf = (runs) => (typeof runs.at(-1).run.activity === 'number' ? { activity: sum(runs, 'activity'), looks: sum(runs, 'looks') } : {});
const sum = (runs, what) => runs.reduce((all, { run }) => all + (run[what] ?? 0), 0);

/** One message and its run; for a builder that offered the library first, also the run after "Build something new anyway". */
async function oneMessage(hub, task, conversation, text, of, log) {
  const first = await oneRun(hub, conversation, text, task.limitSeconds, of, log);
  const offered = first.offers.map((offer) => offer.entry);
  const { offers: _offers, ...plain } = first;
  if (task.job !== 'builder' || first.run.status !== 'done' || offered.length === 0) return plain;
  log(`  the builder offered ${offered.join(', ')} first: "Build something new anyway"`);
  const second = await oneRun(hub, conversation, `${BUILD_NEW_LINE}\n\n${text}`, task.limitSeconds, of, log);
  const again = second.offers.map((offer) => offer.entry);
  return {
    startedAt: first.startedAt,
    ms: second.ms === null ? first.ms : first.ms + second.ms,
    firstEventMs: first.firstEventMs,
    firstWordsMs: first.firstWordsMs,
    run: { ...second.run, ...usesOf([first, second]) },
    answer: second.answer,
    offered,
    firstAnswer: first.answer.slice(0, FIRST_ANSWER_KEPT),
    ...(again.length > 0 ? { offeredAgain: again } : {}),
  };
}

/**
 * One message of the conversation and its run, to its end; `of(runId)` is what the events told of a
 * run. The first event and the first words are measured from the moment the message was sent, on
 * this machine's clock, as the page would see them.
 */
async function oneRun(hub, conversation, text, limitSeconds, of, log) {
  const started = Date.now();
  let startedAt = new Date(started).toISOString();
  let answer;
  const none = { firstEventMs: null, firstWordsMs: null };
  try {
    const sent = await hub.call('POST', '/api/chat/messages', { text, conversation, key: randomUUID().replace(/-/g, '') });
    answer = sent.body;
    // A tile's data is "written in the run" by the hub's clock, not this machine's.
    if (sent.date && !Number.isNaN(Date.parse(sent.date))) startedAt = new Date(Date.parse(sent.date)).toISOString();
  } catch (error) {
    if (!(error instanceof HubError)) throw error;
    return { startedAt, ms: null, ...none, run: { status: 'refused', refused: error.code, error: { kind: error.code, message: error.message } }, answer: '', offers: [] };
  }
  if (!answer?.run) return { startedAt, ms: null, ...none, run: { status: 'refused', refused: 'command', error: null }, answer: '', offers: [] };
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
    looks: seen.looks,
  };
  const since = (at) => (at === null ? null : Math.max(0, at - started));
  return { startedAt, ms, firstEventMs: since(seen.firstEventAt), firstWordsMs: seen.answer?.trim() ? since(seen.firstWordsAt) : null, run, answer: seen.answer ?? '', offers: seen.offers };
}

/** Words of a refresh that failed because the workspace could not reach the service, not because of the script. */
const UNREACHABLE = /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|getaddrinfo|socket hang up|aborted due to timeout|TimeoutError/i;

/** Runs a tile's refresh script as the page's "Refresh now" does, and waits for its end: { ok, message }. */
async function refreshNow(hub, name) {
  try {
    const { body } = await hub.call('POST', `/api/workspace/refresh/${encodeURIComponent(name)}?wait=1`, undefined, { timeoutMs: 120_000 });
    return { ok: body?.ok === true, message: String(body?.message ?? '').slice(-300) };
  } catch (error) {
    if (!(error instanceof HubError)) throw error;
    return { ok: false, message: error.message.slice(0, 300) };
  }
}

/** The account's routines (GET /api/routines), or null where the hub has none. */
async function routines(hub) {
  try {
    return (await hub.get('/api/routines')).routines;
  } catch (error) {
    if (error instanceof HubError) return null;
    throw error;
  }
}

/** The ids of the new contents for tiles that wait for the person's yes (GET /api/proposed). */
const waiting = async (hub) => (await hub.get('/api/proposed')).proposed.filter((one) => one.state === 'open').map((one) => one.id);

/** Says yes to all that was proposed since `before`, as the person's press on "Take it over" does; how many were taken over. */
export async function takeOver(hub, before) {
  let taken = 0;
  for (const id of await waiting(hub)) {
    if (before.includes(id)) continue;
    try {
      await hub.call('POST', `/api/proposed/${id}/take`);
      taken += 1;
    } catch (error) {
      // What the hub refuses to take over stays out of the tile, and the checks say what is missing.
      if (!(error instanceof HubError)) throw error;
    }
  }
  return taken;
}

/**
 * The board's problems and the runtime errors browsers reported of its tiles (GET /api/check), as
 * one list of problems: a tile's runtime error is a problem of its folder.
 */
async function problemsOf(hub, board) {
  const check = await hub.get('/api/check').catch((error) => {
    if (error instanceof HubError) return null;
    throw error;
  });
  const runtime = (check?.runtimeErrors ?? []).map((e) => ({ level: 'error', file: `widgets/${e.widget}/index.html`, message: `runtime error: ${String(e.message ?? '').slice(0, 200)}` }));
  return [...(board.problems ?? []), ...runtime];
}

/** Which of the task's tiles a check names `refresh` with `run`: the harness runs their scripts after the run. */
const refreshedAfter = (task) => new Set(task.checks.filter((c) => c.check === 'refresh' && c.run).map((c) => c.tile));
/** Whether a check needs a tile's page in both languages. */
const wantsLanguages = (task) => task.checks.some((c) => c.check === 'languages');

/**
 * One repetition of one task: set up, send, wait, (look), observe, check, clean up. Never throws for
 * the task's own failure. `options.look` is a browser's look (look.mjs), or null.
 */
export async function runTask(hub, session, rawTask, rep, log, options = {}) {
  const task = resolveTask(rawTask, dateIn(session.timeZone));
  const base = { task: task.id, job: task.job, level: task.level, ...(task.needs && { needs: task.needs }), rep };
  let baseline;
  try {
    // The agents answer in the account's language (the page saves the browser's at the first
    // sign-in): a task is asked as a person of its language would ask it.
    if (session.language !== task.lang) {
      await hub.call('PUT', '/api/me', { language: task.lang });
      session.language = task.lang;
    }
    baseline = await baselineFor(hub, session, task, log);
    // An assistant leaves the board's files as they were; after another task's board the baseline
    // is restored.
    const [published, draft] = [await hub.get('/api/board?view=published'), await hub.get('/api/board')];
    if (shape(published) !== baseline.shape || draft.hasUnpublishedChanges) await restore(hub, baseline.sha, baseline.shape);
    for (const [key, tile] of Object.entries(task.tiles)) {
      if (tile.data !== null) await hub.call('PUT', `/api/data/${encodeURIComponent(baseline.names[key])}`, JSON.stringify(tile.data), { raw: true });
    }
  } catch (error) {
    return { ...base, passed: false, failed: `setup: ${error.message}`, notRun: 'setup', ms: null, run: null, answer: '', checks: [] };
  }
  // A task that needs the internet first sees that its tiles' scripts reach their service: when
  // they do not, the agent is not asked.
  if (task.needs?.includes('internet')) {
    const board = await hub.get('/api/board');
    for (const [key, name] of Object.entries(baseline.names)) {
      if (!board.widgets?.[name]?.manifest?.refresh) continue;
      const refreshed = await refreshNow(hub, name);
      if (!refreshed.ok) {
        const unreachable = UNREACHABLE.test(refreshed.message);
        log(`  ${key}'s refresh script failed before the run${unreachable ? ': the service could not be reached' : ''}: ${refreshed.message}`);
        return { ...base, passed: false, failed: `${unreachable ? 'internet' : 'setup'}: the refresh of ${name} before the run failed: ${refreshed.message}`, notRun: unreachable ? 'internet' : 'setup', ms: null, run: null, answer: '', checks: [] };
      }
    }
  }
  const routinesBefore = await routines(hub);
  const boardBefore = await hub.get('/api/board?view=published');
  const problemsBefore = await problemsOf(hub, boardBefore);
  const languages = wantsLanguages(task);
  const tilesBefore = {};
  for (const [key, name] of Object.entries(baseline.names)) tilesBefore[key] = await observeTile(hub, boardBefore, name, { languages });

  const proposedBefore = task.takesOver ? await waiting(hub) : [];
  // What the tiles hold after each message, where a check asks for it.
  const during = new Set(task.checks.filter((c) => c.after !== undefined).map((c) => c.tile));
  const talk = await converse(hub, task, log, Object.fromEntries(Object.entries(baseline.names).filter(([key]) => during.has(key))));
  const tookOver = task.takesOver ? await takeOver(hub, proposedBefore) : 0;
  // A builder's commit, its snapshot and its history arrive after the run's end.
  if (task.job === 'builder') {
    hub.lastCommitAt = Date.now();
    await hub.quiet();
  }
  let boardAfter = await hub.get('/api/board?view=published');
  const added = Object.keys(boardAfter.widgets ?? {}).filter((name) => !(name in (boardBefore.widgets ?? {})));
  const placed = pinnedNames(boardAfter.board?.pinned);
  const fresh = added.find((name) => placed.has(name)) ?? added[0];
  const nameOf = (key) => (key === 'new' ? fresh : baseline.names[key]);

  // The scripts a `refresh` check runs, as the page's "Refresh now": what they store is what is checked.
  const refreshed = {};
  for (const key of refreshedAfter(task)) {
    const name = nameOf(key);
    if (name && boardAfter.widgets?.[name]?.manifest?.refresh) refreshed[key] = await refreshNow(hub, name);
  }
  if (Object.keys(refreshed).length > 0) boardAfter = await hub.get('/api/board?view=published');
  const tiles = {};
  for (const [key, name] of Object.entries(baseline.names)) {
    tiles[key] = { name, before: tilesBefore[key], after: await observeTile(hub, boardAfter, name, { languages }), ...(during.has(key) ? { held: talk.held.map((all) => all[key]) } : {}) };
  }
  if (fresh) tiles.new = { name: fresh, before: null, after: await observeTile(hub, boardAfter, fresh, { languages }) };
  for (const [key, result] of Object.entries(refreshed)) if (tiles[key]?.after) tiles[key].after.refreshed = result;
  // The look, once the tiles' data was read (a step may tick something off) and before the board's
  // problems are: a browser that ran the tile has reported its errors by then.
  let looked = null;
  const lookAt = task.checks.some((c) => c.check === 'new-tile' || c.tile === 'new') ? 'new' : Object.keys(task.tiles)[0];
  if (options.look && task.job === 'builder' && lookAt) {
    const names = Object.fromEntries([...Object.keys(baseline.names), 'new'].map((key) => [key, nameOf(key)]).filter(([key, name]) => name && tiles[key]?.after));
    looked = names[lookAt] ? await options.look({ task, rep, name: names[lookAt], names }) : { ok: false, words: lookAt === 'new' ? 'no new tile to look at' : `the tile "${lookAt}" is gone`, pictures: [] };
  }
  const problemsAfter = await problemsOf(hub, looked ? await hub.get('/api/board?view=published') : boardAfter);
  const routinesAfter = await routines(hub);
  const seen = {
    run: talk.run,
    answer: talk.answer,
    startedAt: talk.startedAt,
    ...(talk.offeredAgain ? { offeredAgain: talk.offeredAgain } : {}),
    tiles,
    added,
    problems: { before: problemsBefore, after: problemsAfter },
    routines: { before: routinesBefore, after: routinesAfter },
    ...(looked ? { look: looked } : {}),
  };
  const verdict = runChecks(task, seen);
  const cleaned = await cleanUp(hub, session, baseline, routinesBefore, routinesAfter, log);
  return {
    ...base,
    passed: verdict.passed,
    failed: verdict.failed,
    // The hub did not start the run (the workspace offline, the agent signed out or paused): nothing of the agent's.
    ...(talk.run.status === 'refused' ? { notRun: 'refused' } : {}),
    ms: talk.ms,
    firstEventMs: talk.firstEventMs,
    firstWordsMs: talk.firstWordsMs,
    run: talk.run,
    answer: talk.answer.slice(0, 4000),
    ...(talk.messages ? { messages: talk.messages } : {}),
    // The builder offered the library first and was answered as "Build something new anyway" does.
    ...(talk.offered ? { offered: talk.offered, firstAnswer: talk.firstAnswer } : {}),
    ...(talk.offeredAgain ? { offeredAgain: talk.offeredAgain } : {}),
    added,
    ...(tookOver > 0 ? { tookOver } : {}),
    ...(Object.keys(refreshed).length > 0 ? { refreshed } : {}),
    ...(looked ? { look: { ok: looked.ok, ...(looked.notMade ? { notMade: true } : {}), words: looked.words, pictures: looked.pictures, ...(looked.steps ? { steps: looked.steps } : {}), ...(looked.faults ? { faults: looked.faults } : {}), ...(looked.notMeasured ? { notMeasured: looked.notMeasured } : {}) } } : {}),
    checks: verdict.checks,
    cleaned,
  };
}

/**
 * After a repetition: the board back to the task's baseline, which takes away the folders of the
 * tiles the run added (one commit of the board's history, as the page's restore makes it), and the
 * routines the run added deleted, as the page deletes one. The hub keeps what a tile holds under its
 * name, for when it comes back, so an added tile is emptied first: the next builder may choose the
 * same name for its own. What it removed, or why it could not.
 */
export async function cleanUp(hub, session, baseline, routinesBefore, routinesAfter, log) {
  const cleaned = { tiles: [], routines: [] };
  try {
    const known = new Set((routinesBefore ?? []).map((r) => r.id));
    for (const routine of routinesAfter ?? []) {
      if (known.has(routine.id)) continue;
      await hub.call('DELETE', `/api/routines/${encodeURIComponent(routine.id)}`);
      cleaned.routines.push(routine.title);
    }
    const [published, draft] = [await hub.get('/api/board?view=published'), await hub.get('/api/board')];
    const kept = new Set(Object.values(baseline.names));
    const baselineWidgets = new Set(JSON.parse(baseline.shape).widgets.map((w) => w.slice(0, w.lastIndexOf('@'))));
    cleaned.tiles = Object.keys(draft.widgets ?? {}).filter((name) => !baselineWidgets.has(name) && !kept.has(name));
    for (const tile of cleaned.tiles) await hub.call('PUT', `/api/data/${encodeURIComponent(tile)}`, 'null', { raw: true });
    if (shape(published) !== baseline.shape || draft.hasUnpublishedChanges || cleaned.tiles.length > 0) await restore(hub, baseline.sha, baseline.shape);
    if (cleaned.tiles.length + cleaned.routines.length > 0) log(`  cleaned up: ${[...cleaned.tiles.map((t) => `tile ${t}`), ...cleaned.routines.map((r) => `routine "${r}"`)].join(', ')}`);
  } catch (error) {
    log(`  could not clean up: ${error.message}`);
    return { ...cleaned, failed: error.message };
  }
  return cleaned;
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
