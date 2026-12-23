import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SseParser } from '../src/sse.ts';
import { HubError, HubUnreachable } from '../src/hub.ts';
import { Coalescer, Debouncer, retryDelay } from '../src/timing.ts';

describe('the 400 ms debounce', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires once, 400 ms after the last change', () => {
    const fn = vi.fn();
    const d = new Debouncer(400, fn);
    d.poke();
    vi.advanceTimersByTime(300);
    d.poke(); // a second save restarts the wait
    vi.advanceTimersByTime(300);
    d.poke();
    vi.advanceTimersByTime(399);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('fires again for a change after it fired, and not at all when cancelled', () => {
    const fn = vi.fn();
    const d = new Debouncer(400, fn);
    d.poke();
    vi.advanceTimersByTime(400);
    d.poke();
    vi.advanceTimersByTime(400);
    expect(fn).toHaveBeenCalledTimes(2);
    d.poke();
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('Coalescer', () => {
  it('runs one at a time and once more for requests made while running', async () => {
    let runs = 0;
    let release!: () => void;
    const c = new Coalescer(async () => {
      runs += 1;
      if (runs === 1) await new Promise<void>((r) => (release = r));
    });
    const first = c.request();
    void c.request();
    void c.request();
    expect(runs).toBe(1);
    release();
    await first;
    await c.idle();
    expect(runs).toBe(2);
  });
});

describe('the wait before the next try', () => {
  const at = (random: number, failure?: unknown) => [0, 1, 2, 3, 4, 5, 6, 50].map((a) => retryDelay(a, 1000, 30_000, failure, () => random));

  it('goes from 1 to 30 seconds, drawn from the second half of each step', () => {
    expect(at(1)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    expect(at(0)).toEqual([500, 1000, 2000, 4000, 8000, 15_000, 15_000, 15_000]);
  });

  it('is never shorter than the hub asked for, and spreads those that were told the same', () => {
    const busy = new HubError('PUT', '/x', 503, 'busy', '', 10_000);
    expect(at(0, busy)).toEqual([10_000, 10_000, 10_000, 10_000, 10_000, 15_000, 15_000, 15_000]);
    expect(at(1, busy)).toEqual([15_000, 15_000, 15_000, 15_000, 18_000, 30_000, 30_000, 30_000]);
    // A failure without a time of its own, and a time no hub names.
    expect(at(1, new HubUnreachable('x'))).toEqual(at(1));
    expect(retryDelay(0, 1000, 30_000, new HubError('PUT', '/x', 503, '', '', 24 * 3_600_000), () => 0)).toBe(60_000);
  });

  it('brings workspaces that lost the hub in one instant back one after another', () => {
    // The hub is away for 5 seconds; each of 2,000 workspaces tries until it is back.
    let seed = 1;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const back = Array.from({ length: 2000 }, () => {
      let now = 0;
      for (let attempt = 0; now < 5000; attempt++) now += retryDelay(attempt, 1000, 30_000, undefined, random);
      return now;
    });
    const perTenth = new Map<number, number>();
    for (const t of back) perTenth.set(Math.floor(t / 100), (perTenth.get(Math.floor(t / 100)) ?? 0) + 1);
    expect(Math.max(...perTenth.values())).toBeLessThan(200);
  });
});

describe('SseParser', () => {
  it('parses events split across chunks, with CRLF, comments and multi-line data', () => {
    const p = new SseParser();
    expect(p.push(': keep-alive\n\nevent: trig')).toEqual([]);
    expect(p.push('ger\r\ndata: {"id":"1",\r\ndata: "type":"sync"}\r')).toEqual([]);
    expect(p.push('\n\r\n')).toEqual([{ event: 'trigger', data: '{"id":"1",\n"type":"sync"}' }]);
    expect(p.push('data:plain\n\n')).toEqual([{ event: 'message', data: 'plain' }]);
    expect(p.push('event: x\n\n')).toEqual([]); // no data: nothing to dispatch
  });
});
