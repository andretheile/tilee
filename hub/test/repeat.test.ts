// Repeated work (repeat.ts): a fault ends its round and nothing else, never two rounds at once, no timer
// with 0, and nothing after close().

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { repeat, type Repeated } from '../src/repeat.ts';

let log: string[];
let work: Repeated | null = null;
const make = (options: { everyMs?: number; work: () => unknown }): Repeated => (work = repeat({ name: 'test.work', everyMs: 1000, log: (line) => log.push(line), ...options }));

/** Work that waits until it is told to go on. */
function held(): { work: () => Promise<void>; begun: () => number; end: (error?: Error) => Promise<void> } {
  let begun = 0;
  let settle: ((error?: Error) => void) | null = null;
  return {
    work: () => {
      begun += 1;
      return new Promise<void>((resolve, reject) => (settle = (error) => (error ? reject(error) : resolve())));
    },
    begun: () => begun,
    end: async (error) => {
      settle!(error);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => {
  log = [];
  vi.useFakeTimers();
});
afterEach(() => {
  work?.close();
  vi.useRealTimers();
});

describe('repeated work', () => {
  it('has its first round after its time, and one after another', async () => {
    let rounds = 0;
    make({ work: () => rounds++ });
    expect(rounds).toBe(0);
    await vi.advanceTimersByTimeAsync(3500);
    expect(rounds).toBe(3);
  });

  it('starts no timer with 0, and has a round when asked', async () => {
    let rounds = 0;
    const one = make({ everyMs: 0, work: () => rounds++ });
    expect(vi.getTimerCount()).toBe(0);
    void one.now();
    expect(rounds).toBe(1);
  });

  it('logs a fault by its code or name, thrown at once or later, and has the next round all the same', async () => {
    const faults: (() => unknown)[] = [
      () => {
        throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' });
      },
      () => Promise.reject(new TypeError('what it was about stays out of the log')),
      () => undefined,
    ];
    let rounds = 0;
    const one = make({ work: () => faults[rounds++]!() });
    await expect(one.now()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(rounds).toBe(3);
    expect(log).toEqual(['test.work-failed: ERR_SQLITE_ERROR', 'test.work-failed: TypeError']);
  });

  it('never has two rounds at once: the timer passes over one that is going', async () => {
    const slow = held();
    make({ work: slow.work });
    await vi.advanceTimersByTimeAsync(5000);
    expect(slow.begun()).toBe(1);
    await slow.end();
    expect(slow.begun()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow.begun()).toBe(2);
    await slow.end();
  });

  it('has one more round after the one that is going, however many ask for it meanwhile, so that each finds what is there when it asks', async () => {
    const slow = held();
    const one = make({ everyMs: 0, work: slow.work });
    void one.now();
    let over = false;
    const second = one.now();
    void second.then(() => (over = true));
    expect(one.now()).toBe(second);
    expect(slow.begun()).toBe(1);
    await slow.end();
    expect(slow.begun()).toBe(2);
    expect(over).toBe(false);
    await slow.end(new Error('a fault'));
    expect(over).toBe(true);
    expect(slow.begun()).toBe(2);
  });

  it('gives work that asks for a round itself one after it, not inside it', async () => {
    const said: string[] = [];
    const one: Repeated = make({
      everyMs: 0,
      work: () => {
        said.push('begins');
        if (said.length < 3) void one.now();
        said.push('ends');
      },
    });
    await one.now();
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toEqual(['begins', 'ends', 'begins', 'ends']);
  });

  it('begins none after close(); the one that is going ends by itself, and its fault is not said', async () => {
    const slow = held();
    const one = make({ work: slow.work });
    const going = one.now();
    const asked = one.now();
    one.close();
    await slow.end(new Error('the database is closed'));
    await Promise.all([going, asked, one.now()]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(slow.begun()).toBe(1);
    expect(log).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
