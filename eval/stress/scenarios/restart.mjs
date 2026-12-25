// The core of `hub-kill` and `hub-stop`: in the middle of an active stage (the load benchmark's
// activity, chats running, every page writing a data entry of its own), the hub's process is ended
// with `signal` and started again on the same data folder and ports, `restarts` times at different
// moments. The pages' event streams open again as a browser opens them; the runners connect again
// as a runner does; chats and writes go on.

import { medianAndLast, verdict } from '../verdicts.mjs';
import { ChatLoop, DataWriter, Gaps } from '../drivers.mjs';
import { sleep, until } from '../world.mjs';

const round1 = (n) => Math.round(n * 10) / 10;

/** The key numbers of `hub-kill` and `hub-stop` for the table. */
export function restartKey(entry) {
  const r = entry.numbers.restarts ?? [];
  const down = r.map((x) => x.downMs).join(', ');
  const back = Math.max(...r.map((x) => Math.max(x.runners.last ?? 0, x.pages.last ?? 0)));
  const gaps = r.map((x) => x.gapMs ?? '–').join(', ');
  const c = entry.numbers.chats ?? {};
  return `down ${down} ms; everyone back after ${back} s at the last; gaps ${gaps} ms; ${c.accepted} runs accepted (${Object.entries(c.statuses ?? {}).map(([k, n]) => `${n} ${k}`).join(', ')})`;
}

/**
 * @param {import('../world.mjs').World} world
 * @param {object} o the command's options
 * @param {{ signal: 'SIGKILL' | 'SIGTERM', restarts: number, bounds: { reconnectS: number, runEndS: number, writeEveryMs: number, chatPauseMs: number } }} how
 */
export async function restartScenario(world, o, { signal, restarts, bounds }) {
  const notes = [];
  await world.start();
  const runnerCount = Math.min(o.runners, world.accounts.length);
  const pageCount = Math.min(o.pages, world.accounts.length);
  // The pages are those of the first accounts, so that as many as there are runners can chat.
  const runnerIndices = [...Array(runnerCount).keys()];
  await world.addRunners(runnerIndices);
  const pages = await world.addPages([...Array(pageCount).keys()], { reopen: true, trackRuns: true });
  const loaded = pages.filter((p) => p.board);
  const chatPages = loaded.filter((p) => p.options.chat);
  world.log(`  ${world.runners.size} runners, ${loaded.length} pages (${chatPages.length} of them chat)`);

  const gaps = new Gaps(world.recorder);
  const meter = world.meter('active');
  const activity = world.activity(loaded, { rate: o.rate });
  const chats = new ChatLoop(chatPages, { pauseMs: bounds.chatPauseMs });
  chats.start();
  const writer = new DataWriter(chatPages, { everyMs: bounds.writeEveryMs });
  writer.start();

  const stageMs = o.seconds * 1000;
  const stageStart = performance.now();
  const restartsDone = [];
  let lastStart = null;
  for (let n = 1; n <= restarts; n++) {
    // At different moments: spread over the stage, each a little off its even place.
    const due = stageStart + (stageMs * n) / (restarts + 1) + (Math.random() - 0.5) * (stageMs / (restarts + 1)) * 0.4;
    await sleep(Math.max(0, due - performance.now()));
    const logFrom = world.hub.logSize();
    const downAt = performance.now();
    await world.hub.kill(signal);
    const startMs = await world.hub.start();
    const upAt = performance.now();
    lastStart = upAt;
    // What the hub holds of each page's acknowledged writes, read while nothing is on its way.
    await writer.pause();
    const writes = await writer.check();
    writer.resume();
    const runnerSeconds = [];
    const pageSeconds = [];
    const back = await until(
      () => [...world.runners.values()].every((r) => r.connected && r.connectedAt > downAt) && loaded.every((p) => p.events.isOpen && p.events.openedAt > downAt),
      (bounds.reconnectS + 10) * 1000,
      100,
    );
    for (const r of world.runners.values()) if (r.connected && r.connectedAt > downAt) runnerSeconds.push(Math.max(0, (r.connectedAt - upAt) / 1000));
    for (const p of loaded) if (p.events.isOpen && p.events.openedAt > downAt) pageSeconds.push(Math.max(0, (p.events.openedAt - upAt) / 1000));
    // The first log lines of a start are written within its first seconds.
    await sleep(2000);
    const errors = world.errorsInLog(logFrom);
    const entry = {
      n,
      atSecond: Math.round((downAt - stageStart) / 1000),
      downMs: Math.round(upAt - downAt),
      startMs: Math.round(startMs),
      allBack: back,
      runners: { back: runnerSeconds.length, of: world.runners.size, ...medianAndLast(runnerSeconds) },
      pages: { back: pageSeconds.length, of: loaded.length, ...medianAndLast(pageSeconds) },
      writes,
      logErrors: errors.length,
      logErrorLines: errors.slice(0, 3).map((line) => line.slice(0, 300)),
      gapMs: null,
      downFrom: downAt,
    };
    restartsDone.push(entry);
    world.log(`  ${signal} ${n}: down ${entry.downMs} ms; runners back ${entry.runners.back}/${entry.runners.of} (last ${entry.runners.last} s), pages ${entry.pages.back}/${entry.pages.of} (last ${entry.pages.last} s); ${writes.lost.length} writes lost`);
  }
  await sleep(Math.max(0, stageStart + stageMs - performance.now()));
  await chats.stop();
  await world.stopActivity(activity);
  await writer.pause();
  const lastWrites = await writer.check();
  await writer.stop();

  // Every accepted run ends: by its runner's end, or by the hub's own rule for a run that hears
  // nothing (SILENT in crates/chat/src/lib.rs).
  const accepted = [...chats.accepted];
  const accountsOf = new Map();
  for (const [run, { page }] of accepted) {
    if (!accountsOf.has(page)) accountsOf.set(page, new Set());
    accountsOf.get(page).add(run);
  }
  const stillGoing = async () => {
    const going = [];
    await Promise.all(
      [...accountsOf].map(async ([page, runs]) => {
        const chat = await page.call('page.chat-get', 'GET', '/api/chat?conversation=assistant');
        if (!chat) return going.push(...runs);
        const current = chat.run?.id;
        if ((current && runs.has(current)) || chat.queued > 0) going.push(...[...runs].filter((r) => !(page.runs.get(r)?.ends > 0)));
      }),
    );
    return going;
  };
  const endBy = lastStart + bounds.runEndS * 1000;
  let going = await stillGoing();
  while (going.length > 0 && performance.now() < endBy) {
    await sleep(5000);
    going = await stillGoing();
  }
  const runEndS = round1((performance.now() - lastStart) / 1000);
  const stage = await meter.finish({ restarts: restartsDone.length });
  gaps.close();
  for (const r of restartsDone) {
    r.gapMs = gaps.gapAfter(r.downFrom);
    if (r.gapMs !== null) r.gapMs = Math.round(r.gapMs);
    delete r.downFrom;
  }

  // Exactly once, by the stand-in runner's count of the triggers it got per run.
  let lost = 0;
  let twice = 0;
  for (const [run, { page }] of accepted) {
    const runner = world.runners.get(page.options.account.handle);
    const triggers = runner?.played.get(run)?.triggers ?? 0;
    if (triggers === 0) lost += 1;
    else if (triggers > 1) twice += 1;
  }
  // How each ended, as the page's stream said, or, where the stream missed the end (it was closed
  // just then), as the chat's messages say: an answer of the agent's, or a notice.
  const statuses = {};
  const messages = new Map();
  for (const page of accountsOf.keys()) messages.set(page, (await page.call('page.chat-get', 'GET', '/api/chat?conversation=assistant'))?.messages ?? []);
  for (const [run, { page }] of accepted) {
    const seen = page.runs.get(run);
    let status = seen?.resynced ? `${seen.status} (read when the stream opened again)` : seen?.status;
    if (!status || status === 'running' || status === 'queued') {
      const said = messages.get(page).filter((m) => m.run === run);
      status = said.some((m) => m.role === 'agent') ? 'done (stream missed it)' : said.length > 0 ? 'ended with a notice (stream missed it)' : going.includes(run) ? 'still going' : 'ended, not said';
    }
    statuses[status] = (statuses[status] ?? 0) + 1;
  }

  const runnerLast = Math.max(...restartsDone.map((r) => r.runners.last ?? Infinity));
  const pageLast = Math.max(...restartsDone.map((r) => r.pages.last ?? Infinity));
  const allBack = restartsDone.every((r) => r.allBack);
  const writesLost = restartsDone.reduce((sum, r) => sum + r.writes.lost.length, 0) + lastWrites.lost.length;
  const writesChecked = restartsDone.reduce((sum, r) => sum + r.writes.checked, 0);
  const unread = restartsDone.reduce((sum, r) => sum + r.writes.unread, 0);
  const logErrors = restartsDone.reduce((sum, r) => sum + r.logErrors, 0);
  if (unread > 0) notes.push(`${unread} read-backs of a page's entry failed after a start and were not checked`);
  if (chatPages.length === 0) notes.push('no page of an account with a runner: no chat ran');

  const verdicts = [
    verdict(
      `after every ${signal}, every runner is connected again and every page's event stream is open again within ${bounds.reconnectS} s of the hub's first answer`,
      allBack && runnerLast <= bounds.reconnectS && pageLast <= bounds.reconnectS,
      { runnersLastS: runnerLast, pagesLastS: pageLast, runnersMedianS: restartsDone.map((r) => r.runners.median), pagesMedianS: restartsDone.map((r) => r.pages.median) },
      { seconds: bounds.reconnectS },
    ),
    verdict(
      `every chat message the hub accepted came to its runner exactly once (none lost, none carried out twice)`,
      accepted.length > 0 && lost === 0 && twice === 0,
      { accepted: accepted.length, lost, twice },
      { lost: 0, twice: 0 },
    ),
    verdict(
      `no accepted run is still running or waiting ${bounds.runEndS} s after the last start`,
      going.length === 0,
      { stillGoing: going.length, waitedS: runEndS, statuses },
      { seconds: bounds.runEndS },
    ),
    verdict(
      `every data write the hub acknowledged before a ${signal} is read back as written`,
      writesLost === 0 && writesChecked > 0,
      { checked: writesChecked, lost: writesLost },
      { lost: 0 },
    ),
    verdict(`the hub's log after each start holds no error`, logErrors === 0, { errorLines: logErrors }, { errorLines: 0 }),
  ];
  const numbers = {
    restarts: restartsDone,
    chats: { sent: chats.sent, accepted: accepted.length, statuses },
    writes: { lastCheck: lastWrites },
  };
  return { verdicts, numbers, stages: [stage], notes };
}
