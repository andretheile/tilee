// `chats`: every connected runner has a run going at once and without a pause: each page sends its
// next message as soon as its run ended. Then again with 2, 4 and 8 times the runners (and a page
// for each), up to the accounts there are. Every answer is to arrive whole, in order, and once: the
// text a page's event stream carried for a run is compared with the text its stand-in runner played.

import { spread } from '../../load/stats.mjs';
import { verdict } from '../verdicts.mjs';
import { sleep } from '../world.mjs';
import { ChatLoop } from '../drivers.mjs';

/** The steps: the runners there are, then twice, four and eight times as many. */
const FACTORS = [1, 2, 4, 8];
/**
 * A run is given 60 seconds past its own length to end: the hub gives a trigger that long for its
 * answer (OUTCOME in crates/workspaces/src/lines.rs); a run that takes longer than that waits on the hub.
 */
const RUN_GRACE_MS = 60_000;
/** How often the runs at once are counted. */
const SAMPLE_MS = 1000;

/** The lags, in milliseconds, from a runner's delivery of text to the moment a page's stream showed it. */
function lagsOf(record, seen) {
  const out = [];
  let at = 0;
  for (const [sent, length] of record.delivered) {
    while (at < seen.pieces.length && seen.pieces[at][1] < length) at++;
    if (at >= seen.pieces.length) break;
    out.push(seen.pieces[at][0] - sent);
  }
  return out;
}

export default {
  name: 'chats',
  summary: 'every runner has a run going at once without a pause, then 2, 4 and 8 times as many; every answer arrives whole and once',
  minutes: (o) => (FACTORS.filter((f, i) => i === 0 || o.runners * FACTORS[i - 1] < o.accounts).length * (o.seconds + 30)) / 60 + 1,
  key: (entry) =>
    entry.numbers.steps.map((s) => `${s.runners} runners: ${s.atOnce} at once, lag ${s.lag.median}/${s.lag.p99} ms, wait 99th ${s.waitP99} ms`).join('; '),
  async run(world, o) {
    await world.start();
    const steps = [];
    const stages = [];
    let broken = 0;
    let duplicated = 0;
    let unended = 0;
    let compared = 0;
    for (const factor of FACTORS) {
      const want = Math.min(o.runners * factor, world.accounts.length);
      if (factor > 1 && want <= world.runners.size) break;
      const fresh = [...Array(want).keys()].filter((i) => !world.runners.has(world.accounts[i].handle));
      await world.addRunners(fresh);
      await world.addPages(fresh, { trackRuns: true });
      const pages = world.pages.filter((p) => p.board && p.options.chat);
      world.log(`  ${world.runners.size} runners, ${pages.length} pages chat without a pause: ${o.seconds} s`);
      const meter = world.meter(`×${factor}`);
      const chats = new ChatLoop(pages, { pauseMs: 0, waitMs: o.runMs + RUN_GRACE_MS });
      const atOnce = [];
      const sampler = setInterval(() => atOnce.push([...world.runners.values()].reduce((sum, r) => sum + r.runs.size, 0)), SAMPLE_MS);
      chats.start();
      await sleep(o.seconds * 1000);
      await chats.stop();
      clearInterval(sampler);
      const stage = await meter.finish({ factor });
      stages.push(stage);

      const lags = [];
      let stepBroken = 0;
      let stepDuplicated = 0;
      let stepUnended = 0;
      for (const [run, { page }] of chats.accepted) {
        const seen = page.runs.get(run);
        const record = world.runners.get(page.options.account.handle)?.played.get(run);
        if (!seen || seen.ends === 0) {
          stepUnended += 1;
          continue;
        }
        if (seen.ends > 1) stepDuplicated += 1;
        if (!record?.ended) continue;
        compared += 1;
        if (seen.text !== record.text) stepBroken += 1;
        lags.push(...lagsOf(record, seen));
        // What is checked is forgotten, so that a long run keeps its memory.
        page.runs.delete(run);
      }
      broken += stepBroken;
      duplicated += stepDuplicated;
      unended += stepUnended;
      const step = {
        factor,
        runners: world.runners.size,
        pages: pages.length,
        accepted: chats.accepted.size,
        atOnce: atOnce.length ? Math.max(...atOnce) : 0,
        lag: spread(lags),
        waitP99: stage.wait?.p99 ?? null,
        rssMaxMB: stage.memory ? Math.round(stage.memory.rssMax / 1e6) : null,
        unended: stepUnended,
        broken: stepBroken,
        duplicated: stepDuplicated,
      };
      steps.push(step);
      world.log(`  ×${factor}: ${step.accepted} runs, ${step.atOnce} at once, lag median ${step.lag.median} ms, 99th ${step.lag.p99} ms; wait 99th ${step.waitP99} ms; ${stepUnended} unended, ${stepBroken} broken, ${stepDuplicated} twice`);
    }
    const accepted = steps.reduce((sum, s) => sum + s.accepted, 0);
    const verdicts = [
      verdict(`every run ends, within its length and ${RUN_GRACE_MS / 1000} s`, accepted > 0 && unended === 0, { accepted, unended }, { graceS: RUN_GRACE_MS / 1000 }),
      verdict('every answer arrives whole and in order: the text a page\'s stream carried equals the text the runner played', compared > 0 && broken === 0, { compared, broken }, { broken: 0 }),
      verdict('no event is delivered twice: each run\'s end comes once', duplicated === 0, { duplicated }, { duplicated: 0 }),
    ];
    return { verdicts, stages, notes: [], numbers: { steps } };
  },
};
