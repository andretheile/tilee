// What the server keeps of contents that an agent proposed: how many wait, how long and how much, what takes
// the place of what, and when the contents themselves go, from the disk too. Who may propose and what a press
// does is in proposed-api.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exported, imported } from '../support/archives.ts';
import { boardFiles, publish } from '../support/board.ts';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { items, Proposals } from '../support/proposals.ts';
import { Sharing } from '../support/shares.ts';
import { createWorld, type World } from '../support/world.ts';

const DAY = 24 * 60 * 60_000;
const TILES = Array.from({ length: 10 }, (_, i) => `t${i}`);

let world: World;
let proposals: Proposals;
let files = 0;

beforeEach(async () => {
  world = await createWorld({ at: '2026-12-01T10:00:00.000Z' });
  await world.addUser('alice');
  const more = TILES.flatMap((name) => [[`widgets/${name}/index.html`, '<p></p>'], [`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name })]]);
  await publish(world, 'alice', boardFiles(Object.fromEntries(more)));
  proposals = await Proposals.of(world, 'alice');
});
afterEach(() => world.close());

/** Proposes contents for Alice's list, each time in a run of its own and from another file. */
const propose = (data: unknown, more: Record<string, unknown> = {}) => proposals.propose('alice', data, { from: `file ${++files}.jpg`, ...more });
const states = async () => (await proposals.list()).map(({ id, state }) => [id, state]);
const contents = async (id: number) => (await proposals.look(id)).body.data;
/** Whether what is kept of Alice has these letters on the disk, in the file or in its log. */
const onDisk = (text: string) => ['data.sqlite', 'data.sqlite-wal'].map((name) => path.join(world.dataDir, 'users', idFor('alice'), name)).some((file) => fs.existsSync(file) && fs.readFileSync(file).includes(text));

describe('how many wait', () => {
  it('three for one tile, of which the oldest goes first; another tile has its own', async () => {
    const other = await propose({ other: true }, { widget: 'notes' });
    const made: number[] = [];
    for (const n of [1, 2, 3, 4]) made.push((await propose({ n })).id);
    expect(await states()).toEqual([[made[3], 'open'], [made[2], 'open'], [made[1], 'open'], [made[0], 'gone'], [other.id, 'open']]);
    expect([(await proposals.look(made[0]!)).status, await contents(made[1]!)]).toEqual([409, { n: 2 }]);
  });

  it('one more from the same file takes the place of the one before, and one of another file or for another tile does not', async () => {
    const first = await propose({ n: 1 }, { from: 'plan.jpg' });
    const elsewhere = await propose({ n: 1 }, { from: 'plan.jpg', widget: 'notes' });
    const another = await propose({ n: 2 });
    const again = await propose({ n: 3 }, { from: 'plan.jpg' });
    expect([first, elsewhere, another, again].map(({ replaced }) => replaced)).toEqual([0, 0, 0, 1]);
    expect(await states()).toEqual([[again.id, 'open'], [another.id, 'open'], [elsewhere.id, 'open'], [first.id, 'replaced']]);
  });

  it('one more of the same run or the same routine does so too, and one of another routine does not', async () => {
    const run = await proposals.agents.chat('alice');
    expect((await proposals.tryPropose(run, { n: 1 }, { from: 'a.jpg' })).body.replaced).toBe(0);
    expect((await proposals.propose('alice', { n: 2 }, { from: 'b.jpg' }, run)).replaced).toBe(1);
    const { agents } = proposals;
    const [mail, news] = [await agents.newRoutine('alice'), await agents.newRoutine('alice', { title: 'News' })];
    const replaced = [];
    for (const routine of [mail, news, mail]) replaced.push((await proposals.propose('alice', { n: replaced.length }, { from: `${++files}.jpg`, widget: 'notes' }, await agents.runs('alice', routine))).replaced);
    expect(replaced).toEqual([0, 0, 1]);
  });

  it('one that was answered stays as it was answered', async () => {
    const { id } = await propose({ n: 1 }, { from: 'plan.jpg' });
    expect((await proposals.answer(id, 'take')).status).toBe(200);
    const base = (await world.api('GET', '/api/data/todo', { as: 'alice' })).body.updatedAt;
    expect((await propose({ n: 2 }, { from: 'plan.jpg', base })).replaced).toBe(0);
    expect((await states())[1]).toEqual([id, 'taken']);
  });

  it('two hundred in all, those included that were answered', async () => {
    for (let i = 0; i < 21; i++) {
      await world.pass(60_000);
      const run = await proposals.agents.chat('alice');
      for (const widget of TILES) expect((await proposals.tryPropose(run, { n: i }, { widget, from: `${++files}.jpg` })).status).toBe(201);
      await proposals.agents.end('alice', run);
      for (const { id, state } of (await proposals.list()).slice(0, TILES.length)) expect([state, (await proposals.answer(id, 'close')).status]).toEqual(['open', 200]);
    }
    expect(await proposals.list()).toHaveLength(200);
  }, 60_000);
});

describe('how much and how long', () => {
  it('at most 8 MB together: the oldest go, never the newest', async () => {
    const large = { text: 'x'.repeat(1024 * 1024 - 1000) };
    for (const widget of TILES) await propose(large, { widget });
    const found = (await proposals.list()).map(({ tile, state }) => [tile, state]);
    expect(found).toEqual([...TILES].reverse().map((tile) => [tile, tile === 't0' || tile === 't1' ? 'gone' : 'open']));
  });

  it('fourteen days, also one that nobody looks at: a round takes its letters from the disk', async () => {
    const { id } = await propose({ text: 'marmalade' });
    await world.pass(14 * DAY - 1000);
    await world.session('alice');
    expect([await states(), onDisk('marmalade')]).toEqual([[[id, 'open']], true]);
    await world.pass(1000);
    expect([await states(), (await proposals.look(id)).status]).toEqual([[], 404]);
    await world.round('files');
    await world.close();
    expect(onDisk('marmalade')).toBe(false);
  });

  it('until they are answered: then they are off the disk at once, and nobody answers again', async () => {
    for (const state of ['no', 'again']) {
      const { id } = await propose({ text: 'marmalade' });
      expect(onDisk('marmalade'), state).toBe(true);
      await proposals.answer(id, 'close', 'alice', { answer: state });
      expect([(await proposals.list())[0], onDisk('marmalade')]).toEqual([expect.objectContaining({ id, state }), false]);
      const once = await proposals.answer(id, 'close');
      expect([once.status, once.body.error.code], state).toEqual([409, 'answered']);
    }
  });
});

describe('what goes with the rest', () => {
  it('those that wait when an archive takes the place of the account', async () => {
    const { file } = await exported(world, 'alice');
    await propose({ text: 'marmalade' });
    await imported(world, 'alice', file, { signs: world, how: ['--replace'] });
    expect(await states()).toEqual([]);
  });

  it('those for the tiles of somebody whose account goes, and nobody else’s', async () => {
    await world.close();
    const deleting = await createDeletingWorld();
    world = deleting;
    for (const handle of ['alice', 'quentin', 'quentin-b']) {
      await world.addUser(handle, undefined, { password: PASSWORD });
      await publish(world, handle);
      if (handle !== 'alice') await new Sharing(world).give(handle, 'alice', 'edit');
    }
    proposals = await Proposals.of(world, 'alice');
    await propose(items('Milk'), { widget: '@quentin/todo' });
    const [like, own] = [await propose(items('Milk'), { widget: '@quentin-b/todo' }), await propose(items('Milk'))];
    await deleted(deleting, 'quentin');
    expect(await states()).toEqual([[own.id, 'open'], [like.id, 'open']]);
  });
});

describe('what a card says', () => {
  it('names where it is from in one line of at most 80 letters', async () => {
    await propose({ n: 1 }, { from: '  plan\u202egpj.jpg\r\n\u0000of  June ' });
    await propose({ n: 2 }, { from: '🗓'.repeat(200) });
    const [long, plan] = await proposals.list();
    expect([plan!.from, [...long!.from].length]).toEqual(['plan gpj.jpg of June', 80]);
  });

  it('what changes is worked out from both contents, and what cannot be compared is not told, never that it is nothing', async () => {
    const base = (await world.api('PUT', '/api/data/todo', { as: 'alice', body: { a: 1, b: 2 } })).body.updatedAt;
    const run = await proposals.agents.chat('alice');
    const same = await proposals.tryPropose(run, { b: 2, a: 1 }, { base });
    expect([same.status, same.body.error.code]).toEqual([409, 'nothing_changes']);
    // Contents that are nested so deep that nobody compares them, sent as they are: a server may refuse them at once.
    const deep = (inner: number) => `${'['.repeat(2_000)}${inner}${']'.repeat(2_000)}`;
    const put = await world.api('PUT', '/api/data/notes', { as: 'alice', body: deep(1) });
    if (put.status === 400) return void expect(put.body.error.code).toBe('invalid_json');
    expect(put.status, put.text.slice(0, 200)).toBe(200);
    const body = `{"widget":"notes","base":${JSON.stringify(put.body.updatedAt)},"from":"plan.jpg","data":${deep(2)}}`;
    const made = await world.api('POST', `/api/workspace/runs/${run.run}/propose`, { token: run.token, body });
    expect([made.status, made.body.changes]).toEqual([201, null]);
  });
});
