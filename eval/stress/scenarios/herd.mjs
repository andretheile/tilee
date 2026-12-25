// `herd`: the morning. Every account with a runner gets a routine due in the same minute, made as the
// page makes one (POST /api/routines, a daily time in the account's time zone), while every
// workspace is asleep (the stand-in provisioner of the hub's tests, driven by eval/load/sleep.mjs).
// The hub wakes each a minute before its routine (EARLY in crates/workspaces/src/needs.rs), and starts
// the routine's run when it is due (the routines' tick, every 20 seconds). Then the same again with
// room for only a quarter of the workspaces at once: the provisioner refuses a start beyond that
// (code `memory_budget`), and the hub puts an idle workspace to sleep first, or tells the person the
// server is full and tries the wake again after 5 minutes (`again` in crates/workspaces/src/sleep/mod.rs).

import { addressOf, eachLimited } from '../../load/seed.mjs';
import { spread } from '../../load/stats.mjs';
import { verdict } from '../verdicts.mjs';
import { WAIT_P99_MS } from './bounds.mjs';
import { sleep, until } from '../world.mjs';

/**
 * The longest wait for every workspace to fall asleep: the hub stops none within 2 minutes of its
 * start (`young` in crates/workspaces/src/sleep/mod.rs), nor before SLEEP_AFTER (1 minute here) without a page, and looks every
 * 15 seconds; a minute more for the stops to be played.
 */
const ASLEEP_WAIT_MS = 5 * 60_000;
/** The routines are due at the first whole minute at least this far ahead: past the wake a minute before, with time to make them all. */
const DUE_AHEAD_MS = 2 * 60_000 + 15_000;
/**
 * Every routine is to have run within this time after its minute: the wake (the runner has 60
 * seconds to connect), the routines' tick (20 s), the run itself, and a minute of room.
 */
const RUN_WITHIN_MS = 60_000 + 20_000 + 60_000;
/** A failed wake is tried again after 5 minutes (`again` there): each wave beyond the budget waits that long. */
const RETRY_MS = 5 * 60_000;
/** Room for a quarter of the workspaces in the second morning. */
const BUDGET_SHARE = 0.25;
/** The account's time zone, as the seeding sets it. */
const TIME_ZONE = 'Europe/Berlin';

/** HH:MM of `date` in `timeZone`. */
function clockOf(date, timeZone) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

/** A request of account `i`'s page, with the seeded session. */
async function pageCall(world, i, method, route, body) {
  const res = await fetch(`${world.hub.origin}${route}`, {
    method,
    headers: { cookie: `board_session=${world.accounts[i].session}`, origin: world.hub.origin, 'x-forwarded-for': addressOf(i, 'page'), accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** One morning: every workspace asleep, then a routine each, due in the same minute. */
async function morning(world, driver, indices, name, { waitMs }) {
  const runners = indices.map((i) => world.runners.get(world.accounts[i].handle));
  const asleepBy = performance.now() + ASLEEP_WAIT_MS;
  const fell = await until(() => driver.asleep.size >= runners.length, ASLEEP_WAIT_MS, 1000);
  const asleep = driver.asleep.size;
  world.log(`  ${name}: ${asleep} of ${runners.length} workspaces asleep${fell ? '' : ` after ${Math.round((ASLEEP_WAIT_MS - (asleepBy - performance.now())) / 1000)} s`}`);
  const now = Date.now();
  const dueAt = Math.ceil((now + DUE_AHEAD_MS) / 60_000) * 60_000;
  const clock = clockOf(new Date(dueAt), TIME_ZONE);
  const madeAt = performance.now();
  const startsBefore = driver.starts;
  const routineIds = new Map();
  await eachLimited(indices, 8, async (i) => {
    const made = await pageCall(world, i, 'POST', '/api/routines', { title: `Morning ${name}`, prompt: 'Good morning: what is on today?', schedule: { kind: 'daily', times: [clock] } });
    routineIds.set(i, made?.id ?? null);
  });
  const dueIn = dueAt - Date.now();
  const duePerf = performance.now() + dueIn;
  world.log(`  ${name}: ${routineIds.size} routines due at ${clock} (${TIME_ZONE}), in ${Math.round(dueIn / 1000)} s`);
  const wokenEarly = driver.starts - startsBefore;
  // The stage begins a little before the wake.
  await sleep(Math.max(0, duePerf - 75_000 - performance.now()));
  const meter = world.meter(name);
  const runsOf = (runner) => [...runner.played.values()].filter((r) => r.triggeredAt !== null && r.triggeredAt >= madeAt);
  await until(() => runners.every((r) => runsOf(r).some((x) => x.ended)), Math.max(0, duePerf + waitMs - performance.now()), 1000);
  // A second run of one routine would come within its next tick.
  await sleep(25_000);
  const stage = await meter.finish({ asleep, budget: Number.isFinite(driver.budget) ? driver.budget : null });
  const starts = [];
  const ends = [];
  let once = 0;
  let twice = 0;
  let none = 0;
  for (const runner of runners) {
    const runs = runsOf(runner);
    if (runs.length === 0) none += 1;
    else if (runs.length > 1) twice += 1;
    else once += 1;
    for (const run of runs) {
      starts.push((run.triggeredAt - duePerf) / 1000);
      if (run.endedAt !== null) ends.push((run.endedAt - duePerf) / 1000);
    }
  }
  // What the hub says of each routine's last run.
  const lastRuns = {};
  await eachLimited(indices, 8, async (i) => {
    const list = await pageCall(world, i, 'GET', '/api/routines').catch(() => null);
    const routine = list?.routines?.find((r) => r.id === routineIds.get(i)) ?? list?.routines?.find((r) => r.title === `Morning ${name}`);
    const last = routine?.lastRun;
    const said = !last ? 'not run' : last.skipped ? `skipped: ${last.skipped}` : last.ok === true ? 'ran' : last.ok === false ? `failed: ${(last.message ?? '').slice(0, 80)}` : 'going';
    lastRuns[said] = (lastRuns[said] ?? 0) + 1;
  });
  const s = (list) => ({ ...spread(list.map((x) => x * 1000)), count: list.length });
  return {
    name,
    stage,
    asleep,
    of: runners.length,
    wokenEarly,
    refused: driver.refused,
    once,
    twice,
    none,
    lastRuns,
    // Seconds from the due minute, given in milliseconds by spread().
    startMs: s(starts),
    endMs: s(ends),
  };
}

export default {
  name: 'herd',
  summary: 'every workspace asleep, then every account\'s routine due in the same minute; again with room for a quarter of the workspaces',
  minutes: () => (2 * (ASLEEP_WAIT_MS + DUE_AHEAD_MS + RUN_WITHIN_MS) + 3 * RETRY_MS) / 60_000,
  key: (entry) =>
    entry.numbers.mornings
      .map((m) => `${m.name}: ${m.once}/${m.of} ran once, start median ${Math.round(m.startMs.median / 100) / 10} s, last end ${Math.round(m.endMs.max / 100) / 10} s after the minute; ${m.refused} starts refused`)
      .join('; '),
  async run(world, o) {
    await world.start();
    const indices = [...Array(Math.min(o.runners, world.accounts.length)).keys()];
    await world.addRunners(indices);
    const driver = await world.provisioner(world.runners);
    world.log(`  ${world.runners.size} runners; the provisioner starts and stops their workspaces`);
    const mornings = [];
    mornings.push(await morning(world, driver, indices, 'morning', { waitMs: RUN_WITHIN_MS }));
    const budget = Math.max(1, Math.ceil(indices.length * BUDGET_SHARE));
    driver.budget = budget;
    driver.refused = 0;
    await driver.inventory();
    const waves = Math.ceil(indices.length / budget) - 1;
    mornings.push(await morning(world, driver, indices, `room for ${budget}`, { waitMs: RUN_WITHIN_MS + waves * RETRY_MS }));
    const verdicts = [];
    const notes = [];
    for (const m of mornings) {
      if (m.asleep < m.of) notes.push(`${m.name}: only ${m.asleep} of ${m.of} workspaces fell asleep within ${ASLEEP_WAIT_MS / 60_000} minutes`);
      if (m.wokenEarly > 0) notes.push(`${m.name}: ${m.wokenEarly} workspaces woke while the routines were made, before their wake`);
      verdicts.push(verdict(`${m.name}: every routine ran exactly once`, m.once === m.of, { once: m.once, twice: m.twice, none: m.none, of: m.of }, { once: m.of }));
      const failedWake = Object.entries(m.lastRuns).filter(([k]) => /^failed|^skipped|^not run/.test(k));
      verdicts.push(verdict(`${m.name}: no routine failed or was skipped for a workspace that did not wake`, failedWake.length === 0, m.lastRuns, { failed: 0 }));
      verdicts.push(verdict(`${m.name}: 1 of 100 questions that need nothing waits under ${WAIT_P99_MS} ms`, (m.stage.wait?.p99 ?? Infinity) < WAIT_P99_MS, { p99: m.stage.wait?.p99 ?? null }, { ms: WAIT_P99_MS }));
    }
    return { verdicts, notes, stages: mornings.map((m) => m.stage), numbers: { mornings: mornings.map(({ stage, ...rest }) => rest) } };
  },
};
