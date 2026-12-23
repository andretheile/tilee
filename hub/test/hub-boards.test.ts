// A board that lives on the hub: who writes it and its hand-over to a workspace, one writer at a time,
// what a take may bring, bounds, history, one set of rules with the runner, and a new account's board.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { sessionCookieName } from '../src/auth.ts';
import { HUB_EDITS_PER_MINUTE, boardCameToHub, removeFromHubBoard, seedHubBoard } from '../src/hub-board.ts';
import { HUB_HISTORY_MAX } from '../src/hub-history.ts';
import type { JudgedCopy } from '../src/library-check.ts';
import { formatJson } from '@tilee/rules/board-rules';
import { DEFAULT_THEME } from '../src/shared/theme.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
let mailWorld: MailWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
  await mailWorld?.close();
  mailWorld = null;
});
afterAll(removeTempDirs);

const server = (w: World) => w.hub.context.server!;

/** As `DELETE /api/me/workspace/token` does: the token goes, the mode moves, and the board comes to the hub. */
async function disconnect(w: World, handle: string): Promise<void> {
  server(w).accounts.revokeWorkspaceToken(idFor(handle));
  await boardCameToHub(w.hub.context, idFor(handle), server(w).accounts.moveWorkspace(idFor(handle), 'hub'));
}

async function hubAccount(w: World, handle: string): Promise<void> {
  w.addUser(handle);
  server(w).accounts.setWorkspaceMode(idFor(handle), 'hub');
  await seedHubBoard(w.hub.context, idFor(handle), 'en');
}

const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };

async function upload(w: World, handle: string, kind: 'draft' | 'published', files: Record<string, string>, headers: Record<string, string> = {}) {
  return w.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files }, headers });
}

const stored = (w: World, handle: string, view: string, rel: string) => fs.readFileSync(path.join(w.dataDir, 'users', idFor(handle), 'snapshots', view, ...rel.split('/')), 'utf8');

const starterVersion = async (w: World, handle: string, id: string) => (await w.api('GET', `/api/library/${id}?lang=en`, { as: handle })).body.version as number;

/** The person takes the gallery's to-do list onto their board on the hub, as the page does: its tile, and no data. */
async function takeTodo(w: World, handle: string): Promise<void> {
  const taken = await w.api('POST', '/api/library/st_todo/take?lang=en', { as: handle, body: { version: await starterVersion(w, handle, 'st_todo'), place: true } });
  expect(taken.status, taken.text).toBe(202);
  expect(taken.body.widget).toBe('todo');
}

/** An entry of mallory's, stored as the offer's check would never let it be (an older entry, or a gap of the check). */
function storedEntry(w: World, widgetJson: Record<string, unknown>, extra: { hasScript?: boolean; files?: { path: string; content: string }[] } = {}) {
  w.addUser('mallory');
  const files = extra.files ?? [
    { path: 'index.html', content: '<!doctype html><p>reader</p>' },
    { path: 'widget.json', content: JSON.stringify(widgetJson) },
    { path: 'example.json', content: '{"a":1}' },
  ];
  const copy: JudgedCopy = {
    files,
    manifest: null,
    project: null,
    projectName: null,
    example: { a: 1 },
    title: 'Reader',
    description: '',
    contacts: [],
    wantsSecrets: [],
    hasScript: extra.hasScript ?? false,
    size: 100,
    shown: 'x'.repeat(64),
    problems: [],
  };
  return server(w).library.offer(idFor('mallory'), 'reader', copy, '1', idFor('mallory'));
}

describe('who writes, and the board handed to a workspace', () => {
  it('a hub account with a token of any kind is no board the hub edits; the edit goes to the workspace (409 offline)', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    world.tokenFor('alice'); // a token made as `hub admin workspace-token` makes one, mode still `hub`
    const edit = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('workspace_offline');
    expect(stored(world, 'alice', 'draft', 'theme.json')).not.toContain('#2f9e44');
  });

  it('`hub admin workspace-token` for a hub account makes it managed and marks the board for the hand-over', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const out: string[] = [];
    const err: string[] = [];
    expect(runAdmin(['workspace-token', 'alice'], world.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) })).toBe(0);
    expect(server(world).accounts.user(idFor('alice'))?.workspaceMode).toBe('provisioned');
    expect(server(world).accounts.boardHandover(idFor('alice'))).toMatch(/^[0-9a-f]{40}$/);
    expect(err.join(' ')).toContain('managed now');
  });

  it('re-pairing a workspace that has a repository: its upload is refused until it names the hand-over, which holds the hub edits', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const w = mailWorld;
    await w.person('alice');
    const alice = await w.signedIn('alice');
    w.hub.context.server!.accounts.setWorkspaceMode(idFor('alice'), 'hub');
    await seedHubBoard(w.hub.context, idFor('alice'), 'en');
    const first = await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD });
    expect(first.status).toBe(201);
    const repo = {
      'board.json': JSON.stringify({ version: 1, title: 'Repo board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
      'theme.json': JSON.stringify({ version: 1, mode: 'light', accent: '#ff0000' }),
      'widgets/todo/index.html': '<!doctype html><p>todo from the repo</p>',
      'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo' }),
    };
    const put = (token: string, kind: string, headers: Record<string, string> = {}) =>
      w.request('PUT', `/api/workspace/snapshot/${kind}`, { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ commit: 'abc1234', files: repo }) });
    const handover1 = (await (await w.request('GET', '/api/workspace/handover', { headers: { authorization: `Bearer ${first.body.token}` } })).json()) as { handover: { id: string; files: Record<string, string> } };
    // The workspace takes the board over: its published view holds the hand-over (and the repository's own files).
    const took = { ...repo, ...handover1.handover.files };
    const putFiles = (token: string, kind: string, files: Record<string, string>, headers: Record<string, string> = {}) =>
      w.request('PUT', `/api/workspace/snapshot/${kind}`, { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ commit: 'abc1234', files }) });
    expect((await putFiles(first.body.token, 'draft', took, { 'x-board-handover': handover1.handover.id })).status).toBe(200);
    expect((await putFiles(first.body.token, 'published', took, { 'x-board-handover': handover1.handover.id })).status).toBe(200);
    expect(w.hub.context.server!.accounts.boardHandover(idFor('alice'))).toBeNull();

    // Disconnected for good: the board comes to the hub, and is edited there for a week.
    expect((await alice.api('DELETE', '/api/me/workspace/token', { password: PASSWORD })).body.mode).toBe('hub');
    expect((await alice.api('PUT', '/api/theme', THEME)).status).toBe(202);
    const take = await alice.api('POST', '/api/library/st_shopping/take?lang=en', { version: (await alice.api('GET', '/api/library/st_shopping?lang=en')).body.version, place: true });
    expect(take.status).toBe(202);

    // The same laptop paired again: its repository's upload is refused, and nothing is replaced.
    const again = await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD });
    expect(again.status).toBe(201);
    const refused = await put(again.body.token, 'draft');
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('handover_pending');
    expect((await alice.api('GET', '/api/board')).body.theme.accent).toBe('#2f9e44');

    // What it takes over holds the hub's edits; once it has uploaded with the hand-over, the mark goes.
    const got = (await (await w.request('GET', '/api/workspace/handover', { headers: { authorization: `Bearer ${again.body.token}` } })).json()) as { handover: { id: string; files: Record<string, string> } };
    expect(JSON.parse(got.handover.files['theme.json']!).accent).toBe('#2f9e44');
    expect(got.handover.files['widgets/shopping/widget.json']).toBeDefined();
    // The repository with the hand-over committed on top: its published view holds every handed-over file.
    const accepted = await putFiles(again.body.token, 'published', { ...repo, ...got.handover.files }, { 'x-board-handover': got.handover.id });
    expect(accepted.status).toBe(200);
    expect(w.hub.context.server!.accounts.boardHandover(idFor('alice'))).toBeNull();
    expect((await (await w.request('GET', '/api/workspace/handover', { headers: { authorization: `Bearer ${again.body.token}` } })).json())).toEqual({ handover: null });
    expect((await alice.api('GET', '/api/board')).body.theme.accent).toBe('#2f9e44');
  });

  it('a managed workspace asked for from the hub is marked for the hand-over too', async () => {
    const { tempDir } = await import('./helpers.ts');
    const socket = path.join(await tempDir('prov-sock'), 'hub.sock');
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'hybrid', maxWorkspaces: 2, provisionerSocket: socket } });
    await mailWorld.person('alice');
    const alice = await mailWorld.signedIn('alice');
    mailWorld.hub.context.server!.accounts.setWorkspaceMode(idFor('alice'), 'hub');
    expect((await alice.api('POST', '/api/me/workspace/request-managed', {})).status).toBe(202);
    expect(mailWorld.hub.context.server!.accounts.boardHandover(idFor('alice'))).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('one writer at a time', () => {
  it('a theme and a layout edit at the same time both stay', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    await takeTodo(world, 'alice');
    for (let i = 0; i < 5; i++) {
      const accent = `#00000${i}`;
      const [theme, layout] = await Promise.all([
        world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, accent } }),
        world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ widget: 'todo', x: i, y: 0, w: 4, h: 5 }] } }),
      ]);
      expect(theme.status).toBe(202);
      expect(layout.status).toBe(202);
      const board = await world.api('GET', '/api/board?view=draft', { as: 'alice' });
      expect(board.body.theme.accent).toBe(accent);
      expect(board.body.board.pinned[0]?.x).toBe(i);
    }
  });

  it('takes at the same time: one is taken, the others are answered take_pending, and every 202 is a copy', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const version = await starterVersion(world, 'alice', 'st_shopping');
    const takes = await Promise.all(Array.from({ length: 5 }, () => world!.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version, place: true } })));
    const ok = takes.filter((t) => t.status === 202);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const t of takes.filter((t) => t.status !== 202)) expect(t.body.error.code).toBe('take_pending');
    const board = await world.api('GET', '/api/board?view=draft', { as: 'alice' });
    expect(Object.keys(board.body.widgets).filter((n) => n.startsWith('shopping')).sort()).toEqual(ok.map((t) => t.body.widget).sort());
    // Each take counted toward the hour's 60 before its work: as many as were let through.
    expect(server(world).library.takesSince(idFor('alice'), 3_600_000)).toBe(ok.length);
  });
});

describe('the board that comes from a workspace', () => {
  it('the hub goes on from the published view; the draft is set to it, and no hub edit publishes what was not committed', async () => {
    world = await createWorld();
    world.addUser('alice');
    server(world).accounts.setWorkspaceMode(idFor('alice'), 'byo');
    const published = {
      'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] }),
      'theme.json': JSON.stringify({ version: 1, mode: 'light' }),
      'widgets/notes/index.html': '<!doctype html><p>notes v1</p>',
      'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
    };
    const draft = {
      ...published,
      'widgets/notes/index.html': '<!doctype html><p>notes v2, half built</p>',
      'widgets/wip/index.html': '<!doctype html><p>work in progress</p>',
      'widgets/wip/widget.json': JSON.stringify({ version: 1, title: 'WIP' }),
    };
    expect((await upload(world, 'alice', 'published', published)).status).toBe(200);
    expect((await upload(world, 'alice', 'draft', draft)).status).toBe(200);
    // DELETE /api/me/workspace/token does these three.
    await disconnect(world, 'alice');
    expect((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip).toBeUndefined();
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    for (const view of ['published', 'draft']) {
      expect((await world.api('GET', `/api/board?view=${view}`, { as: 'alice' })).body.widgets.wip).toBeUndefined();
      expect(stored(world, 'alice', view, 'widgets/notes/index.html')).toContain('notes v1');
    }
    // The page shows the hub's own states, nothing of the repository's.
    const history = await world.api('GET', '/api/history', { as: 'alice' });
    expect(history.body.commits.map((c: { message: string }) => c.message)).toEqual(['Change the look of the board', 'The board as it was published by the workspace']);
  });
});

describe('what a take into a board on the hub may bring', () => {
  it('an entry whose widget.json declares queries or jobs is refused before anything is written', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const entry = storedEntry(world, { version: 1, title: 'Reader', queries: { all: { sql: 'select * from notes' } }, jobs: { j: { command: './x' } } });
    const take = await world.api('POST', `/api/library/${entry.id}/take`, { as: 'alice', body: { version: entry.version, place: true } });
    expect(take.status).toBe(422);
    expect(take.body.error.code).toBe('entry_refused');
    expect(take.body.error.message).toContain('declares queries');
    expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots', 'draft', 'widgets', 'reader'))).toBe(false);
  });

  it('an entry whose widget.json names a project is refused before anything is written', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const entry = storedEntry(world, { version: 1, title: 'Runs', project: 'coach' });
    const take = await world.api('POST', `/api/library/${entry.id}/take`, { as: 'alice', body: { version: entry.version, place: true } });
    expect(take.status).toBe(422);
    expect(take.body.error.code).toBe('entry_refused');
    expect(take.body.error.message).toContain('names a project');
    expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots', 'draft', 'widgets', 'runs'))).toBe(false);
  });

  it('the hand-over leaves out a tile the hub took that declares queries, and keeps the account\'s own whatever its `from`', async () => {
    world = await createWorld();
    world.addUser('alice');
    server(world).accounts.setWorkspaceMode(idFor('alice'), 'byo');
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    const files = {
      'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/mine/index.html': '<p>mine</p>',
      'widgets/mine/widget.json': JSON.stringify({ version: 1, title: 'Mine', queries: { q: { sql: 'select 1' } }, from }),
      'widgets/theirs/index.html': '<p>theirs</p>',
      'widgets/theirs/widget.json': JSON.stringify({ version: 1, title: 'Theirs', queries: { q: { sql: 'select 1' } }, from }),
    };
    expect((await upload(world, 'alice', 'published', files)).status).toBe(200);
    expect((await upload(world, 'alice', 'draft', files)).status).toBe(200);
    // Noted as taken directly, past the take's check, which the hand-over makes again: the hub took `theirs`.
    await server(world).hubBoards.history.noteTaken(idFor('alice'), 'theirs', { entry: 'le_abcdefghijkl', html: files['widgets/theirs/index.html'], manifest: files['widgets/theirs/widget.json'] });
    server(world).accounts.markBoardHandover(idFor('alice'));
    const got = await world.api('GET', '/api/workspace/handover', { token: 'alice' });
    expect(got.body.handover.fromOthers).toEqual(['theirs']);
    expect(Object.keys(got.body.handover.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/mine/index.html', 'widgets/mine/widget.json']);
    expect(got.body.handover.left.theirs).toContain('declares queries');
  });
});

describe('bounds', () => {
  it('the snapshot check of a hub edit runs in a worker, and an edit that changes nothing writes nothing', async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.hub.context.workers.start();
    await hubAccount(world, 'alice');
    const before = world.hub.context.workers.stats().snapshot;
    const first = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(first.status).toBe(202);
    expect(first.body.revision).toMatch(/^[0-9a-f]{40}$/);
    const after = world.hub.context.workers.stats().snapshot;
    expect(after.done).toBeGreaterThan(before.done);
    expect(after.onLoop).toBe(before.onLoop);
    const mtime = fs.statSync(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots', 'published')).mtimeMs;
    const same = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(same.status).toBe(202);
    expect(same.body.revision).toBeNull();
    expect(same.body.outcome.ok).toBe(true);
    expect(fs.statSync(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots', 'published')).mtimeMs).toBe(mtime);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.commits).toHaveLength(2);
  });

  it(`an account has ${HUB_EDITS_PER_MINUTE} edits of its board on the hub a minute, all paths together`, async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    for (let i = 0; i < HUB_EDITS_PER_MINUTE; i++) {
      const res = await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: i % 20 } });
      expect(res.status, `edit ${i + 1}`).toBe(202);
    }
    const refused = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [] } });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('too_many_requests');
  });

  it('the hand-over is answered only while the mark is set, and limited as the uploads are', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    world.tokenFor('alice');
    expect((await world.api('GET', '/api/workspace/handover', { token: 'alice' })).body).toEqual({ handover: null });
    for (let i = 1; i < 60; i++) expect((await world.api('GET', '/api/workspace/handover', { token: 'alice' })).status).toBe(200);
    const refused = await world.api('GET', '/api/workspace/handover', { token: 'alice' });
    expect(refused.status).toBe(429);
  });
});

describe('history, going back, and removing a tile', () => {
  it('keeps the last 20 states, shows them, and goes back to one as a new state', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    for (let i = 0; i < HUB_HISTORY_MAX + 3; i++) expect((await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: i } })).status).toBe(202);
    const history = await world.api('GET', '/api/history', { as: 'alice' });
    expect(history.body.commits).toHaveLength(HUB_HISTORY_MAX);
    const older = history.body.commits[5];
    expect(older.message).toBe('Change the look of the board');
    const restored = await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: older.sha.slice(0, 7) } });
    expect(restored.status).toBe(202);
    expect(restored.body.outcome).toMatchObject({ type: 'restore', ok: true, sha: older.sha });
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme.radius).toBe(HUB_HISTORY_MAX + 3 - 1 - 5);
    const now = await world.api('GET', '/api/history', { as: 'alice' });
    expect(now.body.commits[0].message).toMatch(/^Restore the board from \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC \([0-9a-f]{7}\)$/);
    // The blobs of states that went are gone with them.
    const blobs = fs.readdirSync(path.join(world.dataDir, 'users', idFor('alice'), 'hub-history', 'blobs'));
    expect(blobs.length).toBeLessThanOrEqual(HUB_HISTORY_MAX + 4);
  });

  it('removes a tile: its folder goes, its data stays 7 days, and "Bring back" puts it and its tile back', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    await takeTodo(world, 'alice');
    expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body.data).toBeNull();
    expect((await world.api('PUT', '/api/data/todo', { as: 'alice', body: { items: [{ id: 'a', text: 'Milk', done: false }] } })).status).toBe(200);
    const removed = await world.api('DELETE', '/api/widgets/todo', { as: 'alice' });
    expect(removed.status).toBe(202);
    expect(removed.body.outcome).toMatchObject({ type: 'board-edit', edit: 'remove', widget: 'todo', ok: true });
    for (const view of ['draft', 'published']) {
      const board = await world.api('GET', `/api/board?view=${view}`, { as: 'alice' });
      expect(board.body.widgets.todo).toBeUndefined();
      expect(board.body.board.pinned).toEqual([]);
    }
    expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body.data).not.toBeNull();
    const history = await world.api('GET', '/api/history', { as: 'alice' });
    expect(history.body.removedWidgets.todo).toMatchObject({ removed: history.body.commits[0].sha, title: 'To-do' });
    // Named in the account's language: a starter's widget.json holds both.
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.removedWidgets.todo.title).toBe('Aufgaben');
    expect((await world.api('GET', '/api/widgets/todo/history', { as: 'alice' })).body.title).toBe('Aufgaben');
    const back = await world.api('POST', '/api/widgets/todo/history/restore', { as: 'alice', body: { sha: history.body.removedWidgets.todo.removed } });
    expect(back.status).toBe(202);
    const board = await world.api('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets.todo).toBeDefined();
    expect(board.body.board.pinned.map((p: { widget: string }) => p.widget)).toEqual(['todo']);
    const widget = await world.api('GET', '/api/widgets/todo/history', { as: 'alice' });
    expect(widget.body.commits.map((c: { message: string }) => c.message.split(' ')[0])).toEqual(['Restore', 'Remove', 'Add']);
  });

  it('a board with 200 widgets can take again once one is removed; a workspace\'s board removes nothing on the hub', async () => {
    world = await createWorld();
    world.addUser('alice');
    server(world).accounts.setWorkspaceMode(idFor('alice'), 'byo');
    const files: Record<string, string> = { 'board.json': JSON.stringify({ version: 1, title: 'Full', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) };
    for (let i = 0; i < 200; i++) {
      files[`widgets/w${i}/index.html`] = '<p>x</p>';
      files[`widgets/w${i}/widget.json`] = JSON.stringify({ version: 1, title: `W ${i}` });
    }
    expect((await upload(world, 'alice', 'draft', files)).status).toBe(200);
    expect((await upload(world, 'alice', 'published', files)).status).toBe(200);
    const workspaceBoard = await world.api('DELETE', '/api/widgets/w0', { as: 'alice' });
    expect(workspaceBoard.status).toBe(409);
    expect(workspaceBoard.body.error.code).toBe('workspace_board');
    await disconnect(world, 'alice');
    const version = await starterVersion(world, 'alice', 'st_shopping');
    expect((await world.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version } })).status).toBe(413);
    expect((await world.api('DELETE', '/api/widgets/w7', { as: 'alice' })).status).toBe(202);
    const take = await world.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version } });
    expect(take.status).toBe(202);
    expect(take.body.widget).toBe('shopping');
  });
});

describe('one set of rules for the hub and the runner', () => {
  it('a take keeps tiles of board.json that are not whole x/y/w/h objects, as the runner does', async () => {
    world = await createWorld();
    world.addUser('alice');
    server(world).accounts.setWorkspaceMode(idFor('alice'), 'byo');
    const board = {
      version: 1,
      title: 'Mine',
      pinned: [
        { widget: 'todo', x: 0, y: 0, w: 4, h: 3 },
        { widget: 'notes', x: 4, y: 0, w: 4 },
        { widget: 'notes2', x: 8, y: 0, w: 4, h: '3' },
      ],
    };
    const files = {
      'board.json': JSON.stringify(board),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/todo/index.html': '<p>t</p>',
      'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo' }),
      'widgets/notes/index.html': '<p>n</p>',
      'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
      'widgets/notes2/index.html': '<p>n</p>',
      'widgets/notes2/widget.json': JSON.stringify({ version: 1, title: 'Notes 2' }),
    };
    expect((await upload(world, 'alice', 'draft', files)).status).toBe(200);
    expect((await upload(world, 'alice', 'published', files)).status).toBe(200);
    await disconnect(world, 'alice');
    const take = await world.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version: await starterVersion(world, 'alice', 'st_shopping'), place: true } });
    expect(take.status).toBe(202);
    const after = stored(world, 'alice', 'draft', 'board.json');
    expect(JSON.parse(after).pinned.map((p: { widget: string }) => p.widget)).toEqual(['todo', 'notes', 'notes2', 'shopping']);
    // Written in the runner's format, so that the first commit after the hand-over does not re-indent it.
    expect(after).toBe(formatJson(JSON.parse(after)));
  });

  it('a layout edit on a board.json that does not parse is not saved, and the file stays as it was', async () => {
    world = await createWorld();
    world.addUser('alice');
    server(world).accounts.setWorkspaceMode(idFor('alice'), 'byo');
    const broken = '{ "version": 1, "title": "Our family board", "pinned": [ { "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 3 } ], }';
    const files = { 'board.json': broken, 'theme.json': JSON.stringify({ version: 1 }), 'widgets/todo/index.html': '<p>t</p>', 'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo' }) };
    expect((await upload(world, 'alice', 'draft', files)).status).toBe(200);
    expect((await upload(world, 'alice', 'published', files)).status).toBe(200);
    await disconnect(world, 'alice');
    const edit = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ widget: 'todo', x: 1, y: 0, w: 4, h: 3 }] } });
    expect(edit.status).toBe(202);
    expect(edit.body.outcome).toMatchObject({ ok: false, messageSaid: { code: 'hubboard.unreadable' } });
    expect(edit.body.revision).toBeNull();
    expect(stored(world, 'alice', 'draft', 'board.json')).toBe(broken);
    expect(stored(world, 'alice', 'published', 'board.json')).toBe(broken);
  });
});

describe('an existing account\'s empty workspace starts from the template', () => {
  it('a workspace the server made, with no mark, is handed nothing; one that came from the hub is', async () => {
    world = await createWorld();
    world.addUser('anna'); // provisioned: its workspace is one the server made
    const files = { 'board.json': JSON.stringify({ version: 1, title: 'Anna', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) };
    expect((await upload(world, 'anna', 'draft', files)).status).toBe(200);
    expect((await world.api('GET', '/api/workspace/handover', { token: 'anna' })).body).toEqual({ handover: null });
    // A session gets nothing at all of it.
    expect((await world.api('GET', '/api/workspace/handover', { as: 'anna' })).status).toBe(403);
  });
});

describe('the look a new board starts with', () => {
  it('is the standard look written out, as the workspace template\'s theme.json has it', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const template = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workspace-template', 'theme.json'), 'utf8');
    expect(template).toBe(formatJson(DEFAULT_THEME));
    for (const view of ['draft', 'published']) expect(stored(world, 'alice', view, 'theme.json')).toBe(template);
  });
});

describe('starters, late edits, a first board that fails, and scripts', () => {
  it('a new board has no tile and no data: the person takes what they want', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const board = await world.api('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets).toEqual({});
    expect(board.body.board.pinned).toEqual([]);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.commits.map((c: { message: string }) => c.message)).toEqual(['Initial board']);
  });

  it('an edit whose session ended while it waited is not written', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    await takeTodo(world, 'alice');
    const accounts = server(world).accounts;
    const session = accounts.createSession(idFor('alice'));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    // Something of the account's queue is going: the edit waits behind it.
    void server(world).hubBoards.serial(idFor('alice'), () => gate);
    const edit = world.api('PUT', '/api/theme', { headers: { cookie: `${sessionCookieName(world.hub.config)}=${session}` }, body: THEME });
    await new Promise((r) => setTimeout(r, 50));
    accounts.deleteSession(session);
    open();
    const answer = await edit;
    expect(answer.status).toBe(401);
    expect(stored(world, 'alice', 'draft', 'theme.json')).not.toContain('#2f9e44');
    // The same at the function, for every path of an edit.
    const removal = await removeFromHubBoard(world.hub.context, idFor('alice'), 'todo', () => false);
    expect(removal.kind).toBe('ended');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.todo).toBeDefined();
  });

  it('a first board that cannot be made leaves the new account its session, and its first edit makes an empty board', async () => {
    mailWorld = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const w = mailWorld;
    // The account's folder cannot be made: every folder under it is refused while the account is made.
    // (A file in its place does not stop it, as what stands there is moved aside first. The
    // refusal is injected, as a read-only folder does not hold for a suite that runs as root.)
    const carol = path.join(w.dataDir, 'users', idFor('carol'));
    const refused = Object.assign(new Error('EACCES: permission denied (injected)'), { code: 'EACCES' });
    const realMkdir = fsp.mkdir;
    const mkdir = vi.spyOn(fsp, 'mkdir').mockImplementation(((dir: fs.PathLike, options?: fs.MakeDirectoryOptions) =>
      String(dir).startsWith(carol) ? Promise.reject(refused) : realMkdir(dir, options)) as typeof fsp.mkdir);
    const browser = w.browser();
    try {
      expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address: 'carol@example.org', language: 'en' })).status).toBe(202);
      const { codeIn } = await import('./mail-world.ts');
      const code = codeIn((await w.mailsTo('carol@example.org')).at(-1));
      expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
      const created = await browser.api('POST', '/api/signup', { handle: 'carol', name: 'Carol', password: PASSWORD, language: 'en' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect((await browser.api('GET', '/api/me')).status).toBe(200);
      expect(mkdir.mock.calls.some(([dir]) => String(dir).startsWith(carol))).toBe(true);
    } finally {
      mkdir.mockRestore();
    }
    expect((await browser.api('PUT', '/api/theme', THEME)).status).toBe(202);
    expect((await browser.api('GET', '/api/board')).body.board.pinned).toEqual([]);
  });

  it('a person whose board is on the hub is told that a script needs a workspace before being shown another\'s script', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const entry = storedEntry(
      world,
      { version: 1, title: 'Reader', refresh: { command: './refresh.mjs', every: '1h' } },
      {
        hasScript: true,
        files: [
          { path: 'index.html', content: '<p>r</p>' },
          { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Reader', refresh: { command: './refresh.mjs', every: '1h' } }) },
          { path: 'refresh.mjs', content: 'console.log(1)' },
          { path: 'example.json', content: '{}' },
        ],
      },
    );
    const take = await world.api('POST', `/api/library/${entry.id}/take`, { as: 'alice', body: { version: entry.version } });
    expect(take.status).toBe(409);
    expect(take.body.error.code).toBe('needs_workspace');
  });
});
