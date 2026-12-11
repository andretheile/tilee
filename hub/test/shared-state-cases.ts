// The behaviour of the shared state, one set of cases for both of its
// implementations, so that the two cannot drift apart: shared-state-memory.test.ts runs them on two
// states of one memory room, redis-server.test.ts on two clients of a real server, each pair standing
// for two processes of one hub, with a third state under another prefix standing for another hub.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LeaseLost, type Lease, type LostReason, type SharedState } from '../src/shared-state/types.ts';

export interface Processes {
  /** Two processes of one hub. */
  a: SharedState;
  b: SharedState;
  /** A process of another hub (another prefix) on the same server or room. */
  other: SharedState;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(check: () => boolean, ms = 3000, what = 'the condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

/** The cases, under `label`; `processes()` gives the three states of the current run (made in the caller's beforeAll). */
export function sharedStateCases(label: string, processes: () => Processes, enabled = true): void {
  // Every case uses keys of its own, so that cases on one server never meet.
  const fresh = (word: string) => `${word}-${randomBytes(4).toString('hex')}`;

  describe.skipIf(!enabled)(`${label}: the shared state`, () => {
    it('is healthy', () => {
      const { a, b } = processes();
      expect(a.health().ok).toBe(true);
      expect(b.health().ok).toBe(true);
      expect(a.processId).not.toBe(b.processId);
    });

    it('passes every message on to every listener of both processes, in one order whichever process published', async () => {
      const { a, b } = processes();
      const channel = fresh('events');
      const heardA: string[] = [];
      const heardB: string[] = [];
      const subA = a.passOn.subscribe(channel, { message: (t) => heardA.push(t) });
      const subB = b.passOn.subscribe(channel, { message: (t) => heardB.push(t) });
      await Promise.all([subA.ready, subB.ready]);
      const sends: Promise<void>[] = [];
      for (let i = 0; i < 100; i++) {
        sends.push(a.passOn.publish(channel, `a${i}`));
        sends.push(b.passOn.publish(channel, `b${i}`));
      }
      await Promise.all(sends);
      await until(() => heardA.length === 200 && heardB.length === 200, 3000, 'all 200 messages');
      expect(heardB).toEqual(heardA);
      // Each process's own messages in the order it published them.
      expect(heardA.filter((t) => t.startsWith('a'))).toEqual([...Array(100).keys()].map((i) => `a${i}`));
      expect(heardA.filter((t) => t.startsWith('b'))).toEqual([...Array(100).keys()].map((i) => `b${i}`));
      subA.close();
      await sleep(50);
      await b.passOn.publish(channel, 'after');
      await until(() => heardB.length === 201);
      await sleep(100);
      expect(heardA).toHaveLength(200);
      subB.close();
      // Nobody listens: published all the same.
      await a.passOn.publish(channel, 'to nobody');
    });

    it('keeps a thing for every process until its end', async () => {
      const { a, b } = processes();
      const key = fresh('kept');
      await a.kept.set(key, 'one', 300);
      expect(await b.kept.get(key)).toBe('one');
      const left = await b.kept.left(key);
      expect(left).toBeGreaterThan(150);
      expect(left).toBeLessThanOrEqual(300);
      await sleep(450);
      expect(await a.kept.get(key)).toBe(null);
      expect(await b.kept.left(key)).toBe(null);
      // A new end for what is there; none for what is not.
      await a.kept.set(key, 'two', 300);
      await sleep(150);
      expect(await b.kept.touch(key, 1000)).toBe(true);
      await sleep(300);
      expect(await a.kept.get(key)).toBe('two');
      expect(await a.kept.delete(key)).toBe(true);
      expect(await a.kept.delete(key)).toBe(false);
      expect(await b.kept.touch(key, 1000)).toBe(false);
    });

    it('adds only what is not kept yet, and gives a taken thing to exactly one process', async () => {
      const { a, b } = processes();
      for (let round = 0; round < 20; round++) {
        const key = fresh('once');
        const added = await Promise.all([a.kept.add(key, 'a', 5000), b.kept.add(key, 'b', 5000)]);
        expect(added.filter(Boolean)).toHaveLength(1);
        const taken = await Promise.all([a.kept.take(key), b.kept.take(key), a.kept.take(key)]);
        expect(taken.filter((v) => v !== null)).toEqual([added[0] ? 'a' : 'b']);
        expect(await b.kept.get(key)).toBe(null);
      }
    });

    it('counts across processes, with the end of its first step', async () => {
      const { a, b } = processes();
      const key = fresh('count');
      expect(await a.kept.increment(key, 1, 400)).toMatchObject({ count: 1 });
      await sleep(150);
      expect((await b.kept.increment(key, 1, 400)).count).toBe(2);
      const third = await a.kept.increment(key, 1, 400);
      expect(third.count).toBe(3);
      // The end is the first step's: later steps keep it.
      expect(third.leftMs).toBeLessThanOrEqual(260);
      expect(third.leftMs).toBeGreaterThan(0);
      expect((await b.kept.increment(key, -3, 400)).count).toBe(0);
      expect(await a.kept.get(key)).toBe(null);
      const ending = fresh('count');
      await a.kept.increment(ending, 5, 200);
      await sleep(350);
      expect((await b.kept.increment(ending, 1, 200)).count).toBe(1);
    });

    it('counts times in a sliding window on one clock for both processes, as the limiters do', async () => {
      const { a, b } = processes();
      const key = fresh('window');
      const window = { limit: 3, windowMs: 600 };
      expect(await a.kept.times(key, window, 'take')).toEqual({ added: true, count: 1, retryAfterMs: 0 });
      expect((await b.kept.times(key, window, 'take')).count).toBe(2);
      expect((await a.kept.times(key, window, 'take')).count).toBe(3);
      const refused = await b.kept.times(key, window, 'take');
      expect(refused.added).toBe(false);
      expect(refused.count).toBe(3);
      expect(refused.retryAfterMs).toBeGreaterThan(0);
      expect(refused.retryAfterMs).toBeLessThanOrEqual(600);
      expect(await a.kept.times(key, window, 'look')).toMatchObject({ added: false, count: 3 });
      // A failure is counted in any case; the window never holds more than its limit.
      expect(await a.kept.times(key, window, 'add')).toMatchObject({ added: true, count: 3 });
      await sleep(700);
      expect(await b.kept.times(key, window, 'look')).toEqual({ added: false, count: 0, retryAfterMs: 0 });
      expect(await b.kept.times(key, window, 'take')).toMatchObject({ added: true, count: 1 });
    });

    it('keeps small hashes, field by field, for every process until their end', async () => {
      const { a, b } = processes();
      const key = fresh('hash');
      await a.kept.hashSet(key, { x: '1', y: '2' }, 400);
      expect(await b.kept.hashAll(key)).toEqual({ x: '1', y: '2' });
      await b.kept.hashSet(key, { y: '3', z: 'ü' }, 400);
      expect(await a.kept.hashGet(key, 'y')).toBe('3');
      expect(await a.kept.hashDelete(key, 'x')).toBe(true);
      expect(await a.kept.hashDelete(key, 'x')).toBe(false);
      expect(await b.kept.hashAll(key)).toEqual({ y: '3', z: 'ü' });
      await sleep(550);
      expect(await a.kept.hashAll(key)).toEqual({});
      expect(await a.kept.hashGet(key, 'y')).toBe(null);
    });

    it('keeps another hub’s keys, channels, duties and notices apart from this one’s', async () => {
      const { a, b, other } = processes();
      const key = fresh('apart');
      await a.kept.set(key, 'this hub', 5000);
      expect(await other.kept.get(key)).toBe(null);
      await other.kept.set(key, 'another hub', 5000);
      expect(await b.kept.get(key)).toBe('this hub');
      expect(await other.kept.get(key)).toBe('another hub');
      const heard: string[] = [];
      const sub = other.passOn.subscribe(key, { message: (t) => heard.push(t) });
      await sub.ready;
      const mine: string[] = [];
      const own = b.passOn.subscribe(key, { message: (t) => mine.push(t) });
      await own.ready;
      await a.passOn.publish(key, 'for this hub');
      await until(() => mine.length === 1);
      await sleep(100);
      expect(heard).toEqual([]);
      sub.close();
      own.close();
      const acquired: string[] = [];
      const ours = a.duties.hold(key, { acquired: () => acquired.push('a'), lost: () => {} }, { ttlMs: 1000, tryEveryMs: 50 });
      const theirs = other.duties.hold(key, { acquired: () => acquired.push('other'), lost: () => {} }, { ttlMs: 1000, tryEveryMs: 50 });
      await until(() => acquired.length === 2, 2000, 'both hubs to hold their own duty');
      await Promise.all([ours.stop(), theirs.stop()]);
    });

    it('lets exactly one process hold a duty, renewed by it, and hands it over at once when its holder stops', async () => {
      const { a, b } = processes();
      const name = fresh('duty');
      const events: string[] = [];
      const held = new Map<string, Lease>();
      const lost = new Map<string, LostReason>();
      let together = 0;
      const watch = (who: string) => ({
        acquired(lease: Lease) {
          held.set(who, lease);
          events.push(`${who} acquired`);
          if ([...held.values()].filter((l) => l.held()).length > 1) together++;
        },
        lost(lease: Lease, reason: LostReason) {
          events.push(`${who} lost ${reason}`);
          lost.set(who, reason);
        },
      });
      const dutyA = a.duties.hold(name, watch('a'), { ttlMs: 600, tryEveryMs: 50 });
      const dutyB = b.duties.hold(name, watch('b'), { ttlMs: 600, tryEveryMs: 50 });
      await until(() => held.size === 1, 2000, 'a holder');
      // Several renewals later the same process holds it with the same token, and the other never did.
      await sleep(1500);
      expect(events).toHaveLength(1);
      const [first] = [...held.keys()];
      const lease = held.get(first!)!;
      expect(lease.held()).toBe(true);
      expect(lease.check()).toBe(lease.token);
      const holder = await b.duties.holder(name);
      expect(holder).toMatchObject({ owner: lease.owner, token: lease.token });
      expect(holder!.leftMs).toBeGreaterThan(0);
      expect(holder!.leftMs).toBeLessThanOrEqual(600);
      // Its holder stops: the other takes it at once, with a greater token.
      const [stopping, staying] = first === 'a' ? [dutyA, dutyB] : [dutyB, dutyA];
      const second = first === 'a' ? 'b' : 'a';
      const started = Date.now();
      await stopping.stop();
      expect(lost.get(first!)).toBe('stopped');
      expect(lease.held()).toBe(false);
      expect(lease.signal.aborted).toBe(true);
      expect(() => lease.check()).toThrow(LeaseLost);
      await until(() => held.has(second), 2000, 'the other process to take over');
      expect(Date.now() - started).toBeLessThan(500);
      expect(held.get(second)!.token).toBeGreaterThan(lease.token);
      expect(together).toBe(0);
      expect(staying.lease?.token).toBe(held.get(second)!.token);
      await staying.stop();
      expect(await a.duties.holder(name)).toBe(null);
    });

    it('tells the other processes to drop a copy, and not the one that changed it', async () => {
      const { a, b } = processes();
      const kind = fresh('snapshots');
      const droppedA: string[] = [];
      const droppedB: string[] = [];
      const subA = a.drops.listen(kind, { drop: (id) => droppedA.push(id), dropAll: () => droppedA.push('*') });
      const subB = b.drops.listen(kind, { drop: (id) => droppedB.push(id), dropAll: () => droppedB.push('*') });
      await Promise.all([subA.ready, subB.ready]);
      await a.drops.tell(kind, 'ann');
      await b.drops.tell(kind, 'ben');
      await until(() => droppedA.length === 1 && droppedB.length === 1);
      await sleep(100);
      expect(droppedA).toEqual(['ben']);
      expect(droppedB).toEqual(['ann']);
      subA.close();
      subB.close();
    });

    it('refuses alike what neither implementation takes', async () => {
      const { a } = processes();
      await expect(a.kept.set('', 'x', 1000)).rejects.toThrow(TypeError);
      await expect(a.kept.set('k'.repeat(600), 'x', 1000)).rejects.toThrow(RangeError);
      await expect(a.kept.set(fresh('k'), 'x', 0)).rejects.toThrow(RangeError);
      await expect(a.kept.set(fresh('k'), 'x', 31 * 24 * 3600 * 1000)).rejects.toThrow(RangeError);
      await expect(a.kept.increment(fresh('k'), 0.5, 1000)).rejects.toThrow(RangeError);
      await expect(a.kept.times(fresh('k'), { limit: 0, windowMs: 1000 }, 'take')).rejects.toThrow(RangeError);
      await expect(a.kept.hashSet(fresh('k'), {}, 1000)).rejects.toThrow(RangeError);
      expect(() => a.duties.hold(fresh('d'), { acquired: () => {}, lost: () => {} }, { ttlMs: 100 })).toThrow(RangeError);
    });
  });
}
