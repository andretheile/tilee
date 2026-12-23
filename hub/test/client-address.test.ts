// Which client address a request is counted under, behind a CDN: Cloudflare → Traefik → hub, where
// Traefik replaces X-Forwarded-For with the Cloudflare edge it talked to. The hub reads the CDN's own
// header (CLIENT_ADDRESS_HEADER, for Cloudflare CF-Connecting-IP) from a trusted proxy only, and
// counts an IPv6 client under its /64.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { SIGN_IN_ATTEMPTS } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { addressKey, normalizeAddress, resolveClientAddress } from '../src/proxies.ts';
import type { HubConfig } from '../src/config.ts';
import { PUBLIC_REQUESTS_PER_MINUTE } from '../src/public-api.ts';
import { removeTempDirs, serverConfig, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const TRAEFIK = '172.18.0.2';
/** The Cloudflare edge that Traefik puts into X-Forwarded-For for every visitor. */
const EDGE = '162.158.1.1';
const ORIGIN = 'http://localhost:4400';

describe('the CDN header (CLIENT_ADDRESS_HEADER)', () => {
  it('is a setting with a valid HTTP field name, refused at start otherwise', () => {
    const base = { TRUSTED_PROXIES: TRAEFIK };
    expect(loadConfig({ ...base, CLIENT_ADDRESS_HEADER: 'CF-Connecting-IP' }, []).clientAddressHeader).toBe('cf-connecting-ip');
    expect(loadConfig(base, []).clientAddressHeader).toBeNull();
    expect(loadConfig({ ...base, CLIENT_ADDRESS_HEADER: '' }, []).clientAddressHeader).toBeNull();
    for (const bad of ['CF Connecting IP', 'x:y', 'cf-connecting-ip\n', '(ip)', 'ä']) {
      expect(() => loadConfig({ ...base, CLIENT_ADDRESS_HEADER: bad }, []), JSON.stringify(bad)).toThrow(/CLIENT_ADDRESS_HEADER/);
    }
    // Read only from trusted proxies: without them it could never count, which is refused as a mistake.
    expect(() => loadConfig({ CLIENT_ADDRESS_HEADER: 'CF-Connecting-IP' }, [])).toThrow(/TRUSTED_PROXIES/);
  });

  it('is believed only from a trusted proxy, only as exactly one address, and otherwise falls back to X-Forwarded-For', () => {
    const proxies = [TRAEFIK];
    // From Traefik: the header's address, normalised like the others.
    expect(resolveClientAddress(proxies, TRAEFIK, EDGE, '203.0.113.9')).toBe('203.0.113.9');
    expect(resolveClientAddress(proxies, `::ffff:${TRAEFIK}`, EDGE, ' ::FFFF:203.0.113.9 ')).toBe('203.0.113.9');
    expect(resolveClientAddress(proxies, TRAEFIK, EDGE, '2001:DB8::1')).toBe('2001:db8::1');
    // Missing, not an address, or a list: X-Forwarded-For as without the header (the edge here).
    for (const header of [undefined, '', 'not an address', '203.0.113.9, 198.51.100.1', '203.0.113.9 198.51.100.1', '203.0.113.9:443', '[2001:db8::1]', '999.1.1.1']) {
      expect(resolveClientAddress(proxies, TRAEFIK, EDGE, header), JSON.stringify(header)).toBe(EDGE);
    }
    // From any other peer, such as a workspace calling the hub directly: ignored, like X-Forwarded-For.
    expect(resolveClientAddress(proxies, '172.20.0.5', '198.51.100.1', '203.0.113.9')).toBe('172.20.0.5');
    expect(resolveClientAddress([], '172.20.0.5', undefined, '203.0.113.9')).toBe('172.20.0.5');
  });
});

describe('the key a limit counts an address under', () => {
  it('is the /64 for IPv6, the address for IPv4, and IPv4 for an IPv4-mapped address', () => {
    expect(addressKey('2001:db8:1:2::a')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:DB8:0001:0002:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:3::a')).toBe('2001:db8:1:3::/64');
    expect(addressKey('::1')).toBe('0:0:0:0::/64');
    expect(addressKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(addressKey('64:ff9b::198.51.100.7')).toBe('64:ff9b:0:0::/64');
    expect(addressKey('198.51.100.7')).toBe('198.51.100.7');
    expect(addressKey('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(addressKey('::ffff:c633:6407')).toBe('198.51.100.7');
    expect(normalizeAddress('::FFFF:C633:6407')).toBe('198.51.100.7');
    // Not an address (no socket, or an entry a trusted proxy wrote): as it is.
    expect(addressKey('unknown')).toBe('unknown');
    expect(addressKey(' Garbage ')).toBe('garbage');
  });
});

describe('the limits behind Cloudflare and Traefik', () => {
  let hub: ReturnType<typeof createHub>;
  let config: HubConfig;
  beforeEach(async () => {
    config = { ...serverConfig(await tempDir('hub-cdn-')), trustedProxies: [TRAEFIK], clientAddressHeader: 'cf-connecting-ip' };
    hub = createHub(config);
    // These tests are about which address a sign-in is counted under, not about passwords: every
    // check says "wrong" at once, without the cost of scrypt (hub/test/security.test.ts checks the
    // real ones, and their limit of 2 at once).
    const checks = hub.context.server!.passwordChecks;
    checks.run = (async () => ({ busy: false, value: false })) as typeof checks.run;
  });
  afterEach(() => hub.close());

  /** A request as Traefik passes it on: from Traefik, X-Forwarded-For the edge, and the CDN's header. */
  const viaCdn = (path: string, client: string | null, init: { method?: string; body?: unknown; peer?: string } = {}) =>
    hub.shellApp.request(
      `${ORIGIN}${path}`,
      {
        method: init.method ?? 'GET',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          'x-forwarded-for': EDGE,
          ...(client === null ? {} : { 'cf-connecting-ip': client }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      },
      { incoming: { socket: { remoteAddress: init.peer ?? TRAEFIK } } },
    );
  const signIn = (client: string | null, handle = 'nobody', peer?: string) =>
    viaCdn('/api/session', client, { method: 'POST', body: { login: handle, password: 'wrong password!' }, peer });

  it('count sign-in attempts per visitor, not per Cloudflare edge', async () => {
    for (let i = 0; i < SIGN_IN_ATTEMPTS; i++) expect((await signIn('203.0.113.9', `x${i}`)).status).toBe(401);
    expect((await signIn('203.0.113.9')).status).toBe(429);
    // Another visitor through the same edge is not affected.
    expect((await signIn('198.51.100.20')).status).toBe(401);
    // A forged header straight to the hub, not through Traefik, is ignored: counted under its own peer.
    for (let i = 0; i < SIGN_IN_ATTEMPTS; i++) expect((await signIn(`198.51.100.${100 + i}`, `y${i}`, '172.20.0.5')).status).toBe(401);
    expect((await signIn('198.51.100.250', 'z', '172.20.0.5')).status).toBe(429);
  });

  it('fall back to X-Forwarded-For when the header is missing or not one address', async () => {
    for (let i = 0; i < SIGN_IN_ATTEMPTS; i++) expect((await signIn(i % 2 ? null : 'garbage, 1.2.3.4', `x${i}`)).status).toBe(401);
    // All of those were counted under the edge, so the edge is now at its limit; a visitor with the header is not.
    expect((await signIn(null)).status).toBe(429);
    expect((await signIn('203.0.113.77')).status).toBe(401);
  });

  it('count an IPv6 visitor under its /64, for attempts and for failures per handle', async () => {
    for (let i = 0; i < SIGN_IN_ATTEMPTS; i++) expect((await signIn(`2001:db8:1:2::${(i + 1).toString(16)}`, `x${i}`)).status).toBe(401);
    // Another address of the same /64: the same visitor.
    expect((await signIn('2001:db8:1:2:ffff:ffff:ffff:ffff')).status).toBe(429);
    // The next /64 is someone else.
    expect((await signIn('2001:db8:1:3::1')).status).toBe(401);
    // Five failures for one handle, from five addresses of one /64, block that handle for the /64.
    for (let i = 0; i < 5; i++) expect((await signIn(`2001:db8:9:9::${i + 1}`, 'alice')).status).toBe(401);
    expect((await signIn('2001:db8:9:9:abcd::1', 'alice')).status).toBe(429);
    expect((await signIn('2001:db8:9:a::1', 'alice')).status).toBe(401);
    // IPv4 stays per address, and an IPv4-mapped address is that IPv4 address.
    for (let i = 0; i < 5; i++) expect((await signIn('198.51.100.7', 'bob')).status).toBe(401);
    expect((await signIn('::ffff:198.51.100.7', 'bob')).status).toBe(429);
    expect((await signIn('198.51.100.8', 'bob')).status).toBe(401);
  });

  it('count the public paths the same way, on the shell and on the widget origin', async () => {
    const shell = (client: string) => viaCdn('/api/public/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', client);
    for (let i = 0; i < PUBLIC_REQUESTS_PER_MINUTE; i++) expect((await shell(`2001:db8:5:5::${(i + 1).toString(16)}`)).status).toBe(404);
    expect((await shell('2001:db8:5:5::ffff')).status).toBe(429);
    expect((await shell('2001:db8:5:6::1')).status).toBe(404);
    expect((await shell('203.0.113.1')).status).toBe(404);
    const widget = (client: string) =>
      hub.widgetApp.request('http://localhost:4401/p/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/', { headers: { 'x-forwarded-for': EDGE, 'cf-connecting-ip': client } }, {
        incoming: { socket: { remoteAddress: TRAEFIK } },
      });
    for (let i = 0; i < PUBLIC_REQUESTS_PER_MINUTE; i++) expect((await widget(`2001:db8:7:7::${(i + 1).toString(16)}`)).status).toBe(403);
    expect((await widget('2001:db8:7:7::ffff')).status).toBe(429);
    expect((await widget('2001:db8:7:8::1')).status).toBe(403);
  });
});
