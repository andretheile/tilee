// The changes of tiles on their way to the hub (shell/src/tile/writes.ts), with a hub that the test
// takes away and that answers when the test lets it: what is sent, in which order and with which base,
// and what the tile that wrote hears.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangedError, ReplacedError, type DataEntry } from '../src/tile/data-source.ts';
import { TileWrites, type WriteAnswer, type WritesAround } from '../src/tile/writes.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settled = () => vi.advanceTimersByTimeAsync(0);

/** A hub that keeps what it is sent, as versions `v1`, `v2`, …, and the page in front of it. */
function world() {
  const tiles = new Map<string, DataEntry & { updatedAt: string }>();
  const sent: { name: string; data: unknown; base: string | null | undefined; now: boolean }[] = [];
  const page = { waiting: [] as readonly string[], heard: [] as DataEntry[], refused: [] as { error: unknown; waited: boolean }[], notTheirs: 0 };
  let versions = 0;
  let signedIn: string | null | 'unknown' = 'mira';
  let away: (() => void)[] | null = null;
  const held: (() => void)[] = [];
  let holding = false;
  let next: WriteAnswer | null | undefined;
  let loseAnswers = false;

  const store = (name: string, data: unknown, by: string): DataEntry & { updatedAt: string } => {
    const entry = { data, updatedAt: `v${++versions}`, by: { id: by, name: by } } as DataEntry & { updatedAt: string };
    tiles.set(name, entry);
    return entry;
  };
  const answerTo = ({ name, data, base }: (typeof sent)[number]): WriteAnswer => {
    const now = tiles.get(name) ?? { data: null, updatedAt: null };
    if (base !== undefined && base !== now.updatedAt) return { as: 'changed', error: new ChangedError('changed', now) };
    return { as: 'stored', entry: store(name, data, 'mira') };
  };
  const around: WritesAround = {
    account: () => 'mira',
    isStill: async (account) => (signedIn === 'unknown' ? null : signedIn === account),
    isTheirs: async (_, by, account) => (by?.id ?? null) === account,
    down: () => away !== null,
    back: () => (away ? new Promise((resolve) => away!.push(resolve)) : Promise.resolve()),
    async send(write) {
      sent.push(write);
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      if (away) return null;
      const said = next === undefined ? answerTo(write) : next;
      next = undefined;
      if (!loseAnswers) return said;
      hub.goes();
      return null;
    },
    stored: (name) => tiles.get(name) ?? { data: null, updatedAt: null },
    heard: (_, entry) => void page.heard.push(entry),
    waiting: (names) => void (page.waiting = names),
    refused: (_, error, waited) => void page.refused.push({ error, waited }),
    notTheirs: () => {
      page.notTheirs += 1;
      writes.dropAll();
    },
  };
  const hub = {
    goes: () => void (away ??= []),
    async comesBack() {
      const there = away ?? [];
      away = null;
      loseAnswers = false;
      for (const resolve of there) resolve();
      await settled();
    },
    /** From now on an answer comes only with `answer`. */
    holds: () => void (holding = true),
    /** Answers the oldest write that waits for its answer, or the newest. */
    async answer(which: 'oldest' | 'newest' = 'oldest') {
      (which === 'oldest' ? held.shift() : held.pop())!();
      await settled();
    },
    /** From now on an answer comes at once again, but for those held already. */
    flows: () => void (holding = false),
    /** The next write arrives, and the hub is gone before its answer is. */
    losesAnswer: () => void (loseAnswers = true),
    /** What it says to the next write; null is an answer that is lost while the hub is there again already. */
    says: (answer: WriteAnswer | null) => void (next = answer),
    signsIn: (account: typeof signedIn) => void (signedIn = account),
    store,
  };
  const writes = new TileWrites(around);
  return { writes, hub, sent, page, datas: () => sent.map((write) => write.data) };
}

/** What became of a write: its version, or the error. */
function outcome(write: Promise<string>) {
  const seen: { version?: string; error?: unknown } = {};
  write.then(
    (version) => (seen.version = version),
    (error: unknown) => (seen.error = error),
  );
  return seen;
}

describe('while the hub is there', () => {
  it('sends a write at once, and says whether the person pressed just before', async () => {
    const { writes, sent, page } = world();
    expect(await writes.put('list', ['tea'], null, {}, true)).toBe('v1');
    expect(await writes.put('list', ['tea', 'milk'], 'v1', {}, false)).toBe('v2');
    expect(sent).toEqual([
      { name: 'list', data: ['tea'], base: null, now: true },
      { name: 'list', data: ['tea', 'milk'], base: 'v1', now: false },
    ]);
    expect(page.heard.map((entry) => entry.updatedAt)).toEqual(['v1', 'v2']);
    expect(page.waiting).toEqual([]);
  });

  it('gives a refusal by newer data to the tile that wrote and to every frame of it, and tells nobody else', async () => {
    const { writes, hub, page } = world();
    const theirs = hub.store('list', ['theirs'], 'theo');
    const write = outcome(writes.put('list', ['mine'], null, {}, true));
    await settled();
    expect(write.error).toBeInstanceOf(ChangedError);
    expect((write.error as ChangedError).current).toEqual(theirs);
    expect(page.heard).toEqual([theirs]);
    expect(page.refused).toEqual([]);
  });

  it('sends a write made of one on its way once that is stored, with its version as the base', async () => {
    const { writes, hub, sent } = world();
    hub.holds();
    const first = writes.put('list', ['one'], null, {}, true);
    const second = outcome(writes.put('list', ['one', 'two'], null, { after: first }, true));
    await settled();
    expect(sent).toHaveLength(1);
    await hub.answer();
    expect(sent[1]).toMatchObject({ data: ['one', 'two'], base: 'v1' });
    await hub.answer();
    expect(second.version).toBe('v2');
  });

  it('never sends one made of a write that was refused: it is made anew of what that one met', async () => {
    const { writes, hub, sent } = world();
    const theirs = hub.store('list', ['theirs'], 'theo');
    hub.holds();
    const first = writes.put('list', ['one'], null, {}, true);
    const [a, b] = [outcome(first), outcome(writes.put('list', ['one', 'two'], null, { after: first }, true))];
    await settled();
    await hub.answer();
    expect(sent).toHaveLength(1);
    expect(a.error).toBeInstanceOf(ChangedError);
    expect(b.error).toBeInstanceOf(ChangedError);
    expect((b.error as ChangedError).current).toEqual(theirs);
  });
});

describe('while the hub cannot be reached', () => {
  it('keeps the writes with a base in their order, tells the tile that it waits, and sends them when it is back', async () => {
    const { writes, hub, page, sent } = world();
    hub.goes();
    const heard: boolean[] = [];
    const first = writes.put('list', ['one'], null, { waits: (waiting) => heard.push(waiting) }, true);
    const one = outcome(first);
    await settled();
    const other = outcome(writes.put('notes', 'n', null, {}, true));
    // Made of the first, which was sent already and may have arrived: both go.
    const two = outcome(writes.put('list', ['one', 'two'], null, { after: first }, true));
    await settled();
    expect(page.waiting).toEqual(['list', 'notes']);
    expect(heard.at(-1)).toBe(true);
    sent.length = 0;
    await hub.comesBack();
    expect(heard.at(-1)).toBe(false);
    expect(sent.filter((write) => write.name === 'list')).toEqual([
      { name: 'list', data: ['one'], base: null, now: false },
      { name: 'list', data: ['one', 'two'], base: one.version, now: false },
    ]);
    expect([one.version, two.version, other.version].every(Boolean)).toBe(true);
    await settled();
    expect(page.waiting).toEqual([]);
  });

  it('of those without a base sends only the newest', async () => {
    const { writes, hub, datas, sent } = world();
    hub.goes();
    const all = [1, 2, 3].map((n) => outcome(writes.put('counter', n, undefined, {}, true)));
    await settled();
    sent.length = 0;
    await hub.comesBack();
    expect(datas()).toEqual([3]);
    expect(all[0]!.error).toBeInstanceOf(ReplacedError);
    expect(all[1]!.error).toBeInstanceOf(ReplacedError);
    expect(all[2]!.version).toBe('v1');
  });

  it('never sends one without a base again when a newer one is stored already', async () => {
    const { writes, hub, datas } = world();
    hub.holds();
    const [older, newer] = [1, 2].map((n) => outcome(writes.put('counter', n, undefined, {}, true)));
    await settled();
    await hub.answer('newest');
    hub.goes();
    await hub.answer();
    hub.flows();
    await hub.comesBack();
    expect(datas()).toEqual([1, 2]);
    expect(newer!.version).toBe('v1');
    expect(older!.error).toBeInstanceOf(ReplacedError);
  });

  it('sends a write whose answer was lost once more before the one made of it', async () => {
    const { writes, hub, datas } = world();
    hub.holds();
    const first = writes.put('list', ['one'], null, {}, true);
    const [one, two] = [outcome(first), outcome(writes.put('list', ['one', 'two'], null, { after: first }, true))];
    await settled();
    hub.goes();
    await hub.answer();
    hub.flows();
    await hub.comesBack();
    expect(datas()).toEqual([['one'], ['one'], ['one', 'two']]);
    expect([one.version, two.version]).toEqual(['v1', 'v2']);
  });

  it('does so too when the hub is there again by then', async () => {
    const { writes, hub, datas } = world();
    hub.holds();
    const first = writes.put('list', ['one'], null, {}, true);
    const [one, two] = [outcome(first), outcome(writes.put('list', ['one', 'two'], null, { after: first }, true))];
    await settled();
    hub.says(null);
    hub.flows();
    await hub.answer();
    expect(datas()).toEqual([['one'], ['one'], ['one', 'two']]);
    expect([one.version, two.version]).toEqual(['v1', 'v2']);
  });

  it('puts a write in the place of the one it was made of, when that was never sent', async () => {
    const { writes, hub, datas, sent } = world();
    hub.goes();
    const first = writes.put('list', ['one'], null, {}, true);
    const second = writes.put('list', ['one', 'two'], null, { after: first }, true);
    outcome(first);
    const replaced = outcome(second);
    await settled();
    const third = outcome(writes.put('list', ['one', 'two', 'three'], null, { after: second }, true));
    await settled();
    expect(replaced.error).toBeInstanceOf(ReplacedError);
    sent.length = 0;
    await hub.comesBack();
    expect(datas()).toEqual([['one'], ['one', 'two', 'three']]);
    expect(third.version).toBe('v2');
  });

  it('takes a write that had arrived, and met itself when it was sent again, as stored', async () => {
    const { writes, hub, datas } = world();
    hub.losesAnswer();
    const write = outcome(writes.put('list', ['one'], null, {}, true));
    await settled();
    expect(write).toEqual({});
    await hub.comesBack();
    expect(datas()).toEqual([['one'], ['one']]);
    expect(write.version).toBe('v1');
  });

  it('does not take the same data as its own when somebody else stored it, or when it was sent only once', async () => {
    const { writes, hub } = world();
    hub.goes();
    const write = outcome(writes.put('list', ['same'], null, {}, true));
    await settled();
    hub.store('list', ['same'], 'theo');
    await hub.comesBack();
    expect(write.error).toBeInstanceOf(ChangedError);
    hub.store('list', ['again'], 'mira');
    const once = outcome(writes.put('list', ['again'], null, {}, true));
    await settled();
    expect(once.error).toBeInstanceOf(ChangedError);
  });

  it('says when a change that waited was refused, since the person may look elsewhere by then', async () => {
    const { writes, hub, page } = world();
    hub.goes();
    const write = outcome(writes.put('@theo/list', ['one'], null, {}, true));
    await settled();
    const error = new Error('no longer shared');
    hub.says({ as: 'refused', error });
    await hub.comesBack();
    expect(write.error).toBe(error);
    expect(page.refused).toEqual([{ error, waited: true }]);
  });

  it('still counts the tile as waiting for a moment after a refusal by newer data, for the write made anew', async () => {
    const { writes, hub, page } = world();
    hub.goes();
    outcome(writes.put('list', ['mine'], null, {}, true));
    await settled();
    hub.store('list', ['theirs'], 'theo');
    await hub.comesBack();
    expect(page.waiting).toEqual(['list']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.waiting).toEqual([]);
  });
});

describe('another account', () => {
  it('never gets what waited, and it is asked again who is signed in until that is known', async () => {
    const { writes, hub, page, sent } = world();
    hub.goes();
    const write = outcome(writes.put('list', ['mine'], null, {}, true));
    await settled();
    sent.length = 0;
    hub.signsIn('unknown');
    await hub.comesBack();
    expect(write).toEqual({});
    hub.signsIn('theo');
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.notTheirs).toBe(1);
    expect(sent).toEqual([]);
    expect(write.error).toBeInstanceOf(ReplacedError);
    expect(page.waiting).toEqual([]);
  });

  it('hears nothing of an answer that comes after the session ended', async () => {
    const { writes, hub, page } = world();
    hub.holds();
    const write = outcome(writes.put('list', ['mine'], null, {}, true));
    await settled();
    writes.dropAll();
    await hub.answer();
    expect(write.error).toBeInstanceOf(ReplacedError);
    expect(page.heard).toEqual([]);
  });
});
