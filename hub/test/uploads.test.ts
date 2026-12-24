// Files attached to a chat message, the hub's part: the page uploads each file
// with its session, a message names them, the agent-run trigger carries them, and the user's own
// runner fetches and confirms each, after which the hub's copy goes.
//
// Refusals first: only the signed-in owner uploads (no run token, no workspace token), only the
// owner's own runner fetches and deletes, only its own user's files; no file space, over the
// allowance or offline refuses with that reason; a file larger than the limit is cut off as it
// arrives, never held whole; at most 5 per message and 200 MB waiting per user; a preview is only
// what the page makes of a picture. Nothing of a file or its name goes into the hub's log, and the
// hub never keeps a file longer than an hour unnamed or a day unfetched, across a restart too.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHub } from './test-hub.ts';
import type { ChatResponse, UploadsResponse } from '../src/shared/types.ts';
import { UNFETCHED_KEEP_MS, UNNAMED_KEEP_MS, UPLOAD, UPLOAD_MAX_BYTES, UPLOADS_PER_MESSAGE, UPLOADS_WAITING_MAX_BYTES } from '../src/uploads.ts';
import { boardFiles, type EventStream, idFor, removeTempDirs, serverConfig, waitFor } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { AccountFiles } from '../src/account-files.ts';
import { AccountRecords } from '../src/account-records.ts';
import { patchRecord } from './records.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

const MB = 1024 * 1024;
let world: World;
let runner: EventStream;
let clock = Date.parse('2026-11-27T10:00:00.000Z');
type Trigger = Record<string, any>;

/** A small PNG preview, as a canvas would make one (the 8-byte signature and an IHDR start). */
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('0000000d49484452', 'hex'), Buffer.alloc(40, 1)]).toString('base64')}`;

async function setUp(options: Parameters<typeof createWorld>[0] = {}): Promise<void> {
  clock = Date.parse('2026-11-27T10:00:00.000Z');
  world = await createWorld({ now: () => clock, routineTickMs: 0, uploadSweepMs: 0, triggerTimeoutMs: 60_000, ...options });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } });
    world.separateUsers(handle);
    expect((await world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await usage(handle)).status).toBe(200);
  }
  runner = await world.runner('alice');
  await world.runner('bob');
}
afterEach(() => world.close());

const usage = (handle = 'alice', over = false) => world.api('PUT', '/api/workspace/usage', { token: handle, body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over } });

/** The page's upload: the file's bytes, its name percent-encoded in X-Upload-Name, its type in Content-Type. */
const upload = (bytes: Buffer | ReadableStream<Uint8Array>, name = 'runs.csv', type = 'text/csv', init: { as?: string; token?: string; headers?: Record<string, string> } = { as: 'alice' }) =>
  world.api('POST', '/api/chat/uploads', { ...init, raw: bytes, headers: { 'x-upload-name': encodeURIComponent(name), 'content-type': type, ...init.headers }, inProcess: !Buffer.isBuffer(bytes) });
const send = (text: string, attachments: string[] = [], extra: Record<string, unknown> = {}, conversation: 'assistant' | 'builder' = 'builder') =>
  world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation, attachments, ...extra } });
const triggers = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'agent-run').map((e) => e.data as Trigger);
const fetchAs = (id: string, token = 'alice') => world.request('GET', `/api/workspace/uploads/${id}`, { token });
const fileOf = (user: string, id: string) => path.join(world.dataDir, 'uploads', idFor(user), id);

/** A stream of `size` bytes in chunks, which counts how much of it was read. */
function source(size: number, chunk = 256 * 1024): { stream: ReadableStream<Uint8Array>; pulled: () => number; cancelled: () => boolean } {
  let sent = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= size) return controller.close();
      const n = Math.min(chunk, size - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n).fill(7));
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, pulled: () => sent, cancelled: () => cancelled };
}

describe('who may upload, fetch and delete (refusals first)', () => {
  beforeEach(() => setUp());

  it('only the signed-in owner uploads: no run token, no workspace token, no other site', async () => {
    const sent = await send('Look at this');
    const run = await waitFor(() => triggers()[0]);
    expect((await upload(Buffer.from('a,b\n1,2\n'), 'runs.csv', 'text/csv', { headers: { authorization: `Bearer ${run.runToken}` } })).status).toBe(403);
    expect((await upload(Buffer.from('a,b\n'), 'runs.csv', 'text/csv', { token: 'alice' })).status).toBe(403);
    expect((await world.api('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from('x'), headers: { 'x-upload-name': 'x.txt', origin: 'https://evil.example' } })).status).toBe(403);
    expect((await world.api('POST', '/api/chat/uploads', { raw: Buffer.from('x'), headers: { 'x-upload-name': 'x.txt' } })).status).toBe(401);
    expect(sent.status).toBe(202);
    expect(fs.readdirSync(path.join(world.dataDir, 'uploads')).flatMap((u) => fs.readdirSync(path.join(world.dataDir, 'uploads', idFor(u))))).toEqual([]);
  });

  it('only the owner\'s own runner fetches and deletes, its own user\'s files only', async () => {
    const { id } = (await upload(Buffer.from('secret,rows\n'))).body;
    expect(id).toMatch(/^up_[A-Za-z0-9_-]{32}$/);
    // A session, even the owner's: never served to a browser again.
    expect((await world.api('GET', `/api/workspace/uploads/${id}`, { as: 'alice' })).status).toBe(403);
    expect((await world.api('DELETE', `/api/workspace/uploads/${id}`, { as: 'alice' })).status).toBe(403);
    // Another user's runner: as if there were none.
    expect((await fetchAs(id, 'bob')).status).toBe(404);
    expect((await world.api('DELETE', `/api/workspace/uploads/${id}`, { token: 'bob' })).status).toBe(404);
    // A run token of the owner's own run.
    await send('Hello');
    const run = await waitFor(() => triggers()[0]);
    expect((await world.api('GET', `/api/workspace/uploads/${id}`, { headers: { authorization: `Bearer ${run.runToken}` } })).status).toBe(403);
    expect((await world.api('DELETE', `/api/workspace/uploads/${id}`, { headers: { authorization: `Bearer ${run.runToken}` }, noOrigin: true })).status).toBe(403);
    // Another user's session cannot name it in a message of their own.
    const bobs = await world.api('POST', '/api/chat/messages', { as: 'bob', body: { text: 'Mine now', conversation: 'builder', attachments: [id] } });
    expect(bobs.status).toBe(400);
    expect(bobs.body.error.code).toBe('unknown_upload');
    // Still there for its own runner.
    const res = await fetchAs(id);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('secret,rows\n');
  });
});

describe('the way of a file', () => {
  beforeEach(() => setUp());

  it('upload, a message that names it, the trigger that carries it, the fetch and the confirmation; the message keeps what the chat shows', async () => {
    const name = 'Läufe – März 2026.csv';
    const up = await upload(Buffer.from('day,km\n1,5\n'), name, 'text/csv; charset=utf-8');
    expect(up.status, up.text).toBe(201);
    expect(up.body).toEqual({ id: expect.stringMatching(/^up_/), name, size: 11, type: 'text/csv' });
    const id = up.body.id as string;
    // Outside the database, the hub's own: mode 600.
    expect(fs.statSync(fileOf('alice', id)).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(world.dataDir, 'hub.sqlite')).includes(Buffer.from('day,km'))).toBe(false);

    const sent = await send('Import this', [id]);
    expect(sent.status, sent.text).toBe(202);
    expect(sent.body.message.attachments).toEqual([{ id, name, size: 11, type: 'text/csv' }]);
    const trigger = await waitFor(() => triggers()[0]);
    expect(trigger.attachments).toEqual([{ id, name, size: 11, type: 'text/csv' }]);
    expect(trigger.prompt).toBe('Import this');

    const fetched = await fetchAs(id);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get('content-type')).toBe('application/octet-stream');
    expect(fetched.headers.get('content-length')).toBe('11');
    expect(decodeURIComponent(fetched.headers.get('x-upload-name')!)).toBe(name);
    expect(fetched.headers.get('x-upload-type')).toBe('text/csv');
    expect(await fetched.text()).toBe('day,km\n1,5\n');
    expect((await world.api('DELETE', `/api/workspace/uploads/${id}`, { token: 'alice' })).status).toBe(200);
    expect(fs.existsSync(fileOf('alice', id))).toBe(false);
    expect((await fetchAs(id)).status).toBe(404);
    // The chat still shows the file, in both conversations' own history, and after a reload.
    const chat = (await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as: 'alice' })).body;
    expect(chat.messages.find((m) => m.id === sent.body.message.id)?.attachments).toEqual([{ id, name, size: 11, type: 'text/csv' }]);
    // A file is named by one message only.
    expect((await send('Again', [id])).body.error.code).toBe('unknown_upload');
  });

  it('a message of files only, in either conversation; a picture with the preview the page made', async () => {
    const picture = (await upload(Buffer.from('not really a picture'), 'watch.png', 'image/png')).body.id as string;
    const sent = await send('', [picture], { previews: { [picture]: PNG } }, 'assistant');
    expect(sent.status, sent.text).toBe(202);
    expect(sent.body.message).toMatchObject({ text: '', attachments: [{ id: picture, name: 'watch.png', type: 'image/png', preview: PNG }] });
    const trigger = await waitFor(() => triggers()[0]);
    expect(trigger).toMatchObject({ mode: 'assistant', prompt: '', attachments: [{ id: picture, name: 'watch.png' }] });
    // Not the preview: the trigger carries name, size and type only.
    expect(trigger.attachments[0]).not.toHaveProperty('preview');
    expect((await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages[0]!.attachments?.[0]?.preview).toBe(PNG);
    expect((await send('', [])).body.error.code).toBe('empty_message');
  });

  it('a run that is going is no reason: the message waits in the queue with its files, which go with its run', async () => {
    expect((await send('First')).status).toBe(202);
    const first = await waitFor(() => triggers()[0]);
    const id = (await upload(Buffer.from('x'))).body.id as string;
    const second = await send('Second, with a file', [id]);
    expect(second.status, second.text).toBe(202);
    expect(second.body.run.status).toBe('queued');
    expect(triggers()).toHaveLength(1);
    await world.answer('alice', first.id, true);
    await world.api('POST', `/api/workspace/runs/${first.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
    const next = await waitFor(() => triggers()[1]);
    expect(next.attachments).toEqual([{ id, name: 'runs.csv', size: 1, type: 'text/csv' }]);
  });

  it('a file that waited more than a day for the workspace is not passed on, and the chat says so', async () => {
    expect((await send('First')).status).toBe(202);
    const first = await waitFor(() => triggers()[0]);
    const one = (await upload(Buffer.from('one'), 'kept.txt', 'text/plain')).body.id as string;
    const two = (await upload(Buffer.from('two'), 'lost.txt', 'text/plain')).body.id as string;
    await send('Both', [one, two]);
    // The first run takes more than a day: both files waited that long, and go.
    clock += UNFETCHED_KEEP_MS + 1000;
    await world.hub.context.server!.uploads.sweep();
    await world.answer('alice', first.id, true);
    await world.api('POST', `/api/workspace/runs/${first.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
    const next = await waitFor(() => triggers()[1]);
    expect(next).not.toHaveProperty('attachments');
    const notices = (await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as: 'alice' })).body.messages.filter((m) => m.notice === 'attachment');
    expect(notices.map((m) => m.text)).toEqual([
      'Not passed on to the agent, because it waited more than a day for your workspace: kept.txt, lost.txt. Attach them again if you still want the agent to have them.',
    ]);
  });
});

describe('the limits', () => {
  it('25 MB per file, read as it arrives and cut off at the limit; nothing of it is kept', async () => {
    await setUp();
    expect(UPLOAD_MAX_BYTES).toBe(25 * MB);
    const big = source(UPLOAD_MAX_BYTES + 4 * MB);
    const res = await upload(big.stream, 'export.zip', 'application/zip');
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('too_large');
    // It stopped reading right after the limit and let the sender go.
    expect(big.pulled()).toBeLessThanOrEqual(UPLOAD_MAX_BYTES + 512 * 1024);
    expect(big.cancelled()).toBe(true);
    expect(fs.readdirSync(path.join(world.dataDir, 'uploads', idFor('alice')))).toEqual([]);
    expect((await world.api<UploadsResponse>('GET', '/api/chat/uploads', { as: 'alice' })).body.waitingBytes).toBe(0);
    // A Content-Length that says too much is refused before anything is read.
    const declared = await upload(source(10).stream, 'export.zip', 'application/zip', { as: 'alice', headers: { 'content-length': String(UPLOAD_MAX_BYTES + 1) } });
    expect(declared.status).toBe(413);
    // Exactly the limit is taken.
    expect((await upload(source(UPLOAD_MAX_BYTES).stream, 'whole.bin', 'application/octet-stream')).status).toBe(201);
  });

  it('5 files per message; 200 MB waiting per user, those arriving included', async () => {
    await setUp({ uploadMaxBytes: 1 * MB, uploadsWaitingMaxBytes: 3 * MB });
    expect(UPLOADS_PER_MESSAGE).toBe(5);
    expect(UPLOADS_WAITING_MAX_BYTES).toBe(200 * MB);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await upload(source(MB).stream, `part-${i}.bin`, 'application/octet-stream')).body.id);
    const full = await upload(source(10).stream, 'one-more.bin');
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('uploads_full');
    expect((await world.api<UploadsResponse>('GET', '/api/chat/uploads', { as: 'alice' })).body).toMatchObject({ available: true, waitingBytes: 3 * MB });
    // Bob's room is his own.
    expect((await upload(source(10).stream, 'bobs.bin', 'application/octet-stream', { as: 'bob' })).status).toBe(201);
    // Sending them frees nothing until the runner has them; the runner's confirmation does.
    await world.api('DELETE', `/api/workspace/uploads/${ids[0]}`, { token: 'alice' });
    expect((await upload(source(10).stream, 'one-more.bin')).status).toBe(201);
    // Six ids in one message.
    const six = Array.from({ length: 6 }, (_, i) => `up_${'a'.repeat(31)}${i}`);
    expect((await send('Six', six)).body.error.code).toBe('too_many_attachments');
  });

  it('refuses with the reason: no separate users, no file space, over the allowance, offline; GET /api/chat/uploads says it first', async () => {
    await setUp();
    const reason = async (as = 'alice') => (await world.api<UploadsResponse>('GET', '/api/chat/uploads', { as })).body;
    expect(await reason()).toEqual({ available: true, reason: null, maxFileBytes: 25 * MB, maxFiles: 5, waitingBytes: 0, maxWaitingBytes: 200 * MB });
    const code = async () => (await upload(Buffer.from('x'))).body.error?.code;
    world.separateUsers('alice', false);
    expect((await reason()).reason).toBe('not_protected');
    expect(await code()).toBe('not_protected');
    world.separateUsers('alice', true);
    await usage('alice', true);
    expect(await code()).toBe('over_allowance');
    await usage('alice', false);
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    expect(await code()).toBe('workspace_offline');
    // Carol's runner has not reported a file space.
    world.addUser('carol');
    world.separateUsers('carol');
    await world.api('PUT', '/api/workspace/secrets', { token: 'carol', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
    expect((await reason('carol')).reason).toBe('no_file_space');
    expect((await upload(Buffer.from('x'), 'x.txt', 'text/plain', { as: 'carol' })).body.error.code).toBe('no_file_space');
  });

  it('a name is required, percent-encoded; a type that is not one is a plain file', async () => {
    await setUp();
    expect((await world.api('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from('x') })).body.error.code).toBe('invalid_name');
    expect((await upload(Buffer.from('x'), '%E0%A4%A', 'text/plain', { as: 'alice', headers: { 'x-upload-name': '%E0%A4%A' } })).body.error.code).toBe('invalid_name');
    expect((await upload(Buffer.from('x'), 'n'.repeat(256))).body.error.code).toBe('invalid_name');
    const odd = await upload(Buffer.from('x'), 'x', 'not a type<script>');
    expect(odd.body.type).toBe('application/octet-stream');
  });
});

describe('previews', () => {
  beforeEach(() => setUp());

  it('only what the page makes of a picture: PNG, JPEG or WebP data URLs of at most 64 KB, whose bytes are that type', async () => {
    const picture = async () => (await upload(Buffer.from('p'), 'p.jpg', 'image/jpeg')).body.id as string;
    const refused: [string, unknown][] = [
      ['an SVG', `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`],
      ['too large', `data:image/png;base64,${Buffer.concat([Buffer.from(PNG.split(',')[1]!, 'base64'), Buffer.alloc(70 * 1024)]).toString('base64')}`],
      ['another type', `data:text/html;base64,${Buffer.from('<p>hi</p>').toString('base64')}`],
      ['a PNG that is not one', `data:image/png;base64,${Buffer.from('GIF89a and more bytes here').toString('base64')}`],
      ['not base64', 'data:image/png,%89PNG'],
      ['an address', 'https://evil.example/p.png'],
      ['not text', { src: PNG }],
    ];
    for (const [why, preview] of refused) {
      const id = await picture();
      const res = await send('Look', [id], { previews: { [id]: preview } });
      expect(res.status, why).toBe(400);
      expect(res.body.error.code, why).toBe('invalid_preview');
    }
    // A preview for a file that is not a picture, or for no file of this message.
    const csv = (await upload(Buffer.from('a'), 'a.csv', 'text/csv')).body.id as string;
    expect((await send('Look', [csv], { previews: { [csv]: PNG } })).body.error.code).toBe('invalid_preview');
    const id = await picture();
    expect((await send('Look', [id], { previews: { [`up_${'b'.repeat(32)}`]: PNG } })).body.error.code).toBe('invalid_preview');
    // JPEG and WebP the page may make too.
    const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]).toString('base64')}`;
    expect((await send('Look', [id], { previews: { [id]: jpeg } })).status).toBe(202);
  });
});

describe('nothing of a file in the log', () => {
  it('neither its bytes nor its name', async () => {
    await setUp();
    const marker = 'UPLOAD-MARKER-4711';
    const id = (await upload(Buffer.from(`${marker}-content`), `${marker}-name.txt`, 'text/plain')).body.id as string;
    await send('Read it', [id]);
    const trigger = await waitFor(() => triggers()[0]);
    await (await fetchAs(id)).text();
    await world.api('DELETE', `/api/workspace/uploads/${id}`, { token: 'alice' });
    expect(trigger.attachments[0].name).toBe(`${marker}-name.txt`);
    expect(world.log.join('\n')).not.toContain(marker);
  });
});

describe('the clean-up', () => {
  it('an unnamed upload goes after an hour; a named one never fetched after a day; one fetched goes at once', async () => {
    await setUp();
    const unnamed = (await upload(Buffer.from('u'))).body.id as string;
    const named = (await upload(Buffer.from('n'))).body.id as string;
    await send('Keep this', [named]);
    clock += UNNAMED_KEEP_MS - 1000;
    await world.hub.context.server!.uploads.sweep();
    expect(fs.existsSync(fileOf('alice', unnamed))).toBe(true);
    clock += 2000;
    await world.hub.context.server!.uploads.sweep();
    expect(fs.existsSync(fileOf('alice', unnamed))).toBe(false);
    expect((await fetchAs(unnamed)).status).toBe(404);
    expect(fs.existsSync(fileOf('alice', named))).toBe(true);
    clock += UNFETCHED_KEEP_MS;
    await world.hub.context.server!.uploads.sweep();
    expect(fs.existsSync(fileOf('alice', named))).toBe(false);
    expect((await fetchAs(named)).status).toBe(404);
  });

  it('across a restart of the hub: what waited too long, halves of files and files without their row go at the start', async () => {
    await setUp();
    const old = (await upload(Buffer.from('old'))).body.id as string;
    const fresh = (await upload(Buffer.from('fresh'))).body.id as string;
    const dir = path.join(world.dataDir, 'uploads', idFor('alice'));
    // As a stop of the hub leaves them: a half of a file, a file whose row is gone.
    fs.writeFileSync(path.join(dir, `up_${'h'.repeat(32)}.part`), 'half');
    fs.writeFileSync(path.join(dir, `up_${'o'.repeat(32)}`), 'orphan');
    // The account removed: its files go at the next start.
    const bobs = (await upload(Buffer.from('bob'), 'b.txt', 'text/plain', { as: 'bob' })).body.id as string;
    const dataDir = world.dataDir;
    await world.close();
    const later = clock + UNNAMED_KEEP_MS + 1000;
    const files = new AccountFiles(dataDir);
    await patchRecord(await new AccountRecords(files).of(idFor('alice')), UPLOAD, fresh, { createdAt: new Date(later - 60_000).toISOString() });
    await files.close();
    // `fresh` is uploaded later than `old` in this story: move its time on.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare(`DELETE FROM users WHERE id = '${idFor('bob')}'`).run();
    db.close();
    const hub = createHub(serverConfig(dataDir), { now: () => later, routineTickMs: 0, uploadSweepMs: 0, log: () => {} });
    try {
      await hub.context.server!.uploads.sweep();
      expect(fs.readdirSync(dir).sort()).toEqual([fresh]);
      expect(fs.existsSync(path.join(dataDir, 'uploads', idFor('bob'), bobs))).toBe(false);
      expect(old).not.toBe(fresh);
    } finally {
      await hub.close();
    }
    // The world's own close() ran already.
    world = { close: async () => {} } as World;
  });
});
