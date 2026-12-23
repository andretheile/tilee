// A tile taken from the product's gallery brings its instructions for the assistant (playbook.md)
// only with the person's yes on the page to the SHA-256 of the text shown: the take is refused
// without a word on them, refused for another text, and with a no the tile comes and they are kept
// off. The server's own library, another gallery and a board on the hub deliver none. An update shows
// what changes and asks again; a no takes the update and keeps them off. The hub keeps the record of
// where they came from; when the gallery no longer lists the idea, or an administrator hides it, they
// are switched off in every workspace that took them, with a notice, and while it is hidden they
// cannot be switched on.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { playbookSha } from '@tilee/rules/playbook';
import { tileFacts } from '../../rules/taken.ts';
import { runAdmin } from '../src/admin-commands.ts';
import { indexEntryOf, indexText, type IdeaFile, type IndexIdea } from '../src/gallery-idea.ts';
import { galleryId, type GallerySetting } from '../src/gallery-settings.ts';
import { seedHubBoard } from '../src/hub-board.ts';
import { LIBRARY_CONSENT_VERSION, type LibraryEntryFull, type NoticesResponse, type PlaybookInfo, type PlaybooksResponse, type PreparedOffer, type TileUpdate } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
afterEach(async () => {
  await world?.close();
});
afterAll(removeTempDirs);
const server = () => world.hub.context.server!;

const TEXT = '# Packing\n\nThe tile lists what to pack for a trip. Packing-mark-0710: answer with what is still missing first.\n';
const NEWER = '# Packing\n\nThe tile lists what to pack for a trip, by bag. Packing-mark-0711: answer with what is still missing first.\n';
const SHA = playbookSha(TEXT);
const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = String(d && d.items); });</script></body></html>\n';

/** An idea's files: idea.json, the page, the manifest, the example, and its playbook when given. */
function idea(title: string, version: number, playbook: string | null): Record<string, string> {
  const card = { version, size: { w: 4, h: 3 }, tags: ['travel'], licence: 'Apache-2.0', en: { title, description: 'What to pack, and what is still missing.' } };
  return {
    'idea.json': `${JSON.stringify(card, null, 2)}\n`,
    'index.html': PAGE,
    'widget.json': `${JSON.stringify({ version: 1, title, size: { w: 4, h: 3 }, dataVersion: 1 }, null, 2)}\n`,
    'example.json': '{ "items": 3 }\n',
    ...(playbook ? { 'playbook.md': playbook } : {}),
  };
}

function writeGallery(dir: string, ideas: Record<string, Record<string, string>>): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const entries: IndexIdea[] = [];
  for (const [name, files] of Object.entries(ideas)) {
    fs.mkdirSync(path.join(dir, 'tiles', name), { recursive: true });
    for (const [p, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'tiles', name, p), content);
    const bytes: IdeaFile[] = Object.entries(files).map(([p, content]) => ({ path: p, bytes: new TextEncoder().encode(content) }));
    const made = indexEntryOf(name, bytes);
    if (!('entry' in made)) throw new Error(`${name}: ${made.problems.join('; ')}`);
    entries.push(made.entry);
  }
  fs.writeFileSync(path.join(dir, 'index.json'), indexText(entries));
}

const PACKING = 'gi_product_packing';
let buildDir = '';

/** A hub that follows the product's gallery (its build's copy, with `packing` and its playbook) and, when asked, another gallery's build-less setting. */
async function setUp(ideas: Record<string, Record<string, string>> = { packing: idea('Packing list', 1, TEXT) }, others: GallerySetting[] = []): Promise<World> {
  buildDir = path.join(await tempDir('playbook-takes-'), 'build');
  writeGallery(buildDir, ideas);
  world = await createWorld({ config: { galleries: [{ id: 'product', url: null, host: null }, ...others] }, galleryShared: buildDir, triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  await server().galleries.loadBuild();
  return world;
}

const triggerOf = (runner: EventStream, type: string, after = 0) => waitFor(() => runner.events.slice(after).map((e) => e.data as Record<string, any>).find((t) => t?.type === type));
const take = (body: Record<string, unknown>, as = 'bob', id = PACKING) => world.api('POST', `/api/library/${id}/take`, { as, body: { version: 1, ...body } });
const answer = (as: string, id: string, extra: Record<string, unknown> = {}) => world.api('POST', `/api/workspace/triggers/${id}/result`, { token: as, body: { ok: true, message: '', ...extra } });
const playbooks = async (as = 'bob') => (await world.api<PlaybooksResponse>('GET', '/api/playbooks', { as })).body.playbooks;
const packing = async (as = 'bob'): Promise<PlaybookInfo | undefined> => (await playbooks(as)).find((p) => p.widget === 'packing');
let commits = 0;
/** The workspace's draft: the taken tile, and its playbook when the workspace has it. */
const draft = (files: { path: string; content: string }[], playbook: string | null, as = 'bob') =>
  world.api('PUT', '/api/workspace/snapshot/draft', {
    token: as,
    body: { commit: `abc${(1000 + ++commits).toString()}`, files: boardFiles({ ...Object.fromEntries(files.filter((f) => f.path === 'index.html' || f.path === 'widget.json').map((f) => [`widgets/packing/${f.path}`, f.content])), ...(playbook ? { 'playbooks/packing.md': playbook } : {}) }) },
  });
const record = (as = 'bob') => server().db.prepare('SELECT widget, entry, version, sha256, agreed_at, stopped FROM taken_playbooks WHERE user_id = ?').all(idFor(as)).map((r) => ({ ...r }));
const switches = (runner: EventStream) => runner.events.map((e) => e.data as Record<string, any>).filter((t) => t?.type === 'playbook-set');

/** Bob takes `packing` with `word` on its playbook; his workspace writes it as the trigger says and answers. */
async function taken(runner: EventStream, word: string): Promise<{ trigger: Record<string, any> }> {
  const after = runner.events.length;
  const res = await take({ playbook: word });
  expect(res.status, res.text).toBe(202);
  const trigger = await triggerOf(runner, 'library-take', after);
  expect((await draft(trigger.files, trigger.playbook?.text ?? null)).status).toBe(200);
  expect((await answer('bob', trigger.id, { widget: 'packing' })).status).toBe(200);
  await waitFor(() => (server().takes.waiting(idFor('bob')).length === 0 ? true : undefined));
  return { trigger };
}

describe('a take of an idea of the product\'s gallery that brings instructions for the assistant', () => {
  it('shows the page the text and its SHA-256, and takes it only with the yes to exactly that text', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const full = await world.api<LibraryEntryFull>('GET', `/api/library/${PACKING}`, { as: 'bob' });
    expect(full.body).toMatchObject({ playbook: true, instructions: { text: TEXT, sha256: SHA } });
    // Never a file of the tile's folder.
    expect(full.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json']);

    // Without a word on them, another text, a workspace token: nothing is taken.
    expect((await take({})).body.error.code).toBe('playbook_not_seen');
    expect((await take({ playbook: playbookSha(NEWER) })).body).toMatchObject({ error: { code: 'changed' }, entry: { instructions: { sha256: SHA } } });
    expect((await take({ playbook: 'yes' })).status).toBe(400);
    expect((await world.api('POST', `/api/library/${PACKING}/take`, { token: 'bob', body: { version: 1, playbook: SHA } })).status).toBe(403);
    expect(runner.events.some((e) => (e.data as { type?: string })?.type === 'library-take')).toBe(false);

    const { trigger } = await taken(runner, SHA);
    expect(trigger.playbook).toEqual({ text: TEXT, sha256: SHA });
    expect(trigger.files.map((f: { path: string }) => f.path)).toEqual(['index.html', 'widget.json']);
    expect(record()).toEqual([{ widget: 'packing', entry: PACKING, version: 1, sha256: SHA, agreed_at: expect.any(String), stopped: null }]);
    expect(await packing()).toMatchObject({ state: 'on', text: TEXT, sha256: SHA, taken: { entry: PACKING, version: 1, agreedAt: expect.any(String), edited: false, stopped: null, hidden: false } });

    // The builder changes it: the person's own now.
    expect((await draft(trigger.files, NEWER)).status).toBe(200);
    expect((await packing())!.taken).toMatchObject({ edited: true });
  });

  it('a builder\'s run reads the idea without their text and cannot take it: only the page\'s session says yes', async () => {
    await setUp();
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'bob', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'bob', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('bob');
    const sent = await world.api('POST', '/api/chat/messages', { as: 'bob', body: { text: 'Find me a packing list', conversation: 'builder' } });
    const run = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'agent-run' && t.run === sent.body.run.id));
    const headers = { authorization: `Bearer ${run.runToken}` };
    const read = await world.api<LibraryEntryFull>('GET', `/api/library/${PACKING}`, { headers });
    expect(read.status, read.text).toBe(200);
    expect(read.body.playbook).toBe(true);
    expect(read.text).not.toContain('Packing-mark-0710');
    for (const body of [{ version: 1, playbook: SHA }, { version: 1, playbook: 'no' }, { version: 1 }]) {
      expect((await world.api('POST', `/api/library/${PACKING}/take`, { headers, body })).body.error.code).toBe('token_not_allowed');
    }
    expect(runner.events.some((e) => (e.data as { type?: string })?.type === 'library-take')).toBe(false);
  });

  it('a draft that was on its way before the take, arriving after it, takes neither the record nor the kept text', async () => {
    await setUp();
    const runner = await world.runner('bob');
    await taken(runner, SHA);
    // The board as it was before the take: no tile packing yet.
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'bob', body: { commit: `abc${(1000 + ++commits).toString()}`, files: boardFiles() } })).status).toBe(200);
    expect(record()).toEqual([{ widget: 'packing', entry: PACKING, version: 1, sha256: SHA, agreed_at: expect.any(String), stopped: null }]);
  });

  it('with a no, the tile is taken without them and they are kept off, to be switched on with the same yes', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const { trigger } = await taken(runner, 'no');
    expect(trigger).not.toHaveProperty('playbook');
    expect(record()).toEqual([{ widget: 'packing', entry: PACKING, version: 1, sha256: SHA, agreed_at: null, stopped: null }]);
    expect(await packing()).toMatchObject({ state: 'off', pending: false, text: TEXT, sha256: SHA, taken: { agreedAt: null, edited: false } });
    // Nothing waits: the assistant runs as before.
    expect(server().playbooks.holds(idFor('bob'))).toBe(false);

    const after = runner.events.length;
    const on = await world.api('PUT', '/api/playbooks/packing', { as: 'bob', body: { on: true, sha: SHA } });
    expect(on.status, on.text).toBe(202);
    const set = await triggerOf(runner, 'playbook-set', after);
    expect(set).toMatchObject({ widget: 'packing', on: true, text: TEXT, sha256: SHA });
    expect((await draft(trigger.files, TEXT)).status).toBe(200);
    expect((await answer('bob', set.id)).status).toBe(200);
    await waitFor(async () => ((await packing())?.state === 'on' && !(await packing())?.pending ? true : undefined));
    expect(record()[0]).toMatchObject({ agreed_at: expect.any(String) });
  });

  it('a board on the hub, another gallery and the server\'s own library deliver none, and ask for no word on them', async () => {
    const other: GallerySetting = { id: galleryId('https://ideas.example.org/g'), url: 'https://ideas.example.org/g', host: 'ideas.example.org' };
    await setUp({ packing: idea('Packing list', 1, TEXT) }, [other]);
    // An idea of another gallery, as the hub would keep it after a fetch.
    const store = server().galleries.store;
    const kept = store.idea(PACKING)!;
    server()
      .db.prepare(`INSERT INTO gallery_ideas (gallery, name, source, version, digest, judged_by, entry, card, files, has_script, contacts, wants_secrets, project, size, bytes, judged_at)
        SELECT ?, name, 'fetch', version, digest, judged_by, entry, card, files, has_script, contacts, wants_secrets, project, size, bytes, judged_at FROM gallery_ideas WHERE gallery = 'product' AND name = 'packing'`)
      .run(other.id);
    const strangers = `gi_${other.id}_packing`;
    expect(store.idea(strangers)?.hasPlaybook).toBe(true);
    expect(kept.hasPlaybook).toBe(true);
    const full = await world.api<LibraryEntryFull>('GET', `/api/library/${strangers}`, { as: 'bob' });
    expect(full.body.playbook).toBe(true);
    expect(full.body).not.toHaveProperty('instructions');
    const runner = await world.runner('bob');
    const res = await take({}, 'bob', strangers);
    expect(res.status, res.text).toBe(202);
    const trigger = await triggerOf(runner, 'library-take');
    expect(trigger).not.toHaveProperty('playbook');
    expect(JSON.stringify(trigger)).not.toContain('Packing-mark-0710');
    expect((await answer('bob', trigger.id, { widget: 'packing' })).status).toBe(200);
    await waitFor(() => (server().takes.waiting(idFor('bob')).length === 0 ? true : undefined));
    expect(record()).toEqual([]);

    // The server's own library: an entry that holds playbook.md is taken without it.
    const copy = Object.entries(idea('Packing list', 1, TEXT)).filter(([p]) => p !== 'idea.json').map(([p, content]) => ({ path: p, content }));
    expect((await world.api('PUT', '/api/workspace/offers/packing', { token: 'alice', body: { commit: 'abc1234', files: copy, problems: [], hash: 'a'.repeat(64) } })).status).toBe(200);
    const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/packing', { as: 'alice' });
    const entry = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'packing', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(entry.status, entry.text).toBe(201);
    expect(entry.body).not.toHaveProperty('instructions');
    const after = runner.events.length;
    expect((await take({ playbook: SHA }, 'bob', entry.body.id)).status).toBe(202);
    const fromLibrary = await triggerOf(runner, 'library-take', after);
    expect(fromLibrary).not.toHaveProperty('playbook');

    // A board on the hub takes the product's idea as a tile without them, and needs no word on them.
    world.addUser('carol');
    server().accounts.moveWorkspace(idFor('carol'), 'hub');
    await seedHubBoard(world.hub.context, idFor('carol'), 'en');
    expect((await world.api<LibraryEntryFull>('GET', `/api/library/${PACKING}`, { as: 'carol' })).body).not.toHaveProperty('instructions');
    const onHub = await take({}, 'carol');
    expect(onHub.status, onHub.text).toBe(202);
    expect(onHub.body.outcome).toMatchObject({ ok: true, widget: 'packing' });
    expect(record('carol')).toEqual([]);
  });
});

describe('an update of a tile taken with its instructions', () => {
  async function newVersion(text: string | null): Promise<void> {
    writeGallery(buildDir, { packing: idea('Packing list', 2, text) });
    await server().galleries.loadBuild();
    expect(server().galleries.store.idea(PACKING)?.version).toBe(2);
  }

  async function preview(runner: EventStream, files: { path: string; content: string }[]): Promise<TileUpdate> {
    const after = runner.events.length;
    const [shown] = await Promise.all([
      world.api<TileUpdate>('GET', '/api/library/updates/packing', { as: 'bob' }),
      triggerOf(runner, 'library-update-check', after).then((check) => answer('bob', check.id, { tile: tileFacts(files) })),
    ]);
    expect(shown.status, shown.text).toBe(200);
    return shown.body;
  }

  it('shows the change with the text in force, asks again, and writes the new text only with the yes to it and the file shown', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const { trigger } = await taken(runner, SHA);
    await newVersion(NEWER);
    const shown = await preview(runner, trigger.files);
    expect(shown.playbook).toEqual({ change: 'changed', before: TEXT, after: NEWER, editedByBuilder: false, reask: false, asked: true, sha: playbookSha(NEWER), base: SHA });
    const yes = (body: Record<string, unknown>) => world.api('POST', '/api/library/updates/packing', { as: 'bob', body: { hash: shown.hash, base: shown.base, ...body } });
    expect((await yes({})).body.error.code).toBe('playbook_not_seen');
    expect((await yes({ playbook: playbookSha(NEWER) })).body.error.code).toBe('playbook_not_seen');
    expect((await yes({ playbook: SHA, playbookBase: SHA })).body.error.code).toBe('changed');
    const after = runner.events.length;
    expect((await yes({ playbook: playbookSha(NEWER), playbookBase: SHA })).status).toBe(202);
    const update = await triggerOf(runner, 'library-update', after);
    expect(update).toMatchObject({ playbook: { text: NEWER, sha256: playbookSha(NEWER) }, playbookBase: SHA });
    expect((await draft(update.files, NEWER)).status).toBe(200);
    expect((await answer('bob', update.id)).status).toBe(200);
    await waitFor(() => (record()[0]?.version === 2 ? true : undefined));
    expect(record()).toEqual([{ widget: 'packing', entry: PACKING, version: 2, sha256: playbookSha(NEWER), agreed_at: expect.any(String), stopped: null }]);
  });

  it('a no takes the update and keeps the new text off; a version without them takes the gallery\'s text out', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const { trigger } = await taken(runner, SHA);
    await newVersion(NEWER);
    const shown = await preview(runner, trigger.files);
    const after = runner.events.length;
    expect((await world.api('POST', '/api/library/updates/packing', { as: 'bob', body: { hash: shown.hash, base: shown.base, playbook: 'no', playbookBase: SHA } })).status).toBe(202);
    const update = await triggerOf(runner, 'library-update', after);
    expect(update).toMatchObject({ playbook: null, playbookBase: SHA });
    expect((await draft(update.files, null)).status).toBe(200);
    expect((await answer('bob', update.id)).status).toBe(200);
    await waitFor(async () => ((await packing())?.state === 'off' ? true : undefined));
    expect(await packing()).toMatchObject({ state: 'off', text: NEWER, taken: { version: 2, agreedAt: null } });

    // Version 3 has none: the gallery's text goes with it, without a question.
    writeGallery(buildDir, { packing: idea('Packing list', 3, null) });
    await server().galleries.loadBuild();
    const three = await preview(runner, update.files);
    expect(three.playbook).toMatchObject({ change: 'removed', before: NEWER, after: null, asked: false, base: null });
    const later = runner.events.length;
    expect((await world.api('POST', '/api/library/updates/packing', { as: 'bob', body: { hash: three.hash, base: three.base, playbookBase: null } })).status).toBe(202);
    const removing = await triggerOf(runner, 'library-update', later);
    expect(removing).toMatchObject({ playbook: null, playbookBase: null });
    expect((await answer('bob', removing.id)).status).toBe(200);
    await waitFor(() => (record().length === 0 ? true : undefined));
    expect(await packing()).toBeUndefined();
  });
});

describe('an idea the gallery no longer lists, or an administrator hides', () => {
  it('dropped: switched off in every workspace that took them, with a notice; the person may switch them on again', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const { trigger } = await taken(runner, SHA);
    const shell = await world.shell('bob');
    const before = switches(runner).length;
    // The build no longer has it: the hub's look at its galleries switches the instructions off.
    writeGallery(buildDir, {});
    await server().galleries.loadBuild();
    const off = await waitFor(() => switches(runner).slice(before).find((t) => t.on === false));
    expect(off).toMatchObject({ widget: 'packing', on: false });
    // While it is under way, the assistant starts no run.
    expect(server().playbooks.holds(idFor('bob'))).toBe(true);
    expect((await draft(trigger.files, null)).status).toBe(200);
    expect((await answer('bob', off.id)).status).toBe(200);
    await waitFor(async () => ((await packing())?.pending === false ? true : undefined));
    expect(await packing()).toMatchObject({ state: 'off', text: TEXT, taken: { stopped: 'dropped', hidden: false } });
    const said = shell.events.findIndex((e) => e.event === 'playbooks');
    expect(said).toBeGreaterThanOrEqual(0);
    // The page asks for its notices once the hub has written down what it switched off.
    expect(shell.events.slice(said).some((e) => e.event === 'notices')).toBe(true);
    const notices = await world.api<NoticesResponse>('GET', '/api/notices', { as: 'bob' });
    expect(notices.body.notices.find((n) => n.kind === 'playbook-stopped')).toMatchObject({ group: 'new', tile: { widget: 'packing' }, why: 'dropped' });
    // A sweep again does nothing more.
    await server().playbooks.sweep();
    expect(switches(runner).slice(before).length).toBe(1);
    const on = await world.api('PUT', '/api/playbooks/packing', { as: 'bob', body: { on: true, sha: SHA } });
    expect(on.status, on.text).toBe(202);
  });

  it('hidden: switched off, and refused to be switched on while it is hidden', async () => {
    await setUp();
    const runner = await world.runner('bob');
    const { trigger } = await taken(runner, SHA);
    const before = switches(runner).length;
    const errors: string[] = [];
    expect(runAdmin(['library', 'remove', PACKING], world.hub.config, { out: () => {}, err: (line) => errors.push(line) })).toBe(0);
    await server().playbooks.sweep();
    const off = await waitFor(() => switches(runner).slice(before).find((t) => t.on === false));
    expect((await draft(trigger.files, null)).status).toBe(200);
    expect((await answer('bob', off.id)).status).toBe(200);
    await waitFor(async () => ((await packing())?.pending === false ? true : undefined));
    expect(await packing()).toMatchObject({ state: 'off', taken: { stopped: 'hidden', hidden: true } });
    const on = await world.api('PUT', '/api/playbooks/packing', { as: 'bob', body: { on: true, sha: SHA } });
    expect(on.status).toBe(409);
    expect(on.body.error.code).toBe('playbook_hidden');
    // Shown again: they may be switched on.
    expect(runAdmin(['library', 'restore', PACKING], world.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    expect((await world.api('PUT', '/api/playbooks/packing', { as: 'bob', body: { on: true, sha: SHA } })).status).toBe(202);
  });

  it('an offline workspace gets the switch off when it is back, before any run', async () => {
    await setUp();
    let runner = await world.runner('bob');
    await taken(runner, SHA);
    runner.close();
    await waitFor(() => (server().triggers.isOnline(idFor('bob')) ? undefined : true));
    writeGallery(buildDir, {});
    await server().galleries.loadBuild();
    await waitFor(() => (server().playbooks.holds(idFor('bob')) ? true : undefined));
    expect(await packing()).toMatchObject({ state: 'off', pending: true });
    runner = await world.runner('bob');
    const off = await waitFor(() => switches(runner).find((t) => t.on === false));
    expect(off).toMatchObject({ widget: 'packing' });
  });
});
