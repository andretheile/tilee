// A board that lives on the hub: who writes it and its hand-over to a workspace, one writer at a time,
// what a take may bring, bounds, history, one set of rules with the runner, and a new account's board.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatJson } from '../../../rules/board-rules.ts';
import { handover, hubPerson, olderEntry, ownWorkspace, pair, placeOf, putView, storedFile, take, tryTake, unpair, wasTaken, workspaceOf } from '../support/hub-board.ts';
import { codeIn, createMailWorld, PASSWORD, type MailWorld } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { heldBody } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

const HUB_EDITS_PER_MINUTE = 60;
const DEFAULT_THEME = { version: 1, mode: 'light', style: 'day', fontSize: 'medium', density: 'comfortable', background: { kind: 'gradient', preset: 'mist' }, tileOpacity: 1 };

/** How many states the history of a board on the hub keeps. */
const HUB_HISTORY_MAX = 20;

let world: World | null = null;
let mailWorld: MailWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
  await mailWorld?.close();
  mailWorld = null;
});

/** A server where people connect a computer of their own. */
const server = () => createWorld({ env: { WORKSPACE_MODE: 'byo' } });

const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };

describe('who writes, and the board handed to a workspace', () => {
  it('once a workspace is connected, an edit goes to it (409 offline), and the server changes nothing itself', async () => {
    world = await server();
    await hubPerson(world, 'alice');
    await pair(world, 'alice');
    const edit = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('workspace_offline');
    expect(storedFile(world, 'alice', 'draft', 'theme.json')).not.toContain('#2f9e44');
  });

  it('`hub admin workspace-token` for an account on the server says that it is managed now', async () => {
    world = await createWorld({ env: { WORKSPACE_MODE: 'hybrid' } });
    await hubPerson(world, 'alice');
    const { code, err } = await world.tryAdmin('workspace-token', 'alice');
    expect(code).toBe(0);
    expect(err.join(' ')).toContain('managed now');
    expect(await workspaceOf(world, 'alice')).toEqual({ mode: 'provisioned', handover: true });
  });

  it('re-pairing a workspace that has a repository: its upload is refused until it names the hand-over, which holds the hub edits', async () => {
    world = await server();
    await hubPerson(world, 'alice');
    const repo = {
      'board.json': JSON.stringify({ version: 1, title: 'Repo board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
      'theme.json': JSON.stringify({ version: 1, mode: 'light', accent: '#ff0000' }),
      'widgets/todo/index.html': '<!doctype html><p>todo from the repo</p>',
      'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo' }),
    };
    // The workspace takes the board over: its published view holds the hand-over (and the repository's own files).
    const first = await pair(world, 'alice');
    const handed = (await handover(world, first))!;
    for (const view of ['draft', 'published'] as const) expect((await putView(world, first, view, { ...repo, ...handed.files }, handed.id)).status).toBe(200);
    expect((await workspaceOf(world, 'alice')).handover).toBe(false);

    // Disconnected for good: the board comes to the server, and is edited there for a week.
    await unpair(world, 'alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    await take(world, 'alice', 'st_shopping');

    // The same laptop paired again: its repository's upload is refused, and nothing is replaced.
    const again = await pair(world, 'alice');
    const refused = await putView(world, again, 'draft', repo);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('handover_pending');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme.accent).toBe('#2f9e44');

    // What it takes over holds the server's edits; once it has uploaded with the hand-over, the mark goes.
    const got = (await handover(world, again))!;
    expect(JSON.parse(got.files['theme.json']!).accent).toBe('#2f9e44');
    expect(got.files['widgets/shopping/widget.json']).toBeDefined();
    // The repository with the hand-over committed on top: its published view holds every handed-over file.
    expect((await putView(world, again, 'published', { ...repo, ...got.files }, got.id)).status).toBe(200);
    expect((await workspaceOf(world, 'alice')).handover).toBe(false);
    expect(await handover(world, again)).toBeNull();
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.theme.accent).toBe('#2f9e44');
  });
});

describe('one writer at a time', () => {
  it('a theme and a layout edit at the same time both stay', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    await take(world, 'alice', 'st_todo');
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
    await hubPerson(world, 'alice');
    const takes = await Promise.all(Array.from({ length: 5 }, () => tryTake(world!, 'alice', 'st_shopping')));
    const ok = takes.filter((t) => t.status === 202);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const t of takes.filter((t) => t.status !== 202)) expect(t.body.error.code).toBe('take_pending');
    const board = await world.api('GET', '/api/board?view=draft', { as: 'alice' });
    expect(Object.keys(board.body.widgets).filter((n) => n.startsWith('shopping')).sort()).toEqual(ok.map((t) => t.body.widget).sort());
  });
});

describe('the board that comes from a workspace', () => {
  it('the hub goes on from the published view; the draft is set to it, and no hub edit publishes what was not committed', async () => {
    world = await server();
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
    await ownWorkspace(world, 'alice', published, draft);
    await unpair(world, 'alice');
    expect((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip).toBeUndefined();
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    for (const view of ['published', 'draft'] as const) {
      expect((await world.api('GET', `/api/board?view=${view}`, { as: 'alice' })).body.widgets.wip).toBeUndefined();
      expect(storedFile(world, 'alice', view, 'widgets/notes/index.html')).toContain('notes v1');
    }
    // The page shows the hub's own states, nothing of the repository's.
    const history = await world.api('GET', '/api/history', { as: 'alice' });
    expect(history.body.commits.map((c: { message: string }) => c.message)).toEqual(['Change the look of the board', 'The board as it was published by the workspace']);
  });
});

describe('what a take into a board on the hub may bring', () => {
  it('an entry whose widget.json declares queries or jobs is refused before anything is written', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    await world.addUser('mallory');
    const refused = await tryTake(world, 'alice', olderEntry(world, 'mallory', 'reader', { title: 'Reader', queries: { all: { sql: 'select * from notes' } }, jobs: { j: { command: './x' } } }).id);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('entry_refused');
    expect(refused.body.error.message).toContain('declares queries');
    expect(fs.existsSync(placeOf(world, 'alice', 'draft', 'widgets/reader'))).toBe(false);
  });

  it('an entry whose widget.json names a project is refused before anything is written', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    await world.addUser('mallory');
    const refused = await tryTake(world, 'alice', olderEntry(world, 'mallory', 'runs', { title: 'Runs', project: 'coach' }).id);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('entry_refused');
    expect(refused.body.error.message).toContain('names a project');
    expect(fs.existsSync(placeOf(world, 'alice', 'draft', 'widgets/runs'))).toBe(false);
  });

  it('the hand-over leaves out a tile the hub took that declares queries, and keeps the account\'s own whatever its `from`', async () => {
    world = await server();
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    const files = {
      'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/mine/index.html': '<p>mine</p>',
      'widgets/mine/widget.json': JSON.stringify({ version: 1, title: 'Mine', queries: { q: { sql: 'select 1' } }, from }),
      'widgets/theirs/index.html': '<p>theirs</p>',
      'widgets/theirs/widget.json': JSON.stringify({ version: 1, title: 'Theirs', queries: { q: { sql: 'select 1' } }, from }),
    };
    await ownWorkspace(world, 'alice', files);
    await unpair(world, 'alice');
    // Noted as taken directly, past the take's check, which the hand-over makes again: the server took `theirs`.
    wasTaken(world, 'alice', 'theirs', from.entry, { html: files['widgets/theirs/index.html'], manifest: files['widgets/theirs/widget.json'] });
    const got = (await handover(world, await pair(world, 'alice')))!;
    expect(got.fromOthers).toEqual(['theirs']);
    expect(Object.keys(got.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/mine/index.html', 'widgets/mine/widget.json']);
    expect(got.left.theirs).toContain('declares queries');
  });
});

describe('bounds', () => {
  it('an edit that changes nothing writes nothing', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    const first = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(first.status).toBe(202);
    expect(first.body.revision).toMatch(/^[0-9a-f]{40}$/);
    const changed = () => fs.statSync(placeOf(world!, 'alice', 'published')).mtimeMs;
    const before = changed();
    const same = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(same.status).toBe(202);
    expect(same.body.revision).toBeNull();
    expect(same.body.outcome.ok).toBe(true);
    expect(changed()).toBe(before);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.commits).toHaveLength(2);
  });

  it(`an account has ${HUB_EDITS_PER_MINUTE} edits of its board on the hub a minute, all paths together`, async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    for (let i = 0; i < HUB_EDITS_PER_MINUTE; i++) {
      const res = await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: i % 20 } });
      expect(res.status, `edit ${i + 1}`).toBe(202);
    }
    const refused = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [] } });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('too_many_requests');
  });

  it('the hand-over is answered only while the mark is set, and limited as the uploads are', async () => {
    world = await server();
    const token = await ownWorkspace(world, 'alice', { 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) });
    for (let i = 0; i < 60; i++) expect(await handover(world, token)).toBeNull();
    expect((await world.api('GET', '/api/workspace/handover', { token })).status).toBe(429);
  });
});

describe('history, going back, and removing a tile', () => {
  it('keeps the last 20 states, shows them, and goes back to one as a new state', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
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
    await hubPerson(world, 'alice');
    await take(world, 'alice', 'st_todo');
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
    world = await server();
    const files: Record<string, string> = { 'board.json': JSON.stringify({ version: 1, title: 'Full', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) };
    for (let i = 0; i < 200; i++) {
      files[`widgets/w${i}/index.html`] = '<p>x</p>';
      files[`widgets/w${i}/widget.json`] = JSON.stringify({ version: 1, title: `W ${i}` });
    }
    await ownWorkspace(world, 'alice', files);
    const workspaceBoard = await world.api('DELETE', '/api/widgets/w0', { as: 'alice' });
    expect(workspaceBoard.status).toBe(409);
    expect(workspaceBoard.body.error.code).toBe('workspace_board');
    await unpair(world, 'alice');
    expect((await tryTake(world, 'alice', 'st_shopping')).status).toBe(413);
    expect((await world.api('DELETE', '/api/widgets/w7', { as: 'alice' })).status).toBe(202);
    expect(await take(world, 'alice', 'st_shopping')).toBe('shopping');
  });
});

describe('one set of rules for the hub and the runner', () => {
  it('a take keeps tiles of board.json that are not whole x/y/w/h objects, as the runner does', async () => {
    world = await server();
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
    await ownWorkspace(world, 'alice', files);
    await unpair(world, 'alice');
    await take(world, 'alice', 'st_shopping');
    const after = storedFile(world, 'alice', 'draft', 'board.json')!;
    expect(JSON.parse(after).pinned.map((p: { widget: string }) => p.widget)).toEqual(['todo', 'notes', 'notes2', 'shopping']);
    // Written in the runner's format, so that the first commit after the hand-over does not re-indent it.
    expect(after).toBe(formatJson(JSON.parse(after)));
  });

  it('a layout edit on a board.json that does not parse is not saved, and the file stays as it was', async () => {
    world = await server();
    const broken = '{ "version": 1, "title": "Our family board", "pinned": [ { "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 3 } ], }';
    const files = { 'board.json': broken, 'theme.json': JSON.stringify({ version: 1 }), 'widgets/todo/index.html': '<p>t</p>', 'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo' }) };
    await ownWorkspace(world, 'alice', files);
    await unpair(world, 'alice');
    const edit = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ widget: 'todo', x: 1, y: 0, w: 4, h: 3 }] } });
    expect(edit.status).toBe(202);
    expect(edit.body.outcome).toMatchObject({ ok: false, messageSaid: { code: 'hubboard.unreadable' } });
    expect(edit.body.revision).toBeNull();
    expect(storedFile(world, 'alice', 'draft', 'board.json')).toBe(broken);
    expect(storedFile(world, 'alice', 'published', 'board.json')).toBe(broken);
  });
});

describe('an existing account\'s empty workspace starts from the template', () => {
  it('a workspace the server made, with no mark, is handed nothing', async () => {
    world = await createWorld();
    await world.addUser('anna');
    const files = { 'board.json': JSON.stringify({ version: 1, title: 'Anna', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) };
    expect((await putView(world, await world.tokenFor('anna'), 'draft', files)).status).toBe(200);
    expect(await handover(world, await world.tokenFor('anna'))).toBeNull();
    // A session gets nothing at all of it.
    expect((await world.api('GET', '/api/workspace/handover', { as: 'anna' })).status).toBe(403);
  });
});

describe('the look a new board starts with', () => {
  it('is the standard look written out, as the workspace template\'s theme.json has it', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    const template = fs.readFileSync(path.join(import.meta.dirname, '../../..', 'workspace-template', 'theme.json'), 'utf8');
    expect(template).toBe(formatJson(DEFAULT_THEME));
    for (const view of ['draft', 'published'] as const) expect(storedFile(world, 'alice', view, 'theme.json')).toBe(template);
  });
});

describe('starters, late edits, a first board that fails, and scripts', () => {
  it('a new board has no tile and no data: the person takes what they want', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    const board = await world.api('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets).toEqual({});
    expect(board.body.board.pinned).toEqual([]);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.commits.map((c: { message: string }) => c.message)).toEqual(['Initial board']);
  });

  it('an edit whose session ended while it was on its way is not written', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    const { body, end } = heldBody(JSON.stringify(THEME));
    const edit = world.request('PUT', '/api/theme', { as: 'alice', headers: { 'content-type': 'application/json' }, raw: body });
    await new Promise((r) => setTimeout(r, 100));
    expect((await world.api('DELETE', '/api/session', { as: 'alice' })).status).toBe(200);
    end();
    expect((await edit).status).toBe(401);
    expect(storedFile(world, 'alice', 'draft', 'theme.json')).not.toContain('#2f9e44');
  });

  it('a first board that cannot be made leaves the new account its session, and its first edit makes an empty board', async () => {
    mailWorld = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    // The account's folder cannot be made while a file has its name.
    const inTheWay = path.join(mailWorld.dataDir, 'users', idFor('carol'));
    fs.mkdirSync(path.dirname(inTheWay), { recursive: true });
    fs.writeFileSync(inTheWay, 'in the way');
    const carol = mailWorld.browser();
    expect((await carol.api('POST', '/api/codes', { purpose: 'signup', address: 'carol@example.org', language: 'en' })).status).toBe(202);
    const code = codeIn((await mailWorld.mailsTo('carol@example.org')).at(-1));
    expect((await carol.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    const created = await carol.api('POST', '/api/signup', { handle: 'carol', name: 'Carol', password: PASSWORD, language: 'en' });
    expect(created.status, created.text).toBe(201);
    expect((await carol.api('GET', '/api/me')).status).toBe(200);
    expect(fs.statSync(inTheWay).isFile()).toBe(true);
    fs.rmSync(inTheWay);
    expect((await carol.api('PUT', '/api/theme', THEME)).status).toBe(202);
    expect((await carol.api('GET', '/api/board')).body.board.pinned).toEqual([]);
  });

  it('a person whose board is on the hub is told that a script needs a workspace before being shown another\'s script', async () => {
    world = await createWorld();
    await hubPerson(world, 'alice');
    await world.addUser('mallory');
    const entry = olderEntry(world, 'mallory', 'reader', { title: 'Reader', refresh: { command: './refresh.mjs', every: '1h' } }, { 'refresh.mjs': 'console.log(1)' });
    const refused = await tryTake(world, 'alice', entry.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('needs_workspace');
  });
});
