// Updating a taken tile: the record a take writes, where a newer version is told (the cards and the
// tile's menu), what the update dialog is shown, and the yes with its refusals.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { takenHash, tileFacts, type TileFacts } from '../../rules/taken.ts';
import { LIBRARY_CONSENT_VERSION, type LibraryEntry, type LibraryEntryFull, type NoticesResponse, type PreparedOffer, type TileUpdate } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World;
afterEach(async () => {
  await world?.close();
});
afterAll(removeTempDirs);
const server = () => world.hub.context.server!;

async function setUp(): Promise<World> {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return world;
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">–</p></body></html>\n';
const MANIFEST = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };
const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.example.org/count');\nconsole.log(await res.text());\n";

type File = { path: string; content: string };
function files(extra: Record<string, string> = {}, manifest: Record<string, unknown> = MANIFEST): File[] {
  const out: Record<string, string> = { 'index.html': PAGE, 'widget.json': `${JSON.stringify(manifest, null, 2)}\n`, 'example.json': '{ "count": 3 }\n', ...extra };
  return Object.entries(out).map(([p, content]) => ({ path: p, content }));
}

async function offer(handle: string, widget: string, copy: File[]): Promise<LibraryEntryFull> {
  expect((await world.api('PUT', `/api/workspace/offers/${widget}`, { token: handle, body: { commit: 'abc1234', files: copy, problems: [], hash: 'a'.repeat(64) } })).status).toBe(200);
  const shown = await world.api<PreparedOffer>('GET', `/api/library/prepared/${widget}`, { as: handle });
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: handle, body: { widget, consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

const triggerOf = (runner: EventStream, type: string, after = 0) =>
  waitFor(() => runner.events.slice(after).map((e) => e.data as Record<string, any>).find((t) => t?.type === type));

/** Bob takes `entry` as `name`, and his workspace puts the taken files on his working board. */
async function take(runner: EventStream, entry: string, version: number, name: string, body: Record<string, unknown> = {}): Promise<File[]> {
  const before = runner.events.length;
  const taken = await world.api('POST', `/api/library/${entry}/take`, { as: 'bob', body: { version, ...body } });
  expect(taken.status, taken.text).toBe(202);
  const trigger = await triggerOf(runner, 'library-take', before);
  expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'bob', body: { ok: true, widget: name } })).status).toBe(200);
  await waitFor(() => (server().takes.waiting(idFor('bob')).length === 0 ? true : undefined));
  await place(name, trigger.files);
  return trigger.files;
}

async function place(name: string, tile: File[]): Promise<void> {
  const extra = Object.fromEntries(tile.filter((f) => f.path === 'index.html' || f.path === 'widget.json').map((f) => [`widgets/${name}/${f.path}`, f.content]));
  expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'bob', body: { commit: 'abc1234', files: boardFiles(extra) } })).status).toBe(200);
}

/** Answers the runner's look at the tile with the facts of `tile`. */
async function answerCheck(runner: EventStream, tile: File[] | TileFacts, after: number): Promise<Record<string, any>> {
  const check = await triggerOf(runner, 'library-update-check', after);
  const facts = Array.isArray(tile) ? tileFacts(tile) : tile;
  expect((await world.api('POST', `/api/workspace/triggers/${check.id}/result`, { token: 'bob', body: { ok: true, message: '', tile: facts } })).status).toBe(200);
  return check;
}

async function preview(runner: EventStream, widget: string, tile: File[] | TileFacts) {
  const after = runner.events.length;
  const [shown, check] = await Promise.all([world.api<TileUpdate>('GET', `/api/library/updates/${widget}`, { as: 'bob' }), answerCheck(runner, tile, after)]);
  expect(check).toMatchObject({ widget });
  return shown;
}

describe('the record of a take', () => {
  it('the files\' hash is of the taken files only, widget.json without its record', () => {
    const tile = files().filter((f) => f.path !== 'example.json');
    const withRecord = tile.map((f) => (f.path === 'widget.json' ? { ...f, content: JSON.stringify({ ...MANIFEST, from: { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Alice Example', hash: 'e'.repeat(64) } }) } : f));
    expect(takenHash(withRecord)).toBe(takenHash(tile));
    expect(takenHash([...tile, { path: 'notes.md', content: 'mine' }])).toBe(takenHash(tile));
    expect(takenHash([...tile].reverse())).toBe(takenHash(tile));
    expect(takenHash(tile.map((f) => (f.path === 'index.html' ? { ...f, content: `${f.content} ` } : f)))).not.toBe(takenHash(tile));
  });

  it('a take writes the source, its version and the files\' hash into widget.json; a starter\'s take is the same for every taker, in both languages', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files());
    const runner = await world.runner('bob');
    const taken = await take(runner, made.id, 1, 'tally');
    const from = JSON.parse(taken.find((f) => f.path === 'widget.json')!.content).from;
    expect(from).toMatchObject({ entry: made.id, version: 1, by: 'Alice Example' });
    expect(from.hash).toBe(takenHash(taken));
    expect(from.lang).toBeUndefined();
    const english = await take(runner, 'st_todo', 1, 'todo');
    expect((await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } })).status).toBe(200);
    const starter = await take(runner, 'st_todo', 1, 'todo3');
    const manifest = JSON.parse(starter.find((f) => f.path === 'widget.json')!.content);
    expect(manifest.from).toEqual({ entry: 'st_todo', version: 1, by: 'Tilee', hash: takenHash(starter) });
    expect(manifest).toMatchObject({ title: 'To-do', en: { title: 'To-do' }, de: { title: 'Aufgaben' } });
    expect(starter.find((f) => f.path === 'index.html')!.content).toContain('data-board-strings');
    expect(starter).toEqual(english);
  });
});

describe('where a newer version is told', () => {
  it('the card says what is on the board, and the tile\'s info names the newer version; nothing for a tile without a record', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files());
    const runner = await world.runner('bob');
    await take(runner, made.id, 1, 'tally');
    const card = async () => (await world.api<LibraryEntry>('GET', `/api/library/${made.id}`, { as: 'bob' })).body;
    expect((await card()).onBoard).toEqual([{ widget: 'tally', title: 'Tally', version: 1, newer: false }]);
    expect((await world.api<{ widgets: Record<string, any> }>('GET', '/api/board', { as: 'bob' })).body.widgets.tally.update).toBeUndefined();
    await offer('alice', 'tally', files({}, { ...MANIFEST, title: 'Tally 2' }));
    expect((await card()).onBoard).toEqual([{ widget: 'tally', title: 'Tally', version: 1, newer: true }]);
    const listed = (await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'bob' })).body.entries.find((e) => e.id === made.id);
    expect(listed?.onBoard?.[0]).toMatchObject({ widget: 'tally', newer: true });
    const board = (await world.api<{ widgets: Record<string, any> }>('GET', '/api/board', { as: 'bob' })).body.widgets;
    expect(board.tally.update).toEqual({ to: 2 });
    expect(board.todo.update).toBeUndefined();
    // The notices list it as New, by the version it would bring; alice hears nothing.
    const updates = async (as: string) => (await world.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices.filter((n) => n.kind === 'update');
    expect(await updates('bob')).toMatchObject([{ key: `update:tally:${made.id}:v2`, group: 'new', unread: true, dismissable: true, tile: { widget: 'tally', title: 'Tally' }, to: 2 }]);
    expect(await updates('alice')).toEqual([]);
    // Alice's card shows nothing of bob's board.
    expect((await world.api<LibraryEntry>('GET', `/api/library/${made.id}`, { as: 'alice' })).body.onBoard).toBeUndefined();
    // A record that was changed by hand is no known source.
    const changed = await take(runner, 'st_todo', 1, 'todo2');
    const manifest = JSON.parse(changed.find((f) => f.path === 'widget.json')!.content);
    delete manifest.from.hash;
    await place('todo2', changed.map((f) => (f.path === 'widget.json' ? { ...f, content: JSON.stringify(manifest) } : f)));
    expect((await world.api('GET', '/api/library/updates/todo2', { as: 'bob' })).body.error.code).toBe('no_source');
  });
});

describe('the update dialog', () => {
  it('shows the script that comes, the secrets and hosts, the data form, and that the tile was changed on the board', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files());
    const runner = await world.runner('bob');
    const taken = await take(runner, made.id, 1, 'tally');
    await offer('alice', 'tally', files({ 'refresh.mjs': SCRIPT }, { ...MANIFEST, dataVersion: 2, refresh: { command: './refresh.mjs', every: '1h', secrets: ['COUNT_KEY'] } }));
    const shown = await preview(runner, 'tally', taken);
    expect(shown.status, shown.text).toBe(200);
    expect(shown.body).toMatchObject({
      widget: 'tally',
      kind: 'entry',
      from: 1,
      to: 2,
      page: false,
      scripts: [{ path: 'refresh.mjs', kind: 'refresh', change: 'added' }],
      secretsAdded: ['COUNT_KEY'],
      secretsRemoved: [],
      hostsAdded: ['api.example.org'],
      dataVersion: { from: 1, to: 2 },
      edited: false,
      project: null,
      source: { id: made.id, version: 2 },
    });
    expect(shown.body.scriptFiles).toEqual([{ path: 'refresh.mjs', content: SCRIPT }]);
    expect(shown.body.base).toBe(takenHash(taken));
    // The tile was changed on the board: the runner's facts have another hash.
    const edited = await preview(runner, 'tally', { ...tileFacts(taken), hash: 'b'.repeat(64), page: 'c'.repeat(64) });
    expect(edited.body).toMatchObject({ edited: true, page: true, base: 'b'.repeat(64) });
  });

  it('the refusals: no source, nothing newer, a source gone, the workspace offline, the runner refusing', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files());
    const runner = await world.runner('bob');
    await take(runner, made.id, 1, 'tally');
    expect((await world.api('GET', '/api/library/updates/notes', { as: 'bob' })).body.error.code).toBe('no_source');
    expect((await world.api('GET', '/api/library/updates/nothing', { as: 'bob' })).status).toBe(404);
    expect((await world.api('GET', '/api/library/updates/Not%20A%20Name', { as: 'bob' })).status).toBe(400);
    const same = await world.api('GET', '/api/library/updates/tally', { as: 'bob' });
    expect([same.status, same.body.error.code]).toEqual([409, 'nothing_newer']);
    await offer('alice', 'tally', files({}, { ...MANIFEST, title: 'Tally 2' }));
    // The runner says no: its words come through.
    const after = runner.events.length;
    const [refused] = await Promise.all([
      world.api('GET', '/api/library/updates/tally', { as: 'bob' }),
      triggerOf(runner, 'library-update-check', after).then((t) => world.api('POST', `/api/workspace/triggers/${t.id}/result`, { token: 'bob', body: { ok: false, message: 'the tile has no record of its source' } })),
    ]);
    expect([refused.status, refused.body.error.code, refused.body.error.message]).toEqual([422, 'refused', 'the tile has no record of its source']);
    // Facts that are not facts are no answer.
    const after2 = runner.events.length;
    const [broken] = await Promise.all([
      world.api('GET', '/api/library/updates/tally', { as: 'bob' }),
      triggerOf(runner, 'library-update-check', after2).then((t) => world.api('POST', `/api/workspace/triggers/${t.id}/result`, { token: 'bob', body: { ok: true, tile: { hash: 'x' } } })),
    ]);
    expect(broken.status).toBe(422);
    // A token is not the person.
    expect((await world.api('GET', '/api/library/updates/tally', { token: 'bob' })).status).toBe(403);
    // The entry withdrawn: gone.
    expect((await world.api('DELETE', `/api/library/${made.id}`, { as: 'alice' })).status).toBe(200);
    const gone = await world.api('GET', '/api/library/updates/tally', { as: 'bob' });
    expect([gone.status, gone.body.error.code]).toEqual([410, 'source_gone']);
    expect((await world.api<{ widgets: Record<string, any> }>('GET', '/api/board', { as: 'bob' })).body.widgets.tally.update).toBeUndefined();
  });

  it('a workspace that does not answer is offline', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files());
    const runner = await world.runner('bob');
    await take(runner, made.id, 1, 'tally');
    await offer('alice', 'tally', files({}, { ...MANIFEST, title: 'Tally 2' }));
    runner.close();
    await waitFor(() => (server().triggers.isOnline(idFor('bob')) ? undefined : true));
    const offline = await world.api('GET', '/api/library/updates/tally', { as: 'bob' });
    expect([offline.status, offline.body.error.code]).toEqual([409, 'workspace_offline']);
  });
});

describe('the yes', () => {
  it('sends the files of the version shown with the tile\'s hash as shown; another\'s script only once shown; data stays', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files());
    const runner = await world.runner('bob');
    const taken = await take(runner, made.id, 1, 'tally');
    const data = JSON.stringify({ count: 41 });
    await world.hub.context.store.write(idFor('bob'), 'tally', data);
    await offer('alice', 'tally', files({ 'refresh.mjs': SCRIPT }, { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } }));
    const shown = (await preview(runner, 'tally', taken)).body;
    const yes = (body: Record<string, unknown>) => world.api('POST', '/api/library/updates/tally', { as: 'bob', body: { hash: shown.hash, base: shown.base, ...body } });
    expect((await yes({})).body.error.code).toBe('script_not_seen');
    expect((await yes({ hash: 'd'.repeat(64), script: 'seen' })).body.error.code).toBe('changed');
    expect((await world.api('POST', '/api/library/updates/tally', { as: 'bob', body: { hash: shown.hash } })).status).toBe(400);
    const after = runner.events.length;
    const sent = await yes({ script: 'seen' });
    expect(sent.status, sent.text).toBe(202);
    const trigger = await triggerOf(runner, 'library-update', after);
    expect(trigger).toMatchObject({ id: sent.body.trigger, widget: 'tally', entry: made.id, version: 2, base: takenHash(taken) });
    expect(trigger.files.map((f: File) => f.path).sort()).toEqual(['index.html', 'refresh.mjs', 'widget.json']);
    const from = JSON.parse(trigger.files.find((f: File) => f.path === 'widget.json').content).from;
    expect(from).toMatchObject({ entry: made.id, version: 2, hash: takenHash(trigger.files) });
    // One take or update at a time.
    expect((await yes({ script: 'seen' })).body.error.code).toBe('take_pending');
    expect((await world.api('POST', '/api/library/st_todo/take', { as: 'bob', body: { version: 1 } })).body.error.code).toBe('take_pending');
    const events = await world.shell('bob');
    expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'bob', body: { ok: true, message: '' } })).status).toBe(200);
    const outcome = await waitFor(() => events.events.find((e) => e.event === 'trigger' && (e.data as any).type === 'library-update'));
    expect(outcome.data).toMatchObject({ id: trigger.id, ok: true, entry: made.id });
    await waitFor(() => (server().takes.waiting(idFor('bob')).length === 0 ? true : undefined));
    // The update writes no example over the tile's data and counts as no new take.
    expect((await world.hub.context.store.get(idFor('bob'), 'tally'))!.json).toBe(data);
    expect((await world.api<LibraryEntry>('GET', `/api/library/${made.id}`, { as: 'alice' })).body.taken).toBe(1);
  });

  it('one\'s own entry and a starter need no step for the script; a starter is newer when its files are', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const taken = await take(runner, 'st_todo', 1, 'todo');
    expect((await world.api('GET', '/api/library/updates/todo', { as: 'bob' })).body.error.code).toBe('nothing_newer');
    // A starter's files of another day: the record's hash is not theirs.
    const older = taken.map((f) => (f.path === 'index.html' ? { ...f, content: `${f.content}<!-- older -->` } : f));
    const manifest = JSON.parse(older.find((f) => f.path === 'widget.json')!.content);
    manifest.from.hash = takenHash(older);
    const tile = older.map((f) => (f.path === 'widget.json' ? { ...f, content: `${JSON.stringify(manifest, null, 2)}\n` } : f));
    await place('todo', tile);
    expect((await world.api<{ widgets: Record<string, any> }>('GET', '/api/board', { as: 'bob' })).body.widgets.todo.update).toEqual({ to: null });
    // The dialog names the tile in the account's language.
    expect((await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } })).status).toBe(200);
    const shown = await preview(runner, 'todo', tile);
    expect(shown.body).toMatchObject({ kind: 'starter', title: 'Aufgaben', from: null, to: null, page: true, edited: false, scriptFiles: [] });
    const after = runner.events.length;
    expect((await world.api('POST', '/api/library/updates/todo', { as: 'bob', body: { hash: shown.body.hash, base: shown.body.base } })).status).toBe(202);
    expect(await triggerOf(runner, 'library-update', after)).toMatchObject({ widget: 'todo', entry: 'st_todo', version: 1 });
  });

  it('a starter taken in one language before (its record with "lang") is offered the take of now, which holds both', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const taken = await take(runner, 'st_todo', 1, 'todo');
    // As a take of before wrote it: the page in German, without a strings block, and the language in the record.
    const page = taken.find((f) => f.path === 'index.html')!.content.replace(/<script type="application\/json" data-board-strings>[\s\S]*?<\/script>\n/, '');
    const before = taken.map((f) => (f.path === 'index.html' ? { ...f, content: page.replaceAll('{{t.newTask}}', 'Neue Aufgabe') } : f));
    const manifest = JSON.parse(before.find((f) => f.path === 'widget.json')!.content);
    delete manifest.en;
    delete manifest.de;
    manifest.title = 'Aufgaben';
    manifest.from = { entry: 'st_todo', version: 1, by: 'Tilee', lang: 'de', hash: '' };
    const tile = before.map((f) => (f.path === 'widget.json' ? { ...f, content: `${JSON.stringify(manifest, null, 2)}\n` } : f));
    manifest.from.hash = takenHash(tile);
    const recorded = tile.map((f) => (f.path === 'widget.json' ? { ...f, content: `${JSON.stringify(manifest, null, 2)}\n` } : f));
    await place('todo', recorded);
    expect((await world.api<{ widgets: Record<string, any> }>('GET', '/api/board', { as: 'bob' })).body.widgets.todo.update).toEqual({ to: null });
    const shown = await preview(runner, 'todo', recorded);
    expect(shown.body).toMatchObject({ kind: 'starter', from: null, to: null, page: true, edited: false, scriptFiles: [] });
    const after = runner.events.length;
    expect((await world.api('POST', '/api/library/updates/todo', { as: 'bob', body: { hash: shown.body.hash, base: shown.body.base } })).status).toBe(202);
    const update = await triggerOf(runner, 'library-update', after);
    const written = JSON.parse((update.files as File[]).find((f) => f.path === 'widget.json')!.content);
    expect(written.from).toEqual({ entry: 'st_todo', version: 1, by: 'Tilee', hash: takenHash(update.files as File[]) });
    expect(written.de.title).toBe('Aufgaben');
  });
});
