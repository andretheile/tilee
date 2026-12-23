// Compressing widget documents never holds the main loop: a widget page of 1 MB is not compressed on
// the main loop at every request, nor before the 304 is decided, and `/w/` has a limit of requests.
//
// The measurement prints, for a widget document of 1 MB that compresses badly (an account's choice,
// within a snapshot's limits), the most the main thread computed in one turn of its loop
// (process.threadCpuUsage, as main-loop.test.ts judges: the computing kept off the loop, not the time
// a busy machine kept the thread from a processor), for each encoding: the first request, the one
// after the worker compressed it, and a revalidation (304).

import { randomBytes } from 'node:crypto';
import * as zlib from 'node:zlib';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { CompressedBodies, LOOP_COMPRESS_MAX_BYTES, SUPPORTED_ENCODINGS, type ContentEncoding } from '../src/compress.ts';
import type { Hub } from '../src/hub.ts';
import type { BoardResponse } from '../src/shared/types.ts';
import { SNAPSHOT_MAX_FILE_BYTES } from '@tilee/rules/snapshot';
import { DOCUMENT_REQUESTS_PER_MINUTE, type WidgetApp } from '../src/widget-server.ts';
import { idFor, boardFiles, cookiesFrom, freePort, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
import { createHub } from './test-hub.ts';

let hub: Hub | null = null;
afterEach(async () => {
  if (hub) await hub.close();
  hub = null;
});
afterAll(removeTempDirs);

const bodiesOf = (h: Hub) => (h.widgetApp as WidgetApp).compressedBodies;

/** A widget page of `bytes` that compresses badly: base64 of random bytes in a script. */
function heavyPage(bytes: number): string {
  const head = '<!doctype html><script>const d="';
  const tail = '"</script>';
  return head + randomBytes(bytes).toString('base64').slice(0, bytes - head.length - tail.length - 16) + tail;
}

async function ownerWithWidget(html: string, ports?: { port: number; widgetPort: number }) {
  const dataDir = await tempDir('hub-compression-loop-');
  hub = createHub(serverConfig(dataDir, ports));
  const base = hub.context.config.publicOrigin;
  const code = hub.context.server!.accounts.createInvite(null);
  const signUp = await hub.shellApp.request(`${base}/api/invites/${code}/accept`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ handle: 'mallory', name: 'Mallory', password: 'correct horse battery' }),
  });
  const { cookie } = cookiesFrom(signUp);
  const upload = async (page: string) => {
    const wsToken = hub!.context.server!.accounts.createWorkspaceToken(idFor('mallory'));
    const put = await hub!.shellApp.request(`${base}/api/workspace/snapshot/published`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${wsToken}` },
      body: JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': page }) }),
    });
    expect(put.status).toBe(200);
    const board = (await (await hub!.shellApp.request(`${base}/api/board?view=published`, { headers: { cookie } })).json()) as BoardResponse;
    return board.widgets.todo!.url;
  };
  const url = await upload(html);
  return { url, cookie, upload };
}

/** The main thread's processor time so far, in milliseconds. */
function computed(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) / 1000;
}

/** The most the main thread computed in one turn of its loop while `work` ran, and the longest turn by the clock. */
async function turnsDuring(work: () => Promise<void>): Promise<{ cpuMs: number; wallMs: number }> {
  let last = { at: performance.now(), cpu: computed() };
  let cpuMs = 0;
  let wallMs = 0;
  const timer = setInterval(() => {
    const now = { at: performance.now(), cpu: computed() };
    cpuMs = Math.max(cpuMs, now.cpu - last.cpu);
    wallMs = Math.max(wallMs, now.at - last.at);
    last = now;
  }, 1);
  await new Promise((resolve) => setTimeout(resolve, 3));
  await work();
  await new Promise((resolve) => setTimeout(resolve, 3));
  clearInterval(timer);
  return { cpuMs: Math.round(cpuMs * 10) / 10, wallMs: Math.round(wallMs * 10) / 10 };
}

function decode(bytes: Uint8Array, encoding: string | null): string {
  if (encoding === 'br') return zlib.brotliDecompressSync(bytes).toString('utf8');
  if (encoding === 'gzip') return zlib.gunzipSync(bytes).toString('utf8');
  if (encoding === 'zstd') return (zlib as unknown as { zstdDecompressSync: (b: Uint8Array) => Buffer }).zstdDecompressSync(bytes).toString('utf8');
  return Buffer.from(bytes).toString('utf8');
}

describe('a widget document of 1 MB', () => {
  it('is never compressed on the main loop: sent as it is while a worker compresses it once per encoding, then from what was kept; a 304 compresses nothing', async () => {
    const html = heavyPage(SNAPSHOT_MAX_FILE_BYTES);
    const { url } = await ownerWithWidget(html);
    const bodies = bodiesOf(hub!);
    const rows: Record<string, { first: string; kept: string; revalidated: string }> = {};
    for (const encoding of ['identity', ...SUPPORTED_ENCODINGS] as const) {
      let first: Response | null = null;
      const a = await turnsDuring(async () => {
        first = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': encoding } });
        await first.arrayBuffer();
      });
      expect(first!.status).toBe(200);
      // The first answer goes as it is; the worker compresses meanwhile.
      expect(first!.headers.get('content-encoding')).toBeNull();
      if (encoding !== 'identity') await waitFor(() => (bodies.stats().fromWorker + bodies.stats().notTaken >= SUPPORTED_ENCODINGS.indexOf(encoding) + 1 ? true : undefined));
      let second: Response | null = null;
      let bytes = new Uint8Array();
      const b = await turnsDuring(async () => {
        second = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': encoding } });
        bytes = new Uint8Array(await second.arrayBuffer());
      });
      const sent = second!.headers.get('content-encoding');
      expect(sent).toBe(encoding === 'identity' ? null : encoding);
      expect(decode(bytes, sent)).toContain(html.slice(-200));
      const before = bodies.stats();
      let revalidated: Response | null = null;
      const c = await turnsDuring(async () => {
        revalidated = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': encoding, 'if-none-match': second!.headers.get('etag')! } });
      });
      expect(revalidated!.status).toBe(304);
      const after = bodies.stats();
      expect([after.onLoop, after.toWorker, after.hits]).toEqual([before.onLoop, before.toWorker, before.hits]);
      rows[encoding] = { first: `${a.cpuMs} ms (${a.wallMs})`, kept: `${b.cpuMs} ms (${b.wallMs})`, revalidated: `${c.cpuMs} ms (${c.wallMs})` };
      // The main loop's bound of 50 ms; the computing on the loop is a few milliseconds (printed below).
      for (const m of [a, b, c]) expect(m.cpuMs).toBeLessThan(50);
    }
    const stats = bodies.stats();
    console.log('[compression, 1 MB widget document, computing per turn (longest turn by the clock)]', JSON.stringify(rows, null, 1), JSON.stringify(stats));
    expect(stats.onLoop).toBe(0);
    expect(stats.largestOnLoop).toBe(0);
    expect(stats.toWorker).toBe(SUPPORTED_ENCODINGS.length);
  });

  it('twenty requests at once for it leave another person\'s small request answered within 150 ms (best of three)', async () => {
    const ports = { port: await freePort(), widgetPort: await freePort() };
    const { url } = await ownerWithWidget(heavyPage(SNAPSHOT_MAX_FILE_BYTES), ports);
    await hub!.start();
    const get = (accept: string) => fetch(url, { headers: { 'accept-encoding': accept } }).then((res) => res.arrayBuffer());
    await get('gzip');
    await waitFor(() => (bodiesOf(hub!).stats().fromWorker + bodiesOf(hub!).stats().notTaken >= 1 ? true : undefined));
    const healthOnce = async () => {
      const started = performance.now();
      await (await fetch(`http://127.0.0.1:${ports.port}/api/health`)).text();
      return performance.now() - started;
    };
    const tries: { during: number[]; floodMs: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      const flood = Array.from({ length: 20 }, () => get('gzip'));
      await new Promise((resolve) => setTimeout(resolve, 2));
      const during = await Promise.all([healthOnce(), new Promise((r) => setTimeout(r, 40)).then(healthOnce)]);
      await Promise.all(flood);
      tries.push({ during: during.map((ms) => Math.round(ms)), floodMs: Math.round(performance.now() - started) });
      if (Math.max(...during) < 150) break;
    }
    console.log('[compression, twenty 1 MB documents at once]', JSON.stringify(tries));
    // A few milliseconds on a free machine; the bound has room for a loaded one (GitHub's runner took
    // 53 ms once). Compressing these on the main loop would hold a request for far longer.
    expect(Math.min(...tries.map((t) => Math.max(...t.during)))).toBeLessThan(150);
  });
});

describe('what is kept', () => {
  it('a small document is compressed on the loop once per version and encoding; its address serving another version drops the old one', async () => {
    const { url, upload } = await ownerWithWidget(`<!doctype html><p>${'version one. '.repeat(100)}</p>`);
    const bodies = bodiesOf(hub!);
    for (let i = 0; i < 3; i++) {
      const res = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br' } });
      expect(res.headers.get('content-encoding')).toBe('br');
      await res.arrayBuffer();
    }
    expect(bodies.stats()).toMatchObject({ onLoop: 1, hits: 2, entries: 1 });
    const first = bodies.stats().bytes;
    // Longer, and with the tile base (some 44 KB) still under what the loop compresses itself.
    const next = await upload(`<!doctype html><p>${'the second version, longer. '.repeat(100)}</p>`);
    const res = await hub!.widgetApp.request(next, { headers: { 'accept-encoding': 'br' } });
    expect(decode(new Uint8Array(await res.arrayBuffer()), res.headers.get('content-encoding'))).toContain('the second version');
    const now = bodies.stats();
    expect(now).toMatchObject({ onLoop: 2, entries: 1 });
    expect(now.bytes).not.toBe(first);
    expect(now.largestOnLoop).toBeLessThanOrEqual(LOOP_COMPRESS_MAX_BYTES);
  });

  it("a document in two languages is two versions at two addresses: each one's ETag is answered 304, and neither drops the other", async () => {
    const strings = '<script type="application/json" data-board-strings>{"en":{"hi":"Hello"},"de":{"hi":"Hallo"}}</script>';
    const { url } = await ownerWithWidget(`<!doctype html><p>{{t.hi}} ${'words. '.repeat(100)}</p>${strings}`);
    const bodies = bodiesOf(hub!);
    const ask = (locale: string, etag?: string) =>
      hub!.widgetApp.request(`${url}&locale=${locale}`, { headers: { 'accept-encoding': 'br', ...(etag ? { 'if-none-match': etag } : {}) } });
    const de = await ask('de-DE');
    const en = await ask('en-GB');
    expect(decode(new Uint8Array(await de.arrayBuffer()), 'br')).toContain('<p>Hallo ');
    expect(decode(new Uint8Array(await en.arrayBuffer()), 'br')).toContain('<p>Hello ');
    expect(de.headers.get('etag')).not.toBe(en.headers.get('etag'));
    expect((await ask('de-DE', de.headers.get('etag')!)).status).toBe(304);
    expect((await ask('en-GB', de.headers.get('etag')!)).status).toBe(200);
    expect(bodies.stats()).toMatchObject({ entries: 2, addresses: 2 });
    // A region is no version of its own: another German locale is the same document, its ETag
    // answered 304, and nothing more is kept, however many regions are asked for.
    const ch = await ask('de-CH');
    expect(ch.headers.get('etag')).toBe(de.headers.get('etag'));
    expect((await ask('de-LI', de.headers.get('etag')!)).status).toBe(304);
    for (const region of ['AA', 'BB', 'CC', 'DD']) expect((await ask(`de-${region}`)).status).toBe(200);
    expect(bodies.stats()).toMatchObject({ entries: 2, addresses: 2, onLoop: 2 });
  });

  it('is bounded in bytes and in addresses; a version shared by two addresses stays while one serves it', () => {
    const bodies = new CompressedBodies({ compressBeside: async () => new Uint8Array(), maxBytes: 4_000, accountBytes: 4_000, maxAddresses: 8 });
    const page = (i: number) => new TextEncoder().encode(`<p>${i} ${randomBytes(600).toString('hex')}</p>`);
    for (let i = 0; i < 40; i++) bodies.body(idFor('a'), `/w/a/${i}/`, `d${i}`, page(i), 'gzip');
    const stats = bodies.stats();
    expect(stats.bytes).toBeLessThanOrEqual(4_000);
    expect(stats.addresses).toBe(8);
    expect(stats.entries).toBeLessThanOrEqual(8);
    const shared = new CompressedBodies({ compressBeside: async () => new Uint8Array() });
    const doc = page(1);
    shared.body(idFor('a'), '/v/one/', 'same', doc, 'br');
    shared.body(idFor('a'), '/v/two/', 'same', doc, 'br');
    shared.serves('/v/one/', 'newer');
    expect(shared.stats().entries).toBe(1);
    shared.serves('/v/two/', 'newer');
    expect(shared.stats().entries).toBe(0);
  });

  it('a body the workers cannot take goes as it is, and is tried again at the next request', async () => {
    let calls = 0;
    const bodies = new CompressedBodies({
      compressBeside: async (bytes: Uint8Array, encoding: ContentEncoding) => {
        calls++;
        if (calls === 1) throw new Error('busy');
        return encoding === 'gzip' ? zlib.gzipSync(bytes) : bytes;
      },
    });
    const big = new TextEncoder().encode('x'.repeat(LOOP_COMPRESS_MAX_BYTES + 1));
    expect(bodies.body(idFor('a'), '/w/a/b/', 'd', big, 'gzip').encoding).toBeNull();
    await waitFor(() => (bodies.stats().notTaken === 1 ? true : undefined));
    expect(bodies.body(idFor('a'), '/w/a/b/', 'd', big, 'gzip').encoding).toBeNull();
    await waitFor(() => (bodies.stats().fromWorker === 1 ? true : undefined));
    const third = bodies.body(idFor('a'), '/w/a/b/', 'd', big, 'gzip');
    expect(third.encoding).toBe('gzip');
    expect(third.body.byteLength).toBeLessThan(big.byteLength);
    expect(bodies.stats()).toMatchObject({ onLoop: 0, toWorker: 2, notTaken: 1, fromWorker: 1 });
  });
});

describe('one account against everyone else', () => {
  /** A page whose compressed body is about half its size: hex of random bytes. */
  const textOf = (n: number) => new TextEncoder().encode(`<p>${randomBytes(n).toString('hex')}</p>`);

  it('one account\'s bodies take at most an eighth of the store, its own least recently used going first; another account\'s stay', () => {
    const bodies = new CompressedBodies({ compressBeside: async () => new Uint8Array(), maxBytes: 80_000 });
    const bob = textOf(3_000);
    expect(bodies.body(idFor('bob'), '/w/bob/a/', 'bob-1', bob, 'gzip').encoding).toBe('gzip');
    const bobBytes = bodies.accountBytes(idFor('bob'));
    expect(bobBytes).toBeGreaterThan(2_000);
    const pages = Array.from({ length: 20 }, () => textOf(3_000));
    for (let i = 0; i < pages.length; i++) expect(bodies.body(idFor('mallory'), `/w/mallory/${i}/`, `m-${i}`, pages[i]!, 'gzip').encoding).toBe('gzip');
    // Her share is 10,000 bytes of the 80,000: about three of her bodies, the latest.
    expect(bodies.accountBytes(idFor('mallory'))).toBeLessThanOrEqual(10_000);
    expect(bodies.accountBytes(idFor('mallory'))).toBeGreaterThan(5_000);
    expect(bodies.accountBytes(idFor('bob'))).toBe(bobBytes);
    const before = bodies.stats();
    expect(bodies.body(idFor('bob'), '/w/bob/a/', 'bob-1', bob, 'gzip').encoding).toBe('gzip');
    expect(bodies.body(idFor('mallory'), '/w/mallory/19/', 'm-19', pages[19]!, 'gzip').encoding).toBe('gzip');
    expect(bodies.stats().hits).toBe(before.hits + 2);
    // Her oldest went: asked again, it is compressed again.
    bodies.body(idFor('mallory'), '/w/mallory/0/', 'm-0', pages[0]!, 'gzip');
    expect(bodies.stats().onLoop).toBe(before.onLoop + 1);
  });

  it('when the whole store is full, what goes is the oldest of the account that holds most', () => {
    const bodies = new CompressedBodies({ compressBeside: async () => new Uint8Array(), maxBytes: 12_000, accountBytes: 8_000 });
    const a = textOf(3_000);
    bodies.body(idFor('small'), '/w/small/a/', 's-1', a, 'gzip');
    const small = bodies.accountBytes(idFor('small'));
    for (let i = 0; i < 6; i++) bodies.body(idFor('big'), `/w/big/${i}/`, `b-${i}`, textOf(3_000), 'gzip');
    for (let i = 0; i < 6; i++) bodies.body(idFor('other'), `/w/other/${i}/`, `o-${i}`, textOf(3_000), 'gzip');
    expect(bodies.stats().bytes).toBeLessThanOrEqual(12_000);
    expect(bodies.accountBytes(idFor('small'))).toBe(small);
  });

  it('at most two of an account\'s compressions wait for a worker; one more is sent as it is, and another account\'s still goes', () => {
    const waiting: ContentEncoding[] = [];
    const bodies = new CompressedBodies({ compressBeside: (_bytes, encoding) => (waiting.push(encoding), new Promise<Uint8Array>(() => {})) });
    const big = () => new TextEncoder().encode('y'.repeat(LOOP_COMPRESS_MAX_BYTES + 10));
    for (let i = 0; i < 5; i++) expect(bodies.body(idFor('mallory'), `/w/mallory/${i}/`, `m-${i}`, big(), 'zstd').encoding).toBeNull();
    expect(bodies.stats()).toMatchObject({ toWorker: 2, overShare: 3 });
    expect(bodies.body(idFor('bob'), '/w/bob/a/', 'bob-1', big(), 'zstd').encoding).toBeNull();
    expect(bodies.stats()).toMatchObject({ toWorker: 3, overShare: 3 });
    expect(waiting).toHaveLength(3);
  });
});

describe('a revalidation costs next to nothing', () => {
  it('a request whose inputs are unchanged neither renders nor hashes the document: a 304, and a kept body', async () => {
    const html = heavyPage(SNAPSHOT_MAX_FILE_BYTES);
    const { url } = await ownerWithWidget(html);
    const bodies = bodiesOf(hub!);
    const first = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br' } });
    await first.arrayBuffer();
    expect(bodies.stats().versionsMade).toBe(1);
    await waitFor(() => (bodies.stats().fromWorker + bodies.stats().notTaken >= 1 ? true : undefined));
    const kept = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br' } });
    expect(kept.headers.get('content-encoding')).toBe('br');
    const etag = kept.headers.get('etag')!;
    await kept.arrayBuffer();
    const cpu: number[] = [];
    for (let i = 0; i < 5; i++) {
      let status = 0;
      const m = await turnsDuring(async () => {
        status = (await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br', 'if-none-match': etag } })).status;
      });
      expect(status).toBe(304);
      cpu.push(m.cpuMs);
    }
    console.log('[compression, a 304 of a 1 MB document whose inputs are unchanged, computing per turn]', cpu);
    // Rendered and hashed once, at the first request; every other answer was known without either.
    expect(bodies.stats()).toMatchObject({ versionsMade: 1, versionsKnown: 6, onLoop: 0, toWorker: 1 });
  });

  it('a new upload, and another theme of the one looking, are new versions at once', async () => {
    const { url, upload } = await ownerWithWidget(`<!doctype html><p>${'first. '.repeat(300)}</p>`);
    const server = hub!.context.server!;
    const first = await hub!.widgetApp.request(url);
    const etag = first.headers.get('etag')!;
    expect((await hub!.widgetApp.request(url, { headers: { 'if-none-match': etag } })).status).toBe(304);
    const next = await upload(`<!doctype html><p>${'second. '.repeat(300)}</p>`);
    const changed = await hub!.widgetApp.request(next, { headers: { 'if-none-match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await changed.text()).toContain('second.');

    // Shared with bob: his own theme goes into the document he sees.
    server.accounts.acceptInvite(server.accounts.createInvite(null), { handle: 'bob', name: 'Bob', password: 'not used here' });
    const bobToken = server.accounts.createWorkspaceToken(idFor('bob'));
    const bobTheme = async (mode: string) => {
      const put = await hub!.shellApp.request(`${hub!.context.config.publicOrigin}/api/workspace/snapshot/draft`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'theme.json': JSON.stringify({ version: 1, mode }) }) }),
      });
      expect(put.status).toBe(200);
    };
    await bobTheme('dark');
    const { sessionCookieName } = await import('../src/auth.ts');
    await hub!.shellApp.request(`${hub!.context.config.publicOrigin}/api/shares/todo`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: hub!.context.config.publicOrigin, cookie: `${sessionCookieName(hub!.config)}=${server.accounts.createSession(idFor('mallory'))}` },
      body: JSON.stringify({ lists: [], instance: 'view' }),
    });
    const shared = `${hub!.context.config.widgetOrigin}/s/${server.sealer.seal('shared', { o: idFor('mallory'), w: 'todo', u: idFor('bob') })}/`;
    const dark = await hub!.widgetApp.request(shared);
    const darkTag = dark.headers.get('etag')!;
    expect((await hub!.widgetApp.request(shared, { headers: { 'if-none-match': darkTag } })).status).toBe(304);
    await bobTheme('light');
    const light = await hub!.widgetApp.request(shared, { headers: { 'if-none-match': darkTag } });
    expect(light.status).toBe(200);
    expect(light.headers.get('etag')).not.toBe(darkTag);
  });
});

describe('the limit of an account\'s own documents', () => {
  it('an account asks for its own widget documents at most DOCUMENT_REQUESTS_PER_MINUTE times a minute; another account is not touched', async () => {
    const { url } = await ownerWithWidget('<!doctype html><p>small</p>');
    hub!.context.server!.accounts.acceptInvite(hub!.context.server!.accounts.createInvite(null), { handle: 'bob', name: 'Bob', password: 'not used here' });
    let ok = 0;
    for (let i = 0; i < DOCUMENT_REQUESTS_PER_MINUTE; i++) {
      const res = await hub!.widgetApp.request(url);
      if (res.status === 200) ok++;
    }
    expect(ok).toBe(DOCUMENT_REQUESTS_PER_MINUTE);
    const refused = await hub!.widgetApp.request(url);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.clone().text()).toMatch(/Reload the page in a minute/);
    expect(refused.headers.get('cache-control')).toBe('no-store');
    // Another client address does not help: the limit is the account's.
    expect((await hub!.widgetApp.request(url, { headers: { 'x-forwarded-for': '198.51.100.7' } })).status).toBe(429);
    // What is shared with bob counts against bob, not against mallory.
    await hub!.shellApp.request(`${hub!.context.config.publicOrigin}/api/shares/todo`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: hub!.context.config.publicOrigin, cookie: `${(await import('../src/auth.ts')).sessionCookieName(hub!.config)}=${hub!.context.server!.accounts.createSession(idFor('mallory'))}` },
      body: JSON.stringify({ lists: [], instance: 'view' }),
    });
    const sealed = hub!.context.server!.sealer.seal('shared', { o: idFor('mallory'), w: 'todo', u: idFor('bob') });
    expect((await hub!.widgetApp.request(`${hub!.context.config.widgetOrigin}/s/${sealed}/`)).status).toBe(200);
    // A forged or tampered address is refused before it counts.
    expect((await hub!.widgetApp.request(url.replace(/t=[^&]+/, 't=0.forged'))).status).toBe(403);
  });
});
