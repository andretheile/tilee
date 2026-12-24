// The tool calls of apps that wait for a run of the assistant to end (mcp-waits.ts): they end when
// the run ends, when their time is up, when their request goes away or the hub closes, and no more
// than 4 of one account and 200 in all wait at once.

import { afterEach, describe, expect, it } from 'vitest';
import { RunWaits, WAITS_MAX, WAITS_PER_ACCOUNT } from '../src/mcp-waits.ts';
import { idFor } from './helpers.ts';

let waits: RunWaits;
afterEach(() => waits?.close());

describe('waiting for a run', () => {
  it('ends when the run ends, for every call that waits for it and no other', async () => {
    waits = new RunWaits();
    const first = waits.wait(idFor('alice'), 'run_a', 10_000);
    const second = waits.wait(idFor('alice'), 'run_a', 10_000);
    const other = waits.wait(idFor('alice'), 'run_b', 50);
    const bobs = waits.wait(idFor('bob'), 'run_a', 50);
    waits.ended(idFor('alice'), 'run_a');
    expect(await first).toBe('ended');
    expect(await second).toBe('ended');
    expect(await other).toBe('timeout');
    expect(await bobs).toBe('timeout');
    // Once it ended, nothing more of it waits: a second end changes nothing.
    waits.ended(idFor('alice'), 'run_a');
  });

  it('ends at its time, when its request goes away, and when the hub closes', async () => {
    waits = new RunWaits();
    const started = Date.now();
    expect(await waits.wait(idFor('alice'), 'run_a', 30)).toBe('timeout');
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    const controller = new AbortController();
    const going = waits.wait(idFor('alice'), 'run_a', 10_000, controller.signal);
    controller.abort();
    expect(await going).toBe('timeout');
    expect(await waits.wait(idFor('alice'), 'run_a', 10_000, controller.signal)).toBe('timeout');
    const open = waits.wait(idFor('alice'), 'run_a', 10_000);
    waits.close();
    expect(await open).toBe('timeout');
    // A run that ends after its waits ended finds none.
    waits.ended(idFor('alice'), 'run_a');
  });

  it('takes 4 of one account and 200 in all at once; one more is full at once', async () => {
    waits = new RunWaits();
    expect(WAITS_PER_ACCOUNT).toBe(4);
    expect(WAITS_MAX).toBe(200);
    const alices = Array.from({ length: WAITS_PER_ACCOUNT }, (_, i) => waits.wait(idFor('alice'), `run_${i}`, 10_000));
    expect(await waits.wait(idFor('alice'), 'run_x', 10_000)).toBe('full');
    // Another account still has its own.
    const bob = waits.wait(idFor('bob'), 'run_x', 10_000);
    // One of Alice's ends: she has room again.
    waits.ended(idFor('alice'), 'run_0');
    expect(await alices[0]).toBe('ended');
    const again = waits.wait(idFor('alice'), 'run_y', 10_000);
    waits.close();
    expect(await bob).toBe('timeout');
    expect(await again).toBe('timeout');

    waits = new RunWaits();
    const many = Array.from({ length: WAITS_MAX }, (_, i) => waits.wait(idFor(`user${Math.floor(i / WAITS_PER_ACCOUNT)}`), 'run_a', 10_000));
    expect(await waits.wait(idFor('someone'), 'run_a', 10_000)).toBe('full');
    waits.close();
    expect(new Set(await Promise.all(many))).toEqual(new Set(['timeout']));
  });
});
