// Whom a request is counted under behind a CDN: Cloudflare, then Traefik, then the server, where Traefik puts the
// Cloudflare edge it talked to into X-Forwarded-For. The server reads the CDN's own header (CLIENT_ADDRESS_HEADER) from a
// trusted proxy alone, and counts somebody with IPv6 under their /64.

import { afterEach, describe, expect, it } from 'vitest';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

/** So many tries to sign in one address has in 15 minutes, so many failures one login from it, and so many requests of a stranger's it has in a minute. */
const TRIES = 30;
const FAILURES = 5;
const REQUESTS = 120;
/** The edge, the same for every visitor. */
const EDGE = '162.158.1.1';
const CDN = { CLIENT_ADDRESS_HEADER: 'CF-Connecting-IP' };

afterEach(closeWorlds);

/** A request as Traefik passes it on, for this visitor as the CDN names them. */
const via = (visitor: string | null) => ({ from: EDGE, headers: visitor === null ? undefined : { 'cf-connecting-ip': visitor } });
const signIn = async (world: World, visitor: string | null, login = 'nobody') =>
  (await world.api('POST', '/api/session', { ...via(visitor), body: { login, password: 'wrong password!' } })).status;

describe('the setting', () => {
  it('is the name of a header, and only works with a trusted proxy', async () => {
    for (const wrong of ['CF Connecting IP', 'x:y', '(ip)', 'ä']) await expect(createWorld({ env: { CLIENT_ADDRESS_HEADER: wrong } }), wrong).rejects.toThrow(/CLIENT_ADDRESS_HEADER/);
    // Without one it could never count, which is a mistake.
    await expect(createWorld({ env: { ...CDN, TRUSTED_PROXIES: undefined } })).rejects.toThrow(/TRUSTED_PROXIES/);
    await createWorld({ env: { CLIENT_ADDRESS_HEADER: '' } });
  });
});

describe('a try to sign in', () => {
  it("counts for the visitor, not for the CDN's edge", async () => {
    const world = await createWorld({ env: CDN });
    for (let i = 0; i < TRIES; i++) expect(await signIn(world, '203.0.113.9', `x${i}`)).toBe(401);
    expect(await signIn(world, '203.0.113.9')).toBe(429);
    expect(await signIn(world, '198.51.100.20')).toBe(401);
  });

  it('counts for the edge where the header is missing or is not one address', async () => {
    const world = await createWorld({ env: CDN });
    const none = [null, '', 'not an address', '203.0.113.9, 198.51.100.1', '203.0.113.9 198.51.100.1', '999.1.1.1'];
    for (let i = 0; i < TRIES; i++) expect(await signIn(world, none[i % none.length]!, `x${i}`)).toBe(401);
    expect(await signIn(world, null)).toBe(429);
    expect(await signIn(world, '203.0.113.77')).toBe(401);
  });

  it('counts for whoever asks the server directly, whatever they say of themselves', async () => {
    const world = await createWorld({ env: { ...CDN, TRUSTED_PROXIES: '172.18.0.2' } });
    for (let i = 0; i < TRIES; i++) expect(await signIn(world, `198.51.100.${100 + i}`, `x${i}`)).toBe(401);
    expect(await signIn(world, '198.51.100.250', 'another')).toBe(429);
  });

  it('counts for a whole /64 of IPv6, and for one address of IPv4 however it is written', async () => {
    const world = await createWorld({ env: CDN });
    for (let i = 0; i < TRIES; i++) expect(await signIn(world, `2001:db8:1:2::${(i + 1).toString(16)}`, `x${i}`)).toBe(401);
    expect(await signIn(world, '2001:DB8:0001:2:ffff:ffff:ffff:ffff')).toBe(429);
    expect(await signIn(world, '2001:db8:1:3::1')).toBe(401);
    // So do the failures of one login.
    for (let i = 0; i < FAILURES; i++) expect(await signIn(world, `2001:db8:9:9::${i + 1}`, 'alice')).toBe(401);
    expect(await signIn(world, '2001:db8:9:9:abcd::1', 'alice')).toBe(429);
    expect(await signIn(world, '2001:db8:9:a::1', 'alice')).toBe(401);
    for (let i = 0; i < FAILURES; i++) expect(await signIn(world, '198.51.100.7', 'bob')).toBe(401);
    expect(await signIn(world, '::ffff:198.51.100.7', 'bob')).toBe(429);
    expect(await signIn(world, '::FFFF:C633:6407', 'bob')).toBe(429);
    expect(await signIn(world, '198.51.100.8', 'bob')).toBe(401);
  });
});

describe('what a stranger asks', () => {
  it("counts in the same way, at the page's address and at the tiles'", async () => {
    const world = await createWorld({ env: CDN });
    const link = 'A'.repeat(43);
    const asks = {
      page: async (visitor: string) => (await world.request('GET', `/api/public/${link}`, via(visitor))).status,
      tiles: async (visitor: string) => (await world.widget(`/p/${'A'.repeat(48)}/`, via(visitor))).status,
    };
    for (const [where, refused] of [['page', 404], ['tiles', 403]] as const) {
      for (let i = 0; i < REQUESTS; i++) expect(await asks[where](`2001:db8:5:5::${(i + 1).toString(16)}`), where).toBe(refused);
      expect(await asks[where]('2001:db8:5:5::ffff'), where).toBe(429);
      expect(await asks[where]('2001:db8:5:6::1'), where).toBe(refused);
      expect(await asks[where]('203.0.113.1'), where).toBe(refused);
    }
  });
});
