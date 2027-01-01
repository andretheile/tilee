// What the tiles on the person's page know and do besides showing themselves (src/tile): what is in them, their marks,
// what others changed, what is proposed for them, and what the workspace is asked to do with them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardResponse, ProposedContents } from '../src/server/index.ts';
import type { NowLineInput } from '../src/shared/index.ts';
import { HOLDER, hubFromNow, settled, Stream, type Sent } from './hub-stand-in.ts';

// The page's address and what it listens to, as the page's modules read them once.
vi.stubGlobal('window', globalThis);
vi.stubGlobal('location', { search: '' });
vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible' });
vi.stubGlobal('addEventListener', () => {});
const { leaving, openStream, signedOut } = await import('../src/server/index.ts');
const { HubError } = await import('../src/server/request.ts');
const { standOn } = await import('../src/tile/around.ts');
const { changesWait, ensureData, expectData, putData, subscribeData, whenWorkspaceBack } = await import('../src/tile/data.ts');
const { news, setTileNews, tileOpened, visitBegins } = await import('../src/tile/news.ts');
const { setNowLines } = await import('../src/tile/now-lines.ts');
const { ensurePeople, mark, marked, subscribePeople } = await import('../src/tile/people.ts');
const { loadProposals, proposals, takeProposed } = await import('../src/tile/proposals.ts');
const { putAway, refreshRefused, refreshTile, restoreTile, tasks } = await import('../src/tile/tasks.ts');
const { noteTrouble, reportError, troubles } = await import('../src/tile/trouble.ts');

/** What the page around the tiles has, and what the tiles asked of it. */
let page: { board: BoardResponse; said: string[]; refreshed: number; hearers: Set<() => void> };
const tile = (title: string, more: object = {}) => ({ manifest: { title }, ...more });
standOn({
  subscribe: (hearer) => (page.hearers.add(hearer), () => page.hearers.delete(hearer)),
  board: () => page.board,
  view: () => 'draft',
  me: () => 'mira',
  actor: () => null,
  onHub: () => false,
  hasBuilder: () => true,
  show: (board) => {
    page.board = board;
    for (const hearer of [...page.hearers]) hearer();
  },
  refresh: async () => void page.refreshed++,
  takeOff: async () => {},
  say: (message) => void page.said.push(typeof message === 'function' ? message() : (message as { text: string }).text),
});

let sent: Sent[];
/** What is in the tiles at the hub, as it answers a page that asks for it itself (reach.ts). */
let stored: Record<string, unknown>;
let asked: string[];
beforeEach(() => {
  page = {
    board: { mode: 'server', user: 'mira', view: 'draft', nowLines: [], widgets: { shopping: tile('Shopping'), plants: tile('Plants') } } as unknown as BoardResponse,
    said: [],
    refreshed: 0,
    hearers: new Set(),
  };
  signedOut();
  page.said = [];
  sent = hubFromNow();
  stored = {};
  asked = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url}${typeof init?.body === 'string' ? ` ${init.body}` : ''}`);
    if (url.startsWith('/api/data/')) return Response.json(stored[url.slice(10)] ?? { data: null, updatedAt: null });
    return Response.json({});
  });
  openStream(HOLDER);
});
afterEach(() => vi.useRealTimers());

const at = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, '0')}Z`;

describe('what is in a tile', () => {
  it('is read once for all its frames, and follows what the hub says, but never back to something older', async () => {
    stored.shopping = { data: ['milk'], updatedAt: at(5) };
    const [one, other] = await Promise.all([ensureData('shopping'), ensureData('shopping')]);
    expect([one.data, other]).toEqual([['milk'], one]);
    expect(asked).toEqual(['GET /api/data/shopping']);
    const heard: unknown[] = [];
    const leave = subscribeData('shopping', ({ data }) => heard.push(data));
    Stream.now.says('data', { name: 'shopping', data: ['bread'], updatedAt: at(7) });
    Stream.now.says('data', { name: 'shopping', data: ['old'], updatedAt: at(6) });
    leave();
    expect(heard).toEqual([['bread']]);
    expect((await ensureData('shopping')).data).toEqual(['bread']);
  });

  it('is read for a frame that still loads once the stream is up, and is there when the frame asks', async () => {
    expectData('shopping');
    await settled();
    expect(asked).toEqual([]);
    Stream.now.onopen();
    await settled();
    await ensureData('shopping');
    expectData('shopping');
    expect(asked).toEqual(['GET /api/data/shopping']);
  });

  it('is read again after a gap in the stream, and by nobody for whoever signs in next', async () => {
    // After a gap the page asks for some answers at a random moment of the next two seconds (kept.ts): here at once, and not in a later test.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    await ensureData('shopping');
    Stream.now.onopen();
    Stream.now.onerror();
    await settled();
    asked = [];
    stored.shopping = { data: ['eggs'], updatedAt: at(9) };
    Stream.now.onopen();
    await settled();
    expect(asked).toEqual(['GET /api/data/shopping']);
    expect((await ensureData('shopping')).data).toEqual(['eggs']);
    signedOut();
    asked = [];
    Stream.now.onopen();
    await settled();
    expect(asked).toEqual([]);
    random.mockRestore();
  });

  it('that comes for somebody who signed out meanwhile is not kept for whoever signs in next', async () => {
    const answers: ((data: unknown) => void)[] = [];
    vi.stubGlobal('fetch', () => new Promise((resolve) => answers.push((data) => resolve(Response.json(data)))));
    const before = ensureData('shopping');
    await settled();
    signedOut();
    const next = ensureData('shopping');
    await settled();
    expect(answers).toHaveLength(2);
    answers[1]!({ data: ['theirs'], updatedAt: at(1) });
    expect((await next).data).toEqual(['theirs']);
    answers[0]!({ data: ['not theirs'], updatedAt: at(9) });
    expect((await before).data).toBeNull();
    expect((await ensureData('shopping')).data).toEqual(['theirs']);
  });

  it.each([
    ['the id that it has for the person', 'p1', { id: 'p1', name: 'Mira' }],
    ['nobody, as the person has not said yes to it', null, null],
  ])('is changed once when the answer to a change is lost, in a tile that names as its writer %s', async (_, me, by) => {
    vi.useFakeTimers();
    let holds: { data: unknown; updatedAt: string | null; by: unknown } = { data: ['milk'], updatedAt: at(1), by: null };
    let isLost = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return Response.json(url === '/api/me' ? { user: { handle: 'mira' } } : { ok: true });
      if (new URL(url, 'http://hub').searchParams.get('base') !== holds.updatedAt) return Response.json({ ...holds, error: { code: 'changed', message: 'changed' } }, { status: 409 });
      holds = { data: JSON.parse(init.body as string), updatedAt: at(2), by };
      if (!isLost) return Response.json(holds);
      isLost = false;
      throw new TypeError('the answer is lost');
    });
    const stored = putData('shopping', ['milk', 'bread'], at(1));
    await vi.advanceTimersByTimeAsync(20_000);
    void sent.find(({ url }) => url === '/api/people/mira/shopping')!.answer({ people: [], me, marks: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(await stored).toBe(at(2));
  });

  it('waits while the hub is away, and the person signs out once it is there', async () => {
    vi.useFakeTimers();
    let away = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (away) throw new TypeError('no network');
      return Response.json(init?.method === 'PUT' ? { updatedAt: at(1), by: { id: 'mira', name: 'Mira' } } : url === '/api/me' ? { user: { handle: 'mira' } } : { ok: true });
    });
    const stands = putData('shopping', ['milk']);
    await vi.advanceTimersByTimeAsync(100);
    expect(changesWait()).toBe(true);
    let left = false;
    void leaving().then(() => (left = true));
    await vi.advanceTimersByTimeAsync(5000);
    expect([left, page.said]).toEqual([false, ['Your last changes haven’t been saved yet because the network is down. This continues as soon as they are.']]);
    away = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect([left, changesWait(), await stands]).toEqual([true, false, at(1)]);
  });

  it('says when the workspace is there again, for a tile of the person’s own alone', () => {
    const show = (online: boolean) => {
      page.board = { ...page.board, workspace: { online } } as unknown as BoardResponse;
      for (const hearer of [...page.hearers]) hearer();
    };
    show(true);
    const heard: boolean[] = [];
    const leave = whenWorkspaceBack('shopping', (online) => heard.push(online))!;
    for (const online of [true, false, false, true]) show(online);
    leave();
    show(false);
    expect(heard).toEqual([false, true]);
    expect(whenWorkspaceBack('@theo/shopping', () => {})).toBeNull();
  });
});

describe('the marks of a tile that knows its people', () => {
  const PEOPLE = '/api/people/mira/shopping';

  it('are read once, and its frames hear each key that changes', async () => {
    const reading = ensurePeople('shopping');
    await sent[0]!.answer({ marks: {} });
    expect(await reading).toEqual({ marks: {} });
    const heard: unknown[] = [];
    subscribePeople('shopping', (change) => heard.push(change));
    Stream.now.says('people', { ref: 'shopping', key: 'monday', marks: [{ id: 'p1' }] });
    expect(heard).toEqual([{ kind: 'key', key: 'monday', marks: [{ id: 'p1' }] }]);
    expect(sent).toHaveLength(1);
    // Something else of its people: they are read again, and nobody hears of it when it is the same.
    Stream.now.says('people', { ref: 'shopping' });
    await sent[1]!.answer({ marks: { monday: [{ id: 'p1' }] } });
    expect([sent[1]!.url, heard.length]).toEqual([PEOPLE, 1]);
  });

  it('that come while its people are read are not lost to an answer that was made before', async () => {
    const reading = ensurePeople('shopping');
    Stream.now.says('people', { ref: 'shopping', key: 'monday', marks: [{ id: 'p1' }] });
    await sent[0]!.answer({ marks: {} });
    await sent[1]!.answer({ marks: { monday: [{ id: 'p1' }] } });
    expect(await reading).toEqual({ marks: { monday: [{ id: 'p1' }] } });
  });

  it('are not kept for whoever signs in next', async () => {
    void ensurePeople('shopping');
    signedOut();
    await sent[0]!.answer({ marks: { monday: [{ id: 'p1' }] } });
    const next = ensurePeople('shopping');
    await sent[1]!.answer({ marks: {} });
    expect(await next).toEqual({ marks: {} });
  });

  it('that a frame sets in the person’s name are counted for one notice', async () => {
    for (const key of ['monday', 'friday']) {
      const done = mark('shopping', { key, value: true });
      expect(sent.at(-1)).toMatchObject({ method: 'PUT', url: `${PEOPLE}/marks`, body: { key, value: true } });
      await sent.at(-1)!.answer({ marks: [{ id: 'p1' }] });
      await done;
    }
    const cleared = mark('plants', { key: 'monday', clear: 'mine' });
    await sent.at(-1)!.answer({ marks: [] });
    await cleared;
    expect(marked.get()?.tiles).toEqual([
      { key: 'shopping', title: 'Shopping', set: 2, cleared: 0, clearedAll: 0 },
      { key: 'plants', title: 'Plants', set: 0, cleared: 1, clearedAll: 0 },
    ]);
  });
});

describe('what others changed in a tile', () => {
  const line = { by: [{ id: 'p1', name: 'Theo' }], n: 2 };
  beforeEach(() => {
    page.board = { ...page.board, widgets: { shopping: tile('Shopping', { news: { on: true, line } }), plants: tile('Plants', { news: { on: true, line } }) } } as unknown as BoardResponse;
    visitBegins(page.board);
  });

  it('is said until the person opens the tile, and the hub hears once of all they opened in a moment', async () => {
    expect(Object.keys(news.get())).toEqual(['shopping', 'plants']);
    tileOpened('shopping');
    tileOpened('plants');
    expect(news.get()).toEqual({});
    await settled();
    expect(asked).toEqual(['POST /api/tile-news/looked {"tiles":["shopping","plants"]}']);
  });

  it('is not said any more once the person switched it off, which the board shows before the hub answered', async () => {
    const done = setTileNews('shopping', false);
    expect(page.board.widgets.shopping!.news).toEqual({ on: false });
    expect(Object.keys(news.get())).toEqual(['plants']);
    expect(sent[0]).toMatchObject({ method: 'PUT', url: '/api/tile-news/switch', body: { tile: 'shopping', on: false } });
    await sent[0]!.answer({});
    await done;
    expect(page.refreshed).toBe(1);
  });
});

describe('what is proposed for a tile', () => {
  const made = (state: ProposedContents['state']) => ({ proposed: [{ id: 7, tile: 'shopping', state }] });

  it('is asked for again soon after something in the tile changed, once for all that changed', async () => {
    void loadProposals();
    void loadProposals();
    expect(sent).toHaveLength(1);
    await sent[0]!.answer(made('open'));
    vi.useFakeTimers();
    Stream.now.says('data', { name: 'plants', data: 1, updatedAt: at(1) });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(1);
    Stream.now.says('data', { name: 'shopping', data: 1, updatedAt: at(1) });
    Stream.now.says('data', { name: 'shopping', data: 2, updatedAt: at(2) });
    vi.advanceTimersByTime(500);
    expect(sent.map(({ url }) => url)).toEqual(['/api/proposed', '/api/proposed']);
  });

  it('stands as the hub says after an answer, and is asked for when the hub refused it', async () => {
    void loadProposals();
    await sent[0]!.answer(made('open'));
    const taken = takeProposed(7);
    expect(sent[1]!.url).toBe('/api/proposed/7/take');
    await sent[1]!.answer(made('taken'));
    await taken;
    expect(proposals.get().value?.proposed[0]!.state).toBe('taken');
    const refused = expect(takeProposed(7)).rejects.toThrow('It stands otherwise by now.');
    await sent[2]!.refuse(new HubError('It stands otherwise by now.', 'changed', 409, true));
    expect(sent[3]!.url).toBe('/api/proposed');
    await sent[3]!.answer(made('changed'));
    await refused;
    expect(proposals.get().value?.proposed[0]!.state).toBe('changed');
  });
});

describe('what the workspace is asked to do with a tile', () => {
  it('stands there until it is put away, one for each kind and tile', async () => {
    const first = restoreTile('shopping', 'abc');
    await sent[0]!.answer({ trigger: 't1' });
    expect(await first).toBe('t1');
    void restoreTile('shopping', 'def');
    await sent[1]!.answer({ trigger: 't2' });
    void refreshTile('shopping');
    await sent[2]!.answer({ trigger: 't3' });
    const now = () => tasks.get().map(({ id, status, message }) => [id, status, message]);
    expect(now()).toEqual([['t2', 'pending', ''], ['t3', 'pending', '']]);
    Stream.now.says('trigger', { id: 't3', type: 'refresh', ok: false, message: 'no key' });
    await settled();
    expect(now()).toEqual([['t2', 'pending', ''], ['t3', 'failed', 'no key']]);
    putAway('t2');
    refreshRefused('shopping', 'It is away.');
    expect(tasks.get()).toMatchObject([{ type: 'refresh', widget: 'shopping', status: 'failed', message: 'It is away.' }]);
  });
});

describe('what a tile says for Today', () => {
  it('goes to the hub at most every two seconds, the latest of it, and never what the hub has already', async () => {
    vi.useFakeTimers();
    const says = (...texts: string[]) => setNowLines('plants', texts.map((text) => ({ text })) as unknown as NowLineInput[]);
    page.board = { ...page.board, nowLines: [{ widget: 'plants', text: 'Water the fern' }] } as unknown as BoardResponse;
    says('Water the fern');
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(0);
    says('Water the ivy');
    vi.advanceTimersByTime(0);
    says('one');
    says('two');
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(sent.map(({ body }) => (body as { lines: { text: string }[] }).lines.map(({ text }) => text))).toEqual([['Water the ivy'], ['two']]);
  });

  it('is gone with the person: whoever signs in next gets nothing of it, and what their own tile says goes to the hub', () => {
    vi.useFakeTimers();
    const says = (text: string) => setNowLines('shopping', [{ text }] as unknown as NowLineInput[]);
    says('Buy bread');
    vi.advanceTimersByTime(0);
    says('Buy milk');
    signedOut();
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(1);
    says('Buy bread');
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(2);
  });
});

describe('what goes wrong in a tile', () => {
  it('is known on the page while it lasts', () => {
    noteTrouble('plants', { stopped: false, message: 'no ivy' });
    expect(troubles.get()).toEqual({ plants: { stopped: false, message: 'no ivy' } });
    noteTrouble('plants', null);
    expect(troubles.get()).toEqual({});
  });

  it('is told the hub a few times and not more, and never of somebody else’s tile', async () => {
    for (let i = 0; i < 9; i++) reportError('plants', `error ${i}`, '');
    reportError('@theo/plants', 'theirs', '');
    await settled();
    expect(asked).toHaveLength(5);
    expect(asked[0]).toBe('POST /api/widget-errors {"widget":"plants","message":"error 0","stack":"","view":"draft"}');
  });
});
