import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SseParser } from '../src/sse.ts';
import { Coalescer, Debouncer, backoffDelay } from '../src/timing.ts';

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

describe('backoff', () => {
  it('goes from 1 to 30 seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map((a) => backoffDelay(a, 1000, 30_000))).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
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
