// `runner-loss`: runners lose their connection in the middle of a run and come back some seconds
// later. Half of them lose only the connection (the network went; the process goes on, its trigger
// stream opens again after a second and its run's events keep coming, as the runner's outbox sends
// them again); the other half are a container that restarts without a word (its process gone, the
// run with it; it connects again as a new runner that knows nothing of the run). The hub's rule for
// a run that hears nothing: given up after 5 minutes (RUN_STALE_MS in hub/src/chat.ts, found by a
// sweep every 15 seconds); a disconnect itself changes nothing about a run (hub/src/hub.ts, the
// runner's presence).

import { verdict } from '../verdicts.mjs';
import { RUN_END_S } from './bounds.mjs';
import { sleep, until } from '../world.mjs';

/** The runner is back this many seconds after it went: a container's restart. */
const AWAY_S = 10;
/** It goes when its run is about half through. */
const AT_SHARE = 0.5;

export default {
  name: 'runner-loss',
  summary: 'runners lose their connection, or restart, in the middle of a run and come back seconds later',
  minutes: () => (RUN_END_S + 90) / 60,
  key: (entry) => {
    const n = entry.numbers;
    return `dropped: ${n.dropped.ended}/${n.dropped.of} ended (${JSON.stringify(n.dropped.statuses)}), last after ${n.dropped.lastS} s; restarted: ${n.restarted.ended}/${n.restarted.of} ended (${JSON.stringify(n.restarted.statuses)}), last after ${n.restarted.lastS} s`;
  },
  async run(world, o) {
    await world.start();
    const indices = [...Array(Math.min(o.runners, o.pages, world.accounts.length)).keys()];
    await world.addRunners(indices);
    const pages = (await world.addPages(indices, { reopen: true, trackRuns: true })).filter((p) => p.board);
    world.log(`  ${pages.length} pages, each with its runner; each sends a message`);
    const meter = world.meter('runner-loss');
    const runs = new Map();
    await Promise.all(
      pages.map(async (page, n) => {
        const run = await page.sendChat();
        if (run) runs.set(page, { run, restarted: n % 2 === 1 });
      }),
    );
    await sleep(o.runMs * AT_SHARE);
    const awayAt = performance.now();
    await Promise.all(
      [...runs].map(async ([page, entry]) => {
        const runner = world.runners.get(page.options.account.handle);
        if (!entry.restarted) runner.dropStream();
        else {
          await runner.stop();
          await sleep(AWAY_S * 1000);
          await runner.wake();
        }
      }),
    );
    world.log(`  ${runs.size} runners went; the restarted ones are back after ${AWAY_S} s; waiting for every run to end, at most ${RUN_END_S} s`);
    const ended = (page, run) => page.runs.get(run)?.ends > 0;
    await until(() => [...runs].every(([page, { run }]) => ended(page, run)), RUN_END_S * 1000, 1000);
    const stage = meter.finish();
    // None stays running at the hub; and no message was carried out twice.
    let stillRunning = 0;
    await Promise.all(
      [...runs].map(async ([page, { run }]) => {
        const chat = await page.call('page.chat-get', 'GET', '/api/chat?conversation=assistant');
        if (!chat || chat.run?.id === run || chat.queued > 0) stillRunning += 1;
      }),
    );
    let twice = 0;
    const of = (restarted) => {
      const list = [...runs].filter(([, e]) => e.restarted === restarted);
      const statuses = {};
      const times = [];
      for (const [page, { run }] of list) {
        const seen = page.runs.get(run);
        const status = seen?.ends > 0 ? seen.status : 'not ended';
        statuses[status] = (statuses[status] ?? 0) + 1;
        if (seen?.ends > 0 && seen.endedAt) times.push((seen.endedAt - awayAt) / 1000);
        const triggers = world.runners.get(page.options.account.handle).played.get(run)?.triggers ?? 0;
        if (triggers > 1) twice += 1;
      }
      return { of: list.length, ended: list.filter(([page, { run }]) => ended(page, run)).length, statuses, lastS: times.length ? Math.round(Math.max(...times)) : null };
    };
    const dropped = of(false);
    const restarted = of(true);
    const verdicts = [
      verdict(
        `the page sees every interrupted run end within ${RUN_END_S} s (the hub gives up a run that hears nothing for 5 minutes)`,
        runs.size > 0 && dropped.ended === dropped.of && restarted.ended === restarted.of,
        { dropped, restarted },
        { seconds: RUN_END_S },
      ),
      verdict('no run stays running or waiting at the hub', stillRunning === 0, { stillRunning }, { stillRunning: 0 }),
      verdict('no message is carried out twice: no run came to a runner a second time', twice === 0, { twice }, { twice: 0 }),
    ];
    return { verdicts, notes: [], stages: [stage], numbers: { runs: runs.size, dropped, restarted } };
  },
};
