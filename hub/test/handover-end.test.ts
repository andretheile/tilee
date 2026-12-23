// Handing a board over between the hub and a workspace, the hub's side:
// - the end of a hand-over is always reached: texts are compared with line endings read alike, a file
//   the workspace names as not taken ends it with that file kept for the person, a few uploads that
//   hold neither end it all the same, and `hub admin end-handover` ends it; the person sees why it
//   waits and what was not taken, in Settings and on the board;
// - a taken tile stays someone else's through its removal, "Bring back" and a restore;
// - a return to the hub that did not finish is finished at the next edit or start;
// - a view left half new is hashed whole, and a board on the hub can always make room.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runEndHandover } from '../src/admin-commands.ts';
import { HANDOVER_TRIES, LEFT_KEPT_MS } from '../src/handover-state.ts';
import { boardCameToHub, bringBackBoards, seedHubBoard } from '../src/hub-board.ts';
import { checkSnapshotUpload, SnapshotStore } from '../src/snapshots.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const server = (w: World) => w.hub.context.server!;
/** Settings, Workspace, is offered where a workspace of one's own is. */
const BYO = { workspaceMode: 'byo' as const };
const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
const bearer = (token: string, handover?: string) => ({ authorization: `Bearer ${token}`, ...(handover ? { 'x-board-handover': handover } : {}) });
type Handed = { id: string; files: Record<string, string>; left: Record<string, string>; fromOthers: string[] };

async function take(w: World, handle: string, id: string) {
  const version = (await w.api('GET', `/api/library/${id}?lang=en`, { as: handle })).body.version;
  return w.api('POST', `/api/library/${id}/take?lang=en`, { as: handle, body: { version, place: true } });
}

/** An account whose board lives on the hub, with the gallery's to-do list taken onto its new, empty board. */
async function hubAccount(w: World, handle: string): Promise<void> {
  w.addUser(handle);
  server(w).accounts.moveWorkspace(idFor(handle), 'hub');
  await seedHubBoard(w.hub.context, idFor(handle), 'en');
  expect((await take(w, handle, 'st_todo')).status).toBe(202);
}

/** The person makes a token on the page: the board is marked to be handed over. */
function pair(w: World, handle: string): string {
  const token = server(w).accounts.createWorkspaceToken(idFor(handle), { own: true });
  server(w).accounts.moveWorkspace(idFor(handle), 'byo');
  return token;
}

async function handover(w: World, token: string): Promise<Handed | null> {
  return (await w.api('GET', '/api/workspace/handover', { headers: bearer(token) })).body.handover as Handed | null;
}

const put = (w: World, token: string, kind: 'draft' | 'published', files: Record<string, string>, id?: string, extra: Record<string, unknown> = {}) =>
  w.api('PUT', `/api/workspace/snapshot/${kind}`, { headers: bearer(token, id), body: { commit: 'def5678', files, ...extra } });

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

/** An account whose former workspace published `board`, back on the hub, and paired again: the hand-over waits. */
async function waiting(w: World, board: Record<string, string> = files): Promise<{ token: string; handed: Handed }> {
  w.addUser('alice');
  const first = pair(w, 'alice');
  for (const kind of ['published', 'draft'] as const) expect((await put(w, first, kind, board)).status).toBe(200);
  server(w).accounts.revokeWorkspaceToken(idFor('alice'));
  await boardCameToHub(w.hub.context, idFor('alice'), server(w).accounts.moveWorkspace(idFor('alice'), 'hub'));
  const token = pair(w, 'alice');
  const handed = (await handover(w, token))!;
  expect(handed.id).toMatch(/^[0-9a-f]{40}$/);
  return { token, handed };
}

describe('the end of a hand-over', () => {
  it('a published view whose handed-over file differs only in its line endings ends the hand-over', async () => {
    world = await createWorld({ config: BYO });
    const { token, handed } = await waiting(world);
    expect(handed.files['widgets/notes/index.html']).toContain('\r\n');
    const lf = { ...handed.files, 'widgets/notes/index.html': handed.files['widgets/notes/index.html']!.replace(/\r\n/g, '\n') };
    expect((await put(world, token, 'published', lf, handed.id)).status).toBe(200);
    expect(server(world).accounts.boardHandover(idFor('alice'))).toBeNull();
    expect((await world.api('GET', '/api/me/workspace', { as: 'alice' })).body).toMatchObject({ handover: false, handoverNotHeld: [], handoverLeft: null });
  });

  it('a file the workspace names as not taken ends it; the file is kept for the person, said on the board and in Settings, and can be downloaded', async () => {
    world = await createWorld({ config: BYO });
    const { token, handed } = await waiting(world);
    const without = { ...handed.files };
    delete without['widgets/notes/index.html'];
    const notTaken = [{ path: 'widgets/notes/index.html', reason: 'the workspace cannot publish it: it contains the value of the secret API_KEY' }];
    expect((await put(world, token, 'published', without, handed.id, { notTaken })).status).toBe(200);
    expect(server(world).accounts.boardHandover(idFor('alice'))).toBeNull();
    const pairing = (await world.api('GET', '/api/me/workspace', { as: 'alice' })).body;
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
    world.addUser('bob');
    expect((await world.api('GET', '/api/me/workspace/left', { as: 'bob' })).status).toBe(404);
    expect((await world.api('GET', '/api/me/workspace/left', { headers: bearer(token) })).status).toBe(403);
  });

  it(`uploads that hold a file neither as handed over nor name it are refused ${HANDOVER_TRIES} times, with each file and why; the next ends the hand-over all the same`, async () => {
    world = await createWorld({ config: BYO });
    const { token, handed } = await waiting(world);
    const changed: Record<string, string> = { ...handed.files, 'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes, other' }) };
    delete changed['widgets/notes/index.html'];
    for (let i = 1; i <= HANDOVER_TRIES; i++) {
      const refused = await put(world, token, 'published', changed, handed.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('handover_not_held');
      expect(refused.body.error.notHeld).toEqual([
        { path: 'widgets/notes/index.html', why: 'missing' },
        { path: 'widgets/notes/widget.json', why: 'different' },
      ]);
      const pairing = (await world.api('GET', '/api/me/workspace', { as: 'alice' })).body;
      expect(pairing.handover).toBe(true);
      expect(pairing.handoverNotHeld).toHaveLength(2);
      expect(pairing.handoverTriesLeft).toBe(HANDOVER_TRIES - i);
    }
    // The board says it once, with the files.
    const waits = await notices(world, 'alice', 'workspace.handover_waits');
    expect(waits).toHaveLength(1);
    expect(waits[0]!.text).toContain('widgets/notes/index.html');
    expect((await put(world, token, 'published', changed, handed.id)).status).toBe(200);
    expect(server(world).accounts.boardHandover(idFor('alice'))).toBeNull();
    const left = (await world.api('GET', '/api/me/workspace', { as: 'alice' })).body.handoverLeft;
    expect(left.by).toBe('tries');
    expect(left.files.map((f: { path: string }) => f.path)).toEqual(['widgets/notes/index.html', 'widgets/notes/widget.json']);
    const kept = (await world.api('GET', '/api/me/workspace/left', { as: 'alice' })).body;
    expect(kept.files[1].text).toBe(files['widgets/notes/widget.json']);
    // The refusals of the hand-over are forgotten with it.
    expect((await world.api('GET', '/api/me/workspace', { as: 'alice' })).body.handoverNotHeld).toEqual([]);
  });

  it('the taken tiles, which the hub does not hand over, are kept for the person at the end too', async () => {
    world = await createWorld({ config: BYO });
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    const reader = { html: '<p>reader</p>', manifest: JSON.stringify({ version: 1, title: 'Reader', queries: { all: { sql: 'select * from notes' } }, from }) };
    world.addUser('alice');
    const first = pair(world, 'alice');
    const board = { ...files, 'widgets/reader/index.html': reader.html, 'widgets/reader/widget.json': reader.manifest };
    for (const kind of ['published', 'draft'] as const) expect((await put(world, first, kind, board)).status).toBe(200);
    server(world).accounts.revokeWorkspaceToken(idFor('alice'));
    await boardCameToHub(world.hub.context, idFor('alice'), server(world).accounts.moveWorkspace(idFor('alice'), 'hub'));
    // As if the hub had taken it from the library: its files are the ones it took.
    await server(world).hubBoards.history.noteTaken(idFor('alice'), 'reader', { entry: from.entry, html: reader.html, manifest: reader.manifest });
    const token = pair(world, 'alice');
    const handed = (await handover(world, token))!;
    expect(Object.keys(handed.left)).toEqual(['reader']);
    expect((await put(world, token, 'published', handed.files, handed.id)).status).toBe(200);
    const kept = (await world.api('GET', '/api/me/workspace/left', { as: 'alice' })).body;
    expect(kept.files.map((f: { path: string }) => f.path)).toEqual(['widgets/reader/index.html', 'widgets/reader/widget.json']);
    expect(kept.files[1].text).toBe(reader.manifest);
  });

  it('what was not taken is kept for 30 days, then deleted', async () => {
    let now = Date.parse('2026-12-03T10:00:00Z');
    world = await createWorld({ config: BYO, now: () => now });
    const { token, handed } = await waiting(world);
    const without = { ...handed.files };
    delete without['widgets/notes/index.html'];
    expect((await put(world, token, 'published', without, handed.id, { notTaken: [{ path: 'widgets/notes/index.html', reason: 'not taken' }] })).status).toBe(200);
    now += LEFT_KEPT_MS - 1000;
    expect((await world.api('GET', '/api/me/workspace', { as: 'alice' })).body.handoverLeft).not.toBeNull();
    now += 2000;
    expect((await world.api('GET', '/api/me/workspace', { as: 'alice' })).body.handoverLeft).toBeNull();
    expect((await world.api('GET', '/api/me/workspace/left', { as: 'alice' })).status).toBe(404);
    expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'handover-left.json'))).toBe(false);
  });

  it('`hub admin end-handover` ends a mark that cannot end by itself (a managed workspace too), keeps the board the hub held, and says what it did', async () => {
    world = await createWorld({ config: BYO });
    const { token, handed } = await waiting(world);
    const out: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) };
    expect(await runEndHandover(['alice'], world.hub.config, io)).toBe(0);
    expect(out.join('\n')).toContain('Ended the hand-over of "alice"');
    expect(out.join('\n')).toMatch(/kept for "alice" until \d{4}-\d\d-\d\d/);
    expect(server(world).accounts.boardHandover(idFor('alice'))).toBeNull();
    // The board stays as the hub held it until the workspace's next upload, which is taken as it is.
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.notes).toBeDefined();
    const left = (await world.api('GET', '/api/me/workspace', { as: 'alice' })).body.handoverLeft;
    expect(left.by).toBe('administrator');
    expect(left.files.map((f: { path: string }) => f.path).sort()).toEqual(Object.keys(files).sort());
    expect((await put(world, token, 'published', { 'board.json': JSON.stringify({ version: 1, title: 'Mine', pinned: [] }) })).status).toBe(200);
    // Nothing waits any more: said so, and nothing changes.
    out.length = 0;
    expect(await runEndHandover(['alice'], world.hub.config, io)).toBe(0);
    expect(out.join('\n')).toContain('nothing to end');
    expect(await runEndHandover(['nobody'], world.hub.config, io)).toBe(1);
    expect(await runEndHandover([], world.hub.config, io)).toBe(2);
    void handed;
  });
});

describe('a taken tile stays someone else\'s while its files are as taken', () => {
  it('through its removal and "Bring back"', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    expect((await take(world, 'alice', 'st_shopping')).status).toBe(202);
    expect((await world.api('DELETE', '/api/widgets/shopping', { as: 'alice' })).status).toBe(202);
    expect(Object.keys(await server(world).hubBoards.history.taken(idFor('alice')))).toContain('shopping');
    const removal = (await world.api('GET', '/api/history', { as: 'alice' })).body.removedWidgets.shopping.removed as string;
    expect((await world.api('POST', '/api/widgets/shopping/history/restore', { as: 'alice', body: { sha: removal } })).status).toBe(202);
    const handed = (await handover(world, pair(world, 'alice')))!;
    expect(handed.fromOthers).toContain('shopping');
    expect(handed.fromOthers).toContain('todo');
  });

  it('through a restore of the whole board', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    expect((await take(world, 'alice', 'st_shopping')).status).toBe(202);
    const withIt = (await world.api('GET', '/api/history', { as: 'alice' })).body.head as string;
    expect((await world.api('DELETE', '/api/widgets/shopping', { as: 'alice' })).status).toBe(202);
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: withIt } })).status).toBe(202);
    expect((await handover(world, pair(world, 'alice')))!.fromOthers).toContain('shopping');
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

  async function returned(w: World): Promise<void> {
    w.addUser('alice');
    const token = pair(w, 'alice');
    for (const [kind, board] of [['published', published], ['draft', draft]] as const) expect((await put(w, token, kind, board)).status).toBe(200);
    server(w).accounts.revokeWorkspaceToken(idFor('alice'));
    // The move is written; the process ends before boardCameToHub ran.
    expect(server(w).accounts.moveWorkspace(idFor('alice'), 'hub')?.toHub).toEqual({ handedOver: true });
    expect(server(w).accounts.boardBack(idFor('alice'))).toBe('taken');
  }

  it('is finished before the next edit, also after a restart', async () => {
    world = await createWorld();
    await returned(world);
    const dataDir = world.dataDir;
    await world.close();
    world = await createWorld({ dataDir });
    world.session('alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip).toBeUndefined();
    const messages = (await world.api('GET', '/api/history', { as: 'alice' })).body.commits.map((c: { message: string }) => c.message);
    expect(messages.at(-1)).toBe('The board as it was published by the workspace');
    expect(server(world).accounts.boardBack(idFor('alice'))).toBeNull();
  });

  it('is finished at the hub\'s start', async () => {
    world = await createWorld();
    await returned(world);
    bringBackBoards(world.hub.context);
    await server(world).hubBoards.serial(idFor('alice'), async () => {});
    expect(server(world).accounts.boardBack(idFor('alice'))).toBeNull();
    world.session('alice');
    expect((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip).toBeUndefined();
  });

  it('a step that fails leaves the return to be finished, and the next edit finishes it', async () => {
    world = await createWorld();
    await returned(world);
    const snapshots = server(world).snapshots;
    const put = snapshots.put.bind(snapshots);
    snapshots.put = async () => {
      throw new Error('no space left on the device');
    };
    await boardCameToHub(world.hub.context, idFor('alice'), { from: 'byo', to: 'hub', toHub: { handedOver: true } });
    expect(server(world).accounts.boardBack(idFor('alice'))).toBe('taken');
    snapshots.put = put;
    world.session('alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(server(world).accounts.boardBack(idFor('alice'))).toBeNull();
    expect((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip).toBeUndefined();
  });

  it('a hand-over that waited comes back as the hub held it, also after a restart', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    const token = pair(world, 'alice');
    const handed = (await handover(world, token))!;
    // The workspace's draft that named the hand-over; then the token goes before it was taken.
    expect((await put(world, token, 'draft', { ...handed.files, 'widgets/wip/index.html': '<p>wip</p>', 'widgets/wip/widget.json': '{"version":1,"title":"WIP"}' }, handed.id)).status).toBe(200);
    server(world).accounts.revokeWorkspaceToken(idFor('alice'));
    expect(server(world).accounts.moveWorkspace(idFor('alice'), 'hub')?.toHub).toEqual({ handedOver: false });
    expect(server(world).accounts.boardBack(idFor('alice'))).toBe('waited');
    const dataDir = world.dataDir;
    await world.close();
    world = await createWorld({ dataDir });
    world.session('alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.wip).toBeUndefined();
    expect(server(world).accounts.boardBack(idFor('alice'))).toBeNull();
  });
});

describe('a view left half new, and room on the hub', () => {
  // A view is written as a new folder swapped in whole, so an edit cannot leave one half new. A file's
  // text changed in place, with a stray `.incoming-*` beside it, is a file that is not what its record says.
  it('a file changed in place is not what the board holds; the next edit brings back what was recorded, and nothing stray stays', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    const base = path.join(world.dataDir, 'users', idFor('alice'), 'snapshots');
    const original = fs.readFileSync(path.join(base, 'published', 'widgets', 'todo', 'index.html'), 'utf8');
    for (const view of ['published', 'draft']) {
      fs.writeFileSync(path.join(base, view, 'widgets', 'todo', 'index.html'), '<p>NEW TEXT</p>');
      // What an interrupted write leaves beside a file.
      fs.writeFileSync(path.join(base, view, 'widgets', 'todo', '.incoming-0123456789abcdef'), '<p>half');
    }
    const dataDir = world.dataDir;
    await world.close();
    world = await createWorld({ dataDir });
    world.session('alice');
    const edit = await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: 3 } });
    expect(edit.status).toBe(202);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: 5 } })).status).toBe(202);
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: edit.body.revision } })).status).toBe(202);
    expect(fs.readFileSync(path.join(base, 'published', 'widgets', 'todo', 'index.html'), 'utf8')).toBe(original);
    for (const view of ['published', 'draft']) expect(fs.readdirSync(path.join(base, view, 'widgets', 'todo')).filter((f) => f.startsWith('.incoming-'))).toEqual([]);
  });

  it('a patch that fails midway leaves the view and the store\'s memory as they were', async () => {
    const dataDir = await tempDir('hub-patch-');
    const store = new SnapshotStore(dataDir, { log: () => {} });
    const board = { 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) };
    const upload = async (f: Record<string, string>) => {
      const checked = await checkSnapshotUpload(new TextEncoder().encode(JSON.stringify({ commit: 'a'.repeat(40), files: f })), 'draft');
      if (!checked.ok) throw new Error(checked.message);
      return checked.upload;
    };
    await store.put(idFor('alice'), 'published', await upload(board));
    const before = store.current(idFor('alice'), 'published');
    expect(before).toBeTruthy();
    // The disk fills while the new widget's page is written.
    const realWrite = fsp.writeFile.bind(fsp);
    vi.spyOn(fsp, 'writeFile').mockImplementation(async (...args: Parameters<typeof fsp.writeFile>) => {
      if (String(args[0]).endsWith(path.join('notes', 'index.html'))) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return realWrite(...args);
    });
    const next = { ...board, 'widgets/notes/index.html': '<p>n</p>', 'widgets/notes/widget.json': '{"version":1,"title":"N"}' };
    await expect(store.patch(idFor('alice'), 'published', await upload(next), { write: ['widgets/notes/index.html', 'widgets/notes/widget.json'], remove: [] })).rejects.toThrow(/no space/);
    vi.restoreAllMocks();
    // Nothing of the patch is on disk, and memory says what the disk says.
    expect(store.current(idFor('alice'), 'published')).toBe(before);
    expect(fs.existsSync(path.join(store.dir(idFor('alice'), 'published'), 'widgets'))).toBe(false);
    expect((await new SnapshotStore(dataDir).get(idFor('alice'), 'published'))?.digest).toBe(before?.digest);
  });

  it('a former workspace\'s sites do not count against a board on the hub; its history makes room first; the refusal names what the person can do', async () => {
    const limit = 2 * 1024 * 1024;
    world = await createWorld({ config: { uploadsLimitBytes: limit } });
    await hubAccount(world, 'alice');
    const site = path.join(world.dataDir, 'users', idFor('alice'), 'sites', 'published', 'budget');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'index.json'), JSON.stringify({ bytes: 3 * 1024 * 1024 }));
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    // A history over the limit by itself (states of an earlier, larger board): its oldest go first.
    const history = server(world).hubBoards.history;
    const big = (n: number) => ({ 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }), 'widgets/big/index.html': `<p>${String(n).repeat(700 * 1024)}</p>` });
    for (let n = 1; n <= 3; n++) await history.record(idFor('alice'), big(n), `big ${n}`, 'Alice', String(n).repeat(40));
    const states = (await world.api('GET', '/api/history', { as: 'alice' })).body.commits.length as number;
    expect(await history.bytes(idFor('alice'))).toBeGreaterThan(limit);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: { ...THEME, radius: 4, accent: '#123456' } })).status).toBe(202);
    expect(await history.bytes(idFor('alice'))).toBeLessThanOrEqual(limit);
    expect((await world.api('GET', '/api/history', { as: 'alice' })).body.commits.length).toBeLessThan(states + 1);
    // A board that does not fit by itself: refused, with what makes room, and its history left as it is.
    const dataDir = world.dataDir;
    await hubAccount(world, 'bob');
    const views = ['published', 'draft'].reduce((sum, view) => {
      const dir = path.join(dataDir, 'users', idFor('bob'), 'snapshots', view);
      const walk = (d: string): number => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.startsWith('.') ? 0 : fs.statSync(path.join(d, e.name)).size), 0);
      return sum + walk(dir);
    }, 0);
    const bobHistory = await history.bytes(idFor('bob'));
    await world.close();
    world = await createWorld({ config: { uploadsLimitBytes: views + bobHistory + 16 }, dataDir });
    world.session('bob');
    const refused = await world.api('PUT', '/api/theme', { as: 'bob', body: THEME });
    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe('board_full');
    expect(refused.body.error.message).toContain('remove a tile');
    expect(refused.body.error.message).not.toContain('site');
    expect((await world.api('GET', '/api/history', { as: 'bob' })).body.commits).toHaveLength(1);
    // Removing a tile makes room.
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'bob' })).status).toBe(202);
  });
});
