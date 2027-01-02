// How a page that anyone may open follows what it shows: what it does when its live stream does not come up.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Stream } from './as-page.ts';
import { follow, type Found } from '../src/visitors/follow.ts';

const MINUTE = 60_000;
let found: Found;
let end: () => void;
const load = vi.fn(async () => found);
const catchUp = vi.fn();
const said: string[] = [];
const opened: Stream[] = [];

/** The hub does not take the newest stream, for which the browser gives it up. */
async function refuse(): Promise<void> {
  Stream.last.readyState = Stream.CLOSED;
  Stream.last.onerror!();
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'EventSource',
    class extends Stream {
      constructor() {
        super();
        opened.push(this);
      }
    },
  );
  found = 'there';
  for (const list of [said, opened]) list.length = 0;
  vi.clearAllMocks();
});
afterEach(() => {
  end();
  vi.useRealTimers();
});

async function begin(): Promise<void> {
  end = follow({ address: '/api/pages/pia/events', load, catchUp, listen: () => {}, setConnection: (connection) => said.push(connection) });
  await vi.advanceTimersByTimeAsync(0);
}

it('a page that is one too many asks less and less often for its stream, and shows what is new with each try', async () => {
  await begin();
  const tries: number[] = [];
  let before = Date.now();
  for (let i = 0; i < 12; i++) {
    await refuse();
    while (opened.length === i + 1) await vi.advanceTimersByTimeAsync(250);
    tries.push(Date.now() - before);
    before = Date.now();
  }
  expect(tries[0]).toBeLessThanOrEqual(3250);
  for (const pause of tries.slice(6)) expect(pause).toBeGreaterThanOrEqual(MINUTE / 2);
  expect(Math.max(...tries)).toBeLessThanOrEqual(MINUTE + 250);
  // The first time it was loaded a moment ago.
  expect(catchUp).toHaveBeenCalledTimes(11);

  // There is room again. The next time it is lost, it does not wait for long.
  Stream.last.onopen!();
  expect(said.at(-1)).toBe('live');
  await refuse();
  await vi.advanceTimersByTimeAsync(3250);
  expect(opened).toHaveLength(14);
});

it('a page whose hub answers with an error, or that it asked too often, goes on when that is over', async () => {
  await begin();
  Stream.last.onopen!();
  found = 'unsaid';
  await refuse();
  await vi.advanceTimersByTimeAsync(3250);
  expect(opened).toHaveLength(2);
  Stream.last.onopen!();
  expect(said).toEqual(['live', 'reconnecting', 'live']);
});

it('a page that is not there any more is left alone', async () => {
  await begin();
  found = 'gone';
  await refuse();
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(opened).toHaveLength(1);
  expect(said).toEqual(['reconnecting', 'offline']);
});

it('one that could not be loaded at first has a stream as soon as it could', async () => {
  found = 'unsaid';
  await begin();
  expect(opened).toHaveLength(0);
  end();
  found = 'there';
  await begin();
  expect(opened).toHaveLength(1);
});
