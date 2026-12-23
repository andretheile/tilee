// Compression of answers (zstd, Brotli, gzip), ETags and what may be kept.

import fs from 'node:fs';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { CompressedBodies, etagFor, matchesIfNoneMatch, negotiateEncoding, SUPPORTED_ENCODINGS } from '../src/compress.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { BoardResponse } from '../src/shared/types.ts';
import { boardFiles, cookiesFrom, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

const BASE = 'http://localhost:4400';
const WIDGETS = 'http://localhost:4401';
const ORIGIN = 'http://localhost:4400';

let hub: Hub | null = null;

afterEach(async () => {
  if (hub) {
    await hub.close();
    hub = null;
  }
});
afterAll(removeTempDirs);

function decompress(buf: Uint8Array, encoding: string | null): string {
  if (encoding === 'br') return zlib.brotliDecompressSync(buf).toString('utf8');
  if (encoding === 'gzip') return zlib.gunzipSync(buf).toString('utf8');
  if (encoding === 'zstd') {
    const fn = (zlib as unknown as { zstdDecompressSync: (b: Uint8Array) => Buffer }).zstdDecompressSync;
    return fn(buf).toString('utf8');
  }
  return Buffer.from(buf).toString('utf8');
}

describe('compression & ETag primitives', () => {
  it('negotiates Accept-Encoding respecting quality weights, q=0 refusals, and server priority', () => {
    expect(negotiateEncoding(undefined)).toBeNull();
    expect(negotiateEncoding('identity')).toBeNull();
    expect(negotiateEncoding('br;q=0, gzip;q=0, zstd;q=0')).toBeNull();
    expect(negotiateEncoding('gzip, br')).toBe('br');
    expect(negotiateEncoding('gzip;q=1.0, br;q=0.5')).toBe('gzip');
    expect(negotiateEncoding('gzip, br;q=0')).toBe('gzip');
    expect(negotiateEncoding('x-gzip')).toBe('gzip');
    if (SUPPORTED_ENCODINGS.includes('zstd')) {
      expect(negotiateEncoding('gzip, br, zstd')).toBe('zstd');
      expect(negotiateEncoding('zstd;q=0, br, gzip')).toBe('br');
    }
  });

  it('skips tiny payloads and matches RFC 9110 If-None-Match', () => {
    const tiny = Buffer.from('hello world', 'utf8');
    expect(new CompressedBodies({ compressBeside: async (data) => data }).body('alice', '/w/alice/tiny', 'a digest', () => tiny, 'br').encoding).toBeNull();

    const tag = etagFor(tiny, 'br');
    expect(matchesIfNoneMatch(tag, tag)).toBe(true);
    expect(matchesIfNoneMatch(`W/${tag}`, tag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", ${tag}`, tag)).toBe(true);
    expect(matchesIfNoneMatch('*', tag)).toBe(true);
    expect(matchesIfNoneMatch('"other"', tag)).toBe(false);
  });
});

describe('shell static asset caching, pre-compression, and BREACH guards', () => {
  async function setupShellHub() {
    const dataDir = await tempDir('hub-compression-data-');
    const shellDir = await tempDir('hub-compression-shell-');
    fs.mkdirSync(path.join(shellDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(shellDir, 'fonts'), { recursive: true });

    const bundleText = `/* Tilee bundle */ ${'console.log("tilee");\n'.repeat(200)}`;
    const bundlePath = path.join(shellDir, 'assets', 'index-abc123.js');
    fs.writeFileSync(bundlePath, bundleText);
    // Emit pre-compressed .br and .gz sidecars as shell/scripts/precompress.mjs does.
    fs.writeFileSync(`${bundlePath}.br`, zlib.brotliCompressSync(Buffer.from(bundleText)));
    fs.writeFileSync(`${bundlePath}.gz`, zlib.gzipSync(Buffer.from(bundleText)));
    if (SUPPORTED_ENCODINGS.includes('zstd')) {
      const zstdFn = (zlib as unknown as { zstdCompressSync: (b: Uint8Array) => Buffer }).zstdCompressSync;
      fs.writeFileSync(`${bundlePath}.zst`, zstdFn(Buffer.from(bundleText)));
    }

    // A font: hashed under /assets/ (Vite's names), unhashed outside it; never compressed again.
    fs.writeFileSync(path.join(shellDir, 'fonts', 'inter.woff2'), Buffer.from('wOF2'.repeat(300)));
    fs.writeFileSync(path.join(shellDir, 'assets', 'inter-1a2b3c.woff2'), Buffer.from('wOF2'.repeat(300)));
    // A film, whose bytes say where they stand in it.
    fs.writeFileSync(path.join(shellDir, 'assets', 'clip-1a2b3c.mp4'), Buffer.from(Array.from({ length: 1000 }, (_, n) => n % 251)));
    // Dynamic index.html (must never be cached or compressed).
    fs.writeFileSync(path.join(shellDir, 'index.html'), `<!doctype html><html><head><title>Tilee</title></head><body>${'x'.repeat(2000)}</body></html>`);

    hub = createHub({ ...serverConfig(dataDir), shellDistDir: shellDir });
    return { dataDir, shellDir, bundleText };
  }

  it('serves /assets/* as immutable with pre-compressed variants, ETag/304, and blocks direct sidecar paths', async () => {
    const { bundleText } = await setupShellHub();

    // Direct sidecar requests are refused with 404, also with a slash or a dot segment after them.
    for (const suffix of ['.br', '.gz', '.zst', '.br/', '.gz/', '.zst/', '.br/.', '.BR']) {
      expect((await hub!.shellApp.request(`${BASE}/assets/index-abc123.js${suffix}`)).status, suffix).toBe(404);
    }

    // Brotli negotiation serves the pre-compressed bundle with immutable caching and Vary.
    const brRes = await hub!.shellApp.request(`${BASE}/assets/index-abc123.js`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(brRes.status).toBe(200);
    expect(brRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(brRes.headers.get('content-encoding')).toBe('br');
    expect(brRes.headers.get('vary')).toBe('Accept-Encoding');
    const brEtag = brRes.headers.get('etag');
    expect(brEtag).toMatch(/^"[0-9a-f]{24}-br"$/);
    const brBuf = new Uint8Array(await brRes.arrayBuffer());
    expect(brBuf.byteLength).toBeLessThan(Buffer.byteLength(bundleText));
    expect(decompress(brBuf, 'br')).toBe(bundleText);

    // Gzip negotiation works and gets its own encoding-scoped ETag.
    const gzRes = await hub!.shellApp.request(`${BASE}/assets/index-abc123.js`, { headers: { 'accept-encoding': 'gzip' } });
    expect(gzRes.headers.get('content-encoding')).toBe('gzip');
    expect(gzRes.headers.get('etag')).toMatch(/^"[0-9a-f]{24}-gzip"$/);
    expect(decompress(new Uint8Array(await gzRes.arrayBuffer()), 'gzip')).toBe(bundleText);

    // If-None-Match returns 304 Not Modified with empty body.
    const notMod = await hub!.shellApp.request(`${BASE}/assets/index-abc123.js`, {
      headers: { 'accept-encoding': 'br, gzip', 'if-none-match': brEtag! },
    });
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('etag')).toBe(brEtag);
    expect((await notMod.arrayBuffer()).byteLength).toBe(0);

    // A font is never compressed again; it is kept for a year only under /assets/, where its name
    // carries its content's hash.
    const fontRes = await hub!.shellApp.request(`${BASE}/assets/inter-1a2b3c.woff2`, { headers: { 'accept-encoding': 'zstd, br, gzip' } });
    expect(fontRes.status).toBe(200);
    expect(fontRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(fontRes.headers.get('content-encoding')).toBeNull();
    const unhashed = await hub!.shellApp.request(`${BASE}/fonts/inter.woff2`, { headers: { 'accept-encoding': 'zstd, br, gzip' } });
    expect(unhashed.status).toBe(200);
    expect(unhashed.headers.get('cache-control')).toBe('no-cache');
    expect(unhashed.headers.get('content-encoding')).toBeNull();
  });

  it('serves a film whole or the piece that is asked for, as Safari asks for it, and says so of a piece after its end', async () => {
    await setupShellHub();
    const ask = (headers: Record<string, string> = {}) => hub!.shellApp.request(`${BASE}/assets/clip-1a2b3c.mp4`, { headers });
    const bytes = async (res: Response) => [...new Uint8Array(await res.arrayBuffer())];
    const all = Array.from({ length: 1000 }, (_, n) => n % 251);

    const whole = await ask({ 'accept-encoding': 'zstd, br, gzip' });
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('video/mp4');
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-encoding')).toBeNull();
    expect(whole.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await bytes(whole)).toEqual(all);

    for (const [range, start, end] of [
      ['bytes=0-1', 0, 1],
      ['bytes=300-', 300, 999],
      ['bytes=-50', 950, 999],
      ['bytes=990-5000', 990, 999],
      ['bytes=-5000', 0, 999],
    ] as const) {
      const piece = await ask({ range });
      expect(piece.status, range).toBe(206);
      expect(piece.headers.get('content-range'), range).toBe(`bytes ${start}-${end}/1000`);
      expect(piece.headers.get('content-type'), range).toBe('video/mp4');
      expect(await bytes(piece), range).toEqual(all.slice(start, end + 1));
    }

    for (const range of ['bytes=1000-', 'bytes=-0']) {
      const after = await ask({ range });
      expect(after.status, range).toBe(416);
      expect(after.headers.get('content-range'), range).toBe('bytes */1000');
      expect(await bytes(after), range).toEqual([]);
    }

    // Several pieces, or what is not a range, get the whole; so does a piece of a film that has changed since.
    for (const range of ['bytes=0-1,5-6', 'bytes=9-3', 'bytes=-', 'lines=1-2']) expect((await ask({ range })).status, range).toBe(200);
    const etag = whole.headers.get('etag')!;
    expect((await ask({ range: 'bytes=0-1', 'if-range': etag })).status).toBe(206);
    expect((await ask({ range: 'bytes=0-1', 'if-range': '"another"' })).status).toBe(200);
    // Nothing else is sent in pieces.
    const script = await hub!.shellApp.request(`${BASE}/assets/index-abc123.js`, { headers: { range: 'bytes=0-1' } });
    expect(script.status).toBe(200);
    expect(script.headers.get('accept-ranges')).toBeNull();
  });

  it('answers a file of the build that is gone with a plain 404, never with the page: a page left open over an update asks for old names of its parts', async () => {
    await setupShellHub();
    // The German catalog and the help's texts are files the page loads when it needs them, by names
    // that change with every build (shell/src/chunks.ts). The page must see a failure, not its HTML.
    for (const address of ['/assets/de-OLDHASH.js', '/assets/help-OLDHASH.js', '/assets/missing.css']) {
      const res = await hub!.shellApp.request(`${BASE}${address}`, { headers: { 'accept-encoding': 'zstd, br, gzip', accept: '*/*' } });
      expect(res.status, address).toBe(404);
      expect(res.headers.get('content-type'), address).toMatch(/^text\/plain/);
      expect(res.headers.get('cache-control'), address).toBe('no-store');
      expect(await res.text(), address).toBe('Not found');
    }
  });

  it('never caches or compresses dynamic shell HTML or authenticated /api/* JSON (BREACH guard)', async () => {
    await setupShellHub();
    const code = hub!.context.server!.accounts.createInvite(null);
    const signUp = await hub!.shellApp.request(`${BASE}/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ handle: 'alice', name: 'Alice', password: 'correct horse battery' }),
    });
    const { cookie } = cookiesFrom(signUp);

    // Dynamic shell HTML at / carries no-store and zero Content-Encoding.
    const htmlRes = await hub!.shellApp.request(`${BASE}/`, {
      headers: { cookie, 'accept-encoding': 'zstd, br, gzip' },
    });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('cache-control')).toBe('no-store');
    expect(htmlRes.headers.get('content-encoding')).toBeNull();

    // Authenticated API responses carry no-store and zero Content-Encoding.
    const apiRes = await hub!.shellApp.request(`${BASE}/api/board`, {
      headers: { cookie, 'accept-encoding': 'zstd, br, gzip' },
    });
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('cache-control')).toBe('no-store');
    expect(apiRes.headers.get('content-encoding')).toBeNull();
  });
});

describe('widget document compression and ETag/304 revalidation', () => {
  it('compresses widget documents, sends private/public no-cache + strong ETag, and answers 304 on If-None-Match', async () => {
    const dataDir = await tempDir('hub-compression-widget-');
    hub = createHub(serverConfig(dataDir));

    const code = hub.context.server!.accounts.createInvite(null);
    const signUp = await hub.shellApp.request(`${BASE}/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ handle: 'alice', name: 'Alice', password: 'correct horse battery' }),
    });
    const { cookie } = cookiesFrom(signUp);
    const wsToken = hub.context.server!.accounts.createWorkspaceToken(idFor('alice'));

    const bigHtml = `<!doctype html><p>${'Widget content line. '.repeat(120)}</p>`;
    const put = await hub.shellApp.request(`${BASE}/api/workspace/snapshot/published`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${wsToken}` },
      body: JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': bigHtml }) }),
    });
    expect(put.status).toBe(200);

    const boardRes = (await (await hub.shellApp.request(`${BASE}/api/board?view=published`, { headers: { cookie } })).json()) as BoardResponse;
    const ownerUrl = boardRes.widgets.todo!.url;

    // Owner widget document: private, no-cache + Brotli compressed + strong ETag.
    const w1 = await hub.widgetApp.request(ownerUrl, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(w1.status).toBe(200);
    expect(w1.headers.get('cache-control')).toBe('private, no-cache');
    expect(w1.headers.get('content-encoding')).toBe('br');
    expect(w1.headers.get('vary')).toBe('Accept-Encoding');
    const etag = w1.headers.get('etag');
    expect(etag).toMatch(/^"[0-9a-f]{24}-br"$/);
    const decoded = decompress(new Uint8Array(await w1.arrayBuffer()), 'br');
    expect(decoded).toContain('Widget content line.');
    expect(decoded).toContain('data-board-sdk');

    // Revalidating with If-None-Match returns 304 and retains CSP + Cache-Control + ETag.
    const w304 = await hub.widgetApp.request(ownerUrl, {
      headers: { 'accept-encoding': 'br, gzip', 'if-none-match': etag! },
    });
    expect(w304.status).toBe(304);
    expect(w304.headers.get('etag')).toBe(etag);
    expect(w304.headers.get('cache-control')).toBe('private, no-cache');
    expect(w304.headers.get('content-security-policy')).toContain("connect-src 'none'");
    expect((await w304.arrayBuffer()).byteLength).toBe(0);

    // A browser that holds the version in another encoding (or as it is) is answered 304 as well.
    const plainEtag = etag!.replace(/-br"$/, '"');
    const w304b = await hub.widgetApp.request(ownerUrl, { headers: { 'accept-encoding': 'zstd', 'if-none-match': `W/${plainEtag}` } });
    expect(w304b.status).toBe(304);
    expect(w304b.headers.get('etag')).toBe(plainEtag);

    // A public link's document is `private, no-cache` too: kept by no shared cache.
    const shareRes = await hub.shellApp.request(`${BASE}/api/shares/todo/public-link`, {
      method: 'POST',
      headers: { cookie, origin: ORIGIN },
    });
    expect(shareRes.status).toBe(201);
    const created = (await shareRes.json()) as { url: string };
    const pubToken = created.url.split('/p/')[1]!;
    const pubInfo = (await (await hub.shellApp.request(`${BASE}/api/public/${pubToken}`)).json()) as { url: string };
    const p1 = await hub.widgetApp.request(pubInfo.url, { headers: { 'accept-encoding': 'gzip' } });
    expect(p1.status).toBe(200);
    expect(p1.headers.get('cache-control')).toBe('private, no-cache');
    expect(p1.headers.get('content-encoding')).toBe('gzip');
    expect(decompress(new Uint8Array(await p1.arrayBuffer()), 'gzip')).toContain('Widget content line.');

    // Error responses on widget origin remain `no-store`.
    const bad = await hub.widgetApp.request(`${WIDGETS}/w/${idFor('alice')}/todo/?v=published&t=0.invalid`);
    expect(bad.status).toBe(403);
    expect(bad.headers.get('cache-control')).toBe('no-store');
  });
});
