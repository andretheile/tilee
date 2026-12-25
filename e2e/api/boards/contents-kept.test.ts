// What is kept of a tile's contents before a change: which writes are a change of their own, which belong
// to one, how much is kept and for how long, and that what is deleted is nowhere. Who may read them and
// put them back: contents-api.test.ts.

import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { boardFiles, publish } from '../support/board.ts';
import { idFor } from '../support/numbers.ts';
import type { EarlierContentsResponse, PutDataResponse } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let world: World;
let agents: Agents;
/** The list Bob and Carol are on. */
let family: string;

/** Whoever is on the list may edit this tile of Alice's. */
async function share(widget: string, more: Record<string, unknown> = {}): Promise<void> {
  const res = await world.api('PUT', `/api/shares/${widget}`, { as: 'alice', body: { lists: [{ id: family, access: 'edit' }], instance: false, ...more } });
  expect(res.status, res.text).toBe(200);
}

beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice');
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  for (const who of ['bob', 'carol']) expect((await world.api('PUT', `/api/lists/${family}/members/${who}`, { as: 'alice' })).status).toBe(200);
  await share('todo');
  agents = await Agents.of(world, 'alice', 'bob');
  // The clock stands, as some of what follows is a matter of a minute.
  await world.setClock(await world.now());
});
afterEach(() => world.close());

/** Who writes: a person of the page, Alice's workspace, or a run. */
type Who = 'alice' | 'bob' | 'carol' | 'script' | { token: string; of: 'alice' | 'bob' };

/** Writes into Alice's tile and answers when it was stored. */
async function write(who: Who, data: unknown, widget = 'todo'): Promise<string> {
  const person = typeof who === 'object' ? who.of : who;
  const at = person === 'bob' || person === 'carol' ? `/api/shared/alice/${widget}/data` : `/api/data/${widget}`;
  const auth = who === 'script' ? { token: 'alice' } : typeof who === 'object' ? { headers: { authorization: `Bearer ${who.token}` } } : { as: who };
  const res = await world.api<PutDataResponse>('PUT', at, { ...auth, body: data });
  expect(res.status, res.text).toBe(200);
  return res.body.updatedAt;
}

/** What somebody's assistant writes in a run of its own, one after the other. */
async function runWrites(of: 'alice' | 'bob', contents: unknown[], pause = 0): Promise<void> {
  const run = await agents.chat(of);
  for (const data of contents) {
    await world.pass(pause);
    await write({ token: run.token, of }, data);
  }
  await agents.end(of, run);
}

const listed = async (widget = 'todo') => {
  const res = await world.api<EarlierContentsResponse>('GET', `/api/widgets/${widget}/contents`, { as: 'alice' });
  expect(res.status, res.text).toBe(200);
  return res.body.earlier;
};
/** The contents that are kept, the newest first; nobody is given them, so they are read on the disk. */
const kept = (widget = 'todo'): unknown[] =>
  world.file('alice').rows<{ json: string }>("SELECT json FROM earlier WHERE tile = ? AND changes IS NOT 'null' ORDER BY id DESC", widget).map(({ json }) => JSON.parse(json));
/** Whether the bytes of Alice's file, its log included, hold `text`. */
const onDisk = (text: string): boolean => [world.file('alice').path, `${world.file('alice').path}-wal`].some((name) => fs.existsSync(name) && fs.readFileSync(name).includes(text));
const list = (...names: string[]) => ({ items: names.map((text) => ({ id: text, text })) });

describe('what is kept', () => {
  it('the contents before a change, with who wrote them, who replaced them, and what changed', async () => {
    const first = await write('alice', list('Milk'));
    await world.pass(MINUTE);
    const second = await write('script', list('Bread'));
    expect(kept()).toEqual([list('Milk')]);
    expect(await listed()).toMatchObject([
      {
        storedAt: first,
        writer: { kind: 'person', own: true },
        change: {
          at: second,
          until: second,
          writer: { kind: 'script' },
          putBack: null,
          changes: { lists: [{ list: 'items', added: { count: 1, names: ['Bread'] }, removed: { count: 1, names: ['Milk'] } }], other: false },
        },
      },
    ]);
  });

  it.each<[string, Who, Who, boolean]>([
    ['a person, then another', 'alice', 'bob', true],
    ['a person, then a script', 'alice', 'script', true],
    ['a script, then a person', 'script', 'alice', true],
    ['a script, then a script', 'script', 'script', false],
    ['the same person', 'alice', 'alice', false],
  ])('%s', async (_what, one, two, isKept) => {
    await write(one, { n: 1 });
    await write(two, { n: 2 });
    expect(kept()).toEqual(isKept ? [{ n: 1 }] : []);
  });

  it('of each run what was there before its first write, however long it takes', async () => {
    await write('alice', { n: 0 });
    await runWrites('alice', [{ n: 1 }, { n: 2 }, { n: 3 }], 10 * MINUTE);
    expect(kept()).toEqual([{ n: 0 }]);
    await runWrites('alice', [{ n: 4 }]);
    expect(kept()).toEqual([{ n: 3 }, { n: 0 }]);
    const routine = await agents.routine('alice', { writes: ['todo'] });
    await write({ token: routine.token, of: 'alice' }, { n: 5 });
    expect(kept()).toEqual([{ n: 4 }, { n: 3 }, { n: 0 }]);
  });

  it('nothing when nothing changed, and the contents stay whose they were', async () => {
    await write('script', { a: 0 });
    await runWrites('alice', [{ a: 1, b: 2 }]);
    await write('bob', { a: 1, b: 2 });
    await write('script', { b: 2, a: 1 });
    expect(kept()).toEqual([{ a: 0 }]);
    // What the run wrote is not lost to the script that wrote the same again, and then went on.
    await write('script', { a: 3 });
    expect(kept()).toEqual([{ a: 1, b: 2 }, { a: 0 }]);
    expect((await listed())[0]!.writer.kind).toBe('assistant');
  });

  it('what people wrote into a tile whose script writes each minute, and none of the script’s copies', async () => {
    const minutes = async (from: number) => {
      for (let i = from; i < from + 30; i++) {
        await world.pass(MINUTE);
        await write('script', { i });
      }
    };
    await minutes(0);
    expect(kept()).toEqual([]);
    await write('alice', { i: 'mine' });
    await minutes(100);
    expect(kept()).toEqual([{ i: 'mine' }, { i: 29 }]);
  });
});

describe('writes that are one change', () => {
  it('one person’s, at most two minutes apart: the first contents stay, and one summary says it all', async () => {
    await write('script', list('a'));
    for (const names of [['a', 'b'], ['a', 'b', 'c'], ['b', 'c']]) {
      await world.pass(MINUTE);
      await write('alice', list(...names));
    }
    expect(kept()).toEqual([list('a')]);
    const [{ change }] = (await listed()) as [EarlierContentsResponse['earlier'][number]];
    expect(change.changes?.lists).toEqual([{ list: 'items', added: { count: 2, names: ['b', 'c'] }, removed: { count: 1, names: ['a'] } }]);
    expect(Date.parse(change.until) - Date.parse(change.at)).toBe(2 * MINUTE);
    await world.pass(2 * MINUTE + 1);
    await write('alice', list('d'));
    expect(kept()).toEqual([list('b', 'c'), list('a')]);
  });

  it('for ten minutes at most', async () => {
    await write('script', { n: -1 });
    for (let n = 0; n <= 12; n++) {
      await write('alice', { n });
      await world.pass(MINUTE);
    }
    expect(kept()).toEqual([{ n: 10 }, { n: -1 }]);
  });

  it('two people in turn: each write is a change', async () => {
    for (let n = 0; n < 6; n++) {
      await write(n % 2 ? 'bob' : 'alice', { n });
      await world.pass(1000);
    }
    expect(kept()).toEqual([{ n: 4 }, { n: 3 }, { n: 2 }, { n: 1 }, { n: 0 }]);
  });

  it('writes that come to nothing are no change, and the next one still has the first contents', async () => {
    await write('script', { n: 0 });
    await write('alice', { n: 1 });
    await write('alice', { n: 0 });
    expect(await listed()).toEqual([]);
    await write('alice', { n: 2 });
    expect(kept()).toEqual([{ n: 0 }]);
    await write('alice', { n: 0 });
    await write('bob', { n: 3 });
    expect(kept()).toEqual([{ n: 0 }]);
    expect((await listed())[0]!.change.writer).toMatchObject({ kind: 'person', own: false });
  });

  it('people who did not let the tile know them are told apart, and neither who they are nor their runs are stored', async () => {
    const chores = { 'widgets/chores/index.html': '<!doctype html><p>chores</p>', 'widgets/chores/widget.json': JSON.stringify({ version: 1, title: 'Chores', people: true }) };
    await publish(world, 'alice', boardFiles(chores));
    await share('chores', { people: true });
    await write('script', { n: 0 }, 'chores');
    await write('bob', { n: 1 }, 'chores');
    await write('bob', { n: 2 }, 'chores');
    await write('carol', { n: 3 }, 'chores');
    const run = await agents.chat('bob');
    for (const n of [4, 5]) await write({ token: run.token, of: 'bob' }, { n }, 'chores');
    expect(kept('chores')).toEqual([{ n: 3 }, { n: 2 }, { n: 0 }]);
    expect((await listed('chores'))[0]!.change.writer).toEqual({ kind: 'assistant', own: false, by: null });
    for (const text of [idFor('bob'), idFor('carol'), run.run]) expect(onDisk(text), text).toBe(false);
  });

  it('putting back stands for itself, before and after', async () => {
    await write('script', { n: 0 });
    const base = await write('alice', { n: 1 });
    const [first] = await listed();
    expect((await world.api('POST', `/api/widgets/todo/contents/${first!.id}/restore`, { as: 'alice', body: { base } })).status).toBe(200);
    await write('alice', { n: 2 });
    expect(kept()).toEqual([{ n: 0 }, { n: 1 }, { n: 0 }]);
    expect((await listed()).map(({ change }) => change.putBack)).toEqual([null, first!.storedAt, null]);
  });
});

describe('limits', () => {
  it('20 per tile, the oldest go first, and another tile’s stay', async () => {
    await write('alice', { other: 1 }, 'notes');
    await write('script', { other: 2 }, 'notes');
    for (let n = 0; n < 30; n++) await write(n % 2 ? 'bob' : 'carol', { n });
    expect(kept()).toEqual(Array.from({ length: 20 }, (_, i) => ({ n: 28 - i })));
    expect(kept('notes')).toEqual([{ other: 1 }]);
  });

  it('30 days: then they are listed no more, and the next round leaves nothing of them', async () => {
    await write('alice', { secret: 'marmalade' });
    const base = await write('script', { n: 2 });
    const [{ id }] = (await listed()) as [EarlierContentsResponse['earlier'][number]];
    await world.pass(30 * DAY - MINUTE);
    await world.round('files');
    expect(await listed()).toHaveLength(1);
    await world.pass(2 * MINUTE);
    expect(await listed()).toEqual([]);
    expect(await world.api('POST', `/api/widgets/todo/contents/${id}/restore`, { as: 'alice', body: { base } })).toMatchObject({ body: { error: { code: 'not_kept' } } });
    await world.round('files');
    await world.restart();
    expect(onDisk('marmalade')).toBe(false);
    expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body.data).toEqual({ n: 2 });
  });

  it('16 MB per account, over all its tiles', async () => {
    const big = (n: number) => ({ n, text: 'x'.repeat(950_000) });
    for (let n = 0; n < 11; n++) for (const widget of ['todo', 'notes']) await write(n % 2 ? 'alice' : 'script', big(n), widget);
    const numbers = [...kept('todo'), ...kept('notes')].map((contents) => (contents as { n: number }).n);
    // 20 were replaced, and 17 of them fit: the oldest three are gone, of whichever tile they were.
    expect(numbers.sort((a, b) => a - b)).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9]);
  });
});

describe('what goes with what', () => {
  it('a tile that is deleted takes its earlier contents along, once its data goes', async () => {
    for (const widget of ['todo', 'notes']) {
      await write('alice', { text: `marmalade ${widget}` }, widget);
      await write('script', { n: 2 }, widget);
    }
    const files = boardFiles();
    for (const name of Object.keys(files)) if (name.startsWith('widgets/todo/')) delete files[name];
    files['board.json'] = JSON.stringify({ version: 1, title: 'Snapshot board', pinned: [] });
    await publish(world, 'alice', files);
    expect(kept()).toHaveLength(1);
    await world.pass(8 * DAY);
    await publish(world, 'alice', { ...files, 'theme.json': JSON.stringify({ version: 1, mode: 'light' }) });
    await world.settled();
    expect(kept()).toEqual([]);
    expect(kept('notes')).toHaveLength(1);
  });

  it('deleting them leaves the contents and their bytes nowhere, and the tile’s data as it is', async () => {
    await write('alice', { text: 'marmalade' });
    const run = await agents.chat('alice');
    const at = await write({ token: run.token, of: 'alice' }, { n: 2 });
    const [{ id }] = (await listed()) as [EarlierContentsResponse['earlier'][number]];
    expect(onDisk('marmalade')).toBe(true);
    expect((await world.api('DELETE', '/api/widgets/todo/contents', { as: 'alice' })).status).toBe(200);
    expect(await listed()).toEqual([]);
    expect(onDisk('marmalade')).toBe(false);
    expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body).toMatchObject({ data: { n: 2 }, updatedAt: at });
    // The run goes on: its change began before, and what it wrote in between is no contents to go back to.
    await write({ token: run.token, of: 'alice' }, { n: 3 });
    expect(await listed()).toEqual([]);
    // An id is never used again.
    await write('alice', { n: 4 });
    expect((await listed())[0]!.id).toBeGreaterThan(id);
  });
});
