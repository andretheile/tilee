// The shared state in memory (hub/src/shared-state/memory.ts), with the cases
// the server's implementation passes too (shared-state-cases.ts): two states on one room stand for
// two processes of one hub, a third under another prefix for another hub. Then what only the duty's
// clocks can show without a server: a lease that has passed its end is not held from that moment on,
// before any timer runs, by either clock; and the hub's hold on the state (`SharedLink`) without
// REDIS_URL loads nothing of the client.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DutyRunner, type Clocks, type LockBackend } from '../src/shared-state/duty.ts';
import { SharedLink } from '../src/shared-state/link.ts';
import { MemoryRoom, MemorySharedState } from '../src/shared-state/memory.ts';
import { LeaseLost, type Lease, type LostReason } from '../src/shared-state/types.ts';
import { sharedStateCases, type Processes } from './shared-state-cases.ts';

let room: MemoryRoom;
let processes: Processes;
beforeAll(() => {
  room = new MemoryRoom();
  processes = {
    a: new MemorySharedState({ room, prefix: 'hub:' }),
    b: new MemorySharedState({ room, prefix: 'hub:' }),
    other: new MemorySharedState({ room, prefix: 'other:' }),
  };
});
afterAll(async () => {
  await Promise.all([processes.a.close(), processes.b.close(), processes.other.close()]);
  room.close();
});

sharedStateCases('in memory', () => processes);

/** A lock that is always free and renews while `renewing` says so. */
function backend(): LockBackend & { renewing: boolean; released: number } {
  let token = 1000;
  return {
    renewing: true,
    released: 0,
    async acquire() {
      return ++token;
    },
    async renew() {
      return this.renewing;
    },
    async release() {
      this.released++;
      return true;
    },
    async holder() {
      return null;
    },
    onReleased() {
      return () => {};
    },
  };
}

function clocks(): Clocks & { advance(mono: number, wall?: number): void } {
  let mono = 1_000_000;
  let wall = 1_700_000_000_000;
  return {
    mono: () => mono,
    wall: () => wall,
    advance(m: number, w = m) {
      mono += m;
      wall += w;
    },
  };
}

async function holding(clock: Clocks, ttlMs = 10_000) {
  const lock = backend();
  let lease: Lease | null = null;
  const lost: LostReason[] = [];
  const duty = new DutyRunner(lock, 'routines', 'p1', { acquired: (l) => (lease = l), lost: (_l, why) => lost.push(why) }, { ttlMs }, clock);
  duty.start();
  for (let i = 0; i < 50 && !lease; i++) await new Promise((r) => setTimeout(r, 1));
  if (!lease) throw new Error('no lease');
  return { duty, lease: lease as Lease, lost, lock };
}

describe('a duty’s lease by its own clocks', () => {
  it('is not held from the moment its end has passed, before any timer has run (a process that slept through it)', async () => {
    const clock = clocks();
    const { duty, lease, lost } = await holding(clock);
    expect(lease.held()).toBe(true);
    // 9 seconds is the lease's own end (10 less a tenth): just before it, held; at it, not.
    clock.advance(8_999);
    expect(lease.held()).toBe(true);
    clock.advance(1);
    expect(lease.held()).toBe(false);
    expect(() => lease.check()).toThrow(LeaseLost);
    // Told as lost once the step that looked is over, without waiting for the timer.
    await Promise.resolve();
    expect(lost).toEqual(['expired']);
    expect(lease.signal.aborted).toBe(true);
    await duty.stop();
  });

  it('is not held when only the wall clock passed its end (the monotonic clock stood still, as through a suspended machine)', async () => {
    const clock = clocks();
    const { duty, lease } = await holding(clock);
    clock.advance(0, 9_500);
    expect(lease.held()).toBe(false);
    await duty.stop();
  });

  it('is not held when only the monotonic clock passed its end (the wall clock was set back)', async () => {
    const clock = clocks();
    const { duty, lease } = await holding(clock);
    clock.advance(9_500, -60_000);
    expect(lease.held()).toBe(false);
    await duty.stop();
  });

  it('is lost when a renewal finds the lock not its own, and given up when stopped', async () => {
    const lock = backend();
    let lease: Lease | null = null;
    const lost: LostReason[] = [];
    const duty = new DutyRunner(lock, 'mail', 'p1', { acquired: (l) => (lease = l), lost: (_l, why) => lost.push(why) }, { ttlMs: 300, tryEveryMs: 10_000 });
    duty.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(lease).not.toBe(null);
    lock.renewing = false;
    await new Promise((r) => setTimeout(r, 200));
    expect(lost).toEqual(['gone']);
    expect(duty.lease).toBe(null);
    await duty.stop();
    expect(lost).toEqual(['gone']);
  });
});

describe('the hub’s hold on its shared state', () => {
  it('without REDIS_URL is healthy, starts no connection, and gives the state in memory', async () => {
    const link = new SharedLink(null, () => {});
    await link.start();
    expect(link.onServer).toBe(false);
    expect(link.health()).toMatchObject({ ok: true, mode: 'memory' });
    expect(link.state().mode).toBe('memory');
    await link.close();
  });

  it('with REDIS_URL is not healthy before it has started, and never falls back to memory', () => {
    const link = new SharedLink({ url: 'redis://hub@127.0.0.1:1', host: '127.0.0.1', port: 1, user: 'hub', prefix: 'hub:', passwordFile: '/nonexistent' }, () => {});
    expect(link.health()).toMatchObject({ ok: false, mode: 'redis' });
    expect(() => link.state()).toThrow(/has not started/);
  });

  it('is the only module of the hub that loads the shared state on the server, and only by import() when it starts', () => {
    const src = path.resolve(import.meta.dirname, '..', 'src');
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) {
          const text = fs.readFileSync(full, 'utf8');
          if (/from '[^']*redis\/(client|connection|resp|scripts)\.ts'/.test(text) || /from '[^']*shared-state\/redis\.ts'|from '\.\/redis\.ts'/.test(text)) importers.push(path.relative(src, full));
          if (/import\('[^']*redis\.ts'\)/.test(text)) importers.push(`${path.relative(src, full)} (import())`);
        }
      }
    };
    walk(src);
    expect(importers.sort()).toEqual(['shared-state/link.ts (import())', 'shared-state/redis.ts']);
  });
});
