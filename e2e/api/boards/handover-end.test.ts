// Handing a board over between the hub and a workspace, the hub's side:
// - the end of a hand-over is always reached: texts are compared with line endings read alike, a file
//   the workspace names as not taken ends it with that file kept for the person, a few uploads that
//   hold neither end it all the same, and `hub admin end-handover` ends it; the person sees why it
//   waits and what was not taken, in Settings and on the board;
// - a taken tile stays someone else's through its removal, "Bring back" and a restore;
// - a return to the hub that did not finish is finished at the next edit or start;
// - a view left half new is hashed whole, and a board on the hub can always make room.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sizeOf } from '../support/folders.ts';
import { handover, hubPerson, olderEntry, ownWorkspace, pair, placeOf, putView, storedFile, take, unpair, wasTaken, workspaceOf, type Handover } from '../support/hub-board.ts';
import { idFor } from '../support/numbers.ts';
import type { AdminRun } from '../support/trial.ts';
import { waitFor } from '../support/wait.ts';
import { createWorld, type World, type WorldOptions } from '../support/world.ts';

const HANDOVER_TRIES = 3;
const START = Date.parse('2026-12-03T10:00:00Z');
const LEFT_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});

/** A server where people connect a computer of their own. */
const server = (options: WorldOptions = {}) => createWorld({ ...options, env: { WORKSPACE_MODE: 'byo', ...options.env } });
const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };

/** Somebody whose board is on the server, with the gallery's to-do list on it. */
async function hubAccount(w: World, handle: string): Promise<void> {
  await hubPerson(w, handle);
  await take(w, handle, 'st_todo');
}

/** All that a command said. */
const told = ({ out, err }: AdminRun) => [...out, ...err].join('\n');

/** What Settings say of the workspace. */
const pairingOf = async (w: World) => (await w.api('GET', '/api/me/workspace', { as: 'alice' })).body;

async function notices(w: World, handle: string, code: string) {
  const messages = (await w.api('GET', '/api/chat?conversation=assistant', { as: handle })).body.messages as { textSaid?: { code: string; values?: Record<string, unknown> }; text: string }[];
  return messages.filter((m) => m.textSaid?.code === code);
}

const files = {
  'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] }),
  'theme.json': JSON.stringify({ version: 1 }),
  'widgets/notes/index.html': '<p>\r\nnotes\r\n</p>\r\n',
  'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
};

/** An account whose former workspace published `board`, back on the server, and paired again: the hand-over waits. */
async function waiting(w: World, board: Record<string, string> = files): Promise<{ token: string; handed: Handover }> {
  await ownWorkspace(w, 'alice', board);
  await unpair(w, 'alice');
  const token = await pair(w, 'alice');
  const handed = (await handover(w, token))!;
  expect(handed.id).toMatch(/^[0-9a-f]{40}$/);
  return { token, handed };
}

describe('the end of a hand-over', () => {
  it('a published view whose handed-over file differs only in its line endings ends the hand-over', async () => {
    world = await server();
    const { token, handed } = await waiting(world);
    expect(handed.files['widgets/notes/index.html']).toContain('\r\n');
    const lf = { ...handed.files, 'widgets/notes/index.html': handed.files['widgets/notes/index.html']!.replace(/\r\n/g, '\n') };
    expect((await putView(world, token, 'published', lf, handed.id)).status).toBe(200);
    expect(await pairingOf(world)).toMatchObject({ handover: false, handoverNotHeld: [], handoverLeft: null });
  });

  it('a file the workspace names as not taken ends it; the file is kept for the person, said on the board and in Settings, and can be downloaded', async () => {
    world = await server();
    const { token, handed } = await waiting(world);
    const without = { ...handed.files };
    delete without['widgets/notes/index.html'];
    const notTaken = [{ path: 'widgets/notes/index.html', reason: 'the workspace cannot publish it: it contains the value of the secret API_KEY' }];
    expect((await putView(world, token, 'published', without, handed.id, { notTaken })).status).toBe(200);
    expect((await pairingOf(world)).handover).toBe(false);
    const pairing = await pairingOf(world);
    expect(pairing.handoverLeft).toMatchObject({ by: 'workspace', files: notTaken });
    expect(Date.parse(pairing.handoverLeft.until) - Date.parse(pairing.handoverLeft.at)).toBe(LEFT_KEPT_MS);
    const download = await world.request('GET', '/api/me/workspace/left', { as: 'alice' });
    expect(download.headers.get('content-disposition')).toContain('attachment');
    const kept = (await download.json()) as { files: { path: string; reason: string; text: string }[] };
    expect(kept.files).toEqual([{ ...notTaken[0], text: files['widgets/notes/index.html'] }]);
    const told = await notices(world, 'alice', 'workspace.handover_left');
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('widgets/notes/index.html');
    // Another account gets nothing of it, and a workspace token is no session.
    await world.addUser('bob');
    expect((await world.api('GET', '/api/me/workspace/left', { as: 'bob' })).status).toBe(404);
    expect((await world.api('GET', '/api/me/workspace/left', { token })).status).toBe(403);
  });

  it(`uploads that hold a file neither as handed over nor name it are refused ${HANDOVER_TRIES} times, with each file and why; the next ends the hand-over all the same`, async () => {
    world = await server();
    const { token, handed } = await waiting(world);
    const changed: Record<string, string> = { ...handed.files, 'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes, other' }) };
    delete changed['widgets/notes/index.html'];
    for (let i = 1; i <= HANDOVER_TRIES; i++) {
      const refused = await putView(world, token, 'published', changed, handed.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('handover_not_held');
      expect(refused.body.error.notHeld).toEqual([
        { path: 'widgets/notes/index.html', why: 'missing' },
        { path: 'widgets/notes/widget.json', why: 'different' },
      ]);
      const pairing = await pairingOf(world);
      expect(pairing.handover).toBe(true);
      expect(pairing.handoverNotHeld).toHaveLength(2);
      expect(pairing.handoverTriesLeft).toBe(HANDOVER_TRIES - i);
    }
    // The board says it once, with the files.
    const waits = await notices(world, 'alice', 'workspace.handover_waits');
    expect(waits).toHaveLength(1);
    expect(waits[0]!.text).toContain('widgets/notes/index.html');
    expect((await putView(world, token, 'published', changed, handed.id)).status).toBe(200);
    expect((await pairingOf(world)).handover).toBe(false);
    const left = (await pairingOf(world)).handoverLeft;
    expect(left.by).toBe('tries');
    expect(left.files.map((f: { path: string }) => f.path)).toEqual(['widgets/notes/index.html', 'widgets/notes/widget.json']);
    const kept = (await world.api('GET', '/api/me/workspace/left', { as: 'alice' })).body;
    expect(kept.files[1].text).toBe(files['widgets/notes/widget.json']);
    // The refusals of the hand-over are forgotten with it.
    expect((await pairingOf(world)).handoverNotHeld).toEqual([]);
  });

  it('the taken tiles, which the hub does not hand over, are kept for the person at the end too', async () => {
    world = await server();
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    const reader = { html: '<p>reader</p>', manifest: JSON.stringify({ version: 1, title: 'Reader', queries: { all: { sql: 'select * from notes' } }, from }) };
    await ownWorkspace(world, 'alice', { ...files, 'widgets/reader/index.html': reader.html, 'widgets/reader/widget.json': reader.manifest });
    await unpair(world, 'alice');
    // As if the server had taken it from the library: its files are the ones it took.
    wasTaken(world, 'alice', 'reader', from.entry, reader);
    const token = await pair(world, 'alice');
    const handed = (await handover(world, token))!;
    expect(Object.keys(handed.left)).toEqual(['reader']);
    expect((await putView(world, token, 'published', handed.files, handed.id)).status).toBe(200);
    const kept = (await world.api('GET', '/api/me/workspace/left', { as: 'alice' })).body;
    expect(kept.files.map((f: { path: string }) => f.path)).toEqual(['widgets/reader/index.html', 'widgets/reader/widget.json']);
    expect(kept.files[1].text).toBe(reader.manifest);
  });

  it('what was not taken is kept for 30 days, then deleted', async () => {
    world = await server({ at: START });
    const { token, handed } = await waiting(world);
    const without = { ...handed.files };
    delete without['widgets/notes/index.html'];
    expect((await putView(world, token, 'published', without, handed.id, { notTaken: [{ path: 'widgets/notes/index.html', reason: 'not taken' }] })).status).toBe(200);
    await world.pass(LEFT_KEPT_MS - 1000);
    await world.session('alice');
    expect((await pairingOf(world)).handoverLeft).not.toBeNull();
    await world.pass(2000);
    expect((await pairingOf(world)).handoverLeft).toBeNull();
    expect((await world.api('GET', '/api/me/workspace/left', { as: 'alice' })).status).toBe(404);
    expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'handover-left.json'))).toBe(false);
  });

  it('`hub admin end-handover` ends a mark that cannot end by itself (a managed workspace too), keeps the board the hub held, and says what it did', async () => {
    world = await server();
    const { token } = await waiting(world);
    const ended = await world.tryAdmin('end-handover', 'alice');
    expect(ended.code).toBe(0);
    expect(told(ended)).toContain('Ended the hand-over of "alice"');
    expect(told(ended)).toMatch(/kept for "alice" until \d{4}-\d\d-\d\d/);
    expect((await pairingOf(world)).handover).toBe(false);
    // The board stays as the hub held it until the workspace's next upload, which is taken as it is.
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.notes).toBeDefined();
    const left = (await pairingOf(world)).handoverLeft;
    expect(left.by).toBe('administrator');
    expect(left.files.map((f: { path: string }) => f.path).sort()).toEqual(Object.keys(files).sort());
    expect((await putView(world, token, 'published', { 'board.json': JSON.stringify({ version: 1, title: 'Mine', pinned: [] }) })).status).toBe(200);
    // Nothing waits any more: said so, and nothing changes.
    const again = await world.tryAdmin('end-handover', 'alice');
    expect(again.code).toBe(0);
    expect(told(again)).toContain('nothing to end');
    expect((await world.tryAdmin('end-handover', 'nobody')).code).toBe(1);
    expect((await world.tryAdmin('end-handover')).code).toBe(2);
  });
});

describe('a taken tile stays someone else\'s while its files are as taken', () => {
  it('through its removal and "Bring back"', async () => {
    world = await server();
    await hubAccount(world, 'alice');
    await take(world, 'alice', 'st_shopping');
    expect((await world.api('DELETE', '/api/widgets/shopping', { as: 'alice' })).status).toBe(202);
    const removal = (await world.api('GET', '/api/history', { as: 'alice' })).body.removedWidgets.shopping.removed as string;
    expect((await world.api('POST', '/api/widgets/shopping/history/restore', { as: 'alice', body: { sha: removal } })).status).toBe(202);
    const handed = (await handover(world, await pair(world, 'alice')))!;
    expect(handed.fromOthers).toContain('shopping');
    expect(handed.fromOthers).toContain('todo');
  });

  it('through a restore of the whole board', async () => {
    world = await server();
    await hubAccount(world, 'alice');
    await take(world, 'alice', 'st_shopping');
    const withIt = (await world.api('GET', '/api/history', { as: 'alice' })).body.head as string;
    expect((await world.api('DELETE', '/api/widgets/shopping', { as: 'alice' })).status).toBe(202);
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: withIt } })).status).toBe(202);
    expect((await handover(world, await pair(world, 'alice')))!.fromOthers).toContain('shopping');
  });
});

describe('a return to the hub that did not finish', () => {
  const published = {
    'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }),
    'theme.json': JSON.stringify({ version: 1 }),
    'widgets/notes/index.html': '<p>notes v1</p>',
    'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
  };
  const draft = { ...published, 'widgets/wip/index.html': '<p>wip</p>', 'widgets/wip/widget.json': JSON.stringify({ version: 1, title: 'WIP' }) };

  /** What a process leaves that ended right after it wrote that the board is the server's again; `waited`: before a workspace had taken it over. */
  const endedMidway = (w: World, { waited = false } = {}) => {
    w.db.prepare("UPDATE users SET workspace_mode = 'hub', board_handover = ? WHERE id = ?").run(waited ? 'back-waited' : 'back', idFor('alice'));
    w.db.prepare('DELETE FROM workspace_tokens WHERE user_id = ?').run(idFor('alice'));
  };
  const messages = async (w: World): Promise<string[]> => (await w.api('GET', '/api/history', { as: 'alice' })).body.commits.map((c: { message: string }) => c.message);
  const draftHasWip = async (w: World) => (await w.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip !== undefined;

  it('is finished at the server\'s start', async () => {
    world = await server();
    await ownWorkspace(world, 'alice', published, draft);
    expect(await draftHasWip(world)).toBe(true);
    await world.restart(() => endedMidway(world!));
    await waitFor(async () => (await messages(world!)).length > 0);
    expect(await messages(world)).toEqual(['The board as it was published by the workspace']);
    expect(await draftHasWip(world)).toBe(false);
    expect(await workspaceOf(world, 'alice')).toEqual({ mode: 'hub', handover: false });
  });

  it('is finished before an edit that comes first', async () => {
    world = await server();
    await ownWorkspace(world, 'alice', published, draft);
    await world.restart(() => endedMidway(world!));
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(await draftHasWip(world)).toBe(false);
    expect(await messages(world)).toEqual(['Change the look of the board', 'The board as it was published by the workspace']);
  });

  it('a hand-over that waited comes back as the server held it', async () => {
    world = await server();
    await hubAccount(world, 'alice');
    const token = await pair(world, 'alice');
    const handed = (await handover(world, token))!;
    // The workspace's draft that named the hand-over; then the token goes before it was taken.
    expect((await putView(world, token, 'draft', { ...handed.files, 'widgets/wip/index.html': '<p>wip</p>', 'widgets/wip/widget.json': '{"version":1,"title":"WIP"}' }, handed.id)).status).toBe(200);
    await world.restart(() => endedMidway(world!, { waited: true }));
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(await draftHasWip(world)).toBe(false);
    expect(await messages(world)).toEqual(['Change the look of the board', 'Add widgets/todo/ from the library', 'Initial board']);
  });
});

describe('a view left half new, and room on the hub', () => {
  // A view is written as a new folder swapped in whole, so an edit cannot leave one half new. A file's
  // text changed in place, with a stray `.incoming-*` beside it, is a file that is not what its record says.
  it('a file changed in place is not what the board holds; the next edit brings back what was recorded, and nothing stray stays', async () => {
    world = await server();
    await hubAccount(world, 'alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    const page = 'widgets/todo/index.html';
    const original = storedFile(world, 'alice', 'published', page);
    await world.restart(() => {
      for (const view of ['published', 'draft'] as const) {
        fs.writeFileSync(placeOf(world!, 'alice', view, page), '<p>NEW TEXT</p>');
        // What an interrupted write leaves beside a file.
        fs.writeFileSync(placeOf(world!, 'alice', view, 'widgets/todo/.incoming-0123456789abcdef'), '<p>half');
      }
    });
    const edit = await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: 3 } });
    expect(edit.status).toBe(202);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: 5 } })).status).toBe(202);
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: edit.body.revision } })).status).toBe(202);
    expect(storedFile(world, 'alice', 'published', page)).toBe(original);
    for (const view of ['published', 'draft'] as const) expect(fs.readdirSync(placeOf(world, 'alice', view, 'widgets/todo')).filter((f) => f.startsWith('.incoming-'))).toEqual([]);
  });

  it('a former workspace\'s sites do not count against a board on the hub; its history makes room first; the refusal names what the person can do', async () => {
    world = await server();
    await world.addUser('mallory');
    await hubPerson(world, 'alice');
    await hubPerson(world, 'bob');
    // Alice had large tiles once, one after the other, and Bob has three still.
    const large = [1, 2, 3, 4, 5].map((n) => olderEntry(world!, 'mallory', `large${n}`, { title: `Large ${n}` }, { 'index.html': `<p>${String(n).repeat(250 * 1024)}</p>` }).id);
    for (const entry of large) {
      const widget = await take(world, 'alice', entry);
      expect((await world.api('DELETE', `/api/widgets/${widget}`, { as: 'alice' })).status).toBe(202);
    }
    const [widget] = [await take(world, 'bob', large[0]!), await take(world, 'bob', large[1]!), await take(world, 'bob', large[2]!)];
    const site = path.join(world.dataDir, 'users', idFor('alice'), 'sites', 'published', 'budget');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'index.json'), JSON.stringify({ bytes: 3 * 1024 * 1024 }));

    // The server has less room for each of them from now on.
    const limit = 1;
    await world.restart(undefined, { UPLOADS_LIMIT_MB: String(limit) });
    const history = path.join(world.dataDir, 'users', idFor('alice'), 'hub-history');
    const states = (await world.api('GET', '/api/history', { as: 'alice' })).body.commits.length;
    expect(sizeOf(history)).toBeGreaterThan(limit * 1024 * 1024);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(sizeOf(history)).toBeLessThanOrEqual(limit * 1024 * 1024);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.commits.length).toBeLessThan(states + 1);

    // A board that does not fit by itself: refused, with what makes room, and its history left as it is.
    const refused = await world.api('PUT', '/api/theme', { as: 'bob', body: THEME });
    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe('board_full');
    expect(refused.body.error.message).toContain('remove a tile');
    expect(refused.body.error.message).not.toContain('site');
    expect((await world.api('GET', '/api/history', { as: 'bob' })).body.commits).toHaveLength(4);
    // Removing a tile makes room.
    expect((await world.api('DELETE', `/api/widgets/${widget}`, { as: 'bob' })).status).toBe(202);
  });
});
