// Under which address a visitor is counted who comes over a network of its own, such as Cloudflare: its address
// is in a header that this network sets (CLIENT_ADDRESS_HEADER) and that the proxy before the server passes on.

import { afterEach, describe, expect, it } from 'vitest';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

/** The network's own machine, which the proxy names as where every visitor comes from. */
const EDGE = '162.158.1.1';

let world: World;
let guessed = 0;
afterEach(closeWorlds);

const start = async (env: Record<string, string> = {}) => {
  world = await createWorld({ env: { CLIENT_ADDRESS_HEADER: 'CF-Connecting-IP', ...env } });
};
/** Somebody guesses a password from this address, without one where the header is not set. Whether they may. */
async function guesses(login: string, address: string | null): Promise<boolean> {
  const headers: Record<string, string> = address === null ? {} : { 'cf-connecting-ip': address };
  const { status } = await world.api('POST', '/api/session', { from: EDGE, headers, body: { login, password: 'wrong horse battery' } });
  expect([401, 429]).toContain(status);
  return status === 401;
}
/** Whether two addresses are one visitor: five guesses from the first leave none for the second. */
async function sameVisitor(first: string | null, second: string | null): Promise<boolean> {
  const login = `someone${++guessed}`;
  for (let i = 0; i < 5; i++) expect(await guesses(login, first), `${first}`).toBe(true);
  return !(await guesses(login, second));
}

describe('the header', () => {
  it.each(['CF Connecting IP', 'x:y', '(ip)', 'ä'])('is the name of one, which %j is not', async (name) => {
    await expect(createWorld({ env: { CLIENT_ADDRESS_HEADER: name } })).rejects.toThrow(/CLIENT_ADDRESS_HEADER/);
  });

  it('is believed of a proxy alone, so a server that has none does not start with it', async () => {
    await expect(createWorld({ env: { CLIENT_ADDRESS_HEADER: 'CF-Connecting-IP', TRUSTED_PROXIES: '' } })).rejects.toThrow(/TRUSTED_PROXIES/);
    // From anybody else it counts for nothing: here every visitor is one.
    await start({ TRUSTED_PROXIES: '10.9.0.2' });
    expect(await sameVisitor('203.0.113.9', '198.51.100.20')).toBe(true);
  });

  it('says who a visitor is, whatever machine they came over', async () => {
    await start();
    expect(await sameVisitor('203.0.113.9', '198.51.100.20')).toBe(false);
    expect(await sameVisitor('203.0.113.10', ' ::FFFF:203.0.113.10 ')).toBe(true);
  });

  it('that is not there, or has anything but one address, says nothing: they are who the proxy says', async () => {
    await start();
    // These all are the machine of the network, which has 30 guesses for anybody.
    const wrong = [null, '', 'not an address', '203.0.113.9, 198.51.100.1', '203.0.113.9 198.51.100.1', '203.0.113.9:443', '[2001:db8::1]', '999.1.1.1'];
    for (let i = 0; i < 30; i++) expect(await guesses(`anybody${i}`, wrong[i % wrong.length]!), `${wrong[i % wrong.length]}`).toBe(true);
    for (const header of wrong) expect(await guesses('somebody', header), `${header}`).toBe(false);
    expect(await guesses('somebody', '203.0.113.77')).toBe(true);
  });
});

describe('a visitor', () => {
  it.each([
    ['2001:db8:1:2::a', '2001:DB8:0001:0002:ffff:ffff:ffff:ffff', true],
    ['2001:db8:1:2::a', '2001:db8:1:3::a', false],
    ['64:ff9b::198.51.100.7', '64:ff9b::1', true],
    ['198.51.100.7', '::ffff:198.51.100.7', true],
    ['198.51.100.7', '::ffff:c633:6407', true],
    ['198.51.100.7', '198.51.100.8', false],
  ])('is a whole /64 of the newer addresses, and one of the older, however it is written: %s and %s: %s', async (first, second, same) => {
    await start();
    expect(await sameVisitor(first, second)).toBe(same);
  });

  it('has 120 requests a minute for what everybody may see, at each of the two addresses', async () => {
    await start();
    const asks = [
      async (address: string) => (await world.request('GET', `/api/public/${'A'.repeat(43)}`, { from: EDGE, headers: { 'cf-connecting-ip': address } })).status,
      async (address: string) => (await world.widget(`/p/${'A'.repeat(48)}/`, { from: EDGE, headers: { 'cf-connecting-ip': address } })).status,
    ];
    for (const [i, ask] of asks.entries()) {
      const net = `2001:db8:5:${i}`;
      const first = await Promise.all(Array.from({ length: 120 }, (_, n) => ask(`${net}::${(n + 1).toString(16)}`)));
      const [allowed] = first;
      expect(allowed).not.toBe(429);
      expect(new Set(first)).toEqual(new Set([allowed]));
      expect([await ask(`${net}::ffff`), await ask(`2001:db8:6:${i}::1`), await ask('203.0.113.1')]).toEqual([429, allowed, allowed]);
    }
  });
});
