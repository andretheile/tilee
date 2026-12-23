// What a workspace gives, under load and attack: what is on its way is bounded before a byte of it
// is read, goes to disk, and costs the day what it declared when it does not come whole; an
// account's day; pictures drawn in a lane of their own, by a process of their own, which one
// account cannot hold; a replaced picture's new address reaching an open widget; the file path's
// own limits, which a widget cannot spend; and what the person and a run can see and delete.

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

const MB = 1024 * 1024;
let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

async function start(options: HubOptions & { config?: Partial<HubConfig> } = {}, handles = ['alice']): Promise<World> {
  world = await createWorld({ routineTickMs: 0, givenSweepMs: 0, ...options });
  for (const handle of handles) {
    world.addUser(handle);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
  }
  return world;
}

/** A body of `total` bytes in pieces of at most 256 KB, read only when the hub reads; `stallAfter` holds it there. */
function body(total: number, stallAfter = Infinity) {
  const state = { pulled: 0 };
  let release: () => void = () => {};
  const stalled = new Promise<void>((resolve) => (release = resolve));
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (state.pulled >= stallAfter) await stalled;
        if (state.pulled >= total) return controller.close();
        const size = Math.min(256 * 1024, total - state.pulled);
        state.pulled += size;
        controller.enqueue(new Uint8Array(size).fill(0x41));
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state, release };
}

type GiveOptions = { name: string; length?: number | null; widget?: string; key?: string; token?: string };
function giveInit(raw: Buffer | ReadableStream<Uint8Array>, opts: GiveOptions) {
  const headers: Record<string, string> = { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(opts.name) };
  const length = opts.length === undefined ? (Buffer.isBuffer(raw) ? raw.length : null) : opts.length;
  if (length !== null) headers['content-length'] = String(length);
  if (opts.widget) headers['x-file-widget'] = opts.widget;
  if (opts.key) headers['x-file-key'] = opts.key;
  // How much of a body the hub itself reads, and what it answers to one that ends too early.
  const inProcess = !Buffer.isBuffer(raw) || opts.length !== undefined;
  return { token: opts.token ?? 'alice', raw: raw as never, headers, inProcess };
}
const give = (w: World, raw: Buffer | ReadableStream<Uint8Array>, opts: GiveOptions) => w.api('POST', '/api/workspace/files', giveInit(raw, opts));
/** The same, as the response itself (its headers). */
const giveResponse = (w: World, raw: Buffer | ReadableStream<Uint8Array>, opts: GiveOptions) => w.request('POST', '/api/workspace/files', giveInit(raw, opts));

const arrivingDir = (w: World) => path.join(w.dataDir, 'given-arriving');

describe('what is on its way is bounded before it is read', () => {
  it('an account at its limit, a body without a length and one larger than a file may be: refused before a byte of it is read', async () => {
    const w = await start({ config: { uploadsLimitBytes: 64 * 1024 } });
    const others = (await w.hub.context.server!.runnerUploads.usage(idFor('alice'))).total;
    expect((await give(w, Buffer.alloc(64 * 1024 - others - 100, 0x41), { name: 'fill.txt' })).status).toBe(201);
    const full = body(20 * MB);
    const refused = await give(w, full.stream, { name: 'more.bin', length: 20 * MB });
    expect([refused.status, refused.body.error.code]).toEqual([413, 'workspace_uploads_full']);
    expect(full.state.pulled).toBe(0);

    const unknown = body(1000);
    const noLength = await give(w, unknown.stream, { name: 'x.bin', length: null });
    expect([noLength.status, noLength.body.error.code, unknown.state.pulled]).toEqual([411, 'length_required', 0]);
    const large = body(21 * MB);
    const tooLarge = await give(w, large.stream, { name: 'x.bin', length: 21 * MB });
    expect([tooLarge.status, tooLarge.body.error.code, large.state.pulled]).toEqual([413, 'file_too_large', 0]);
    // A widget's 20 pictures and an unknown widget, likewise.
    const toWidget = body(1000);
    const unknownWidget = await give(w, toWidget.stream, { name: 'p.png', length: 1000, widget: 'nope', key: 'k' });
    expect([unknownWidget.body.error.code, toWidget.state.pulled]).toEqual(['unknown_widget', 0]);
  });

  it('at most 2 bodies of an account at once, and the server\'s room: one more is 503 busy with Retry-After before it is read', async () => {
    const w = await start({ givenFileMaxBytes: 1 * MB, config: { givenArrivingBytes: 2 * MB } }, ['alice', 'bob', 'carol']);
    // Small ones: two of alice's arrive at once, the third waits outside.
    const a1 = body(100 * 1024, 50 * 1024);
    const a2 = body(100 * 1024, 50 * 1024);
    const first = give(w, a1.stream, { name: 'a1.bin', length: 100 * 1024 });
    const second = give(w, a2.stream, { name: 'a2.bin', length: 100 * 1024 });
    await waitFor(() => (a1.state.pulled > 0 && a2.state.pulled > 0 ? true : undefined));
    const a3 = body(1000);
    const third = await giveResponse(w, a3.stream, { name: 'a3.bin', length: 1000 });
    expect([third.status, ((await third.json()) as { error: { code: string } }).error.code, a3.state.pulled]).toEqual([503, 'busy', 0]);
    expect(third.headers.get('retry-after')).toBe('10');
    a1.release();
    a2.release();
    expect([(await first).status, (await second).status]).toEqual([201, 201]);

    // The room: an account holds at most a quarter of it, but always one file at its largest (1 MB here);
    // with alice's and bob's largest on their way, carol waits.
    const big1 = body(1 * MB, 256 * 1024);
    const big2 = body(1 * MB, 256 * 1024);
    const one = give(w, big1.stream, { name: 'b1.bin', length: 1 * MB });
    const two = give(w, big2.stream, { name: 'b2.bin', length: 1 * MB, token: 'bob' });
    await waitFor(() => (big1.state.pulled > 0 && big2.state.pulled > 0 ? true : undefined));
    const alsoAlice = body(1000);
    expect((await give(w, alsoAlice.stream, { name: 'c.bin', length: 1000 })).body.error.code).toBe('busy');
    const carol = body(1000);
    expect((await give(w, carol.stream, { name: 'c.bin', length: 1000, token: 'carol' })).body.error.code).toBe('busy');
    expect([alsoAlice.state.pulled, carol.state.pulled]).toEqual([0, 0]);
    // While it arrives, a body is on disk, not in the hub's memory.
    const parts = fs.readdirSync(arrivingDir(w)).filter((f) => f.endsWith('.part'));
    expect(parts.length).toBe(2);
    for (const part of parts) expect(fs.statSync(path.join(arrivingDir(w), part)).size).toBeGreaterThan(0);
    big1.release();
    big2.release();
    expect([(await one).status, (await two).status]).toEqual([201, 201]);
    expect(fs.readdirSync(arrivingDir(w))).toEqual([]);
  });

  it('a body that does not arrive whole within its time is 408, keeps nothing, and gives its place back', async () => {
    const w = await start({ giveBodyMs: 300 });
    const stuck = body(1 * MB, 256 * 1024);
    const late = await give(w, stuck.stream, { name: 'slow.bin', length: 1 * MB });
    expect([late.status, late.body.error.code]).toEqual([408, 'too_slow']);
    expect(fs.readdirSync(arrivingDir(w))).toEqual([]);
    expect((await w.api('GET', '/api/files', { as: 'alice' })).body.files).toEqual([]);
    const short = await give(w, Buffer.alloc(10, 0x41), { name: 'short.bin', length: 20 });
    expect([short.status, short.body.error.code]).toEqual([400, 'incomplete']);
    expect((await give(w, Buffer.alloc(10, 0x41), { name: 'ok.bin' })).status).toBe(201);
  });
});

describe('a body that does not come whole costs the day what it declared', () => {
  it('four accounts that each hold the room with a body of 16 MB that sends nothing are charged 16 MB of their day each', async () => {
    const handles = ['mallory', 'marvin', 'mabel', 'maxine', 'alice'];
    const w = await start({ giveBodyMs: 800 }, handles);
    const stalled = handles.slice(0, 4).map((h) => give(w, body(16 * MB, 0).stream, { name: 'slow.bin', length: 16 * MB, token: h }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // While they hold it, the room is full; each is charged what it declared.
    expect((await give(w, Buffer.alloc(1000, 0x41), { name: 'a.txt', token: 'alice' })).body.error.code).toBe('busy');
    const answers = await Promise.all(stalled);
    expect(answers.map((a) => a.body.error.code)).toEqual(['too_slow', 'too_slow', 'too_slow', 'too_slow']);
    expect(handles.slice(0, 4).map((h) => w.hub.context.server!.givenFiles.bytesToday(idFor(h)))).toEqual([16 * MB, 16 * MB, 16 * MB, 16 * MB]);
    // One that ends short of what it declared is charged its declared length too.
    const short = await give(w, Buffer.alloc(10, 0x41), { name: 'short.bin', length: 5 * MB, token: 'alice' });
    expect(short.body.error.code).toBe('incomplete');
    expect(w.hub.context.server!.givenFiles.bytesToday(idFor('alice'))).toBe(5 * MB);
  }, 30_000);
});

describe('an account\'s day', () => {
  it('what an account gives in a day is bounded, counted as it arrives, before the body is read', async () => {
    const w = await start({ config: { givenBytesPerDay: 3 * MB } });
    const picture = await sharp({ create: { width: 512, height: 512, channels: 3, background: { r: 0, g: 0, b: 0 }, noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
    expect(picture.length).toBeGreaterThan(700 * 1024);
    for (let i = 0; i < 4 && (await give(w, picture, { name: 'big.png', widget: 'todo', key: 'big' })).status === 201; i++);
    const next = body(picture.length);
    const refused = await giveResponse(w, next.stream, { name: 'big.png', length: picture.length, widget: 'todo', key: 'big' });
    expect([refused.status, ((await refused.json()) as { error: { code: string } }).error.code, next.state.pulled]).toEqual([429, 'day_full', 0]);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(80_000);
    expect(w.hub.context.server!.givenFiles.bytesToday(idFor('alice'))).toBeLessThanOrEqual(3 * MB);
  });
});

describe('pictures are drawn in a lane of their own, each by a process of its own', () => {
  it('a picture is drawn by the lane, and a 20 MB JPEG of empty segments is refused there', async () => {
    const w = await start();
    const lane = w.hub.context.server!.pictures;
    const before = lane.stats().done;
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
    expect((await give(w, png, { name: 'p.png' })).body).toMatchObject({ picture: true, width: 64, height: 48 });
    const n = Math.floor((20 * MB - 64) / 4);
    const segments = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) segments.writeUInt32BE(0xffdb0002, i * 4);
    const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]);
    const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x01]);
    const bomb = Buffer.concat([Buffer.from([0xff, 0xd8]), segments, sof, sos, Buffer.from([0xff, 0xd9])]);
    const refused = await give(w, bomb, { name: 'chart.jpg', widget: 'todo', key: 'chart' });
    expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_image']);
    expect(refused.body.error.message).toContain('parts besides its pixels');
    expect(lane.stats()).toMatchObject({ done: before + 1, waiting: 0, drawing: 0, available: true });
  }, 60_000);

  it('one account cannot hold the lane: its 30 slow pictures are mostly refused busy, and another account\'s picture is drawn in about the time of one', async () => {
    const w = await start({}, ['mallory', 'alice']);
    // 6,000 x 4,000 of one colour in 1 KB: about a second of drawing each.
    const slow = await sharp({ create: { width: 6000, height: 4000, channels: 3, background: '#336699' } }).webp({ lossless: true }).toBuffer();
    const small = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const one = performance.now();
    expect((await give(w, slow, { name: 'one.webp', token: 'mallory' })).body.picture).toBe(true);
    const onePicture = performance.now() - one;
    const mallory: Promise<number>[] = [];
    for (let i = 0; i < 30; i++) {
      mallory.push(give(w, slow, { name: `s${i}.webp`, token: 'mallory' }).then((r) => r.status));
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const lane = w.hub.context.server!.pictures.stats();
    expect(lane.waiting + lane.drawing).toBeLessThanOrEqual(2);
    const a0 = performance.now();
    const alice = await give(w, small, { name: 'mine.png' });
    const aliceMs = performance.now() - a0;
    const statuses = await Promise.all(mallory);
    console.log(`[given-files-limits] one slow picture ${onePicture.toFixed(0)} ms; mallory's 30: ${statuses.filter((s) => s === 201).length} drawn, ${statuses.filter((s) => s === 503).length} busy; alice's picture ${aliceMs.toFixed(0)} ms`);
    expect(alice.body.picture).toBe(true);
    expect(statuses.filter((s) => s === 503).length).toBeGreaterThanOrEqual(26);
    // At most the picture being drawn before hers, and her own.
    expect(aliceMs).toBeLessThan(2.5 * onePicture + 1000);
  }, 120_000);

  it('a hub whose drawing process cannot start: a picture of the chat is a download with a sentence that says so, a widget\'s is refused, and the log says it once', async () => {
    const copy = path.join(await tempDir('lane-fail-'), 'FAIL_CHECK-child.ts');
    fs.copyFileSync(new URL('./picture-child-stand-in.ts', import.meta.url), copy);
    const log: string[] = [];
    const w = await start({ pictureChildUrl: new URL(`file://${copy}`), log: (line) => log.push(line) });
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } }).png().toBuffer();
    const chat = await give(w, png, { name: 'p.png' });
    expect(chat.body).toMatchObject({ picture: false, notPicture: 'kept as a download, not shown as a picture: this server cannot draw pictures now: the program that draws them anew could not be started' });
    const widget = await give(w, png, { name: 'p.png', widget: 'todo', key: 'p' });
    expect([widget.status, widget.body.error.code]).toEqual([503, 'pictures_unavailable']);
    expect(log.filter((line) => line.startsWith('pictures.unavailable'))).toHaveLength(1);
  }, 30_000);
});

describe('a replaced picture reaches an open widget', () => {
  it('a new address for the new picture, the old one 404, and every open frame is told a new revision', async () => {
    const w = await start({}, ['alice', 'bob']);
    const page = await w.shell('alice');
    const bobPage = await w.shell('bob');
    const red = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
    const blue = await sharp({ create: { width: 3, height: 3, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toBuffer();
    const revisionOf = async () => (await w.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.todo.revision as string;
    const plain = await revisionOf();
    expect((await give(w, red, { name: 'a.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    const withRed = await revisionOf();
    expect(withRed).not.toBe(plain);
    const list = (await w.api('POST', '/api/lists', { as: 'alice', body: { name: 'B' } })).body.id as string;
    await w.api('PUT', `/api/lists/${list}/members/bob`, { as: 'alice' });
    await w.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [{ id: list, access: 'view' }], instance: false } });
    const sharedRevision = async () => (await w.api('GET', '/api/shared', { as: 'bob' })).body.widgets[0].revision as string;
    const bobBefore = await sharedRevision();

    const docUrl = (await w.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.todo.url as string;
    const addressIn = async () => JSON.parse(/"pictures":(\{[^}]*\})/.exec(await (await w.hub.widgetApp.request(docUrl)).text())![1]!).chart as string;
    const first = await addressIn();
    expect((await give(w, blue, { name: 'b.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    const second = await addressIn();
    expect(second).not.toBe(first);
    expect((await w.hub.widgetApp.request(first)).status).toBe(404);
    const served = await w.hub.widgetApp.request(second);
    expect((await sharp(Buffer.from(await served.arrayBuffer())).metadata()).width).toBe(3);
    expect(served.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');

    const withBlue = await revisionOf();
    expect(withBlue).not.toBe(withRed);
    const told = await waitFor(() => page.events.find((e) => e.event === 'widget' && (e.data as { revision: string }).revision === withBlue && (e.data as { view?: string }).view === 'draft'));
    expect(told.data).toMatchObject({ name: 'todo' });
    const bobAfter = await sharedRevision();
    expect(bobAfter).not.toBe(bobBefore);
    await waitFor(() => bobPage.events.find((e) => e.event === 'shared-widget' && (e.data as { revision: string }).revision === bobAfter));
  });
});

describe('the files\' own limit', () => {
  it('a board that loads many pictures again and again is not refused its own: /f/ does not share the public paths\' 120 a minute', async () => {
    const w = await start();
    const pic = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png().toBuffer();
    expect((await give(w, pic, { name: 'a.png', widget: 'todo', key: 'a' })).status).toBe(201);
    const docUrl = (await w.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.todo.url as string;
    const address = JSON.parse(/"pictures":(\{[^}]*\})/.exec(await (await w.hub.widgetApp.request(docUrl)).text())![1]!).a as string;
    const statuses = new Set<number>();
    for (let i = 0; i < 200; i++) statuses.add((await w.hub.widgetApp.request(address)).status);
    expect([...statuses]).toEqual([200]);
  });

  it('an address with a query is none, a picture is kept by the browser for good, and nonsense a widget asks for spends no allowance of real pictures', async () => {
    const w = await start();
    const pic = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png().toBuffer();
    expect((await give(w, pic, { name: 'a.png', widget: 'todo', key: 'a' })).status).toBe(201);
    const docUrl = (await w.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.todo.url as string;
    const address = JSON.parse(/"pictures":(\{[^}]*\})/.exec(await (await w.hub.widgetApp.request(docUrl)).text())![1]!).a as string;
    const served = await w.hub.widgetApp.request(address, { headers: { 'sec-fetch-dest': 'image' } });
    expect(served.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    for (const query of ['?n=0', '?n=1', '?', '?a=b&c=d']) expect((await w.hub.widgetApp.request(`${address}${query}`)).status, query).toBe(404);
    // 1,200 requests for addresses that are nothing: they spend their own table, and the person's picture is still served.
    const codes = new Map<number, number>();
    for (let i = 0; i < 1200; i++) {
      const status = (await w.hub.widgetApp.request(`http://localhost:4401/f/AAAA${i}`, { headers: { 'sec-fetch-dest': 'image' } })).status;
      codes.set(status, (codes.get(status) ?? 0) + 1);
    }
    // The 4 queries above were refusals too: 600 refusals a minute in all, then 429 for nonsense only.
    expect(Object.fromEntries(codes)).toEqual({ 403: 596, 429: 604 });
    expect((await w.hub.widgetApp.request(address, { headers: { 'sec-fetch-dest': 'image' } })).status).toBe(200);
  }, 60_000);
});

describe('what was given, seen and deleted', () => {
  it('the page lists and deletes with a session; a run lists and removes with its token (bin/board file list and remove); neither reaches the other\'s path', async () => {
    const w = await start();
    await w.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await w.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const runner = await w.runner('alice');
    const page = await w.shell('alice');
    const a = await give(w, Buffer.from('one\n'), { name: 'one.txt' });
    const b = await give(w, Buffer.from('two\n'), { name: 'two.txt' });
    const pic = await give(w, await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 1, g: 1, b: 1 } } }).png().toBuffer(), { name: 'p.png', widget: 'todo', key: 'p' });
    await waitFor(() => (page.events.some((e) => e.event === 'given-files') ? true : undefined));

    const listed = await w.api('GET', '/api/files', { as: 'alice' });
    expect(listed.body.files.map((f: { name: string; ref: string | null; kind: string }) => [f.name, f.ref, f.kind])).toEqual([
      ['p.png', null, 'widget'],
      ['two.txt', b.body.ref, 'chat'],
      ['one.txt', a.body.ref, 'chat'],
    ]);
    expect((await w.api('DELETE', `/api/files/${a.body.id}`, { as: 'alice' })).status).toBe(200);

    for (const mode of ['assistant', 'builder'] as const) {
      const sent = await w.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'list them', conversation: mode } });
      const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
      await w.answer('alice', trigger.id!, true);
      const auth = { authorization: `Bearer ${trigger.runToken}` };
      const seen = await w.api('GET', '/api/workspace/files', { headers: auth });
      expect(seen.status, mode).toBe(200);
      expect(seen.body.files.map((f: { name: string }) => f.name)).toContain('two.txt');
      expect((await w.api('GET', '/api/files', { headers: auth })).status, mode).toBe(403);
      await w.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    }
    const sent = await w.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'remove it', conversation: 'assistant' } });
    const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
    await w.answer('alice', trigger.id!, true);
    const auth = { authorization: `Bearer ${trigger.runToken}` };
    expect((await w.api('DELETE', `/api/workspace/files/${b.body.ref}`, { headers: auth })).status).toBe(200);
    expect((await w.api('DELETE', `/api/workspace/files/${pic.body.id}`, { headers: auth })).status).toBe(200);
    expect((await w.api('DELETE', `/api/workspace/files/${b.body.ref}`, { headers: auth })).status).toBe(404);
    expect((await w.api('GET', '/api/files', { as: 'alice' })).body).toMatchObject({ used: 0, files: [] });
    // A session does not use the run's path, nor another account's file.
    expect((await w.api('GET', '/api/workspace/files', { as: 'alice' })).status).toBe(403);
  });

  it('a run removes a picture of a widget only where it may write that widget\'s data', async () => {
    const w = await start();
    await w.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await w.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const runner = await w.runner('alice');
    const png = () => sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 3, g: 3, b: 3 } } }).png().toBuffer();
    const shared = await give(w, await png(), { name: 'hero.png', widget: 'todo', key: 'hero' });
    const chat = await give(w, Buffer.from('notes\n'), { name: 'notes.txt' });
    expect((await w.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(201);
    const runOf = async (conversation: 'assistant' | 'builder') => {
      const sent = await w.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'tidy up', conversation } });
      const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
      await w.answer('alice', trigger.id!, true);
      return { auth: { authorization: `Bearer ${trigger.runToken}` }, end: () => w.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } }) };
    };
    const assistant = await runOf('assistant');
    // As its data: the assistant in a chat changes a widget that is on a public link, and removes its picture.
    expect((await w.api('PUT', '/api/data/todo', { headers: assistant.auth, body: { x: 1 } })).status).toBe(200);
    expect((await w.api('DELETE', `/api/workspace/files/${shared.body.id}`, { headers: assistant.auth })).status).toBe(200);
    // A file of the chat it may remove.
    expect((await w.api('DELETE', `/api/workspace/files/${chat.body.ref}`, { headers: assistant.auth })).status).toBe(200);
    await assistant.end();
    // Once the widget is seen by nobody else, its picture too.
    expect((await w.api('DELETE', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(200);
    const again = await runOf('assistant');
    const other = await give(w, await png(), { name: 'side.png', widget: 'todo', key: 'side' });
    expect((await w.api('DELETE', `/api/workspace/files/${other.body.id}`, { headers: again.auth })).status).toBe(200);
    await again.end();
    // A builder's run may remove a shared widget's picture, as it may write its data.
    expect((await w.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(201);
    const builder = await runOf('builder');
    const third = await give(w, await png(), { name: 'third.png', widget: 'todo', key: 'third' });
    expect((await w.api('DELETE', `/api/workspace/files/${third.body.id}`, { headers: builder.auth })).status).toBe(200);
    await builder.end();
  }, 60_000);
});
