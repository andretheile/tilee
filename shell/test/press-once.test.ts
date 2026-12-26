import { describe, expect, it } from 'vitest';
import { presses, type Pressed } from '../src/parts/press.ts';

/** An action that ends when the test says so. */
function open() {
  let done!: () => void;
  let fail!: (error: unknown) => void;
  const ended = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  return { action: () => ended, done, fail };
}

/** What a part of the page shows, as `useAction` keeps it, and every state it went through. */
function part() {
  let now: Pressed = { busy: null, failed: null };
  const seen: (string | null)[] = [];
  const run = presses((next) => {
    now = next(now);
    seen.push(now.busy);
  });
  return { run, seen, busy: () => now.busy, failed: () => now.failed };
}

describe('what a press asks of the hub (useAction in shell/src/parts/action.ts)', () => {
  it('is busy with its key until the action is over, and says whether it worked', async () => {
    const { run, busy, failed, seen } = part();
    const saving = open();
    const worked = run(saving.action, 'save');
    expect(busy()).toBe('save');
    saving.done();
    expect(await worked).toBe(true);
    expect(busy()).toBeNull();
    expect(failed()).toBeNull();
    expect(seen).toEqual(['save', null]);
  });

  it('keeps why it did not work until the next press, and never rejects, also where the action throws at once', async () => {
    const { run, busy, failed } = part();
    const error = new Error('no');
    expect(await run(() => Promise.reject(error))).toBe(false);
    expect(failed()).toEqual({ error });
    expect(
      await run(() => {
        throw undefined;
      }),
    ).toBe(false);
    expect(failed()).toEqual({ error: undefined });
    const again = open();
    const worked = run(again.action);
    expect(failed()).toBeNull();
    again.done();
    expect(await worked).toBe(true);
    expect(busy()).toBeNull();
  });

  it('does nothing for a second press of the same key while the first runs', async () => {
    const { run, busy } = part();
    const first = open();
    let times = 0;
    const press = () =>
      run(() => {
        times += 1;
        return first.action();
      }, 'send');
    const one = press();
    expect(await press()).toBe(false);
    expect(busy()).toBe('send');
    first.done();
    expect(await one).toBe(true);
    expect(times).toBe(1);
    expect(await press()).toBe(true);
    expect(times).toBe(2);
  });

  it('stays busy with what still runs, whichever of two ends first', async () => {
    for (const firstEnds of ['one', 'two'] as const) {
      const { run, busy } = part();
      const [one, two] = [open(), open()];
      const [a, b] = [run(one.action, 'one'), run(two.action, 'two')];
      expect(busy()).toBe('two');
      (firstEnds === 'one' ? one : two).done();
      await (firstEnds === 'one' ? a : b);
      expect(busy()).toBe(firstEnds === 'one' ? 'two' : 'one');
      (firstEnds === 'one' ? two : one).done();
      await Promise.all([a, b]);
      expect(busy()).toBeNull();
    }
  });

  it('keeps what went wrong with the one when the other ends well after it', async () => {
    const { run, failed } = part();
    const [one, two] = [open(), open()];
    const [a, b] = [run(one.action, 'one'), run(two.action, 'two')];
    const error = new Error('no');
    one.fail(error);
    expect(await a).toBe(false);
    two.done();
    expect(await b).toBe(true);
    expect(failed()).toEqual({ error });
  });
});
