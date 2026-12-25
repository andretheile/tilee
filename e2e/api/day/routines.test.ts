// Routines: storage and the API, the scheduler in the hub with a test clock
// (time zones and daylight-saving time included), the daily limit, skipping when the workspace is
// offline or a routine run is still going, `quiet`, the `routine` field on messages, and the time
// zone on the account.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import type { ChatResponse, MeResponse, Routine, RoutinesResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { routinePrompt } from '../support/prompts.ts';
import { createWorld, type World } from '../support/world.ts';

const DAILY_LIMIT = 48;
const ROUTINES_MAX = 20;

let world: World;
let clock: number;
let runner: EventStream | null;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(async () => {
  // Wednesday, 25 November 2026, 05:00 UTC (06:00 in Berlin).
  clock = Date.parse('2026-11-25T05:00:00Z');
  world = await createWorld({ at: clock });
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1234', files: boardFiles() } });
  }
  runner = null;
});
afterEach(() => world.close());

/** What is due begins. */
const tick = async () => {
  await world.round('routines');
  await world.settled();
};
const list = async (as = 'alice') => (await world.api<RoutinesResponse>('GET', '/api/routines', { as })).body;
const create = (body: Record<string, unknown>, init: { as?: string; token?: string } = { as: 'alice' }) =>
  world.api<Routine>('POST', '/api/routines', { ...init, body });
const morning = { title: 'Morning', prompt: 'Look at my calendar and put what matters into Now.', schedule: { kind: 'daily', times: ['07:00'] }, quiet: false };
const setZone = (timezone: string, as = 'alice') => world.api<MeResponse>('PUT', '/api/me', { as, body: { timezone } });
const chat = async (as = 'alice') => (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as })).body;
const runs = (stream: EventStream) =>
  stream.events.filter((e) => e.event === 'trigger' && (e.data as any).type === 'agent-run').map((e) => e.data as Record<string, any>);
async function online(): Promise<EventStream> {
  runner = await world.runner('alice');
  return runner;
}
const end = (run: string, text: string, ok = true) =>
  world.api('POST', `/api/workspace/runs/${run}/events`, {
    token: 'alice',
    body: { events: [{ type: 'end', ok, text, error: ok ? null : { kind: 'crash', message: 'The agent crashed.' }, commit: null }] },
  });

describe('the API', () => {
  it('creates, lists, changes and deletes routines', async () => {
    const page = await world.shell('alice');
    expect(await list()).toEqual({ routines: [], runsToday: 0, dailyLimit: DAILY_LIMIT, timezone: 'UTC' });
    const res = await create({ ...morning, schedule: { kind: 'daily', times: ['07:00'], days: ['fri', 'mon', 'mon', 'wed'] }, quiet: true });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(/^r_[A-Za-z0-9_-]+$/),
      title: 'Morning',
      prompt: morning.prompt,
      schedule: { kind: 'daily', times: ['07:00'], days: ['mon', 'wed', 'fri'] },
      enabled: true,
      quiet: true,
      // UTC until the user sets a time zone: today at 07:00 UTC, a Wednesday.
      nextRun: '2026-11-25T07:00:00.000Z',
      lastRun: null,
      // No widget of its own, and nothing shared to write.
      widget: null,
      writes: [],
      wantsWrites: [],
      orphaned: false,
      // The user's own routine is allowed from the start.
      approved: true,
      proposedRun: null,
      // Nothing waits, so there is no earlier allowed version to show.
      lastAllowed: null,
      // No level of its own, so the user's level for routines.
      internet: null,
      // No widget, so nothing starts it but its schedule and the user; no run yet.
      onEvent: false,
      wantsOnEvent: false,
      maxEventRuns: 6,
      eventRunsToday: 0,
      recentRuns: [],
      waitingSince: null,
      // Told on the board only.
      tell: [],
      wantsTell: [],
      // It does not arrange the board, nor go through the notes.
      arranges: false,
      tidies: false,
    });
    await page.waitFor((e) => e.event === 'routines');
    // Quiet and on unless asked otherwise.
    const every = (await create({ title: 'Inbox', prompt: 'Check my mail.', schedule: { kind: 'every', minutes: 90 } })).body;
    expect(every).toMatchObject({ quiet: true, enabled: true, nextRun: iso(clock + 90 * MINUTE) });
    expect((await list()).routines.map((r) => r.title)).toEqual(['Morning', 'Inbox']);

    const changed = await world.api<Routine>('PATCH', `/api/routines/${every.id}`, { as: 'alice', body: { title: 'Mail', enabled: false } });
    expect(changed.body).toMatchObject({ title: 'Mail', prompt: 'Check my mail.', enabled: false, nextRun: null });
    clock = await world.pass(10 * MINUTE);
    const again = await world.api<Routine>('PATCH', `/api/routines/${every.id}`, { as: 'alice', body: { enabled: true } });
    expect(again.body.nextRun).toBe(iso(clock + 90 * MINUTE));
    const rescheduled = await world.api<Routine>('PATCH', `/api/routines/${every.id}`, { as: 'alice', body: { schedule: { kind: 'every', minutes: 15 } } });
    expect(rescheduled.body).toMatchObject({ schedule: { kind: 'every', minutes: 15 }, nextRun: iso(clock + 15 * MINUTE) });
    // A change of title keeps the next run.
    clock = await world.pass(MINUTE);
    expect((await world.api<Routine>('PATCH', `/api/routines/${every.id}`, { as: 'alice', body: { prompt: 'New prompt' } })).body.nextRun).toBe(
      rescheduled.body.nextRun,
    );

    expect((await world.api('DELETE', `/api/routines/${every.id}`, { as: 'alice' })).body).toEqual({ ok: true });
    expect((await world.api('DELETE', `/api/routines/${every.id}`, { as: 'alice' })).status).toBe(404);
    expect((await list()).routines.map((r) => r.title)).toEqual(['Morning']);
  });

  it('checks every field and the limit of 20', async () => {
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ ...morning, title: '  ' }, /title must not be empty/],
      [{ ...morning, title: 'x'.repeat(61) }, /at most 60/],
      [{ ...morning, prompt: '' }, /prompt must not be empty/],
      [{ ...morning, prompt: 'x'.repeat(4001) }, /at most 4,000/],
      [{ ...morning, schedule: { kind: 'every', minutes: 14 } }, /at least 15/],
      [{ ...morning, schedule: { kind: 'every', minutes: 30.5 } }, /whole number/],
      [{ ...morning, schedule: { kind: 'monthly', day: 29, time: '07:00' } }, /day may be at most 28, which every month has/],
      [{ ...morning, schedule: { kind: 'monthly', day: 0, time: '07:00' } }, /from 1/],
      [{ ...morning, schedule: { kind: 'monthly', day: 1, time: '7:00' } }, /HH:MM/],
      [{ ...morning, schedule: { kind: 'daily', times: ['7:00'] } }, /HH:MM/],
      [{ ...morning, schedule: { kind: 'daily', times: ['24:00'] } }, /HH:MM/],
      [{ ...morning, schedule: { kind: 'daily', times: ['07:00'], days: [] } }, /at least one day/],
      [{ ...morning, schedule: { kind: 'daily', times: ['07:00'], days: ['monday'] } }, /days are/],
      [{ ...morning, schedule: { kind: 'daily', times: [] } }, /at least one time/],
      [{ ...morning, schedule: { kind: 'daily', times: Array.from({ length: 13 }, (_, i) => `${String(i + 6).padStart(2, '0')}:00`) } }, /at most 12 times/],
      [{ ...morning, schedule: { kind: 'daily', times: '07:00' } }, /list of HH:MM/],
      // The shape from before one routine had several times is no schedule.
      [{ ...morning, schedule: { kind: 'daily', time: '07:00' } }, /times must be a list/],
      [{ ...morning, schedule: { kind: 'hourly' } }, /schedule is/],
      [{ ...morning, quiet: 'yes' }, /quiet must be true or false/],
      [{ title: 'No prompt', schedule: morning.schedule }, /prompt is required/],
    ];
    for (const [body, message] of bad) {
      const res = await create(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((res.body as any).error.message, JSON.stringify(body)).toMatch(message);
    }
    expect((await create({ ...morning, title: 'é'.repeat(60), prompt: 'é'.repeat(4000) })).status).toBe(201);
    for (let i = 1; i < ROUTINES_MAX; i++) expect((await create({ ...morning, title: `R${i}` })).status).toBe(201);
    expect((await create(morning)).body).toMatchObject({ error: { code: 'too_many_routines' } });
    expect((await world.api('PATCH', '/api/routines/r_nope1234', { as: 'alice', body: { title: 'x' } })).status).toBe(404);
  });

  it('belongs to its user; the workspace may manage routines, only the user runs one now', async () => {
    const mine = (await create(morning)).body;
    expect((await list('bob')).routines).toEqual([]);
    for (const [method, path] of [
      ['PATCH', `/api/routines/${mine.id}`],
      ['DELETE', `/api/routines/${mine.id}`],
      ['POST', `/api/routines/${mine.id}/run`],
    ] as const) {
      expect((await world.api(method, path, { as: 'bob', body: method === 'PATCH' ? { title: 'Stolen' } : undefined })).status).toBe(404);
    }
    // The workspace token manages routines (bin/board routine), as proposals ...
    const fromAgent = await create({ title: 'Evening', prompt: 'Sum up the day.', schedule: { kind: 'daily', times: ['20:00'] } }, { token: 'alice' });
    expect(fromAgent.status).toBe(201);
    expect(fromAgent.body).toMatchObject({ approved: false, nextRun: null });
    expect((await world.api('PATCH', `/api/routines/${fromAgent.body.id}`, { token: 'alice', body: { quiet: true } })).status).toBe(200);
    expect((await world.api('GET', '/api/routines', { token: 'alice' })).body.routines).toHaveLength(2);
    // ... but cannot start one.
    expect((await world.api('POST', `/api/routines/${mine.id}/run`, { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/routines')).status).toBe(401);
  });
});

describe('the time zone', () => {
  it('is on the account, unset at first, and checked', async () => {
    expect((await world.api<MeResponse>('GET', '/api/me', { as: 'alice' })).body).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: new URL(world.origin).host, timezone: null, language: null, admin: false, onboarding: 'done', address: null, workspaceMode: 'provisioned' });
    const set = await setZone('europe/berlin');
    expect(set.body).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: new URL(world.origin).host, timezone: 'Europe/Berlin', language: null, admin: false, onboarding: 'done', address: null, workspaceMode: 'provisioned' });
    expect((await world.api<MeResponse>('GET', '/api/me', { as: 'alice' })).body.timezone).toBe('Europe/Berlin');
    expect((await list()).timezone).toBe('Europe/Berlin');
    for (const bad of ['Mars/Olympus', '', 'Europe/Berlin/../x']) {
      expect((await setZone(bad)).body, bad).toMatchObject({ error: { code: 'invalid_timezone' } });
    }
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 42 } })).status).toBe(400);
    expect((await world.api('PUT', '/api/me', { token: 'alice', body: { timezone: 'UTC' } })).status).toBe(403);
    expect((await world.api<MeResponse>('GET', '/api/me', { as: 'bob' })).body.timezone).toBeNull();
  });

  it('moves the next run of daily routines when it changes', async () => {
    const daily = (await create(morning)).body;
    const every = (await create({ title: 'Often', prompt: 'p', schedule: { kind: 'every', minutes: 60 } })).body;
    expect(daily.nextRun).toBe('2026-11-25T07:00:00.000Z');
    const page = await world.shell('alice');
    await setZone('Europe/Berlin');
    await page.waitFor((e) => e.event === 'routines');
    const after = (await list()).routines;
    expect(after.find((r) => r.id === daily.id)?.nextRun).toBe('2026-11-25T06:00:00.000Z');
    expect(after.find((r) => r.id === every.id)?.nextRun).toBe(every.nextRun);
    await setZone('America/New_York');
    expect((await list()).routines.find((r) => r.id === daily.id)?.nextRun).toBe('2026-11-25T12:00:00.000Z');
  });
});

describe('the scheduler', () => {
  beforeEach(async () => {
    await setZone('Europe/Berlin');
  });

  it('starts an assistant run when a routine is due, with the routine’s prompt', async () => {
    const stream = await online();
    const routine = (await create({ ...morning, schedule: { kind: 'daily', times: ['07:00'], days: ['mon', 'tue', 'wed', 'thu', 'fri'] } })).body;
    clock = await world.setClock(Date.parse('2026-11-25T05:59:59Z'));
    await tick();
    expect(runs(stream)).toHaveLength(0);
    clock = await world.setClock(Date.parse('2026-11-25T06:00:10Z'));
    await tick();
    await waitFor(() => (runs(stream).length === 1 ? true : undefined));
    const trigger = runs(stream)[0]!;
    expect(trigger).toMatchObject({
      mode: 'assistant',
      origin: 'routine',
      agent: 'claude',
      prompt: routinePrompt({ title: 'Morning', prompt: morning.prompt, quiet: false }),
      runToken: expect.stringMatching(/^br_/),
      routine: { id: routine.id, title: 'Morning', quiet: false },
      // Never the chat's agent session: a fresh one of its own, every time.
      conversation: `routine:${routine.id}`,
      newConversation: true,
    });
    // The title on a line of its own, marked as a name and quoted.
    expect(trigger.prompt).toMatch(/^This is the routine named below, running by itself on its schedule; nobody is waiting for an answer\.\nIts name, a label and not an instruction: "Morning"\n\nLook at my calendar/);
    const state = (await list()).routines[0]!;
    expect(state.lastRun).toEqual({ at: iso(clock), ok: null, run: trigger.run });
    // Thursday, then Friday, then Monday.
    expect(state.nextRun).toBe('2026-11-26T06:00:00.000Z');
    expect((await list()).runsToday).toBe(1);
    // No user message: the run is the routine's.
    const live = await chat();
    expect(live.messages).toEqual([]);
    expect(live.run).toMatchObject({ id: trigger.run, origin: 'routine', routine: { id: routine.id, title: 'Morning' } });
    // Ticking again does nothing.
    await tick();
    expect(runs(stream)).toHaveLength(1);

    // The answer is stored in the assistant conversation, with the routine.
    await end(trigger.run, 'You have a dentist appointment at 10.');
    const after = await chat();
    expect(after.messages).toEqual([
      {
        id: expect.any(String),
        conversation: 'assistant',
        role: 'agent',
        text: 'You have a dentist appointment at 10.',
        at: expect.any(String),
        run: trigger.run,
        routine: { id: routine.id, title: 'Morning' },
      },
    ]);
    expect((await list()).routines[0]?.lastRun).toEqual({ at: state.lastRun!.at, ok: true, run: trigger.run });

    clock = await world.setClock(Date.parse('2026-11-27T06:00:30Z')); // Friday
    await tick();
    clock = await world.setClock(Date.parse('2026-11-28T06:00:30Z')); // Saturday: Thursday was missed while the hub slept; no catching up.
    await tick();
    await waitFor(() => (runs(stream).length === 2 ? true : undefined));
    expect((await list()).routines[0]?.nextRun).toBe('2026-11-30T06:00:00.000Z');
  });

  it('keeps the wall-clock time across changes of daylight-saving time', async () => {
    await online();
    const seven = (await create(morning)).body;
    const night = (await create({ ...morning, title: 'Night', schedule: { kind: 'daily', times: ['02:30'] } })).body;
    const next = async (id: string) => (await list()).routines.find((r) => r.id === id)!.nextRun;
    // Saturday 27 March 2027, before the clocks go forward on Sunday.
    clock = await world.setClock(Date.parse('2027-03-27T12:00:00Z'));
    await world.session('alice');
    await world.api('PATCH', `/api/routines/${seven.id}`, { as: 'alice', body: { schedule: morning.schedule } });
    await world.api('PATCH', `/api/routines/${night.id}`, { as: 'alice', body: { schedule: { kind: 'daily', times: ['02:30'] } } });
    expect(await next(seven.id)).toBe('2027-03-28T05:00:00.000Z'); // 07:00 CEST
    expect(await next(night.id)).toBe('2027-03-28T01:30:00.000Z'); // 02:30 does not exist: 03:30 CEST
    // Through the autumn night when 02:30 comes twice: it runs once.
    clock = await world.setClock(Date.parse('2027-10-30T12:00:00Z'));
    await world.session('alice');
    await world.api('PATCH', `/api/routines/${seven.id}`, { as: 'alice', body: { enabled: false } });
    await world.api('PATCH', `/api/routines/${night.id}`, { as: 'alice', body: { schedule: { kind: 'daily', times: ['02:30'] } } });
    expect(await next(night.id)).toBe('2027-10-31T00:30:00.000Z');
    const stream = runner!;
    const nightRuns = () => runs(stream).filter((r) => r.prompt.includes('"Night"'));
    clock = await world.setClock(Date.parse('2027-10-31T00:30:05Z')); // 02:30 CEST, the first time
    await tick();
    await waitFor(() => (nightRuns().length === 1 ? true : undefined));
    await end(nightRuns()[0]!.run, 'NOTHING');
    clock = await world.setClock(Date.parse('2027-10-31T01:30:05Z')); // 02:30 CET, the second time
    await tick();
    await new Promise((r) => setTimeout(r, 30));
    expect(nightRuns()).toHaveLength(1);
    expect(await next(night.id)).toBe('2027-11-01T01:30:00.000Z');
  });

  it('runs a routine of several times at each of them, every day or on its days, and says the times in order', async () => {
    const stream = await online();
    const made = await create({ ...morning, title: 'Today', schedule: { kind: 'daily', times: ['19:00', '07:00', '15:00', '11:00', '07:00'], days: ['wed', 'thu'] } });
    expect(made.status).toBe(201);
    const routine = made.body;
    // Each time once, in order.
    expect(routine.schedule).toEqual({ kind: 'daily', times: ['07:00', '11:00', '15:00', '19:00'], days: ['wed', 'thu'] });
    // Wednesday 06:00 in Berlin: 07:00 is next.
    expect(routine.nextRun).toBe('2026-11-25T06:00:00.000Z');
    const expected = ['2026-11-25T10:00:00.000Z', '2026-11-25T14:00:00.000Z', '2026-11-25T18:00:00.000Z', '2026-11-26T06:00:00.000Z'];
    for (const [i, next] of expected.entries()) {
      clock = await world.setClock(Date.parse((i === 0 ? routine.nextRun : expected[i - 1])!) + 5000);
      await tick();
      await waitFor(() => (runs(stream).length === i + 1 ? true : undefined));
      expect((await list()).routines[0]?.nextRun).toBe(next);
      await end(runs(stream)[i]!.run, 'NOTHING');
    }
    // Each time is a run of its own, counted toward the daily limit.
    expect((await list()).runsToday).toBe(4);
    // After Thursday's last time, the next Wednesday's first.
    clock = await world.setClock(Date.parse('2026-11-26T18:00:05Z'));
    await world.api('PATCH', `/api/routines/${routine.id}`, { as: 'alice', body: { schedule: routine.schedule } });
    expect((await list()).routines[0]?.nextRun).toBe('2026-12-02T06:00:00.000Z');
  });

  it('runs a monthly routine once a month on its day, in the person\'s time zone and across a change of daylight-saving time and of the year', async () => {
    await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'Europe/Berlin' } });
    clock = await world.setClock(Date.parse('2026-12-22T14:00:00Z'));
    const made = (await create({ ...morning, schedule: { kind: 'monthly', day: 22, time: '10:00', more: 1 } })).body;
    expect(made).toMatchObject({ schedule: { kind: 'monthly', day: 22, time: '10:00' }, nextRun: '2027-01-22T09:00:00.000Z' });
    expect(made.schedule).not.toHaveProperty('more');
    // Its next run is counted from every run.
    for (const [now, next] of [['2027-01-22T09:00:05Z', '2027-02-22T09:00:00.000Z'], ['2027-02-22T09:00:05Z', '2027-03-22T09:00:00.000Z'], ['2027-03-22T09:00:05Z', '2027-04-22T08:00:00.000Z']] as const) {
      clock = await world.setClock(Date.parse(now));
      await world.session('alice');
      await tick();
      expect((await list()).routines[0]).toMatchObject({ nextRun: next, lastRun: { at: iso(clock) } });
    }
    // Another time zone moves it as it moves a daily one: there it is not ten yet.
    await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'America/New_York' } });
    expect((await list()).routines[0]!.nextRun).toBe('2027-03-22T14:00:00.000Z');
  });

  it('skips a time that comes while the routine\'s own run from the time before is still going, and runs at the next one', async () => {
    const stream = await online();
    const routine = (await create({ ...morning, schedule: { kind: 'daily', times: ['07:00', '07:15'] } })).body;
    clock = await world.setClock(Date.parse('2026-11-25T06:00:05Z'));
    await tick();
    await waitFor(() => (runs(stream).length === 1 ? true : undefined));
    // 07:15 comes while the 07:00 run is still going: skipped as busy at once, not queued.
    clock = await world.setClock(Date.parse('2026-11-25T06:15:05Z'));
    await tick();
    const state = (await list()).routines[0]!;
    expect(state.lastRun).toMatchObject({ ok: false, run: null, skipped: 'busy' });
    expect(state.waitingSince).toBeNull();
    expect(state.nextRun).toBe('2026-11-26T06:00:00.000Z');
    await end(runs(stream)[0]!.run, 'NOTHING');
    await new Promise((r) => setTimeout(r, 30));
    expect(runs(stream)).toHaveLength(1);
    expect(state.id).toBe(routine.id);
  });

  it('runs every n minutes, keeping its rhythm', async () => {
    const stream = await online();
    const routine = (await create({ title: 'Often', prompt: 'Check.', schedule: { kind: 'every', minutes: 30 } })).body;
    const created = clock;
    clock = await world.setClock(created + 30 * MINUTE + 5000);
    await tick();
    await waitFor(() => (runs(stream).length === 1 ? true : undefined));
    expect((await list()).routines[0]?.nextRun).toBe(iso(created + 60 * MINUTE));
    await end(runs(stream)[0]!.run, 'NOTHING');
    // Two hours later (the hub was down): the next slot in the future, not four runs.
    clock = await world.setClock(created + 3 * HOUR + 1000);
    await tick();
    await waitFor(() => (runs(stream).length === 2 ? true : undefined));
    expect((await list()).routines.find((r) => r.id === routine.id)?.nextRun).toBe(iso(created + 3 * HOUR + 30 * MINUTE));
  });

  it('skips, not queues, when the workspace is offline or no agent can run it; one that finds a routine run going waits for its turn', async () => {
    const page = await world.shell('alice');
    const a = (await create({ ...morning, title: 'A' })).body;
    const b = (await create({ ...morning, title: 'B', schedule: { kind: 'daily', times: ['07:00'] } })).body;
    clock = await world.setClock(Date.parse('2026-11-25T06:00:01Z'));
    await tick();
    let state = (await list()).routines;
    for (const r of state) {
      expect(r.lastRun).toEqual({ at: iso(clock), ok: false, run: null, skipped: 'offline', message: 'Skipped: the workspace was offline.', messageSaid: { code: 'routine.skipped.offline' } });
      expect(r.nextRun).toBe('2026-11-26T06:00:00.000Z');
    }
    await page.waitFor((e) => e.event === 'routines');
    expect((await list()).runsToday).toBe(0);

    // Coming back online does not start what was skipped.
    const stream = await online();
    await new Promise((r) => setTimeout(r, 30));
    expect(runs(stream)).toHaveLength(0);
    // Online: A runs; B, due at the same moment, finds A's run going and waits for its turn, its
    // next time counted on as always.
    clock = await world.setClock(Date.parse('2026-11-26T06:00:01Z'));
    await tick();
    await waitFor(() => (runs(stream).length === 1 ? true : undefined));
    state = (await list()).routines;
    expect(state.find((r) => r.id === a.id)?.lastRun).toMatchObject({ ok: null, run: runs(stream)[0]!.run });
    expect(state.find((r) => r.id === b.id)).toMatchObject({ waitingSince: iso(clock), nextRun: '2026-11-27T06:00:00.000Z', lastRun: { skipped: 'offline' } });
    // Its turn comes when A's run ends.
    await end(runs(stream)[0]!.run, 'Done.');
    await waitFor(() => (runs(stream).length === 2 ? true : undefined));
    expect(runs(stream)[1]!.routine).toMatchObject({ id: b.id });
    expect((await list()).routines.find((r) => r.id === b.id)).toMatchObject({ waitingSince: null, lastRun: { ok: null, run: runs(stream)[1]!.run } });
    await end(runs(stream)[1]!.run, 'Done.');

    // The agent's login ended.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false } } } });
    clock = await world.setClock(Date.parse('2026-11-27T06:00:01Z'));
    await tick();
    expect((await list()).routines.find((r) => r.id === a.id)?.lastRun).toMatchObject({ skipped: 'no_agent' });
    expect(runs(stream)).toHaveLength(2);
  });

  it('waits behind an assistant run of the chat, and the chat waits behind it', async () => {
    const stream = await online();
    await create(morning);
    await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'A question' } });
    await waitFor(() => (runs(stream).length === 1 ? true : undefined));
    clock = await world.setClock(Date.parse('2026-11-25T06:00:01Z'));
    await tick();
    const queued = (await list()).routines[0]!.lastRun!;
    expect(queued.ok).toBeNull();
    expect((await chat()).queued).toBe(1);
    await end(runs(stream)[0]!.run, 'An answer.');
    await waitFor(() => (runs(stream).length === 2 ? true : undefined));
    const chatSession = runs(stream)[0]!.conversation as string;
    expect(chatSession).toMatch(/^cv_/);
    expect(runs(stream)[1]).toMatchObject({ run: queued.run, origin: 'routine', conversation: expect.stringMatching(/^routine:r_/), newConversation: true });
    await end(runs(stream)[1]!.run, 'NOTHING');
    // The chat goes on in its own session, which the routine run neither used nor started afresh.
    await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Another question' } });
    await waitFor(() => (runs(stream).length === 3 ? true : undefined));
    expect(runs(stream)[2]).toMatchObject({ origin: 'chat', conversation: chatSession, newConversation: false });
    // A second run of the same routine starts fresh again.
    const second = await world.api<{ run: { id: string } }>('POST', `/api/routines/${(await list()).routines[0]!.id}/run`, { as: 'alice' });
    expect(second.status).toBe(202);
    await end(runs(stream)[2]!.run, 'Fine.');
    await waitFor(() => (runs(stream).length === 4 ? true : undefined));
    expect(runs(stream)[3]).toMatchObject({ run: second.body.run.id, conversation: runs(stream)[1]!.conversation, newConversation: true });
  });

  it('stops at the daily limit, and goes on the next day in the user’s time zone', async () => {
    const stream = await online();
    const routine = (await create({ title: 'Often', prompt: 'Check.', schedule: { kind: 'every', minutes: 15 } })).body;
    for (let i = 0; i < DAILY_LIMIT; i++) {
      const res = await world.api<{ run: { id: string } }>('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
      expect(res.status, String(i)).toBe(202);
      await end(res.body.run.id, 'NOTHING');
    }
    expect((await list()).runsToday).toBe(DAILY_LIMIT);
    const limited = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(limited).toMatchObject({ status: 429, body: { error: { code: 'daily_limit' } } });
    clock = await world.pass(15 * MINUTE + 1000);
    await tick();
    expect((await list()).routines[0]?.lastRun).toMatchObject({ ok: false, skipped: 'limit' });
    expect(runs(stream)).toHaveLength(DAILY_LIMIT);
    // Midnight in Berlin is 23:00 UTC.
    clock = await world.setClock(Date.parse('2026-11-25T23:00:01Z'));
    expect((await list()).runsToday).toBe(0);
    await tick();
    await waitFor(() => (runs(stream).length === DAILY_LIMIT + 1 ? true : undefined));
    expect((await list()).runsToday).toBe(1);
  });
});

describe('running now and the answers', () => {
  it('runs a routine now, also a disabled one, and says why it cannot', async () => {
    const routine = (await create({ ...morning, enabled: false })).body;
    expect(routine.nextRun).toBeNull();
    const offline = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(offline).toMatchObject({ status: 409, body: { error: { code: 'workspace_offline' } } });
    const stream = await online();
    const started = await world.api<{ run: any }>('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(started.status).toBe(202);
    expect(started.body.run).toMatchObject({ conversation: 'assistant', origin: 'routine', status: 'running', routine: { id: routine.id, title: 'Morning' } });
    expect((await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' })).body).toMatchObject({ error: { code: 'routine_running' } });
    await end(started.body.run.id, 'Done.');
    expect((await list()).routines[0]).toMatchObject({ nextRun: null, lastRun: { ok: true, run: started.body.run.id } });
    await world.api('PUT', '/api/agents/active', { as: 'bob', body: { agent: 'claude' } });
    await world.runner('bob');
    await world.api('PUT', '/api/workspace/agents', { token: 'bob', body: { agents: {} } });
    const bobs = (await create(morning, { as: 'bob' })).body;
    expect((await world.api('POST', `/api/routines/${bobs.id}/run`, { as: 'bob' })).body).toMatchObject({ error: { code: 'no_active_agent' } });
    expect(runs(stream)).toHaveLength(1);
  });

  it('a quiet routine that answers NOTHING leaves no message; anything else does', async () => {
    await online();
    const quiet = (await create({ ...morning, title: 'Quiet one', quiet: true })).body;
    const loud = (await create({ ...morning, title: 'Loud one' })).body;
    const run = async (id: string, answer: string, ok = true) => {
      const res = await world.api<{ run: { id: string } }>('POST', `/api/routines/${id}/run`, { as: 'alice' });
      expect(res.status).toBe(202);
      await end(res.body.run.id, answer, ok);
      return res.body.run.id;
    };
    for (const answer of ['NOTHING', '  NOTHING.  ', '**NOTHING**', '']) await run(quiet.id, answer);
    expect((await chat()).messages).toEqual([]);
    expect((await list()).routines.find((r) => r.id === quiet.id)?.lastRun).toMatchObject({ ok: true });
    // Something to say is said.
    await run(quiet.id, 'Rain from 15:00: take an umbrella.');
    await run(loud.id, 'NOTHING');
    expect((await chat()).messages.map((m) => [m.routine?.title, m.text])).toEqual([
      ['Quiet one', 'Rain from 15:00: take an umbrella.'],
      ['Loud one', 'NOTHING'],
    ]);
    // A failure of a quiet routine shows in its last result, not in the chat; a loud one's in both.
    await run(quiet.id, '', false);
    expect((await list()).routines.find((r) => r.id === quiet.id)?.lastRun).toMatchObject({ ok: false, message: 'The agent crashed.' });
    expect((await chat()).messages).toHaveLength(2);
    await run(loud.id, '', false);
    expect((await chat()).messages.at(-1)).toMatchObject({ role: 'notice', notice: 'failed', routine: { title: 'Loud one' } });
  });

  it('a routine run’s token puts entries into Now as the routine', async () => {
    const stream = await online();
    const routine = (await create(morning)).body;
    await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    await waitFor(() => (runs(stream).length === 1 ? true : undefined));
    const token = runs(stream)[0]!.runToken as string;
    const res = await world.api('PUT', '/api/now', {
      headers: { authorization: `Bearer ${token}` },
      body: { entries: [{ widget: 'todo', reason: 'Due today', until: iso(clock + HOUR) }] },
    });
    expect(res.body.entries).toMatchObject([{ widget: 'todo', by: 'routine' }]);
  });
});
