// The library: a tile that somebody took, when its source has a newer version. Where that is told, what the
// page shows before the person says yes, for which it asks their workspace what the tile is now, and the yes,
// which names both: the files that were shown and the tile as it was.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { takenHash, tileFacts, type TileFacts } from '../support/files.ts';
import { codeOf } from '../support/asks-world.ts';
import { publish } from '../support/board.ts';
import { placed, Receiving, type Trigger } from '../support/from-others.ts';
import { Library, REFRESHES, SCRIPT, tally, type CopyFile } from '../support/library.ts';
import type { TileUpdate } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

let world: World;
let library: Library;
let workspace: Receiving;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  library = new Library(world);
  workspace = await Receiving.of(world, 'bob');
});
afterEach(closeWorlds);

/** Bob takes an entry, and it is on his board under this name, beside a tile `own` that he did not take. */
async function takes(id: string, name = 'tally'): Promise<CopyFile[]> {
  const answer = await library.tryTake('bob', id);
  expect(answer.status, answer.text).toBe(202);
  const trigger = await workspace.asked('library-take');
  await workspace.answers(trigger, { widget: name });
  await placesOn(name, trigger.files);
  return trigger.files;
}

const placesOn = (name: string, files: CopyFile[]) => publish(world, 'bob', { 'board.json': '{"version":1}', ...placed('own', tally()), ...placed(name, files) });

const updatesOf = (name: string, as = 'bob'): Promise<Answer<any>> => world.api('GET', `/api/library/updates/${name}`, { as });
const yes = (name: string, body: Record<string, unknown>): Promise<Answer<any>> => world.api('POST', `/api/library/updates/${name}`, { as: 'bob', body });

/** What the page shows before the yes, while the workspace says of the tile that it is this. */
async function shows(name: string, tile: CopyFile[] | Partial<TileFacts>): Promise<TileUpdate> {
  const asked = updatesOf(name);
  const check = await workspace.asked('library-update-check');
  expect(check).toMatchObject({ widget: name });
  await workspace.answers(check, { tile: Array.isArray(tile) ? tileFacts(tile) : tile });
  const { status, body, text } = await asked;
  expect(status, text).toBe(200);
  return body;
}

const refusal = (answer: Answer<any>) => [answer.status, codeOf(answer)];
const manifestOf = (files: CopyFile[]) => JSON.parse(files.find(({ path }) => path === 'widget.json')!.content);
/** The files with another page or another widget.json. */
const withFile = (files: CopyFile[], file: string, content: string) => files.map((one) => (one.path === file ? { ...one, content } : one));
/** The files as an earlier take of the same source wrote them: the record in widget.json is true of them. */
function recorded(files: CopyFile[], from: Record<string, unknown> = {}): CopyFile[] {
  const manifest = manifestOf(files);
  manifest.from = { ...manifest.from, ...from, hash: takenHash(files) };
  return withFile(files, 'widget.json', `${JSON.stringify(manifest, null, 2)}\n`);
}

describe('a newer version', () => {
  it('is told on the entry, on the tile and among the notices of who took it, and to nobody else', async () => {
    const { id } = await library.offer('alice');
    await takes(id);
    const card = async (as = 'bob') => [(await library.entry(as, id)).onBoard, (await library.entries(as)).find((entry) => entry.id === id)!.onBoard];
    const tiles = async () => (await world.api('GET', '/api/board', { as: 'bob' })).body.widgets;
    const notices = async (as: string) => (await world.api('GET', '/api/notices', { as })).body.notices.filter(({ kind }: { kind: string }) => kind === 'update');
    const on = (newer: boolean) => [{ widget: 'tally', title: 'Tally', version: 1, newer }];
    expect([await card(), (await tiles()).tally.update, await notices('bob')]).toEqual([[on(false), on(false)], undefined, []]);

    await library.offer('alice', 'tally', tally({}, { title: 'Tally 2' }));
    expect(await card()).toEqual([on(true), on(true)]);
    const { tally: taken, own } = await tiles();
    expect([taken.update, own.update]).toEqual([{ to: 2 }, undefined]);
    expect(await notices('bob')).toMatchObject([{ key: `update:tally:${id}:v2`, group: 'new', unread: true, dismissable: true, tile: { widget: 'tally', title: 'Tally' }, to: 2 }]);
    expect([await notices('alice'), await card('alice')]).toEqual([[], [undefined, undefined]]);

    // The entry is withdrawn: nothing is newer any more.
    await library.withdraw('alice', id);
    expect([(await tiles()).tally.update, await notices('bob')]).toEqual([undefined, []]);
  });

  it('of a starter is there when its files are others than those that were taken', async () => {
    const taken = await takes('st_todo', 'todo');
    expect(refusal(await updatesOf('todo'))).toEqual([409, 'nothing_newer']);
    const older = recorded(withFile(taken, 'index.html', `${taken.find(({ path }) => path === 'index.html')!.content}<!-- older -->`));
    await placesOn('todo', older);
    expect((await world.api('GET', '/api/board', { as: 'bob' })).body.widgets.todo.update).toEqual({ to: null });
    // The page names the tile in the language of who looks.
    expect((await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } })).status).toBe(200);
    const shown = await shows('todo', older);
    expect(shown).toMatchObject({ kind: 'starter', title: 'Aufgaben', from: null, to: null, page: true, edited: false, scriptFiles: [] });
    expect((await yes('todo', { hash: shown.hash, base: shown.base })).status).toBe(202);
    expect(await workspace.asked('library-update')).toMatchObject({ widget: 'todo', entry: 'st_todo', version: 1 });
  });

  it('of a starter that was taken in one language, as it was done before, is the one with both', async () => {
    const taken = await takes('st_todo', 'todo');
    const page = taken.find(({ path }) => path === 'index.html')!.content.replace(/<script type="application\/json" data-board-strings>[\s\S]*?<\/script>\n/, '').replaceAll('{{t.newTask}}', 'Neue Aufgabe');
    const { en, de, ...one } = manifestOf(taken);
    const before = recorded(withFile(withFile(taken, 'index.html', page), 'widget.json', JSON.stringify({ ...one, title: 'Aufgaben' })), { lang: 'de' });
    await placesOn('todo', before);
    const shown = await shows('todo', before);
    expect(shown).toMatchObject({ kind: 'starter', from: null, to: null, page: true, edited: false, scriptFiles: [] });
    expect((await yes('todo', { hash: shown.hash, base: shown.base })).status).toBe(202);
    const { files } = await workspace.asked('library-update');
    expect(manifestOf(files)).toMatchObject({ en, de, from: { entry: 'st_todo', version: 1, by: 'Tilee', hash: takenHash(files) } });
    expect(manifestOf(files).from).not.toHaveProperty('lang');
  });
});

describe('what the page shows before the yes', () => {
  it('is what changes: the page, the scripts with their text, the secrets, the hosts and the form of the data', async () => {
    const { id } = await library.offer('alice');
    const taken = await takes(id);
    await library.offer('alice', 'tally', tally({ 'refresh.mjs': SCRIPT }, { dataVersion: 2, refresh: { ...REFRESHES.refresh, secrets: ['COUNT_KEY'] } }));
    expect(await shows('tally', taken)).toMatchObject({
      widget: 'tally',
      kind: 'entry',
      from: 1,
      to: 2,
      page: false,
      scripts: [{ path: 'refresh.mjs', kind: 'refresh', change: 'added' }],
      scriptFiles: [{ path: 'refresh.mjs', content: SCRIPT }],
      secretsAdded: ['COUNT_KEY'],
      secretsRemoved: [],
      hostsAdded: ['api.example.org'],
      dataVersion: { from: 1, to: 2 },
      edited: false,
      project: null,
      source: { id, version: 2 },
      base: takenHash(taken),
    });
    // The person changed the tile since they took it.
    const own = { ...tileFacts(taken), hash: 'b'.repeat(64), page: 'c'.repeat(64) };
    expect(await shows('tally', own)).toMatchObject({ edited: true, page: true, base: 'b'.repeat(64) });
  });

  it('is the tile with the person’s own changes too, where they changed it, at an address that shows it', async () => {
    const { id } = await library.offer('alice');
    const taken = await takes(id);
    await library.offer('alice', 'tally', tally({}, { title: 'Tally 2' }));
    const [own, both] = ['b', 'c'].map((digit) => ({ ...tileFacts(taken), hash: digit.repeat(64), page: digit.repeat(64) }));
    const asked = updatesOf('tally');
    const merged = { tile: both, byBuilder: false, both: [], unknown: false, laidOut: false };
    await workspace.answers(await workspace.asked('library-update-check'), { tile: own, merged });
    const { hash, base, merge } = (await asked).body as TileUpdate;
    expect(merge).toMatchObject({ byBuilder: false, tile: { hash: both!.hash, changes: { page: true } } });

    const frame = world.widget(merge!.tile!.preview!, { headers: { 'sec-fetch-dest': 'iframe' } });
    const { id: question } = await workspace.asked('library-update-page');
    const answer = { merged: { hash: both!.hash, page: '<!doctype html><p>Both of them</p>' } };
    expect((await world.api('POST', `/api/workspace/merged-answers/${question}`, { token: 'bob', body: answer })).status).toBe(200);
    const shown = await frame;
    expect([shown.status, shown.headers.get('cache-control'), await shown.text()]).toEqual([200, 'no-store', expect.stringContaining('<p>Both of them</p>')]);

    expect((await yes('tally', { hash, base, merged: both!.hash })).status).toBe(202);
    expect(await workspace.asked('library-update')).toMatchObject({ widget: 'tally', base: own!.hash, merged: both!.hash });
  });

  it('is nothing for a tile without a source, one that is as new as its source, and one whose source is gone', async () => {
    const { id } = await library.offer('alice');
    const taken = await takes(id);
    expect(refusal(await updatesOf('own'))).toEqual([404, 'no_source']);
    expect(refusal(await updatesOf('tally'))).toEqual([409, 'nothing_newer']);
    expect([(await updatesOf('nothing')).status, (await updatesOf('Not%20A%20Name')).status]).toEqual([404, 400]);
    expect((await world.api('GET', '/api/library/updates/tally', { token: 'bob' })).status).toBe(403);
    // What somebody wrote into the record by hand is no source.
    const { hash, ...from } = manifestOf(taken).from;
    await placesOn('tally', withFile(taken, 'widget.json', JSON.stringify({ ...manifestOf(taken), from })));
    expect(refusal(await updatesOf('tally'))).toEqual([404, 'no_source']);
    await placesOn('tally', taken);
    await library.withdraw('alice', id);
    expect(refusal(await updatesOf('tally'))).toEqual([410, 'source_gone']);
  });

  it('is nothing when the workspace refuses, says what is no answer, or is away', async () => {
    const { id } = await library.offer('alice');
    await takes(id);
    await library.offer('alice', 'tally', tally({}, { title: 'Tally 2' }));
    for (const said of [{ ok: false, message: 'the tile has no record of its source' }, { ok: true, tile: { hash: 'x' } }]) {
      const asked = updatesOf('tally');
      await workspace.answers(await workspace.asked('library-update-check'), said);
      const refused = await asked;
      expect(refused.status, JSON.stringify(said)).toBe(422);
      if (said.message) expect([codeOf(refused), refused.body.error.message]).toEqual(['refused', said.message]);
    }
    workspace.leaves();
    await waitFor(async () => !(await world.online('bob')));
    expect(refusal(await updatesOf('tally'))).toEqual([409, 'workspace_offline']);
  });
});

describe('the yes', () => {
  it('sends the files that were shown for the tile that it was; the script only once the page showed it; the tile’s data stay', async () => {
    const { id } = await library.offer('alice');
    const taken = await takes(id);
    expect((await world.api('PUT', '/api/data/tally', { as: 'bob', body: { count: 41 } })).status).toBe(200);
    await library.offer('alice', 'tally', tally({ 'refresh.mjs': SCRIPT }, REFRESHES));
    const { hash, base } = await shows('tally', taken);
    expect(refusal(await yes('tally', { hash, base }))).toEqual([409, 'script_not_seen']);
    expect(refusal(await yes('tally', { hash: 'd'.repeat(64), base, script: 'seen' }))).toEqual([409, 'changed']);
    expect((await yes('tally', { hash })).status).toBe(400);

    const page = await world.shell('bob');
    const said = await yes('tally', { hash, base, script: 'seen' });
    expect(said.status, said.text).toBe(202);
    const trigger = await workspace.asked('library-update');
    expect(trigger).toMatchObject({ id: said.body.trigger, widget: 'tally', entry: id, version: 2, base: takenHash(taken) });
    expect(trigger.files.map(({ path }) => path).sort()).toEqual(['index.html', 'refresh.mjs', 'widget.json']);
    expect(manifestOf(trigger.files).from).toMatchObject({ entry: id, version: 2, hash: takenHash(trigger.files) });
    // One at a time, be it a take or an update.
    expect(refusal(await yes('tally', { hash, base, script: 'seen' }))).toEqual([409, 'take_pending']);
    expect(refusal(await library.tryTake('bob', 'st_todo'))).toEqual([409, 'take_pending']);

    await workspace.answers(trigger);
    const { data } = await page.waitFor(({ event, data }) => event === 'trigger' && (data as Trigger).type === 'library-update');
    expect(data).toMatchObject({ id: trigger.id, ok: true, entry: id });
    await placesOn('tally', trigger.files);
    expect((await world.api('GET', '/api/data/tally', { as: 'bob' })).body.data).toEqual({ count: 41 });
    // It counts as no other take.
    expect((await library.entry('alice', id)).taken).toBe(1);
  });
});

describe('the hash in the record', () => {
  it('is of the tile’s own files, whatever else its folder holds and wherever the tile is from', () => {
    const files = tally({ 'example.json': null });
    expect(takenHash(recorded(files, { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Alice Example' }))).toBe(takenHash(files));
    expect(takenHash([...files, { path: 'notes.md', content: 'mine' }].reverse())).toBe(takenHash(files));
    expect(takenHash(withFile(files, 'index.html', 'another'))).not.toBe(takenHash(files));
  });
});
