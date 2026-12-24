// What a server takes from a provider of identities: a token signed by a key of the provider's, made for
// this server, this sign-in and now, and answers that come from where the provider says. Each way in which
// one can be wrong ends the sign-in, and the log says which it was and nothing of what was in it.

import { sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOidcWorld, failed, type OidcWorld } from '../support/oidc-world.ts';
import { DISCOVERY_PATH, makeKey, signJwt, type OidcStandIn, type StandInAlgorithm } from '../support/oidc-stand-in.ts';

const MINUTE_MS = 60_000;

let world: OidcWorld;
let provider: OidcStandIn;
beforeEach(async () => {
  world = await createOidcWorld();
  provider = world.provider;
});
afterEach(() => world.close());

/** Nobody has an account here, so a sign-in whose token is good ends as this. */
const TAKEN = 'taken';
/** How one sign-in ends: taken, or with the reason that the log says. */
async function ends(): Promise<string> {
  const lines = world.log.length;
  const browser = world.browser();
  const { status, body } = await browser.api('POST', '/api/signin/oidc/example', { purpose: 'signin' });
  const { location } = status === 200 ? await world.returns(browser, await provider.visit(body.url)) : { location: failed(body.error.code) };
  const reason = world.log.slice(lines).map((line) => /^oidc\.(?:refused|unreachable)\b.*\breason=(\w+)/.exec(line)?.[1]).find(Boolean);
  if (location === failed('oidc_unknown') && !reason) return TAKEN;
  expect([failed('oidc_failed'), failed('oidc_unreachable')]).toContain(location);
  return reason ?? 'nothing said';
}
/** The same with these claims in the token; `undefined` leaves one out. */
const withClaims = (more: Record<string, unknown>) => {
  provider.claims = (claims) => ({ ...claims, ...more });
  return ends();
};
const seconds = () => Math.floor(provider.now() / 1000);

describe('the token', () => {
  it('may be signed in each of four ways that the provider names, and in no other', async () => {
    for (const alg of ['RS256', 'PS256', 'ES256', 'EdDSA'] as StandInAlgorithm[]) {
      provider.keys = [makeKey(alg, `key-${alg}`)];
      expect([alg, await ends()]).toEqual([alg, TAKEN]);
      await world.pass(2 * MINUTE_MS);
    }
    provider.keys = [makeKey('RS256', 'first')];
    await world.pass(2 * MINUTE_MS);
    expect(await ends()).toBe(TAKEN);
    const publicKey = provider.keys[0]!.publicKey.export({ type: 'spki', format: 'pem' }) as string;
    // Not signed at all, and signed with what everybody or both sides know.
    provider.token = (_, claims) => signJwt({ alg: 'none', kid: 'first' }, claims);
    expect(await ends()).toBe('alg');
    for (const secret of [provider.clientSecret, publicKey]) {
      provider.token = (_, claims) => signJwt({ alg: 'HS256', kid: 'first' }, claims, { secret });
      expect(await ends()).toBe('alg');
    }
  });

  it('in a way that the provider does not name is refused, and so is one it names that is not among the four', async () => {
    provider.algorithms = ['RS256', 'HS256'];
    provider.keys = [makeKey('PS256', 'first')];
    expect(await ends()).toBe('alg');
    provider.token = (_, claims) => signJwt({ alg: 'HS256', kid: 'first' }, claims, { secret: provider.clientSecret });
    expect(await ends()).toBe('alg');
  });

  it('is signed by a key of the provider: not by a stranger, not for other claims', async () => {
    const stranger = makeKey('RS256', 'first');
    provider.token = (header, claims) => signJwt(header, claims, { key: stranger.privateKey });
    expect(await ends()).toBe('signature');
    provider.token = (header, claims) => {
      const [head, , signature] = signJwt(header, claims, { key: provider.keys[0]!.privateKey }).split('.');
      return `${head}.${Buffer.from(JSON.stringify({ ...claims, sub: 'subject-of-someone-else' })).toString('base64url')}.${signature}`;
    };
    expect(await ends()).toBe('signature');
  });

  it('with ES256 has a signature of 64 bytes', async () => {
    const key = makeKey('ES256', 'curve');
    provider.keys = [key];
    const signed = (change: (raw: Buffer) => Buffer, dsaEncoding: 'der' | 'ieee-p1363' = 'ieee-p1363') => (header: Record<string, unknown>, claims: Record<string, unknown>) => {
      const text = signJwt(header, claims, { key: key.privateKey }).split('.').slice(0, 2).join('.');
      return `${text}.${change(sign('sha256', Buffer.from(text, 'ascii'), { key: key.privateKey, dsaEncoding })).toString('base64url')}`;
    };
    provider.token = signed((raw) => raw);
    expect(await ends()).toBe(TAKEN);
    for (const token of [signed((raw) => raw, 'der'), signed((raw) => raw.subarray(0, 63)), signed((raw) => Buffer.concat([raw, Buffer.alloc(1)]))]) {
      provider.token = token;
      expect(await ends()).toBe('signature');
    }
  });

  it('is from the provider, for this server and for this sign-in', async () => {
    const [mine, another] = [provider.clientId, 'another-client'];
    for (const [claims, reason] of [
      [{ iss: 'https://id.example.org' }, 'iss'],
      [{ iss: `${provider.issuer}/` }, 'iss'],
      [{ aud: another }, 'aud'],
      [{ aud: [] }, 'aud'],
      [{ aud: [mine, another] }, 'azp'],
      [{ aud: [mine, another], azp: another }, 'azp'],
      [{ aud: [mine, another], azp: mine }, TAKEN],
      [{ azp: another }, 'azp'],
      [{ azp: mine }, TAKEN],
      [{ nonce: 'm'.repeat(43) }, 'nonce'],
      [{ nonce: undefined }, 'nonce'],
      [{ sub: undefined }, 'sub'],
      [{ sub: '' }, 'sub'],
      [{ sub: 42 }, 'sub'],
      [{ sub: 's'.repeat(255) }, TAKEN],
      [{ sub: 's'.repeat(256) }, 'sub'],
    ] as const) {
      expect([claims, await withClaims(claims)]).toEqual([claims, reason]);
    }
  });

  it('is of now, with a minute for clocks that differ', async () => {
    const now = seconds();
    for (const [claims, reason] of [
      [{ exp: now - 40 }, TAKEN],
      [{ exp: now - 61 }, 'exp'],
      [{ exp: undefined }, 'exp'],
      [{ iat: now + 50, nbf: now + 50 }, TAKEN],
      [{ iat: now + 120 }, 'iat'],
      [{ nbf: now + 120 }, 'nbf'],
      // When the person last signed in there, if the provider says it.
      [{ auth_time: now - 3600 }, TAKEN],
      [{ auth_time: String(now) }, 'auth_time'],
      [{ auth_time: [now] }, 'auth_time'],
      [{ auth_time: null }, 'auth_time'],
    ] as const) {
      expect([claims, await withClaims(claims)]).toEqual([claims, reason]);
    }
  });

  it('may say any nonsense of an address', async () => {
    expect(await withClaims({ email: 42, email_verified: 'yes' })).toBe(TAKEN);
  });

  it('is a token, and asks for nothing that the server does not know', async () => {
    provider.header = (header) => ({ ...header, crit: ['exp'] });
    expect(await ends()).toBe('crit');
    for (const text of ['not.a token.at all', 'one.two']) {
      provider.token = () => text;
      expect(await ends()).toBe('token_format');
    }
  });
});

describe("the provider's keys", () => {
  it('one is chosen by its name, and fits what the token is signed with', async () => {
    const curve = makeKey('ES256', 'curve');
    provider.token = (_, claims) => signJwt({ alg: 'ES256', kid: 'first' }, claims, { key: curve.privateKey });
    expect(await ends()).toBe('key');
    provider.token = null;
    const [rsa, other] = [makeKey('RS256', 'one'), makeKey('RS256', 'two')];
    const at384 = makeKey('ES256', 'p384');
    const withoutName = ({ kid: _, ...header }: Record<string, unknown>) => header;
    for (const [keys, reason, header] of [
      [[makeKey('RS256', 'small', 1024)], 'key'],
      [[{ ...at384, jwk: { ...at384.jwk, crv: 'P-384' } }], 'key'],
      [[{ ...rsa, jwk: { ...rsa.jwk, alg: 'PS256' } }], 'key'],
      // Two of one name, and a token that names none of two.
      [[makeKey('RS256', 'twice'), makeKey('RS256', 'twice')], 'kid'],
      [[rsa, other], 'kid', withoutName],
      [[rsa], TAKEN, withoutName],
      // One for encryption signs nothing.
      [[{ ...rsa, jwk: { ...rsa.jwk, use: 'enc' } }], 'kid'],
      [[rsa, { ...other, jwk: { ...other.jwk, use: 'enc' } }], TAKEN, withoutName],
    ] as [OidcStandIn['keys'], string, OidcStandIn['header']?][]) {
      // A server that has not seen any key of this provider yet.
      await world.restart();
      provider.keys = keys;
      provider.header = header ?? ((as) => as);
      expect(await ends()).toBe(reason);
    }
  });

  it('are kept for an hour; for a name that is not among them they are asked for again, once a minute', async () => {
    const asked = () => provider.count('/jwks');
    expect([await ends(), asked()]).toEqual([TAKEN, 1]);
    await world.pass(2 * MINUTE_MS);
    const later = makeKey('RS256', 'later');
    provider.token = (_, claims) => signJwt({ alg: 'RS256', kid: 'later' }, claims, { key: later.privateKey });
    expect([await ends(), asked()]).toEqual(['kid', 2]);
    await world.pass(50_000);
    expect([await ends(), asked()]).toEqual(['kid', 2]);
    await world.pass(11_000);
    provider.keys.push(later);
    expect([await ends(), asked()]).toEqual([TAKEN, 3]);
    await world.pass(58 * MINUTE_MS);
    expect([await ends(), asked()]).toEqual([TAKEN, 3]);
    await world.pass(3 * MINUTE_MS);
    expect([await ends(), asked()]).toEqual([TAKEN, 4]);
  });

  it('stay in use while they cannot be fetched anew, which is tried once a minute', async () => {
    const asked = () => provider.count('/jwks');
    expect(await ends()).toBe(TAKEN);
    await world.pass(61 * MINUTE_MS);
    provider.misbehave.set('/jwks', 'error');
    // The log says why it could not; the sign-in goes on.
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
    expect(asked()).toBe(2);
    await world.pass(50_000);
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
    expect(asked()).toBe(2);
    await world.pass(11_000);
    provider.misbehave.delete('/jwks');
    provider.jwks = () => ({ keys: 'not a list' });
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
    expect(asked()).toBe(3);
    expect(world.logged('oidc.refused').at(-1)).toMatch(/provider=example.*reason=jwks/);
    // A server that has none cannot go on.
    await world.restart();
    provider.misbehave.set('/jwks', 'error');
    expect(await ends()).toBe('status');
  });
});

describe('what the provider says of itself', () => {
  it('is kept for a day, and beyond it while it cannot be fetched anew, which is tried once a minute', async () => {
    const asked = () => provider.count(DISCOVERY_PATH);
    const DAY_MS = 24 * 60 * MINUTE_MS;
    provider.algorithms = ['RS256'];
    provider.keys = [makeKey('PS256', 'first')];
    expect([await ends(), asked()]).toEqual(['alg', 1]);
    provider.algorithms = ['RS256', 'PS256'];
    await world.pass(DAY_MS - 60 * MINUTE_MS);
    expect([await ends(), asked()]).toEqual(['alg', 1]);
    await world.pass(61 * MINUTE_MS);
    expect([await ends(), asked()]).toEqual([TAKEN, 2]);
    await world.pass(DAY_MS + 1000);
    provider.misbehave.set(DISCOVERY_PATH, 'error');
    const stillTaken = async () => (await world.signsIn('subject-of-anna')).location === failed('oidc_unknown');
    expect([await stillTaken(), asked()]).toEqual([true, 3]);
    await world.pass(50_000);
    expect([await stillTaken(), asked()]).toEqual([true, 3]);
    await world.pass(11_000);
    provider.misbehave.delete(DISCOVERY_PATH);
    provider.discovery = (document) => ({ ...document, issuer: 'https://elsewhere.example.org' });
    expect([await stillTaken(), asked()]).toEqual([true, 4]);
    expect(world.logged('oidc.refused').at(-1)).toMatch(/reason=discovery_issuer/);
  });

  it('names itself exactly as the operator does, and addresses on https or, as here for a trial, on this machine', async () => {
    const start = async () => {
      const { status, body } = await world.browser().api('POST', '/api/signin/oidc/example', { purpose: 'signin' });
      return [status, body.error?.code, /reason=(\w+)/.exec(world.logged('oidc.refused').at(-1) ?? '')?.[1]];
    };
    for (const [change, reason] of [
      [{ issuer: `${provider.issuer}/` }, 'discovery_issuer'],
      [{ token_endpoint: 'http://id.example.org/token' }, 'discovery_endpoint'],
      [{ jwks_uri: 'https://user:pass@id.example.org/jwks' }, 'discovery_endpoint'],
    ] as const) {
      provider.discovery = (document) => ({ ...document, ...change });
      expect(await start()).toEqual([502, 'oidc_unreachable', reason]);
    }
    // Nothing is kept of what was refused: the next one asks again.
    provider.discovery = (document) => document;
    expect((await start())[0]).toBe(200);
  });
});

describe('a provider that does not answer as it should', () => {
  const start = async () => {
    const { status, body } = await world.browser().api('POST', '/api/signin/oidc/example', { purpose: 'signin' });
    return [status, body.error?.code];
  };

  it('is not followed elsewhere, not read beyond a limit, and not waited for longer than a moment', async () => {
    provider.misbehave.set(DISCOVERY_PATH, 'redirect');
    expect(await start()).toEqual([502, 'oidc_unreachable']);
    expect(provider.count('/elsewhere')).toBe(0);
    provider.misbehave.delete(DISCOVERY_PATH);
    for (const [what, reason] of [['redirect', 'redirect'], ['too_large', 'too_large'], ['silent', 'timeout'], ['error', 'status']] as const) {
      provider.misbehave.set('/jwks', what);
      expect([what, await ends()]).toEqual([what, reason]);
    }
  });

  it('is said once to be away and once to be there again', async () => {
    provider.misbehave.set(DISCOVERY_PATH, 'silent');
    for (let i = 0; i < 2; i++) expect(await start()).toEqual([502, 'oidc_unreachable']);
    provider.misbehave.delete(DISCOVERY_PATH);
    for (let i = 0; i < 2; i++) expect((await start())[0]).toBe(200);
    expect(world.logged('oidc.')).toEqual([expect.stringMatching(/^oidc\.unreachable.*provider=example.*reason=timeout/), expect.stringMatching(/^oidc\.ready.*provider=example/)]);
  });

  it('is asked once for a token, with the secret and the proof of who began; one that refuses is not away', async () => {
    const browser = world.browser();
    const { body } = await browser.api('POST', '/api/signin/oidc/example', { purpose: 'signin' });
    const asked = new URL(body.url).searchParams;
    expect(Object.fromEntries(asked)).toEqual({
      response_type: 'code',
      client_id: provider.clientId,
      redirect_uri: `${world.origin}/api/signin/oidc/example/callback`,
      scope: 'openid email',
      state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      code_challenge_method: 'S256',
    });
    const back = await provider.visit(body.url);
    const code = new URLSearchParams(back.slice(back.indexOf('?'))).get('code')!;
    expect((await world.returns(browser, back)).location).toBe(failed('oidc_unknown'));
    // The stand-in holds it to the challenge.
    expect(provider.tokenRequests).toHaveLength(1);
    // A code that the provider does not know.
    const made = world.browser();
    const other = await provider.visit((await made.api('POST', '/api/signin/oidc/example', { purpose: 'signin' })).body.url);
    expect((await world.returns(made, other.replace(/code=[^&]+/, 'code=a-made-up-code'))).location).toBe(failed('oidc_failed'));
    expect(world.logged('oidc.refused')).toEqual([expect.stringMatching(/reason=token_answer/)]);
    expect(world.logged('oidc.unreachable')).toEqual([]);
    for (const secret of [code, provider.clientSecret]) expect(world.log.join('\n')).not.toContain(secret);
  });
});
