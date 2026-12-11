// The hub's address guard on its own: each range that is refused,
// every way of writing one, a name that has a public and a private address, and a second lookup
// that would answer otherwise; and the fetcher that connects to the address that was checked.

import { afterEach, describe, expect, it } from 'vitest';
import { addressBytes, isPublicAddress, PUBLIC_ONLY, resolveChecked } from '../src/net-guard.ts';
import { fetchBounded, FetchFailure } from '../src/gallery-fetch.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';

const NONE = new Set<string>();

describe('which addresses are public', () => {
  it('refuses every range that is not, in IPv4', () => {
    for (const address of [
      '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.8.9.10', '169.254.169.254',
      '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255',
      '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    ]) {
      expect(isPublicAddress(address, NONE), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '198.20.0.1']) {
      expect(isPublicAddress(address, NONE), address).toBe(true);
    }
  });

  it('refuses every range that is not, in IPv6, and IPv4 mapped into IPv6 however it is written', () => {
    for (const address of [
      '::', '::1', '0:0:0:0:0:0:0:1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', '::FFFF:10.0.0.1', '::ffff:a9fe:a9fe',
      '::127.0.0.1', '::7f00:1', '64:ff9b::7f00:1', '64:ff9b::808:808', '64:ff9b:1::1', '100::1', '2001::1', '2001:0:4136:e378::1', '2001:db8::1',
      '2002:7f00:1::1', '2002:808:808::1', '3fff::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'fec0::1', 'ff02::1', 'ff0e::1',
    ]) {
      expect(isPublicAddress(address, NONE), address).toBe(false);
    }
    for (const address of ['2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:8.8.8.8', '[2606:4700::1]']) expect(isPublicAddress(address, NONE), address).toBe(true);
  });

  it('refuses what is no address, an address with a zone, and the machine’s own addresses whatever their range', () => {
    for (const text of ['', 'localhost', 'example.org', '0177.0.0.1', '0x7f.0.0.1', '2130706433', '1.2.3', 'fe80::1%en0', '::ffff:999.0.0.1']) {
      expect(isPublicAddress(text, NONE), text).toBe(false);
    }
    expect(addressBytes('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 1, 2, 3, 4]);
    // A public address that is this machine's own is closed too (as one of a public interface would be).
    expect(isPublicAddress('8.8.8.8', new Set(['8.8.8.8']))).toBe(false);
    expect(isPublicAddress('::ffff:8.8.8.8', new Set(['8.8.8.8']))).toBe(false);
    expect(PUBLIC_ONLY.allows('127.0.0.1')).toBe(false);
  });
});

describe('a name is looked up once, and all of its addresses must be public', () => {
  it('a name with a public and a private address is refused whole; a literal is checked as it is', async () => {
    const lookup = testLookup({ 'mixed.test': ['8.8.8.8', '10.0.0.5'], 'public.test': ['8.8.8.8', '2606:4700::1'], 'inside.test': ['::ffff:192.168.0.1'] });
    expect(await resolveChecked('mixed.test', PUBLIC_ONLY, lookup)).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolveChecked('inside.test', PUBLIC_ONLY, lookup)).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolveChecked('public.test', PUBLIC_ONLY, lookup)).toEqual({ ok: true, address: '8.8.8.8', family: 4 });
    expect(await resolveChecked('nowhere.test', PUBLIC_ONLY, lookup)).toEqual({ ok: false, reason: 'lookup' });
    expect(await resolveChecked('127.0.0.1', PUBLIC_ONLY, lookup)).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolveChecked('[::1]', PUBLIC_ONLY, lookup)).toEqual({ ok: false, reason: 'not_public' });
    expect(lookup.asked.get('127.0.0.1')).toBeUndefined();
  });
});

describe('the fetcher connects to the address that was checked', () => {
  let standIn: GalleryStandIn | null = null;
  afterEach(async () => {
    await standIn?.close();
    standIn = null;
  });

  const options = (lookup: ReturnType<typeof testLookup>, policy = allowOnly('127.0.0.1')) => ({ policy, lookup, timeoutMs: 2_000, maxBytes: 1024, ca: standIn!.ca });

  it('a second lookup that would answer with another address is never made', async () => {
    standIn = await galleryStandIn();
    standIn.answers.set('/gallery/index.json', '{"format":1,"ideas":[]}');
    // The first answer is the one checked; any later one points inside, where nothing may go.
    const lookup = testLookup({ 'gallery.test': (asked) => (asked === 1 ? ['127.0.0.1'] : ['10.0.0.5']) });
    const body = await fetchBounded(new URL(`${standIn.url()}/index.json`), options(lookup));
    expect(Buffer.from(body).toString()).toBe('{"format":1,"ideas":[]}');
    expect(lookup.asked.get('gallery.test')).toBe(1);
    // The name went to the server as the name: the certificate was checked for it, and the Host says it.
    expect(standIn.requests[0]!.headers.host).toBe(`gallery.test:${standIn.port}`);
    expect(standIn.requests[0]!.headers['user-agent']).toBe('Tilee-gallery/1');
    for (const header of ['cookie', 'authorization', 'referer']) expect(standIn.requests[0]!.headers[header]).toBeUndefined();
  });

  it('refuses a name that resolves to a private address with the hub’s own policy, before any connection', async () => {
    standIn = await galleryStandIn();
    standIn.answers.set('/gallery/index.json', '{}');
    const lookup = testLookup({ 'gallery.test': ['127.0.0.1'] });
    await expect(fetchBounded(new URL(`${standIn.url()}/index.json`), options(lookup, PUBLIC_ONLY))).rejects.toMatchObject({ code: 'not_public' });
    expect(standIn.requests).toEqual([]);
  });

  it('refuses a redirect, another status, an encoded body, too many bytes whatever Content-Length says, and a slow answer', async () => {
    standIn = await galleryStandIn();
    const lookup = testLookup({ 'gallery.test': ['127.0.0.1'] });
    standIn.answers.set('/moved', (_req, res) => res.writeHead(302, { location: 'https://127.0.0.1/elsewhere' }).end());
    standIn.answers.set('/gone', (_req, res) => res.writeHead(404).end());
    standIn.answers.set('/packed', (_req, res) => res.writeHead(200, { 'content-encoding': 'gzip' }).end('x'));
    standIn.answers.set('/large', (_req, res) => {
      // A small Content-Length and more bytes than the bound.
      res.writeHead(200, { 'content-length': '10' });
      res.write(Buffer.alloc(600, 'a'));
      res.write(Buffer.alloc(600, 'a'));
      res.end();
    });
    standIn.answers.set('/chunked', (_req, res) => {
      res.writeHead(200);
      for (let i = 0; i < 20; i++) res.write(Buffer.alloc(100, 'b'));
      res.end();
    });
    standIn.answers.set('/slow', () => {});
    const at = (p: string) => new URL(`https://gallery.test:${standIn!.port}${p}`);
    const code = async (p: string, extra: Record<string, unknown> = {}) => {
      try {
        await fetchBounded(at(p), { ...options(lookup), ...extra });
        return 'fetched';
      } catch (error) {
        expect(error).toBeInstanceOf(FetchFailure);
        return (error as FetchFailure).code;
      }
    };
    expect(await code('/moved')).toBe('redirect');
    expect(await code('/gone')).toBe('status');
    expect(await code('/packed')).toBe('encoding');
    expect(await code('/large')).toMatch(/too_large|connect/);
    expect(await code('/chunked')).toBe('too_large');
    const started = Date.now();
    expect(await code('/slow', { timeoutMs: 300 })).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(await code('/slow', { signal: controller.signal, timeoutMs: 5_000 })).toBe('aborted');
    // Never followed: nothing but the paths asked for reached the server.
    expect(standIn.requests.map((r) => r.path)).not.toContain('/elsewhere');
  });

  it('refuses an address that is not https, has credentials, a query or a fragment, and a certificate it cannot check', async () => {
    standIn = await galleryStandIn();
    standIn.answers.set('/gallery/index.json', '{}');
    const lookup = testLookup({ 'gallery.test': ['127.0.0.1'] });
    for (const bad of [`http://gallery.test:${standIn.port}/gallery/index.json`, `https://u:p@gallery.test:${standIn.port}/gallery/index.json`, `https://gallery.test:${standIn.port}/gallery/index.json?x=1`, `https://gallery.test:${standIn.port}/gallery/index.json#x`]) {
      await expect(fetchBounded(new URL(bad), options(lookup)), bad).rejects.toMatchObject({ code: 'address' });
    }
    await expect(fetchBounded(new URL(`${standIn.url()}/index.json`), { ...options(lookup), ca: undefined })).rejects.toMatchObject({ code: 'tls' });
    // A name the certificate does not carry, at the same address.
    const other = testLookup({ 'unnamed.test': ['127.0.0.1'] });
    await expect(fetchBounded(new URL(`https://unnamed.test:${standIn.port}/gallery/index.json`), options(other))).rejects.toMatchObject({ code: 'tls' });
  });
});
