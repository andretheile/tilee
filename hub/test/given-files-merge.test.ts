// Files and pictures a workspace gives, where they meet the rest of the hub:
//
// - A widget's pictures are settled before its document's version, and are part of what
//   the version is remembered by: within the hour a document is answered 304 at every kind of address,
//   a picture replaced or an hour gone makes a new version, and what is served is always the version it
//   is named (no kept body or remembered version with a picture's address that is no longer its own).
// - What a workspace gives counts toward the one limit of what it keeps on the hub, both
//   ways; a suspended account gives nothing, and its files and pictures are as if they did not exist; an
//   account whose board lives on the hub has no workspace that could give, keeps what one gave, and a
//   board on the hub does not count it; a tile the hub removes takes its pictures.
// - A picture of a widget that is a tile in a folder.
// - What `/f/` answered and the lane's numbers, under fixed labels.

import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { boardCameToHub } from '../src/hub-board.ts';
import { LABEL_VALUES } from '../src/metrics.ts';
import { Sealer } from '../src/secrets.ts';
import type { ChatResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await world?.close();
  world = null;
});

const server = () => world!.hub.context.server!;
const png = (width = 8, height = 8, r = 30) => sharp({ create: { width, height, channels: 3, background: { r, g: 120, b: 200 } } }).png().toBuffer();

async function snapshot(handle: string, files: Record<string, string> = boardFiles()) {
  for (const kind of ['published', 'draft']) {
    const res = await world!.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

function give(handle: string, bytes: Buffer, opts: { name: string; widget?: string; key?: string }) {
  const headers: Record<string, string> = { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-file-name': encodeURIComponent(opts.name) };
  if (opts.widget) headers['x-file-widget'] = opts.widget;
  if (opts.key) headers['x-file-key'] = opts.key;
  return world!.api('POST', '/api/workspace/files', { token: handle, raw: bytes, headers });
}

const fetchWidget = (url: string, headers: Record<string, string> = {}) => world!.hub.widgetApp.request(url, { headers });

function pictureIn(html: string, key: string): string | null {
  const match = /"pictures":(\{[^}]*\})/.exec(html);
  return match ? ((JSON.parse(match[1]!) as Record<string, string>)[key] ?? null) : null;
}

let messages = 0;
/** A chat message of the assistant that names `ref`, and the address the chat gives it to alice now. */
async function chatAddress(ref: string): Promise<string> {
  server()
    .db.prepare('INSERT INTO chat_messages (id, user_id, conversation, role, text, at, run) VALUES (?, ?, ?, ?, ?, ?, NULL)')
    .run(`msg-given-${++messages}`, idFor('alice'), 'assistant', 'agent', `Here: ${ref}`, new Date().toISOString());
  const chat = await world!.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' });
  const file = chat.body.messages.flatMap((m) => m.files ?? []).find((f) => `file:${f.id}` === ref);
  expect(file?.url).toBeTruthy();
  return file!.url!;
}

describe('a picture\'s address is part of the version of its document', () => {
  it('at every kind of address: 304 within the hour, a new version for a replaced picture and for a new hour, and never a body of another version', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-04T10:05:00Z'));
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0, config: { pages: true } });
    world.addUser('alice');
    world.addUser('bob');
    await snapshot('alice', boardFiles({ 'widgets/todo/index.html': `<!doctype html><p>${'a widget long enough to be compressed. '.repeat(40)}</p>` }));
    expect((await give('alice', await png(8, 8, 10), { name: 'chart.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
    const publicToken = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
    const addresses = async (): Promise<Record<string, string>> => ({
      owner: (await world!.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo.url,
      shared: `${world!.hub.config.widgetOrigin}/s/${server().sealer.seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') })}/`,
      page: (await world!.api('GET', '/api/pages/alice')).body.widgets.todo.url,
      publicLink: (await world!.api('GET', `/api/public/${publicToken}`)).body.url,
    });

    /** Each address asked as a browser that holds `held` would ask; the version served is checked against its body. */
    const ask = async (held: Record<string, string> = {}) => {
      const out: Record<string, { status: number; etag: string; picture: string | null }> = {};
      for (const [kind, url] of Object.entries(await addresses())) {
        const res = await fetchWidget(url, held[kind] ? { 'if-none-match': held[kind]! } : {});
        const etag = res.headers.get('etag') ?? '';
        if (res.status === 200) {
          const body = await res.text();
          // What is served is the version it is named: the ETag is the SHA-256 of this very body.
          expect(etag, kind).toBe(`"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"`);
          out[kind] = { status: 200, etag, picture: pictureIn(body, 'chart') };
        } else out[kind] = { status: res.status, etag, picture: null };
      }
      return out;
    };
    const etags = (seen: Record<string, { etag: string }>) => Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.etag]));

    const first = await ask();
    for (const [kind, seen] of Object.entries(first)) {
      expect(seen.status, kind).toBe(200);
      expect(seen.picture, kind).toMatch(/\/f\/[A-Za-z0-9_-]+$/);
      expect((await fetchWidget(seen.picture!)).status, kind).toBe(200);
    }
    // Each viewer's address of the picture is its own.
    expect(new Set(Object.values(first).map((s) => s.picture)).size).toBe(4);

    // Within the hour the addresses stay, and so does the version: 304 everywhere.
    vi.setSystemTime(Date.parse('2026-12-04T10:40:00Z'));
    const again = await ask(etags(first));
    expect(Object.values(again).map((s) => s.status)).toEqual([304, 304, 304, 304]);

    // The picture replaced under its key: a new version everywhere, with the new picture's address.
    expect((await give('alice', await png(8, 8, 200), { name: 'chart.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    const replaced = await ask(etags(first));
    for (const [kind, seen] of Object.entries(replaced)) {
      expect(seen.status, kind).toBe(200);
      expect(seen.etag, kind).not.toBe(first[kind]!.etag);
      expect(seen.picture, kind).not.toBe(first[kind]!.picture);
      expect((await fetchWidget(seen.picture!)).status, kind).toBe(200);
      expect((await fetchWidget(first[kind]!.picture!)).status, kind).toBe(404);
    }

    // A new hour: the addresses are sealed anew (12 to 13 hours ahead again), and the version with them.
    vi.setSystemTime(Date.parse('2026-12-04T11:01:00Z'));
    const later = await ask(etags(replaced));
    for (const [kind, seen] of Object.entries(later)) {
      expect(seen.status, kind).toBe(200);
      expect(seen.picture, kind).not.toBe(replaced[kind]!.picture);
      expect(seen.etag, kind).not.toBe(replaced[kind]!.etag);
    }
    // A widget without pictures keeps its version across the hour (nothing of it changed).
    const notes = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.notes.url as string;
    const held = (await fetchWidget(notes)).headers.get('etag')!;
    vi.setSystemTime(Date.parse('2026-12-04T12:30:00Z'));
    expect((await fetchWidget((await world.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.notes.url, { 'if-none-match': held })).status).toBe(304);
  });

  it('steady addresses: the same for an hour and one viewer, another for another viewer or hour, valid 12 to 13 hours', () => {
    let now = Date.parse('2026-12-04T10:05:00Z');
    const sealer = new Sealer(Buffer.alloc(32, 7), () => now);
    const fields = { k: 'wp', o: 'alice', w: 'todo', p: 'chart', i: 'a'.repeat(24), a: 's', u: 'bob' };
    const a = sealer.sealSteady('given', fields);
    now += 50 * 60_000;
    expect(sealer.sealSteady('given', fields)).toBe(a);
    expect(sealer.sealSteady('given', { ...fields, u: 'carol' })).not.toBe(a);
    expect(sealer.sealSteady('other', fields)).not.toBe(a);
    expect(sealer.open('given', a)).toEqual(fields);
    expect(sealer.open('other', a)).toBeNull();
    // A random seal of the same fields differs every time.
    expect(sealer.seal('given', fields)).not.toBe(sealer.seal('given', fields));
    now = Date.parse('2026-12-04T11:00:01Z');
    const b = sealer.sealSteady('given', fields);
    expect(b).not.toBe(a);
    expect(a.length).toBe(b.length);
    // Sealed at 10:05, valid until the end of the hour 12 hours on (12 to 13 hours), not a moment longer.
    now = Date.parse('2026-12-04T22:59:59Z');
    expect(sealer.open('given', a)).toEqual(fields);
    now = Date.parse('2026-12-04T23:00:00Z');
    expect(sealer.open('given', a)).toBeNull();
    expect(sealer.open('given', b)).toEqual(fields);
  });
});

describe('the one limit, a suspended account, and a board on the hub', () => {
  it('given files count toward UPLOADS_LIMIT_MB, and so a snapshot that would go beyond it is refused, saying what makes room', async () => {
    const limit = 48 * 1024;
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0, config: { uploadsLimitBytes: limit } });
    world.addUser('alice');
    await snapshot('alice');
    const others = (await server().runnerUploads.usage(idFor('alice'))).total;
    expect((await give('alice', Buffer.alloc(limit - others - 2048, 65), { name: 'big.txt' })).status).toBe(201);
    expect((await server().runnerUploads.usage(idFor('alice'))).of({ kind: 'given' })).toBe(limit - others - 2048);
    // A larger page on the board would take the account beyond the one limit: refused, files named.
    const bigger = await world.api('PUT', '/api/workspace/snapshot/draft', {
      token: 'alice',
      body: { commit: 'abc1235', files: boardFiles({ 'widgets/notes/index.html': `<!doctype html><p>${'x'.repeat(4096)}</p>` }) },
    });
    expect([bigger.status, bigger.body.error.code]).toEqual([413, 'workspace_uploads_full']);
    expect(bigger.body.error.message).toContain('the files and pictures it gave');
    expect(bigger.body.error.message).toContain('bin/board file remove');
    // The board was told once, in words that name the files.
    const chat = await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' });
    expect(chat.body.messages.filter((m) => m.text.includes('with the files and pictures it gave you'))).toHaveLength(1);
    const listed = await world.api('GET', '/api/files', { as: 'alice' });
    expect(listed.body).toMatchObject({ used: limit - others - 2048, kept: limit - 2048, limit });
  });

  it('a suspended account gives nothing, and its files and pictures are as if they did not exist until it is unsuspended', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0 });
    world.addUser('alice');
    await snapshot('alice');
    const chatFile = await give('alice', Buffer.from('a,b\n1,2\n'), { name: 'week.csv' });
    expect((await give('alice', await png(), { name: 'chart.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    const fileUrl = await chatAddress(chatFile.body.ref);
    const doc = await fetchWidget((await world.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo.url);
    const pictureUrl = pictureIn(await doc.text(), 'chart')!;
    expect([(await fetchWidget(fileUrl)).status, (await fetchWidget(pictureUrl)).status]).toEqual([200, 200]);

    expect(server().accounts.setSuspended(idFor('alice'), true)).toBe(true);
    expect((await give('alice', await png(), { name: 'more.png' })).status).toBe(401);
    // At the addresses made before: as if they did not exist, a picture and a download alike.
    expect([(await fetchWidget(fileUrl)).status, (await fetchWidget(pictureUrl)).status]).toEqual([404, 404]);

    expect(server().accounts.setSuspended(idFor('alice'), false)).toBe(true);
    // The picture is back at its address; the chat's address was its session's, which suspending ended.
    expect((await fetchWidget(pictureUrl)).status).toBe(200);
    expect((await fetchWidget(fileUrl)).status).toBe(403);
    world.session('alice');
    expect((await fetchWidget(await chatAddress(chatFile.body.ref))).status).toBe(200);
  });

  it('a board on the hub: no workspace can give; what one gave stays the person\'s, does not count for the hub\'s edits, and a tile the hub removes takes its pictures', async () => {
    const limit = 40 * 1024;
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0, config: { uploadsLimitBytes: limit } });
    world.addUser('alice');
    const accounts = server().accounts;
    await snapshot('alice');
    const others = (await server().runnerUploads.usage(idFor('alice'))).total;
    const chatFile = await give('alice', Buffer.alloc(limit - others - 1024, 66), { name: 'export.bin' });
    expect(chatFile.status).toBe(201);
    const picture = await give('alice', await png(), { name: 'chart.png', widget: 'todo', key: 'chart' });
    expect(picture.status).toBe(201);

    // The person removes the token: the board comes back to the hub.
    accounts.revokeWorkspaceToken(idFor('alice'));
    await boardCameToHub(world.hub.context, idFor('alice'), accounts.moveWorkspace(idFor('alice'), 'hub'));
    expect(accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
    // Nothing can give now: the workspace's token is gone, and the hub's board has no runner.
    expect((await give('alice', await png(), { name: 'more.png' })).status).toBe(401);
    // What the workspace gave stays the person's: listed, and the tile shows its picture as it last had it.
    const listed = await world.api('GET', '/api/files', { as: 'alice' });
    expect(listed.body.files.map((f: { id: string }) => f.id).sort()).toEqual([chatFile.body.id, picture.body.id].sort());
    const todo = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo.url as string;
    const pictureUrl = pictureIn(await (await fetchWidget(todo)).text(), 'chart')!;
    expect((await fetchWidget(pictureUrl)).status).toBe(200);
    // The hub's edits count its views and history, not what a former workspace left.
    const edited = await world.api('PUT', '/api/theme', { as: 'alice', body: { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' } });
    expect(edited.status, edited.text).toBe(202);
    expect(edited.body.outcome).toMatchObject({ ok: true });
    // A tile the hub removes takes its pictures with it; the chat's file stays.
    const removed = await world.api('DELETE', '/api/widgets/todo', { as: 'alice' });
    expect([removed.status, removed.body.outcome?.ok]).toEqual([202, true]);
    expect((await world.api('GET', '/api/files', { as: 'alice' })).body.files.map((f: { id: string }) => f.id)).toEqual([chatFile.body.id]);
    expect((await fetchWidget(pictureUrl)).status).toBe(404);
    // And the person can still delete it.
    expect((await world.api('DELETE', `/api/files/${chatFile.body.id}`, { as: 'alice' })).status).toBe(200);
  });
});

describe('a picture in a tile of a folder', () => {
  it('a widget in a folder gets its pictures and a new version when one is given, as a tile does', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0 });
    world.addUser('alice');
    const board = {
      version: 1,
      title: 'Folders',
      pinned: [{ folder: 'week', groupTitle: 'Week', cover: 'todo', x: 0, y: 0, w: 6, h: 4, subTiles: [{ widget: 'todo', x: 0, y: 0, w: 6, h: 4 }, { widget: 'notes', x: 6, y: 0, w: 6, h: 4 }] }],
    };
    await snapshot('alice', boardFiles({ 'board.json': JSON.stringify(board) }));
    const before = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
    expect(before.board.pinned[0].subTiles[1].widget).toBe('notes');
    expect((await give('alice', await png(), { name: 'map.png', widget: 'notes', key: 'map' })).status).toBe(201);
    const after = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
    // The tile's frame is mounted anew for its new version, and its document names the picture.
    expect(after.widgets.notes.revision).not.toBe(before.widgets.notes.revision);
    expect(after.widgets.todo.revision).toBe(before.widgets.todo.revision);
    const address = pictureIn(await (await fetchWidget(after.widgets.notes.url)).text(), 'map');
    expect(address).toMatch(/\/f\//);
    expect((await fetchWidget(address!)).status).toBe(200);
    // A picture stays with its widget while it is in a folder: an upload that keeps it keeps the picture.
    await snapshot('alice', boardFiles({ 'board.json': JSON.stringify(board), 'widgets/todo/index.html': '<!doctype html><p>todo v2</p>' }));
    expect((await fetchWidget(address!)).status).toBe(200);
  });
});

describe('what /f/ answered and the picture lane, under fixed labels', () => {
  it('counts served, not valid, not there and too many, and shows the lane, with no label value but the fixed ones', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0 });
    world.addUser('alice');
    await snapshot('alice');
    expect((await give('alice', await png(), { name: 'chart.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    const doc = await fetchWidget((await world.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo.url);
    const address = pictureIn(await doc.text(), 'chart')!;
    expect((await fetchWidget(address)).status).toBe(200);
    expect((await fetchWidget(`${address}?v=2`)).status).toBe(404);
    expect((await fetchWidget(`${world.hub.config.widgetOrigin}/f/${'A'.repeat(60)}`)).status).toBe(403);
    expect(server().givenFiles.answers).toEqual({ served: 1, notValid: 1, notFound: 1, tooMany: 0 });

    const text = world.hub.metrics.render();
    expect(text).toContain('tilee_given_file_answers_total{answer="served"} 1');
    expect(text).toContain('tilee_given_file_answers_total{answer="not_valid"} 1');
    expect(text).toContain('tilee_given_file_answers_total{answer="not_found"} 1');
    expect(text).toContain('tilee_given_file_answers_total{answer="too_many"} 0');
    expect(text).toContain('tilee_pictures_total{outcome="drawn"} 1');
    expect(text).toContain('tilee_picture_lane_refused_total{reason="lane_full"} 0');
    expect(text).toContain('tilee_picture_lane_refused_total{reason="account"} 0');
    expect(text).toContain('tilee_picture_lane_wait_ms_count 1');
    expect(text).toMatch(/tilee_picture_lane_wait_ms_bucket\{le="\+Inf"\} 1/);
    // Every label value of the exposition is one of the fixed lists (none names an account or an address).
    for (const line of text.split('\n')) {
      const braces = /^[a-z_][a-z0-9_]*\{(.*)\} /.exec(line);
      if (!braces) continue;
      for (const pair of braces[1]!.matchAll(/([a-z_]+)="((?:[^"\\]|\\.)*)"/g)) expect(LABEL_VALUES[pair[1]!], line).toContain(pair[2]);
    }
  });
});
