import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefreshEntry, RefreshSpec } from '../src/manifest.ts';
import type { Launch, ScriptExit } from '../src/process.ts';
import { RefreshScheduler } from '../src/scheduler.ts';
import { say } from '../src/said.ts';
import { memoryLogger } from './helpers.ts';

const T0 = new Date('2026-11-25T10:00:00Z').getTime();
const MIN = 60_000;

interface FakeRun {
  widget: string;
  startedAt: number;
  killedAt: number | null;
  finish(exit?: Partial<ScriptExit>): void;
  /** What the scheduler added to the script's environment. */
  env: Record<string, string>;
}

function fakeLauncher() {
  const runs: FakeRun[] = [];
  let active = 0;
  let maxActive = 0;
  const launch: Launch = (spec, env) => {
    let resolve!: (exit: ScriptExit) => void;
    const done = new Promise<ScriptExit>((r) => (resolve = r));
    active += 1;
    maxActive = Math.max(maxActive, active);
    let ended = false;
    const run: FakeRun = {
      widget: spec.widget,
      startedAt: Date.now(),
      killedAt: null,
      env: env ?? {},
      finish(exit = {}) {
        if (ended) return;
        ended = true;
        active -= 1;
        resolve({ code: 0, signal: null, stderr: '', ...exit });
      },
    };
    runs.push(run);
    return {
      done,
      kill() {
        run.killedAt = Date.now();
        run.finish({ code: null, signal: 'SIGTERM', stderr: 'partial output' });
      },
    };
  };
  return { launch, runs, active: () => active, maxActive: () => maxActive, of: (w: string) => runs.filter((r) => r.widget === w) };
}

function spec(widget: string, everyMs: number, command = './refresh.mjs'): RefreshSpec {
  return { widget, command, everyMs, script: `/w/${widget}/refresh.mjs`, args: [], cwd: `/w/${widget}`, secrets: [] };
}

function entries(...list: RefreshEntry[]): Map<string, RefreshEntry> {
  return new Map(list.map((e) => [e.widget, e]));
}

function setup(timeLimitMs?: number) {
  const fake = fakeLauncher();
  const onStatus = vi.fn();
  const sched = new RefreshScheduler({ launch: fake.launch, log: memoryLogger(), onStatus, timeLimitMs });
  return { fake, sched, onStatus };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe('refresh scheduler (fake time)', () => {
  it('runs a script right after start, then at its interval', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('weather', 30 * MIN)));
    // Not run yet: ok and lastRun are null.
    expect(sched.status().weather).toEqual({ ok: null, lastRun: null, lastSuccess: null, nextRun: new Date(T0).toISOString(), message: '' });
    sched.start();
    expect(fake.of('weather')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    fake.runs[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(sched.status().weather).toMatchObject({ ok: true, lastRun: new Date(T0).toISOString(), lastSuccess: new Date(T0).toISOString(), nextRun: new Date(T0 + 30 * MIN).toISOString(), message: '' });

    await vi.advanceTimersByTimeAsync(30 * MIN - 5001);
    expect(fake.of('weather')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.of('weather')).toHaveLength(2);
    expect(fake.runs[1]!.startedAt).toBe(T0 + 30 * MIN);
  });

  it('never runs two of the same widget at once, and a manual refresh joins the running one', async () => {
    // A longer time limit than the interval, so that the run outlasts its slot.
    const { fake, sched } = setup(5 * MIN);
    sched.sync(entries(spec('slow', 1 * MIN)));
    sched.start();
    await vi.advanceTimersByTimeAsync(55_000);
    const joined = sched.runNow('slow');
    expect(fake.of('slow')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(35_000); // 90 s: the next slot (60 s) passed while it ran
    expect(fake.of('slow')).toHaveLength(1);
    fake.runs[0]!.finish();
    await expect(joined).resolves.toEqual({ ok: true, message: '' });
    // It overran its slot, so it waits a full interval from its end: next at 150 s.
    expect(sched.status().slow?.nextRun).toBe(new Date(T0 + 150_000).toISOString());
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fake.of('slow')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.of('slow')).toHaveLength(2);
  });

  it('runs at most 2 scripts at a time', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('a', MIN), spec('b', MIN), spec('c', MIN), spec('d', MIN), spec('e', MIN)));
    sched.start();
    expect(fake.runs.map((r) => r.widget)).toEqual(['a', 'b']);
    expect(sched.active).toBe(2);
    fake.runs[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.runs.map((r) => r.widget)).toEqual(['a', 'b', 'c']);
    fake.runs[1]!.finish();
    fake.runs[2]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.runs.map((r) => r.widget)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(fake.maxActive()).toBe(2);
  });

  it('stops a script at the 60 second time limit and reports it as failed', async () => {
    const { fake, sched, onStatus } = setup();
    sched.sync(entries(spec('hang', 5 * MIN)));
    sched.start();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fake.runs[0]!.killedAt).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.runs[0]!.killedAt).toBe(T0 + 60_000);
    const status = sched.status().hang!;
    expect(status.ok).toBe(false);
    expect(status.lastSuccess).toBeNull();
    expect(status.message).toContain('partial output');
    expect(status.message).toContain('60 s time limit');
    expect(onStatus).toHaveBeenCalled();
  });

  it('reports the last 500 characters of the error output of a failed run', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('fail', 10 * MIN)));
    sched.start();
    const stderr = `${'x'.repeat(1000)}THE END`;
    fake.runs[0]!.finish({ code: 1, stderr });
    await vi.advanceTimersByTimeAsync(0);
    const status = sched.status().fail!;
    expect(status.ok).toBe(false);
    expect(status.message).toHaveLength(500);
    expect(status.message.endsWith('THE END')).toBe(true);
    expect(status.nextRun).toBe(new Date(T0 + 10 * MIN).toISOString());

    fake.runs.length = 0;
    await vi.advanceTimersByTimeAsync(10 * MIN);
    fake.runs[0]!.finish({ code: 1, stderr: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sched.status().fail!.message).toBe('exited with code 1');
  });

  it('counts the failures in a row and says when the first of them started; a success and another command end the count', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('a', 10 * MIN)));
    sched.start();
    const next = async (exit: Partial<ScriptExit>) => {
      fake.runs.at(-1)!.finish(exit);
      await vi.advanceTimersByTimeAsync(0);
      const { failing } = sched.status().a!;
      await vi.advanceTimersByTimeAsync(10 * MIN);
      return failing;
    };
    const at = (n: number) => new Date(T0 + n * 10 * MIN).toISOString();
    expect(await next({ code: 0 })).toBeUndefined();
    expect(await next({ code: 1 })).toEqual({ times: 1, since: at(1) });
    expect(await next({ code: 1, stderr: 'no' })).toEqual({ times: 2, since: at(1) });
    expect(await next({ code: 0 })).toBeUndefined();
    expect(await next({ code: 1 })).toEqual({ times: 1, since: at(4) });
    // The run that goes now is of the old command; its failure is the old one's.
    fake.runs.at(-1)!.finish({ code: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sched.status().a!.failing!.times).toBe(2);
    sched.sync(entries(spec('a', 10 * MIN, './other.mjs')));
    expect(sched.status().a!.failing).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    const since = new Date().toISOString();
    expect(await next({ code: 1 })).toEqual({ times: 1, since });
    await sched.stop();
  });

  it('goes on counting after a restart from what the hub kept; a status without a count, or with none that is one, starts anew', async () => {
    const { fake, sched } = setup();
    const kept = (failing?: unknown) => ({ ok: false, lastRun: new Date(T0 - 10 * MIN).toISOString(), lastSuccess: null, nextRun: null, message: 'no', ...(failing ? { failing: failing as { times: number; since: string } } : {}) });
    const since = new Date(T0 - 60 * MIN).toISOString();
    sched.seed({ a: kept({ times: 5, since }), b: kept(), c: kept({ times: 'many', since: 'then' }) });
    sched.sync(entries(spec('a', 10 * MIN), spec('b', 10 * MIN), spec('c', 10 * MIN)));
    expect(sched.status().a!.failing).toEqual({ times: 5, since });
    expect(sched.status().b!.failing).toBeUndefined();
    sched.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 3; i++) {
      for (const run of fake.runs) run.finish({ code: 1 });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(sched.status().a!.failing).toEqual({ times: 6, since });
    expect(sched.status().b!.failing).toEqual({ times: 1, since: new Date(T0).toISOString() });
    expect(sched.status().c!.failing).toEqual({ times: 1, since: new Date(T0).toISOString() });
    await sched.stop();
  });

  it('a script that was not started did not fail: no count', async () => {
    const fake = fakeLauncher();
    const sched = new RefreshScheduler({ launch: fake.launch, log: memoryLogger(), onStatus: () => {}, refusal: () => 'over the allowance' });
    sched.sync(entries(spec('a', 10 * MIN)));
    sched.start();
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(sched.status().a).toMatchObject({ ok: false });
    expect(sched.status().a!.failing).toBeUndefined();
    await sched.stop();
  });

  it('runs a widget that appears later right away, and stops scheduling a removed one', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('a', 10 * MIN)));
    sched.start();
    fake.runs[0]!.finish();
    await vi.advanceTimersByTimeAsync(2 * MIN);
    sched.sync(entries(spec('a', 10 * MIN), spec('new', 10 * MIN)));
    expect(fake.of('new')).toHaveLength(1);
    expect(fake.of('new')[0]!.startedAt).toBe(T0 + 2 * MIN);
    fake.of('new')[0]!.finish();
    sched.sync(entries(spec('new', 10 * MIN)));
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(fake.of('a')).toHaveLength(1);
    expect(sched.status().a).toBeUndefined();
  });

  it('keeps the schedule of a widget whose manifest is unreadable for a moment, and does not rerun it early', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('a', 10 * MIN)));
    sched.start();
    fake.runs[0]!.finish();
    await vi.advanceTimersByTimeAsync(MIN);
    sched.sync(new Map(), new Set(['a'])); // widget.json half-written
    expect(sched.status().a).toBeDefined();
    sched.sync(new Map()); // gone
    sched.sync(entries(spec('a', 10 * MIN))); // back again
    expect(fake.of('a')).toHaveLength(1);
    expect(sched.status().a?.nextRun).toBe(new Date(T0 + 10 * MIN).toISOString());
    // A new command counts as a new script: it runs at once.
    sched.sync(entries(spec('a', 10 * MIN, './other.mjs')));
    expect(fake.of('a')).toHaveLength(2);
  });

  it('reports a script that has not run yet with ok and lastRun null, also after its command changed', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('a', 10 * MIN)));
    expect(sched.status().a).toEqual({ ok: null, lastRun: null, lastSuccess: null, nextRun: new Date(T0).toISOString(), message: '' });
    sched.start();
    fake.runs[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(sched.status().a?.ok).toBe(true);
    // A new command is a new script: until its first run ends, nothing is known about it.
    sched.sync(entries(spec('a', 10 * MIN, './other.mjs')));
    expect(fake.of('a')).toHaveLength(2);
    expect(sched.status().a).toMatchObject({ ok: null, lastRun: null, lastSuccess: null });
    fake.runs[1]!.finish({ code: 1, stderr: 'boom' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sched.status().a).toMatchObject({ ok: false, lastRun: new Date(T0).toISOString(), lastSuccess: null, message: 'boom' });
  });

  it('reports a script that cannot run, and never starts it', async () => {
    const { fake, sched } = setup();
    sched.sync(entries({ widget: 'broken', command: './missing.mjs', error: 'refresh script ./missing.mjs does not exist' }));
    sched.start();
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(fake.runs).toHaveLength(0);
    expect(sched.status().broken).toEqual({ ok: false, lastRun: null, lastSuccess: null, nextRun: null, message: 'refresh script ./missing.mjs does not exist' });
    await expect(sched.runNow('broken')).resolves.toEqual({ ok: false, message: 'refresh script ./missing.mjs does not exist' });
    await expect(sched.runNow('nope')).resolves.toMatchObject({ ok: false });
    // Once the script exists, it runs right away.
    sched.sync(entries(spec('broken', MIN, './missing.mjs')));
    expect(fake.runs).toHaveLength(1);
  });

  it('stop() stops running scripts and answers waiting refreshes', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('a', MIN), spec('b', MIN), spec('c', MIN)));
    sched.start();
    const waiting = sched.runNow('c'); // queued behind a and b
    await sched.stop();
    expect(fake.runs.map((r) => r.killedAt)).toEqual([T0, T0]);
    await expect(waiting).resolves.toEqual({ ok: false, message: 'the runner is shutting down' });
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(fake.runs).toHaveLength(2);
  });

  it('makes a script\'s BOARD_SECRETS_OUT in the folder its widget\'s project says, the store\'s own for any other', async () => {
    const fake = fakeLauncher();
    const asked: Array<{ widget: string; outDir: string | null | undefined }> = [];
    const secrets = {
      beginRun: async (_declared: readonly string[], what: Record<string, string>, outDir?: string | null) => {
        asked.push({ widget: what.widget!, outDir });
        return { env: { BOARD_SECRETS_OUT: `${outDir ?? '/own'}/out-x` }, missing: [], redact: (t: string) => t, collect: async () => {}, finish: async () => [] };
      },
      redact: (t: string) => t,
    };
    const sched = new RefreshScheduler({
      launch: fake.launch,
      log: memoryLogger(),
      onStatus: () => {},
      secrets,
      secretsOutDir: (s) => (s.project === 'coach' ? '/run/board/project-out/project2' : undefined),
    });
    sched.sync(entries({ ...spec('coach', MIN), secrets: ['GARMIN_TOKEN'], project: 'coach' }, { ...spec('weather', MIN), secrets: ['WEATHER_KEY'] }));
    sched.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.sort((a, b) => (a.widget < b.widget ? -1 : 1))).toEqual([
      { widget: 'coach', outDir: '/run/board/project-out/project2' },
      { widget: 'weather', outDir: undefined },
    ]);
    for (const run of fake.runs) run.finish();
    await vi.advanceTimersByTimeAsync(0);
  });

  /** A store that records, per run, whether what the script wrote was applied. */
  function recordingSecrets() {
    const finished: Array<{ widget: string; apply: boolean }> = [];
    const secrets = {
      beginRun: async (_declared: readonly string[], what: Record<string, string>) => ({
        env: { BOARD_SECRETS_OUT: '/own/out-x' }, missing: [], redact: (t: string) => t, collect: async () => {},
        finish: async (apply: boolean) => {
          finished.push({ widget: what.widget!, apply });
          return apply ? ['TOKEN'] : [];
        },
      }),
      redact: (t: string) => t,
    };
    return { secrets, finished };
  }

  it('applies what a script wrote to BOARD_SECRETS_OUT after every run that started: one that failed, was stopped at its time or ended by a signal', async () => {
    const fake = fakeLauncher();
    const { secrets, finished } = recordingSecrets();
    const sched = new RefreshScheduler({ launch: fake.launch, log: memoryLogger(), onStatus: () => {}, secrets });
    const withSecret = (w: string) => ({ ...spec(w, 5 * MIN), secrets: ['TOKEN'] });
    sched.sync(entries(withSecret('fails'), withSecret('hangs')));
    sched.start();
    await vi.advanceTimersByTimeAsync(0);
    fake.of('fails')[0]!.finish({ code: 1, stderr: 'the service said no' });
    await vi.advanceTimersByTimeAsync(60_000); // `hangs` is stopped at its time limit
    expect(fake.of('hangs')[0]!.killedAt).toBe(T0 + 60_000);
    expect(sched.status().fails!.ok).toBe(false);
    expect(sched.status().hangs!.ok).toBe(false);
    expect(finished.sort((a, b) => (a.widget < b.widget ? -1 : 1))).toEqual([{ widget: 'fails', apply: true }, { widget: 'hangs', apply: true }]);
    // Ended by a signal from elsewhere.
    finished.length = 0;
    const killed = sched.runNow('fails');
    await vi.advanceTimersByTimeAsync(0);
    fake.of('fails')[1]!.finish({ code: null, signal: 'SIGKILL' });
    expect((await killed).ok).toBe(false);
    expect(finished).toEqual([{ widget: 'fails', apply: true }]);
    await sched.stop();
  });

  it('applies nothing for a run that never started: not launched, refused, its database not ready, or stopped before its start', async () => {
    const fake = fakeLauncher();
    const { secrets, finished } = recordingSecrets();
    let database: (r: { ok: boolean; error?: string }) => void = () => {};
    let refuse = false;
    const sched = new RefreshScheduler({
      launch: fake.launch, log: memoryLogger(), onStatus: () => {}, secrets,
      refusal: () => (refuse ? 'over the allowance' : null),
      ensureDatabase: () => new Promise((resolve) => (database = resolve)),
    });
    sched.sync(entries({ ...spec('a', 5 * MIN), secrets: ['TOKEN'] }));
    sched.start();
    await vi.advanceTimersByTimeAsync(0);
    // Not launched: the launcher answers that it could not start it.
    fake.of('a')[0]!.finish({ code: null, error: 'the script is not executable (chmod +x)' });
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toEqual([{ widget: 'a', apply: false }]);
    // Refused: no run of the secrets at all.
    refuse = true;
    expect((await sched.runNow('a')).ok).toBe(false);
    expect(finished).toHaveLength(1);
    refuse = false;
    // Its database could not be started.
    sched.sync(entries({ ...spec('a', 5 * MIN), secrets: ['TOKEN'], database: true }));
    const noDatabase = sched.runNow('a');
    await vi.advanceTimersByTimeAsync(0);
    database({ ok: false, error: 'no database' });
    expect((await noDatabase).ok).toBe(false);
    expect(finished.at(-1)).toEqual({ widget: 'a', apply: false });
    // Stopped while it waited for its database.
    void sched.runNow('a');
    await vi.advanceTimersByTimeAsync(0);
    const stopping = sched.stop();
    database({ ok: true });
    await stopping;
    expect(finished).toEqual([{ widget: 'a', apply: false }, { widget: 'a', apply: false }, { widget: 'a', apply: false }]);
    expect(fake.runs).toHaveLength(1);
  });
});

describe('a script that waits for the person (fake time)', () => {
  it('a required setting of its project without a value: not started, said why, no failure of the script; it runs at its next turn once the value is there', async () => {
    const fake = fakeLauncher();
    const log = memoryLogger();
    let missing = true;
    const waits = say('project.setting_missing_one', { project: 'coach', names: 'Sports' });
    const sched = new RefreshScheduler({ launch: fake.launch, log, onStatus: () => {}, refusal: () => (missing ? { waits, why: 'a required setting of its project is not set' } : null) });
    sched.sync(entries({ ...spec('coach', 30 * MIN), project: 'coach' }));
    sched.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.runs).toHaveLength(0);
    const status = sched.status().coach!;
    // No outcome of a run: neither a failure nor a success, and the sentence says why.
    expect(status).toMatchObject({ ok: null, lastRun: new Date(T0).toISOString(), lastSuccess: null, message: "Not started: the project coach's setting Sports is not set (Settings, Projects)" });
    expect(status.messageSaid).toMatchObject({ code: 'refresh.not_started', values: { reason: { code: 'project.setting_missing_one' } } });
    expect(log.has('refresh.failed')).toBe(false);
    expect(log.events.find((e) => e.event === 'refresh.not-started')).toMatchObject({ level: 'info', fields: { widget: 'coach', reason: 'a required setting of its project is not set' } });
    // Asked to run now: said so, not run.
    expect(await sched.runNow('coach')).toMatchObject({ ok: false, message: expect.stringContaining('is not set (Settings, Projects)') });
    // Set: it runs at its next turn, nothing restarted before.
    missing = false;
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(fake.runs).toHaveLength(1);
    fake.runs[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(sched.status().coach).toMatchObject({ ok: true, message: '' });
    await sched.stop();
  });
});

describe('a refresh window (fake time)', () => {
  // Europe/Berlin is an hour ahead of UTC in December: 05:00 to 10:00 there is 04:00 to 09:00 UTC.
  const WINDOW = { from: '05:00', until: '10:00', every: '5m' };
  const HOURS_6 = 6 * 60 * MIN;
  const at = (utc: string) => Date.parse(utc);
  const iso = (utc: string) => new Date(at(utc)).toISOString();
  const night = (): RefreshSpec => ({ ...spec('night', HOURS_6), window: WINDOW });

  async function finishLast(fake: ReturnType<typeof fakeLauncher>): Promise<void> {
    fake.of('night').at(-1)!.finish();
    await vi.advanceTimersByTimeAsync(0);
  }

  it('runs at the window\'s interval in its hours, in the account\'s time zone, and at its own outside them, until the script ends the window for the day', async () => {
    vi.setSystemTime(at('2026-12-14T02:00:00Z'));
    const { fake, sched } = setup();
    sched.setTimeZone('Europe/Berlin');
    sched.sync(entries(night()));
    sched.start();
    expect(fake.of('night')).toHaveLength(1);
    await finishLast(fake);
    // Its own interval would be 09:00 UTC; the window opens before.
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-14T04:00:00Z'));
    expect(sched.endWindow('night')).toMatchObject({ ok: false, code: 'not_open' });
    await vi.advanceTimersByTimeAsync(at('2026-12-14T04:00:00Z') - Date.now());
    expect(fake.of('night')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20_000);
    await finishLast(fake);
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-14T04:05:00Z'));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(fake.of('night')).toHaveLength(3);
    // The third run finds what it waited for and ends the window, while it runs.
    expect(sched.endWindow('night')).toEqual({ ok: true, already: false, until: iso('2026-12-14T09:00:00Z') });
    expect(sched.endWindow('night')).toEqual({ ok: true, already: true, until: iso('2026-12-14T09:00:00Z') });
    await finishLast(fake);
    const status = sched.status().night!;
    expect(status.windowEnded).toBe(iso('2026-12-14T04:05:20Z'));
    // Its own interval from that run on, before tomorrow's window.
    expect(status.nextRun).toBe(iso('2026-12-14T10:05:00Z'));
    await vi.advanceTimersByTimeAsync(at('2026-12-14T10:05:00Z') - Date.now());
    expect(fake.of('night')).toHaveLength(4);
    await finishLast(fake);
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-14T16:05:00Z'));
    await vi.advanceTimersByTimeAsync(at('2026-12-14T16:05:00Z') - Date.now());
    await finishLast(fake);
    await vi.advanceTimersByTimeAsync(at('2026-12-14T22:05:00Z') - Date.now());
    await finishLast(fake);
    // Tomorrow's opening comes before its own interval (04:05 UTC), and the window of today's end counts no more.
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-15T04:00:00Z'));
    await vi.advanceTimersByTimeAsync(at('2026-12-15T04:00:00Z') - Date.now());
    await finishLast(fake);
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-15T04:05:00Z'));
  });

  it('every run is told the account\'s time zone and language: UTC and English until the hub has said, then the hub\'s word', async () => {
    const { fake, sched } = setup();
    sched.sync(entries(spec('weather', 30 * MIN)));
    sched.start();
    expect(fake.of('weather')[0]!.env).toEqual({ BOARD_TIME_ZONE: 'UTC', BOARD_LANGUAGE: 'en' });
    fake.of('weather')[0]!.finish();
    sched.setTimeZone('Europe/Berlin');
    sched.setTimeZone('Not/AZone');
    sched.setLanguage('de');
    sched.setLanguage(null);
    expect(sched.timeZone).toBe('Europe/Berlin');
    expect(sched.language).toBe('de');
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(fake.of('weather')[1]!.env).toEqual({ BOARD_TIME_ZONE: 'Europe/Berlin', BOARD_LANGUAGE: 'de' });
  });

  it('the last run of the window is the one before its end; a script without a window cannot end one', async () => {
    vi.setSystemTime(at('2026-12-14T08:57:00Z'));
    const { fake, sched } = setup();
    sched.setTimeZone('Europe/Berlin');
    sched.sync(entries(night(), spec('weather', 30 * MIN)));
    sched.start();
    await finishLast(fake);
    // 09:02 UTC would be after the window: its own interval.
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-14T14:57:00Z'));
    expect(sched.endWindow('weather')).toMatchObject({ ok: false, code: 'no_window' });
    expect(sched.endWindow('nothing')).toMatchObject({ ok: false, code: 'no_window' });
  });

  it('a window ended is seeded back from the hub and holds for its day only; a time zone the hub tells later moves the window', async () => {
    vi.setSystemTime(at('2026-12-14T04:30:00Z'));
    const { fake, sched } = setup();
    sched.sync(entries(night()));
    sched.setTimeZone('Europe/Berlin');
    sched.seed({ night: { ok: true, lastRun: iso('2026-12-14T04:10:00Z'), lastSuccess: iso('2026-12-14T04:10:00Z'), nextRun: null, message: '', windowEnded: iso('2026-12-14T04:10:00Z') } });
    // Ended today: its own interval from the last run.
    expect(sched.status().night).toMatchObject({ nextRun: iso('2026-12-14T10:10:00Z'), windowEnded: iso('2026-12-14T04:10:00Z') });
    sched.start();
    expect(fake.of('night')).toHaveLength(0);
    // In New York the window opens at 10:00 UTC, before 10:10.
    sched.setTimeZone('America/New_York');
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-14T10:00:00Z'));
    await vi.advanceTimersByTimeAsync(at('2026-12-14T10:00:00Z') - Date.now());
    expect(fake.of('night')).toHaveLength(1);
    await finishLast(fake);
    expect(sched.status().night!.nextRun).toBe(iso('2026-12-14T10:05:00Z'));
  });
});

describe('a secret the person entered (fake time)', () => {
  const HOUR = 60 * MIN;
  const steps = (every = HOUR): RefreshSpec => ({ ...spec('steps', every), secrets: ['WATCH_TOKEN'] });
  /** A scheduler with a store that holds what `values` holds when a run begins. */
  function withStore(values: Record<string, string>) {
    const fake = fakeLauncher();
    const secrets = {
      redact: (text: string) => text,
      beginRun: async (declared: readonly string[]) => ({
        env: Object.fromEntries(declared.filter((n) => values[n] !== undefined).map((n) => [n, values[n]!])),
        missing: declared.filter((n) => values[n] === undefined),
        redact: (text: string) => text,
        collect: async () => {},
        finish: async () => [],
      }),
    };
    const sched = new RefreshScheduler({ launch: fake.launch, log: memoryLogger(), onStatus: vi.fn(), secrets });
    return { fake, sched };
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it('runs the scripts that declare it at once, says so until the run ends, and keeps their interval from there', async () => {
    const values: Record<string, string> = {};
    const { fake, sched } = withStore(values);
    sched.sync(entries(steps(), spec('weather', HOUR)));
    sched.start();
    await settle();
    fake.runs.forEach((r) => r.finish());
    await settle();
    expect(sched.status().steps).toMatchObject({ missingSecrets: ['WATCH_TOKEN'] });
    expect(sched.status().steps!.retrying).toBeUndefined();

    await vi.advanceTimersByTimeAsync(5 * MIN);
    values.WATCH_TOKEN = 'one';
    sched.secretEntered('WATCH_TOKEN');
    expect(sched.status().steps).toMatchObject({ missingSecrets: ['WATCH_TOKEN'], retrying: true });
    expect(sched.busy()).not.toBeNull();
    await settle();
    expect(fake.of('steps')).toHaveLength(2);
    expect(fake.of('steps')[1]!.env.WATCH_TOKEN).toBe('one');
    expect(fake.of('weather')).toHaveLength(1);
    fake.of('steps')[1]!.finish();
    await settle();
    const status = sched.status().steps!;
    expect(status.missingSecrets).toBeUndefined();
    expect(status.retrying).toBeUndefined();
    expect(status.nextRun).toBe(new Date(T0 + 5 * MIN + HOUR).toISOString());
  });

  it('a script that is running got the old values, and runs once more when it has ended', async () => {
    const values: Record<string, string> = {};
    const { fake, sched } = withStore(values);
    sched.sync(entries(steps()));
    sched.start();
    await settle();
    values.WATCH_TOKEN = 'one';
    sched.secretEntered('WATCH_TOKEN');
    sched.secretEntered('WATCH_TOKEN');
    await settle();
    expect(fake.runs).toHaveLength(1);
    fake.runs[0]!.finish();
    await settle();
    expect(sched.status().steps).toMatchObject({ missingSecrets: ['WATCH_TOKEN'], retrying: true });
    expect(fake.runs).toHaveLength(2);
    fake.runs[1]!.finish({ code: 1, stderr: 'wrong token' });
    await settle();
    // One try, also when it fails.
    expect(sched.status().steps).toMatchObject({ ok: false, message: 'wrong token' });
    expect(sched.status().steps!.retrying).toBeUndefined();
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(fake.runs).toHaveLength(2);
  });

  it('a refresh asked for after a secret changed does not join the run from before: it gets the answer of the next one', async () => {
    const values: Record<string, string> = {};
    const { fake, sched } = withStore(values);
    sched.sync(entries(steps(), spec('weather', HOUR)));
    sched.start();
    await settle();
    // Asked for before the change: it is answered by the run that is going, as one of a tile without the secret.
    const early = sched.runNow('steps');
    values.WATCH_TOKEN = 'one';
    // Stored by a connect script, which starts no run by itself.
    sched.secretsChanged(['WATCH_TOKEN']);
    const late = [sched.runNow('steps'), sched.runNow('steps')];
    const other = sched.runNow('weather');
    await settle();
    expect(fake.runs).toHaveLength(2);
    fake.of('steps')[0]!.finish({ code: 1, stderr: 'not connected yet' });
    fake.of('weather')[0]!.finish();
    await expect(early).resolves.toEqual({ ok: false, message: 'not connected yet' });
    await expect(other).resolves.toEqual({ ok: true, message: '' });
    await settle();
    expect(fake.of('steps')).toHaveLength(2);
    expect(fake.of('steps')[1]!.env.WATCH_TOKEN).toBe('one');
    // That one has the new value, so it is joined again.
    late.push(sched.runNow('steps'));
    fake.of('steps')[1]!.finish();
    for (const answer of late) await expect(answer).resolves.toEqual({ ok: true, message: '' });
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(fake.of('steps')).toHaveLength(2);
    expect(fake.of('weather')).toHaveLength(1);
  });

  it('who waits for the next run hears it when the tile goes or the runner stops meanwhile', async () => {
    for (const end of ['gone', 'stopped'] as const) {
      const { fake, sched } = withStore({});
      sched.sync(entries(steps()));
      sched.start();
      await settle();
      sched.secretsChanged(['WATCH_TOKEN']);
      const late = sched.runNow('steps');
      if (end === 'gone') sched.sync(entries());
      else void sched.stop();
      fake.runs[0]!.finish();
      await expect(late, end).resolves.toMatchObject({ ok: false });
      expect(fake.runs, end).toHaveLength(1);
    }
  });

  it('keeps the limit of two at a time, and starts nothing while the runner is about to sleep', async () => {
    const values: Record<string, string> = {};
    const { fake, sched } = withStore(values);
    const list = ['a', 'b', 'c', 'd'].map((w) => ({ ...spec(w, HOUR), secrets: ['WATCH_TOKEN'] }));
    sched.sync(entries(...list));
    sched.start();
    for (let i = 0; i < 2; i++) {
      await settle();
      fake.runs.forEach((r) => r.finish());
    }
    await settle();
    expect(fake.runs).toHaveLength(4);
    sched.pause();
    sched.secretEntered('WATCH_TOKEN');
    await settle();
    expect(fake.runs).toHaveLength(4);
    sched.resume();
    await settle();
    expect(fake.runs).toHaveLength(6);
    expect(fake.maxActive()).toBe(2);
  });

  it('a script that may not start now is not started by it either', async () => {
    const fake = fakeLauncher();
    let over = false;
    const sched = new RefreshScheduler({ launch: fake.launch, log: memoryLogger(), onStatus: vi.fn(), refusal: () => (over ? 'the workspace is over its allowance' : null) });
    sched.sync(entries(steps()));
    sched.start();
    await settle();
    fake.runs[0]!.finish();
    await settle();
    over = true;
    sched.secretEntered('WATCH_TOKEN');
    await settle();
    expect(fake.runs).toHaveLength(1);
    expect(sched.status().steps!.retrying).toBeUndefined();
  });

  it('a run that a stop of the runner took away starts after the next start', async () => {
    const { fake, sched } = withStore({ WATCH_TOKEN: 'one' });
    sched.seed({ steps: { ok: true, lastRun: new Date(T0 - MIN).toISOString(), lastSuccess: null, nextRun: null, message: '', missingSecrets: ['WATCH_TOKEN'], retrying: true } });
    sched.sync(entries(steps()));
    sched.start();
    await settle();
    expect(fake.runs).toHaveLength(1);
  });
});
