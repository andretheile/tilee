// When the refresh scripts of an account need its workspace (refresh-wakes.ts): which tiles wake it is
// read from the draft once, and again when another draft was stored; what changes without a draft (the
// next time of a script, a window ended, the time zone) counts at once. That the workspaces are woken for
// it is tested in sleep.test.ts.

import { describe, expect, it } from 'vitest';
import { RefreshWakes } from '../src/refresh-wakes.ts';
import type { RefreshStatus } from '../src/shared/types.ts';
import { emptySnapshot, type WorkspaceSnapshot } from '../src/workspace.ts';
import { idFor } from './helpers.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const WINDOW = { from: '05:00', until: '10:00', every: '5m' };
const at = (utc: string) => Date.parse(utc);

function draftOf(manifests: Record<string, Record<string, unknown>>): { snapshot: WorkspaceSnapshot; damaged: string[] } {
  const widgets = Object.fromEntries(Object.entries(manifests).map(([name, manifest]) => [name, { manifest: { version: 1, title: name, ...manifest } }]));
  return { snapshot: { ...emptySnapshot([]), widgets } as unknown as WorkspaceSnapshot, damaged: [] };
}
const refresh = (fields: Record<string, unknown>) => ({ refresh: { command: './refresh.mjs', every: '6h', ...fields } });
const status = (fields: Partial<RefreshStatus>): RefreshStatus => ({ ok: true, lastRun: null, lastSuccess: null, nextRun: null, message: '', ...fields });

/** The accounts' drafts, statuses and zones as the test sets them, and how often a draft was read. */
function setUp(draft: (user: string) => Promise<{ snapshot: WorkspaceSnapshot; damaged: string[] } | null>) {
  const world = { now: at('2026-12-14T00:00:00Z'), status: {} as Record<string, RefreshStatus>, timeZone: 'UTC', reads: 0 };
  const wakes = new RefreshWakes({ draft: (user) => (world.reads++, draft(user)), status: async () => world.status, timeZone: () => world.timeZone, now: () => world.now });
  return { world, wakes, next: (asleepSince = world.now) => wakes.next(idFor('alice'), asleepSince, HOUR) };
}

describe('the refresh scripts that wake a workspace', () => {
  it('a draft without any, or with one that runs at a connector, wakes nothing, and is read once', async () => {
    const { world, next, wakes } = setUp(async () => draftOf({ plain: {}, often: refresh({}), away: { ...refresh({ whileAsleep: true, window: WINDOW }), runsAt: 'mac' } }));
    for (let i = 0; i < 3; i++) expect(await next()).toBeNull();
    expect(await wakes.openWindow(idFor('alice'))).toBeNull();
    expect(world.reads).toBe(1);
  });

  it('whileAsleep wakes it at the time the runner last said, but not before it has slept its hour; a later report counts at once', async () => {
    const { world, next } = setUp(async () => draftOf({ steps: refresh({ whileAsleep: true }), other: refresh({}) }));
    const slept = world.now;
    expect(await next(slept)).toBe(slept + HOUR);
    const said = (ms: number) => (world.status = { steps: status({ nextRun: new Date(ms).toISOString() }), other: status({ nextRun: new Date(slept).toISOString() }) });
    said(slept + 3 * HOUR);
    expect(await next(slept)).toBe(slept + 3 * HOUR);
    said(slept + 2 * HOUR);
    expect(await next(slept)).toBe(slept + 2 * HOUR);
    said(slept + 5 * MIN);
    expect(await next(slept)).toBe(slept + HOUR);
    expect(world.reads).toBe(1);
  });

  it('a window wakes it at its opening and at once while it is open, in the time zone of the account now, until its script ended it', async () => {
    const { world, next, wakes } = setUp(async () => draftOf({ night: refresh({ window: WINDOW }) }));
    expect(await next()).toBe(at('2026-12-14T05:00:00Z'));
    world.timeZone = 'Europe/Berlin';
    expect(await next()).toBe(at('2026-12-14T04:00:00Z'));
    world.now = at('2026-12-14T04:30:00Z');
    expect(await next()).toBe(world.now);
    expect(await wakes.openWindow(idFor('alice'))).toEqual({ widget: 'night', until: at('2026-12-14T09:00:00Z') });
    world.status = { night: status({ windowEnded: '2026-12-14T04:20:00Z' }) };
    expect(await next()).toBe(at('2026-12-15T04:00:00Z'));
    expect(await wakes.openWindow(idFor('alice'))).toBeNull();
    expect(world.reads).toBe(1);
  });
});

describe('what is kept of a draft', () => {
  it('goes when another draft is stored, also while the one before it is still being read', async () => {
    let stored = draftOf({ plain: {} });
    let release: () => void = () => {};
    const { world, next, wakes } = setUp(async () => {
      const draft = stored;
      if (world.reads === 1) await new Promise<void>((resolve) => (release = resolve));
      return draft;
    });
    const before = next();
    stored = draftOf({ steps: refresh({ whileAsleep: true }) });
    wakes.forget(idFor('alice'));
    release();
    expect(await before).toBeNull();
    expect(await next(world.now)).toBe(world.now + HOUR);
    expect(await next(world.now)).toBe(world.now + HOUR);
    expect(world.reads).toBe(2);
  });

  it('is nothing while there is no draft, or one that could not be read whole: it is asked for again until there is', async () => {
    const answers = [null, { ...draftOf({}), damaged: ['widgets/steps/widget.json'] }, 'busy' as const, draftOf({ steps: refresh({ whileAsleep: true }) })];
    const { world, next } = setUp(async () => {
      const answer = answers[world.reads - 1]!;
      if (answer === 'busy') throw new Error('busy');
      return answer;
    });
    expect(await next()).toBeNull();
    expect(await next()).toBeNull();
    await expect(next()).rejects.toThrow('busy');
    expect(await next()).toBe(world.now + HOUR);
    expect(await next()).toBe(world.now + HOUR);
    expect(world.reads).toBe(4);
  });
});
