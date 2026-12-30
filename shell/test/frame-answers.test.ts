// What the page tells a tile's frame and answers it (src/tile/frame-answers.ts), without a browser: a stand-in for the
// frame, the messages it sends, and what comes back to it. When the person counts as having acted in a frame is
// frame-writes.test.ts's; here a test says it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataEntry, DataSource, PeopleChange } from '../src/tile/data-source.ts';
import type { FrameNow, FrameTerms } from '../src/tile/frame-talk.ts';

let hears: (event: object) => void = () => {};
vi.stubGlobal('window', globalThis);
vi.stubGlobal('addEventListener', (type: string, listener: typeof hears) => {
  if (type === 'message') hears = listener;
});
const page = { activeElement: null as unknown, hasFocus: () => true };
vi.stubGlobal('document', page);
const activation = { isActive: false };
vi.stubGlobal('navigator', { userActivation: activation, language: 'en', languages: ['en'] });

/** Whether the keyboard came into the frame otherwise than by a press or key inside it. */
let cameIn = false;
vi.mock('../src/parts/focus-guard.ts', () => ({ cameInByItself: () => cameIn, keyboardSeenAt: () => Number.NEGATIVE_INFINITY }));

const { DEFAULT_THEME, resolveTheme } = await import('../src/shared/index.ts');
const { ChangedError } = await import('../src/tile/data-source.ts');
const { frameAnswers } = await import('../src/tile/frame-answers.ts');

const DARK = resolveTheme(DEFAULT_THEME, true);
const LIGHT = resolveTheme(DEFAULT_THEME, false);
const settled = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

type Told = { type: string } & Record<string, unknown>;

/** A frame, the page's side of it, and a tile that the hub answers for as the test says. */
function open(terms: Partial<FrameTerms> = {}, shown: Partial<FrameNow> = {}, more: Partial<DataSource> = {}) {
  const told: Told[] = [];
  const window = { postMessage: (message: Told) => void told.push(message) };
  const element = { contentWindow: window, closest: () => null, blur: vi.fn(), matches: () => true, dataset: { coming: 'page' } } as unknown as HTMLIFrameElement;
  let entry: DataEntry = { data: { n: 1 }, updatedAt: 'one', by: { id: 'mira', name: 'Mira' } as never };
  let news: (entry: DataEntry) => void = () => {};
  const source: DataSource = {
    ensureData: () => Promise.resolve(entry),
    subscribeData: (_key, listener) => {
      news = listener;
      return () => (news = () => {});
    },
    ...more,
  };
  const now = (next: Partial<FrameNow> = {}): FrameNow => ({
    name: 'list', dataKey: 'list', url: '', view: 'cover', title: 'List', tokens: DARK, source, write: null, viewer: 'mira', writesNeedGesture: false, inUse: false,
    onFault: () => {}, onRuntimeError: () => {}, ...shown, ...next,
  });
  const answers = frameAnswers(
    { readOnly: false, needsGesture: false, knowsPeople: false, hasGraph: false, foreign: false, cover: true, fits: false, ...terms },
    () => element,
    now(),
  );
  const end = answers.connect({ name: 'list', dataKey: 'list', source });
  return {
    told,
    element,
    answers,
    end,
    /** What came since the last look. */
    since: () => told.splice(0),
    says: (data: object) => hears({ origin: 'null', source: window, data }),
    draw: (next: Partial<FrameNow>) => answers.drawn(now(next)),
    changes: (next: DataEntry) => {
      entry = next;
      news(next);
    },
    /** The person presses in it, or did a while ago. */
    press: (is = true) => {
      activation.isActive = is;
      page.activeElement = element;
    },
    async start() {
      this.says({ type: 'board:ready' });
      await settled();
      return this.since();
    },
  };
}

beforeEach(() => {
  activation.isActive = false;
  page.activeElement = null;
  cameIn = false;
});
afterEach(() => void vi.useRealTimers());

describe('a frame that starts', () => {
  it('is given its data and its look once, and nothing of who looks but whether the last change was theirs', async () => {
    const frame = open();
    const [init, ...others] = await frame.start();
    expect(others).toEqual([]);
    expect(init).toMatchObject({ type: 'board:init', name: 'list', readOnly: false, data: { n: 1 }, updatedAt: 'one', byMe: true, theme: DARK });
    expect(Object.keys(init!).filter((key) => ['people', 'asks', 'fit', 'graph', 'viewer'].includes(key))).toEqual([]);
    expect(await frame.start()).toEqual([]);
  });

  it('hears of nothing before that, and is started with what the page shows by then', async () => {
    const frame = open();
    frame.changes({ data: { n: 2 }, updatedAt: 'two' });
    frame.draw({ tokens: LIGHT });
    expect(frame.since()).toEqual([]);
    expect(await frame.start()).toMatchObject([{ type: 'board:init', theme: LIGHT, data: { n: 2 }, byMe: false }]);
  });

  it('hears afterwards of new data, another look, other questions and a note chosen, each once', async () => {
    const asks = { asks: [], can: true };
    const frame = open({ hasGraph: true }, { asks });
    expect(await frame.start()).toMatchObject([{ asks, graph: true }]);
    frame.changes({ data: { n: 2 }, updatedAt: 'two', by: null });
    expect(frame.since()).toEqual([{ type: 'board:data', data: { n: 2 }, updatedAt: 'two', by: null, byMe: false }]);
    frame.draw({ tokens: LIGHT });
    frame.draw({ tokens: LIGHT, asks: { asks: [], can: true } });
    expect(frame.since().map(({ type }) => type)).toEqual(['board:theme']);
    const openNote = { id: 'n1' };
    frame.draw({ tokens: LIGHT, asks: { asks: [], can: false }, openNote });
    frame.draw({ tokens: LIGHT, asks: { asks: [], can: false }, openNote });
    expect(frame.since()).toEqual([
      { type: 'board:asks', asks: { asks: [], can: false } },
      { type: 'board:open-note', note: 'n1' },
    ]);
    frame.end();
    frame.changes({ data: { n: 3 }, updatedAt: 'three' });
    expect(frame.since()).toEqual([]);
  });

  it('is told how it looks where its data takes long, so that it shows itself without', async () => {
    vi.useFakeTimers();
    let give = (_: DataEntry) => {};
    const slow = open({}, {}, { ensureData: () => new Promise((resolve) => (give = resolve)) });
    slow.says({ type: 'board:ready' });
    vi.advanceTimersByTime(999);
    expect(slow.since()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(slow.since()).toMatchObject([{ type: 'board:theme', theme: DARK }]);
    give({ data: { n: 1 }, updatedAt: 'one' });
    await settled();
    expect(slow.since()[0]).toMatchObject({ type: 'board:init', data: { n: 1 } });
    const quick = open();
    await quick.start();
    vi.advanceTimersByTime(5000);
    expect(quick.since()).toEqual([]);
  });

  it('says whether it is empty and what it draws only after it was answered, and what it draws only of a cover', async () => {
    const onEmpty = vi.fn();
    const onExtent = vi.fn();
    const extent = { type: 'board:extent', top: 0, bottom: 40, more: false };
    const cover = open({}, { onEmpty, onExtent });
    cover.says({ type: 'board:empty', empty: true });
    expect(cover.element.dataset).toEqual({ coming: 'page' });
    cover.says(extent);
    expect([onEmpty.mock.calls, onExtent.mock.calls]).toEqual([[], []]);
    await cover.start();
    expect(cover.element.dataset).toEqual({ coming: 'data' });
    cover.says({ type: 'board:empty', empty: true });
    expect(cover.element.dataset).toEqual({});
    cover.says(extent);
    expect([onEmpty.mock.calls, onExtent.mock.calls]).toEqual([[[true]], [[{ top: 0, bottom: 40, more: false, cut: false }]]]);
    const whole = open({ cover: false }, { onExtent });
    await whole.start();
    whole.says(extent);
    expect(onExtent).toHaveBeenCalledTimes(1);
  });
});

describe('a frame that writes', () => {
  const write = (id: number, base?: string | null) => ({ type: 'board:set-data', id, data: { id }, ...(base === undefined ? {} : { base }) });

  it('is told that it may not where it is read-only', async () => {
    const frame = open({ readOnly: true }, { write: async () => 'two' });
    frame.says(write(1));
    expect(frame.since()).toMatchObject([{ type: 'board:set-data-result', id: 1, ok: false }]);
  });

  it('is saved at the person\'s press in another account\'s tile, and refused without one, which its author finds among its errors', async () => {
    const store = vi.fn(async () => 'two');
    const onRuntimeError = vi.fn();
    const frame = open({ needsGesture: true }, { write: store, onRuntimeError });
    frame.says(write(1, 'one'));
    expect(frame.since()).toMatchObject([{ id: 1, ok: false, code: 'no_gesture' }]);
    expect(onRuntimeError).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();
    frame.press();
    frame.says(write(2, 'one'));
    await settled();
    expect(frame.since()).toEqual([{ type: 'board:set-data-result', id: 2, ok: true, updatedAt: 'two' }]);
  });

  it('may try again without a new press on the version that it was refused with, four times in a row, and on no other', async () => {
    let version = 0;
    const store = vi.fn(() => Promise.reject(new ChangedError('changed', { data: {}, updatedAt: `v${++version}` })));
    const frame = open({ needsGesture: true }, { write: store });
    frame.press();
    frame.says(write(0, 'v0'));
    await settled();
    expect(frame.since()).toMatchObject([{ id: 0, code: 'changed', updatedAt: 'v1' }]);
    frame.press(false);
    for (const id of [1, 2, 3, 4]) {
      frame.says(write(id, `v${id}`));
      await settled();
      expect(frame.since()).toMatchObject([{ id, code: 'changed' }]);
    }
    frame.says(write(5, 'v5'));
    expect(frame.since()).toMatchObject([{ id: 5, code: 'no_gesture' }]);

    frame.press();
    frame.says(write(6, 'v5'));
    await settled();
    frame.press(false);
    frame.says(write(7, 'v1'));
    expect(frame.since().at(-1)).toMatchObject({ id: 7, code: 'no_gesture' });
  });

  it('says which earlier write a new one holds, hears that it waits, and stays while one has no answer', async () => {
    const calls: { how: { after?: Promise<string>; waits?: (waiting: boolean) => void }; done: (version: string) => void; answer: Promise<string> }[] = [];
    const store: FrameNow['write'] = (_data, _base, how = {}) => {
      let done: (version: string) => void = () => {};
      const answer = new Promise<string>((resolve) => (done = resolve));
      calls.push({ how, done, answer });
      return answer;
    };
    const frame = open({}, { write: store });
    frame.says(write(1, 'one'));
    frame.says({ ...write(2, 'one'), after: 1 });
    frame.says({ ...write(3, 'one'), after: 1 });
    expect(calls.map(({ how }) => how.after)).toEqual([undefined, calls[0]!.answer, undefined]);
    calls[0]!.how.waits!(true);
    expect(frame.since()).toEqual([{ type: 'board:set-data-waits', id: 1, waiting: true }]);
    expect(frame.answers.waits()).toBe(true);
    for (const { done } of calls) done('two');
    await settled();
    expect(frame.answers.waits()).toBe(false);
  });

  it('leaves it to the page to say that a change was lost once the frame is gone', async () => {
    const changeLost = vi.fn();
    let refuse: (error: Error) => void = () => {};
    const frame = open({}, { write: () => new Promise((_resolve, reject) => (refuse = reject)) }, { changeLost });
    frame.says(write(1));
    refuse(new Error('not now'));
    await settled();
    expect(frame.since()).toMatchObject([{ id: 1, ok: false, error: 'not now' }]);
    expect(changeLost).not.toHaveBeenCalled();
    frame.says(write(2));
    frame.end();
    refuse(new Error('no'));
    await settled();
    expect(changeLost).toHaveBeenCalledWith('list', expect.objectContaining({ message: 'no' }));
    expect(frame.since()).toEqual([]);
  });
});

describe('what a frame gets only at a press in it', () => {
  const people = { me: 'p1', people: [], marks: {} } as never;

  it('a mark: only where the tile knows its people, at a press of the person\'s inside it, and not too often', async () => {
    vi.useFakeTimers();
    const mark = vi.fn(async () => ({ marks: [] }));
    const set = { type: 'board:mark', id: 1, key: 'mon', value: true };
    const plain = open({}, {}, { mark });
    plain.press();
    plain.says(set);
    expect(plain.since()).toMatchObject([{ type: 'board:mark-result', ok: false, code: 'no_people' }]);

    const onRuntimeError = vi.fn();
    const frame = open({ knowsPeople: true }, { onRuntimeError }, { mark, ensurePeople: async () => people });
    expect(await frame.start()).toMatchObject([{ people, byMe: false }]);
    frame.says(set);
    frame.press();
    cameIn = true;
    frame.says(set);
    expect(frame.since().map(({ code }) => code)).toEqual(['no_press', 'no_press']);
    expect(onRuntimeError).toHaveBeenCalledTimes(2);
    cameIn = false;
    const codes: unknown[] = [];
    // Twice at once, then every 1.1 seconds: one is too soon, and the fourth within five seconds too many.
    for (const wait of [0, 0, 1100, 1100, 1100, 3000]) {
      vi.advanceTimersByTime(wait);
      frame.says(set);
      await settled();
      codes.push(...frame.since().map(({ code }) => code));
    }
    expect(codes).toEqual([undefined, 'too_fast', undefined, undefined, 'too_fast', undefined]);
  });

  it('the page\'s window that asks the others: with the keyboard out of the frame, or only offered where the press may be the one that opened the tile', async () => {
    const onAsk = vi.fn();
    const asks = { asks: [], can: true };
    const ask = { type: 'board:ask', id: 1, request: { text: 'Pizza?' } };
    const alone = open({}, { onAsk });
    alone.press();
    alone.says(ask);
    expect(alone.since()).toMatchObject([{ code: 'not_here' }]);
    const frame = open({}, { onAsk, asks });
    frame.says(ask);
    frame.press();
    frame.says({ ...ask, request: 'Pizza?' });
    expect(frame.since().map(({ code }) => code)).toEqual(['no_press', 'invalid_ask']);
    expect(onAsk).not.toHaveBeenCalled();
    cameIn = true;
    frame.says(ask);
    expect(frame.element.blur).not.toHaveBeenCalled();
    cameIn = false;
    frame.says(ask);
    expect(frame.element.blur).toHaveBeenCalledTimes(1);
    expect(onAsk.mock.calls).toEqual([[{ text: 'Pizza?' }, true], [{ text: 'Pizza?' }, false]]);
    expect(frame.since()).toMatchObject([{ ok: true }, { ok: true }]);
  });

  it('the page\'s graph, and its own opening, which another account\'s tile gets only in use', () => {
    const onGraph = vi.fn();
    const onOpen = vi.fn();
    const without = open({}, { onGraph });
    without.press();
    without.says({ type: 'board:graph', id: 1, note: null });
    const frame = open({ hasGraph: true, foreign: true }, { onGraph, onOpen });
    frame.says({ type: 'board:graph', id: 2, note: 'n1' });
    frame.press();
    frame.says({ type: 'board:graph', id: 3, note: 'n1' });
    expect([...without.since(), ...frame.since()]).toMatchObject([{ code: 'not_here' }, { code: 'no_press' }, { id: 3, ok: true }]);
    expect(onGraph.mock.calls).toEqual([['n1']]);
    frame.says({ type: 'board:open' });
    expect(onOpen).not.toHaveBeenCalled();
    frame.draw({ inUse: true });
    frame.says({ type: 'board:open' });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('the people of a frame', () => {
  it('are told anew only where they differ from what it was given', async () => {
    let change: (change: PeopleChange) => void = () => {};
    const given = { me: 'p1', people: [], marks: { mon: [{ by: 'p1' }] } };
    const frame = open({ knowsPeople: true }, {}, { ensurePeople: async () => given as never, subscribePeople: (_key, listener) => ((change = listener), () => {}) });
    change({ kind: 'all', people: null });
    expect(await frame.start()).toMatchObject([{ type: 'board:init', people: given }]);
    change({ kind: 'all', people: structuredClone(given) as never });
    change({ kind: 'key', key: 'mon', marks: [{ by: 'p1' }] as never });
    change({ kind: 'key', key: 'tue', marks: [] });
    expect(frame.since()).toEqual([]);
    change({ kind: 'key', key: 'mon', marks: [] });
    change({ kind: 'key', key: 'mon', marks: [] });
    expect(frame.since()).toEqual([{ type: 'board:marks', key: 'mon', marks: [] }]);
    change({ kind: 'all', people: null });
    expect(frame.since()).toEqual([{ type: 'board:people', people: null }]);
  });
});

describe('a frame whose workspace could not be asked', () => {
  const query = { type: 'board:query', id: 1, name: 'open', params: [] };
  const TWO_MINUTES = 2 * 60_000;

  it('is told why a query has no answer', async () => {
    const none = open();
    none.says(query);
    const frame = open({}, {}, { query: () => Promise.reject(new Error('gone')) });
    frame.says({ ...query, params: [{}] });
    frame.says(query);
    await settled();
    expect([...none.since(), ...frame.since()].map(({ code }) => code)).toEqual(['not_available', 'invalid_params', 'unreachable']);
  });

  it('hears of its data every two minutes, ten times and no more, until something changes', async () => {
    vi.useFakeTimers();
    let stale = true;
    const frame = open({}, {}, { query: async () => ({ columns: [], rows: [], ...(stale ? { stale: true } : {}) }) as never });
    await frame.start();
    frame.says(query);
    await vi.advanceTimersByTimeAsync(TWO_MINUTES - 1);
    expect(frame.since().map(({ type }) => type)).toEqual(['board:query-result']);
    await vi.advanceTimersByTimeAsync(20 * TWO_MINUTES);
    expect(frame.since()).toEqual(Array.from({ length: 10 }, () => expect.objectContaining({ type: 'board:data', again: true })));
    // New data: the count begins anew with the next stale answer; one that is not stale ends it.
    frame.changes({ data: { n: 2 }, updatedAt: 'two' });
    frame.says(query);
    await vi.advanceTimersByTimeAsync(TWO_MINUTES);
    expect(frame.since().filter(({ again }) => again)).toHaveLength(1);
    stale = false;
    frame.says(query);
    await vi.advanceTimersByTimeAsync(20 * TWO_MINUTES);
    expect(frame.since().filter(({ again }) => again)).toHaveLength(0);
  });

  it('hears of it on the account\'s own page when the runner is back, and on its clock only from then on', async () => {
    vi.useFakeTimers();
    let runner: (online: boolean) => void = () => {};
    const frame = open({}, {}, { query: async () => ({ columns: [], rows: [], stale: true }) as never, whenWorkspaceBack: (_key, fn) => ((runner = fn), () => {}) });
    await frame.start();
    frame.says(query);
    await vi.advanceTimersByTimeAsync(5 * TWO_MINUTES);
    expect(frame.since().filter(({ again }) => again)).toHaveLength(0);
    runner(true);
    await settled();
    expect(frame.since().filter(({ again }) => again)).toHaveLength(1);
    frame.says(query);
    await vi.advanceTimersByTimeAsync(20 * TWO_MINUTES);
    expect(frame.since().filter(({ again }) => again)).toHaveLength(9);
    runner(false);
    runner(true);
    await settled();
    expect(frame.since().filter(({ again }) => again)).toHaveLength(1);
    frame.end();
  });
});
