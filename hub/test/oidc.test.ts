// The protocol of signing in through an identity provider (oidc.ts) on its own, against the stand-in
// provider (oidc-stand-in.ts) with a clock the test moves: a good ID token of each allowed algorithm,
// and each way a token, a discovery document or an answer is refused, one at a time. Then the rules
// of OIDC_FILE.

import { sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { codeChallenge, OidcClient, OidcError, type OidcRequestLimits } from '../src/oidc.ts';
import { parseOidcFile } from '../src/oidc-settings.ts';
import { removeTempDirs, tempDir } from './helpers.ts';
import { DISCOVERY_PATH, makeKey, OidcStandIn, signJwt, type StandInAlgorithm } from './oidc-stand-in.ts';

let standIn: OidcStandIn;
let clock: number;
let log: string[];

beforeEach(async () => {
  standIn = await OidcStandIn.start();
  clock = Date.now();
  standIn.now = () => clock;
  log = [];
});
afterEach(async () => {
  await standIn.close();
});
afterAll(removeTempDirs);

const NONCE = 'n'.repeat(43);

function client(limits: Partial<OidcRequestLimits> = {}): OidcClient {
  return new OidcClient({ provider: standIn.provider(), now: () => clock, log: (line) => log.push(line), limits });
}

/** What a check came to: the subject, or the reason of its refusal. */
async function outcome(promise: Promise<{ subject: string }>): Promise<string> {
  try {
    return `ok ${(await promise).subject}`;
  } catch (error) {
    if (error instanceof OidcError) return error.reason;
    throw error;
  }
}

const check = (token: string, c = client()) => outcome(c.verifyIdToken(token, NONCE));
const good = (claims: Record<string, unknown> = {}) => ({ ...standIn.goodClaims(NONCE), ...claims });

describe('an ID token', () => {
  it('signed with each allowed algorithm passes, and names its subject', async () => {
    for (const alg of ['RS256', 'PS256', 'ES256', 'EdDSA'] as StandInAlgorithm[]) {
      standIn.keys = [makeKey(alg, `k-${alg}`)];
      expect([alg, await check(standIn.idToken(good()))]).toEqual([alg, 'ok subject-of-anna']);
    }
  });

  it('is judged with 60 seconds of leeway, and no more', async () => {
    const now = Math.floor(clock / 1000);
    expect(await check(standIn.idToken(good({ exp: now - 50 })))).toBe('ok subject-of-anna');
    expect(await check(standIn.idToken(good({ iat: now + 50, nbf: now + 50 })))).toBe('ok subject-of-anna');
    expect(await check(standIn.idToken(good({ exp: now - 61 })))).toBe('exp');
    expect(await check(standIn.idToken(good({ nbf: now + 120 })))).toBe('nbf');
  });

  describe('is refused, each way on its own', () => {
    it('alg none', async () => {
      expect(await check(signJwt({ alg: 'none', kid: 'first' }, good()))).toBe('alg');
    });

    it('HS256 signed with the client secret', async () => {
      expect(await check(signJwt({ alg: 'HS256', kid: 'first' }, good(), { secret: standIn.clientSecret }))).toBe('alg');
    });

    it('HS256 signed with the public key as the secret', async () => {
      const pem = standIn.keys[0]!.publicKey.export({ type: 'spki', format: 'pem' }) as string;
      expect(await check(signJwt({ alg: 'HS256', kid: 'first' }, good(), { secret: pem }))).toBe('alg');
      // Even when the discovery document names HS256.
      standIn.algorithms = ['RS256', 'HS256'];
      expect(await check(signJwt({ alg: 'HS256', kid: 'first' }, good(), { secret: pem }))).toBe('alg');
    });

    it('an algorithm the discovery document does not name', async () => {
      standIn.algorithms = ['RS256'];
      standIn.keys = [makeKey('PS256', 'ps')];
      expect(await check(standIn.idToken(good()))).toBe('alg');
    });

    it('a key whose type does not fit the algorithm', async () => {
      // The header says ES256 and names the JWKS's RSA key.
      const rsa = standIn.keys[0]!;
      const ec = makeKey('ES256', 'other');
      expect(await check(signJwt({ alg: 'ES256', kid: rsa.kid }, good(), { key: ec.privateKey }))).toBe('key');
      // And an EC key on another curve than P-256.
      const p384 = makeKey('ES256', 'p384');
      standIn.keys = [{ ...p384, jwk: { ...p384.jwk, crv: 'P-384' } }];
      expect(await check(signJwt({ alg: 'ES256', kid: 'p384' }, good(), { key: p384.privateKey }), client())).toBe('key');
    });

    it('a wrong signature', async () => {
      const stranger = makeKey('RS256', 'first');
      expect(await check(signJwt({ alg: 'RS256', kid: 'first' }, good(), { key: stranger.privateKey }))).toBe('signature');
      // A signature of other claims under the right key.
      const token = standIn.idToken(good());
      const [h, , s] = token.split('.');
      const other = Buffer.from(JSON.stringify(good({ sub: 'subject-of-someone-else' }))).toString('base64url');
      expect(await check(`${h}.${other}.${s}`)).toBe('signature');
    });

    it('a wrong iss', async () => {
      expect(await check(standIn.idToken(good({ iss: 'https://id.example.org' })))).toBe('iss');
      expect(await check(standIn.idToken(good({ iss: `${standIn.issuer}/` })))).toBe('iss');
    });

    it('a wrong aud', async () => {
      expect(await check(standIn.idToken(good({ aud: 'another-client' })))).toBe('aud');
      expect(await check(standIn.idToken(good({ aud: [] })))).toBe('aud');
    });

    it('several aud without the right azp', async () => {
      expect(await check(standIn.idToken(good({ aud: [standIn.clientId, 'another-client'] })))).toBe('azp');
      expect(await check(standIn.idToken(good({ aud: [standIn.clientId, 'another-client'], azp: 'another-client' })))).toBe('azp');
      expect(await check(standIn.idToken(good({ aud: [standIn.clientId, 'another-client'], azp: standIn.clientId })))).toBe('ok subject-of-anna');
    });

    it('no exp', async () => {
      const { exp: _, ...claims } = good();
      expect(await check(standIn.idToken(claims))).toBe('exp');
    });

    it('an expired token', async () => {
      expect(await check(standIn.idToken(good({ exp: Math.floor(clock / 1000) - 3600 })))).toBe('exp');
      // The same token later, by the clock.
      const token = standIn.idToken(good());
      clock += 361_000;
      expect(await check(token)).toBe('exp');
    });

    it('a token from the future beyond the leeway', async () => {
      expect(await check(standIn.idToken(good({ iat: Math.floor(clock / 1000) + 120 })))).toBe('iat');
    });

    it('a wrong nonce', async () => {
      expect(await check(standIn.idToken(good({ nonce: 'm'.repeat(43) })))).toBe('nonce');
      const { nonce: _, ...claims } = good();
      expect(await check(standIn.idToken(claims))).toBe('nonce');
    });

    it('no sub', async () => {
      const { sub: _, ...claims } = good();
      expect(await check(standIn.idToken(claims))).toBe('sub');
      expect(await check(standIn.idToken(good({ sub: '' })))).toBe('sub');
      expect(await check(standIn.idToken(good({ sub: 42 })))).toBe('sub');
    });

    it('a sub of 256 characters', async () => {
      expect(await check(standIn.idToken(good({ sub: 's'.repeat(255) })))).toBe(`ok ${'s'.repeat(255)}`);
      expect(await check(standIn.idToken(good({ sub: 's'.repeat(256) })))).toBe('sub');
    });

    it('no kid with two keys', async () => {
      standIn.keys = [makeKey('RS256', 'one'), makeKey('RS256', 'two')];
      standIn.header = ({ kid: _, ...header }) => header;
      expect(await check(standIn.idToken(good()))).toBe('kid');
      // With one key, the one key.
      standIn.keys = [makeKey('RS256', 'only')];
      expect(await check(standIn.idToken(good()), client())).toBe('ok subject-of-anna');
    });

    it('an unknown kid: one fetch of the JWKS again, then none for a minute', async () => {
      const c = client();
      expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
      expect(standIn.count('/jwks')).toBe(1);
      clock += 2 * 60_000;
      const stranger = makeKey('RS256', 'unknown');
      const token = signJwt({ alg: 'RS256', kid: 'unknown' }, good(), { key: stranger.privateKey });
      expect(await check(token, c)).toBe('kid');
      expect(standIn.count('/jwks')).toBe(2);
      expect(await check(token, c)).toBe('kid');
      clock += 59_000;
      expect(await check(token, c)).toBe('kid');
      expect(standIn.count('/jwks')).toBe(2);
      // A minute after, the provider's new key is found by fetching again.
      clock += 2_000;
      standIn.keys.push(stranger);
      expect(await check(token, c)).toBe('ok subject-of-anna');
      expect(standIn.count('/jwks')).toBe(3);
    });

    it('an RSA key of fewer than 2048 bits', async () => {
      standIn.keys = [makeKey('RS256', 'small', 1024)];
      expect(await check(standIn.idToken(good()))).toBe('key');
    });

    it('a key meant for encryption is never a candidate', async () => {
      const enc = makeKey('RS256', 'enc');
      standIn.keys = [{ ...enc, jwk: { ...enc.jwk, use: 'enc' } }];
      expect(await check(standIn.idToken(good()))).toBe('kid');
      // Beside a signing key, a token without kid takes the signing key.
      const sig = makeKey('RS256', 'sig');
      standIn.keys = [sig, { ...enc, jwk: { ...enc.jwk, use: 'enc' } }];
      standIn.header = ({ kid: _, ...header }) => header;
      expect(await check(standIn.idToken(good(), sig), client())).toBe('ok subject-of-anna');
      expect(await check(standIn.idToken(good(), enc), client())).toBe('signature');
    });

    it('a key whose alg differs from the token\'s', async () => {
      const rsa = makeKey('RS256', 'rsa');
      standIn.keys = [{ ...rsa, jwk: { ...rsa.jwk, alg: 'PS256' } }];
      expect(await check(standIn.idToken(good()))).toBe('key');
    });

    it('the same kid twice in the JWKS', async () => {
      standIn.keys = [makeKey('RS256', 'twice'), makeKey('RS256', 'twice')];
      expect(await check(standIn.idToken(good()))).toBe('kid');
    });

    it('an ES256 signature that is not 64 bytes', async () => {
      const ec = makeKey('ES256', 'ec');
      standIn.keys = [ec];
      const [h, p] = standIn.idToken(good()).split('.');
      // The same signature in DER, as JWS never writes it, and the right one cut short or made longer.
      const der = sign('sha256', Buffer.from(`${h}.${p}`, 'ascii'), { key: ec.privateKey, dsaEncoding: 'der' });
      const raw = sign('sha256', Buffer.from(`${h}.${p}`, 'ascii'), { key: ec.privateKey, dsaEncoding: 'ieee-p1363' });
      expect(await check(`${h}.${p}.${raw.toString('base64url')}`)).toBe('ok subject-of-anna');
      for (const signature of [der, raw.subarray(0, 63), Buffer.concat([raw, Buffer.alloc(1)])]) expect([signature.length, await check(`${h}.${p}.${signature.toString('base64url')}`)]).toEqual([signature.length, 'signature']);
    });

    it('a wrong azp with a single aud', async () => {
      expect(await check(standIn.idToken(good({ azp: 'another-client' })))).toBe('azp');
      expect(await check(standIn.idToken(good({ azp: standIn.clientId })))).toBe('ok subject-of-anna');
    });

    it('an iat or an nbf in the future beyond the leeway, each on its own', async () => {
      const now = Math.floor(clock / 1000);
      expect(await check(standIn.idToken(good({ iat: now + 61 })))).toBe('iat');
      expect(await check(standIn.idToken(good({ nbf: now + 61 })))).toBe('nbf');
      expect(await check(standIn.idToken(good({ iat: now + 59, nbf: now + 59 })))).toBe('ok subject-of-anna');
    });

    it('an auth_time that is no number', async () => {
      const now = Math.floor(clock / 1000);
      for (const authTime of [String(now), null, [now], Number.NaN]) expect([authTime, await check(standIn.idToken(good({ auth_time: authTime })))]).toEqual([authTime, 'auth_time']);
      expect((await client().verifyIdToken(standIn.idToken(good({ auth_time: now - 3600 })), NONCE)).authTime).toBe(now - 3600);
      expect((await client().verifyIdToken(standIn.idToken(good()), NONCE)).authTime).toBeNull();
    });

    it('a header with crit, or a token that is no JWT', async () => {
      standIn.header = (header) => ({ ...header, crit: ['exp'] });
      expect(await check(standIn.idToken(good()))).toBe('crit');
      expect(await check('not.a token.at all')).toBe('token_format');
      expect(await check('one.two')).toBe('token_format');
    });
  });

  it('answers its address claims beside the subject: an address only when parseAddress takes it, verified only when true itself', async () => {
    const claims = async (more: Record<string, unknown>) => {
      const { email, emailVerified } = await client().verifyIdToken(standIn.idToken(good(more)), NONCE);
      return { email: email?.display ?? null, emailVerified };
    };
    expect(await claims({ email: 'Anna@Example.ORG', email_verified: true })).toEqual({ email: 'Anna@example.org', emailVerified: true });
    expect(await claims({ email: 'anna@example.org', email_verified: false })).toEqual({ email: 'anna@example.org', emailVerified: false });
    expect(await claims({ email: 'anna@example.org' })).toEqual({ email: 'anna@example.org', emailVerified: false });
    expect(await claims({ email: 'anna@example.org', email_verified: 'true' })).toEqual({ email: 'anna@example.org', emailVerified: false });
    expect(await claims({ email_verified: true })).toEqual({ email: null, emailVerified: true });
    expect(await claims({ email: 'not an address', email_verified: true })).toEqual({ email: null, emailVerified: true });
    expect(await claims({ email: ['anna@example.org'], email_verified: true })).toEqual({ email: null, emailVerified: true });
    // None of it refuses a token.
    expect(await check(standIn.idToken(good({ email: 42, email_verified: 'yes' })))).toBe('ok subject-of-anna');
  });

  it('the JWKS is kept an hour', async () => {
    const c = client();
    await check(standIn.idToken(good()), c);
    clock += 59 * 60_000;
    await check(standIn.idToken(good()), c);
    expect(standIn.count('/jwks')).toBe(1);
    clock += 2 * 60_000;
    await check(standIn.idToken(good()), c);
    expect(standIn.count('/jwks')).toBe(2);
  });
  it('a JWKS that cannot be fetched again after the hour: the kept keys stay in use, and it is tried again a minute later at the earliest', async () => {
    const c = client();
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count('/jwks')).toBe(1);
    clock += 61 * 60_000;
    standIn.misbehave.set('/jwks', 'error');
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count('/jwks')).toBe(2);
    clock += 59_000;
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count('/jwks')).toBe(2);
    // A minute after the failed fetch, the next use tries again; a JWKS refused then keeps the old keys too.
    clock += 2_000;
    standIn.misbehave.delete('/jwks');
    standIn.jwks = () => ({ keys: 'not a list' });
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count('/jwks')).toBe(3);
    expect(log).toContain('oidc.refused provider=example reason=jwks');
    clock += 61_000;
    standIn.jwks = (keys) => ({ keys });
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count('/jwks')).toBe(4);
    // Without kept keys, a failure is the use's.
    standIn.misbehave.set('/jwks', 'error');
    expect(await check(standIn.idToken(good()), client())).toBe('status');
  });
});

describe('the discovery document and the requests', () => {
  it('is kept a day, then fetched again at the next use; a failed fetch keeps the old one, and is tried again a minute later at the earliest', async () => {
    const c = client();
    standIn.algorithms = ['RS256'];
    standIn.keys = [makeKey('PS256', 'ps')];
    expect(await check(standIn.idToken(good()), c)).toBe('alg');
    expect(standIn.count(DISCOVERY_PATH)).toBe(1);
    // The provider adds PS256: not seen within the day.
    standIn.algorithms = ['RS256', 'PS256'];
    clock += 23 * 60 * 60_000;
    expect(await check(standIn.idToken(good()), c)).toBe('alg');
    expect(standIn.count(DISCOVERY_PATH)).toBe(1);
    // A day after: fetched again at this use, and followed.
    clock += 61 * 60_000;
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count(DISCOVERY_PATH)).toBe(2);
    // Another day, and the provider fails: the kept document stays in use.
    clock += 24 * 60 * 60_000 + 1;
    standIn.misbehave.set(DISCOVERY_PATH, 'error');
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count(DISCOVERY_PATH)).toBe(3);
    clock += 59_000;
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count(DISCOVERY_PATH)).toBe(3);
    // A minute after the failed fetch, the next use tries again; a document refused then keeps the old one too.
    clock += 2_000;
    standIn.misbehave.delete(DISCOVERY_PATH);
    standIn.discovery = (document) => ({ ...document, issuer: 'https://elsewhere.example.org' });
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(standIn.count(DISCOVERY_PATH)).toBe(4);
    expect(log).toContain('oidc.refused provider=example reason=discovery_issuer');
    // Without a kept one, a failure is the use's, and the next use tries again at once.
    const fresh = client();
    standIn.misbehave.set(DISCOVERY_PATH, 'error');
    expect(await check(standIn.idToken(good()), fresh)).toBe('status');
    standIn.misbehave.delete(DISCOVERY_PATH);
    standIn.discovery = (document) => document;
    expect(await check(standIn.idToken(good()), fresh)).toBe('ok subject-of-anna');
    expect(standIn.count(DISCOVERY_PATH)).toBe(6);
  });

  it('a discovery whose issuer differs by a trailing slash is refused, and said in the log with the provider and the reason only', async () => {
    standIn.discovery = (document) => ({ ...document, issuer: `${standIn.issuer}/` });
    expect(await outcome(client().authorizationUrl({ state: 's', nonce: NONCE, verifier: 'v', redirectUri: 'http://localhost:4400/cb' }).then(() => ({ subject: '' })))).toBe('discovery_issuer');
    expect(log).toEqual(['oidc.ready provider=example', 'oidc.refused provider=example reason=discovery_issuer']);
  });

  it('a discovery with an http endpoint is refused', async () => {
    standIn.discovery = (document) => ({ ...document, token_endpoint: 'http://id.example.org/token' });
    expect(await check(standIn.idToken(good()))).toBe('discovery_endpoint');
    standIn.discovery = (document) => ({ ...document, jwks_uri: 'https://user:pass@id.example.org/jwks' });
    expect(await check(standIn.idToken(good()))).toBe('discovery_endpoint');
  });

  it('an https issuer: every endpoint of its discovery document must be https, none on plain http of this machine', async () => {
    const issuer = 'https://id.example.org';
    // The issuer's own answers, made here: nothing leaves this process.
    const withEndpoints = (endpoint: string): typeof fetch => async () =>
      Response.json({ issuer, authorization_endpoint: `${endpoint}/authorize`, token_endpoint: `${endpoint}/token`, jwks_uri: `${endpoint}/jwks`, id_token_signing_alg_values_supported: ['RS256'] });
    const flow = { state: 's'.repeat(43), nonce: NONCE, verifier: 'v'.repeat(43), redirectUri: 'https://board.example.org/api/signin/oidc/example/callback' };
    const at = (endpoint: string) => {
      const c = new OidcClient({ provider: { ...standIn.provider(), issuer }, fetch: withEndpoints(endpoint), now: () => clock, log: (line) => log.push(line) });
      return outcome(c.authorizationUrl(flow).then((url) => ({ subject: new URL(url).origin })));
    };
    for (const endpoint of ['http://127.0.0.1:8080', 'http://localhost', 'http://id.example.org']) expect([endpoint, await at(endpoint)]).toEqual([endpoint, 'discovery_endpoint']);
    expect(await at('https://login.example.org')).toBe('ok https://login.example.org');
    // The stand-in's own issuer is plain http on this machine, and so may its endpoints be.
    expect(await outcome(client().authorizationUrl(flow).then((url) => ({ subject: new URL(url).origin })))).toBe(`ok ${standIn.issuer}`);
  });

  it('a 3xx from the provider is refused, never followed', async () => {
    standIn.misbehave.set(DISCOVERY_PATH, 'redirect');
    expect(await check(standIn.idToken(good()))).toBe('redirect');
    expect(standIn.count('/elsewhere')).toBe(0);
    standIn.misbehave.delete(DISCOVERY_PATH);
    standIn.misbehave.set('/jwks', 'redirect');
    expect(await check(standIn.idToken(good()))).toBe('redirect');
  });

  it('an answer over the byte cap is refused', async () => {
    standIn.misbehave.set('/jwks', 'too_large');
    expect(await check(standIn.idToken(good()))).toBe('too_large');
  });

  it('a provider that does not answer in time is refused; it is said once as unreachable, and once as ready again', async () => {
    standIn.misbehave.set(DISCOVERY_PATH, 'silent');
    const c = client({ requestMs: 200 });
    expect(await check(standIn.idToken(good()), c)).toBe('timeout');
    expect(await check(standIn.idToken(good()), c)).toBe('timeout');
    standIn.misbehave.delete(DISCOVERY_PATH);
    expect(await check(standIn.idToken(good()), c)).toBe('ok subject-of-anna');
    expect(log).toEqual(['oidc.unreachable provider=example reason=timeout', 'oidc.ready provider=example']);
  });

  it('the authorization address carries the flow, and a code is exchanged once, with the secret, the verifier and the redirect address', async () => {
    const c = client();
    const flow = { state: 's'.repeat(43), nonce: NONCE, verifier: 'v'.repeat(43), redirectUri: 'http://localhost:4400/api/signin/oidc/example/callback' };
    const url = new URL(await c.authorizationUrl(flow));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: standIn.clientId,
      redirect_uri: flow.redirectUri,
      scope: 'openid email',
      state: flow.state,
      nonce: NONCE,
      code_challenge: codeChallenge(flow.verifier),
      code_challenge_method: 'S256',
    });
    // A confirmation's address asks the provider to have the person sign in again now.
    const confirming = new URL(await c.authorizationUrl({ ...flow, reauthenticate: true }));
    expect(Object.fromEntries(confirming.searchParams)).toEqual({ ...Object.fromEntries(url.searchParams), prompt: 'login', max_age: '0' });
    const back = new URL(await standIn.visit(url.href), 'http://localhost:4400');
    const code = back.searchParams.get('code')!;
    expect(await outcome(c.signIn({ code, verifier: flow.verifier, redirectUri: flow.redirectUri, nonce: NONCE }))).toBe('ok subject-of-anna');
    expect(standIn.tokenRequests[0]!.body.get('code_verifier')).toBe(flow.verifier);
    // The same code again: the provider refuses it, which is a refusal and no sign that it is down.
    expect(await outcome(c.signIn({ code, verifier: flow.verifier, redirectUri: flow.redirectUri, nonce: NONCE }))).toBe('token_answer');
    expect(log).toEqual(['oidc.ready provider=example', 'oidc.refused provider=example reason=token_answer']);
    // A made-up code alike.
    expect(await outcome(c.signIn({ code: 'a-made-up-code', verifier: flow.verifier, redirectUri: flow.redirectUri, nonce: NONCE }))).toBe('token_answer');
    expect(log.some((line) => line.startsWith('oidc.unreachable'))).toBe(false);
    // A 5xx is the provider failing to answer.
    standIn.misbehave.set('/token', 'error');
    expect(await outcome(c.signIn({ code: 'a-made-up-code', verifier: flow.verifier, redirectUri: flow.redirectUri, nonce: NONCE }))).toBe('status');
    expect(log.at(-1)).toBe('oidc.unreachable provider=example reason=status');
    // Nothing of the code, the secret or the token in the log.
    expect(log.join('\n')).not.toContain(code);
    expect(log.join('\n')).not.toContain(standIn.clientSecret);
  });
});

describe('OIDC_FILE', () => {
  const write = async (content: unknown) => {
    const dir = await tempDir('hub-oidc-file-');
    const file = path.join(dir, 'oidc.json');
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };
  const provider = (more: Record<string, unknown> = {}) => ({ id: 'example', name: 'Example ID', issuer: 'https://id.example.org', clientId: 'board', clientSecret: 'made-up-secret-value', ...more });

  it('not set: off; set: the providers, in server mode only', async () => {
    expect(loadConfig({ MODE: 'server', DATA_DIR: '/tmp/unused' }, []).oidc).toBeNull();
    const file = await write({ providers: [provider(), provider({ id: 'second', issuer: 'https://login.example.org/tenant/v2.0', mailProven: true })] });
    expect(loadConfig({ MODE: 'server', DATA_DIR: '/tmp/unused', OIDC_FILE: file }, []).oidc).toEqual({
      providers: [
        { id: 'example', name: 'Example ID', issuer: 'https://id.example.org', clientId: 'board', clientSecret: 'made-up-secret-value', mailProven: false },
        { id: 'second', name: 'Example ID', issuer: 'https://login.example.org/tenant/v2.0', clientId: 'board', clientSecret: 'made-up-secret-value', mailProven: true },
      ],
    });
    expect(loadConfig({ OIDC_FILE: file }, []).oidc).toBeNull();
    expect(parseOidcFile(await write({ providers: [provider({ issuer: 'http://127.0.0.1:8080' })] }), 'http://localhost:4400')).not.toBeNull();
    expect(parseOidcFile(await write({ providers: [provider({ issuer: 'http://localhost' })] }), 'http://localhost:4400')).not.toBeNull();
  });

  it('needs PUBLIC_ORIGIN on https, or plain http on localhost or 127.0.0.1', async () => {
    const file = await write({ providers: [provider()] });
    const load = (origin: string) => loadConfig({ MODE: 'server', DATA_DIR: '/tmp/unused', OIDC_FILE: file, PUBLIC_ORIGIN: origin }, []).oidc;
    for (const origin of ['https://board.example.org', 'http://localhost:4400', 'http://127.0.0.1:4400']) expect([origin, load(origin)?.providers.length]).toEqual([origin, 1]);
    for (const origin of ['http://board.example.org', 'http://192.168.1.5:4400']) {
      expect(() => load(origin)).toThrow(/OIDC_FILE needs PUBLIC_ORIGIN on https .*docker\/README\.md/);
    }
    // Without OIDC_FILE, plain http stays as it is.
    expect(loadConfig({ MODE: 'server', DATA_DIR: '/tmp/unused', PUBLIC_ORIGIN: 'http://board.example.org' }, []).oidc).toBeNull();
  });

  it('anything else stops the start with a sentence that names the fix and never the secret', async () => {
    const refusals: [unknown, RegExp][] = [
      ['{ not json made-up-secret-value', /is not JSON/],
      [[], /must be an object/],
      [{ providers: [], more: 1 }, /a field beside "providers"/],
      [{ providers: [] }, /names no provider/],
      [{ providers: Array.from({ length: 9 }, (_, i) => provider({ id: `p${i}`, issuer: `https://id${i}.example.org` })) }, /more than 8 providers/],
      [{ providers: [provider({ extra: 'made-up-secret-value' })] }, /a field the hub does not know/],
      [{ providers: [provider({ id: 'Example' })] }, /needs an "id"/],
      [{ providers: [provider({ id: 'a'.repeat(21) })] }, /needs an "id"/],
      [{ providers: [provider({ name: '' })] }, /needs a "name"/],
      [{ providers: [provider({ name: 'n'.repeat(41) })] }, /needs a "name"/],
      [{ providers: [provider({ issuer: 'http://id.example.org' })] }, /needs an "issuer"/],
      [{ providers: [provider({ issuer: 'https://id.example.org/?tenant=1' })] }, /needs an "issuer"/],
      [{ providers: [provider({ issuer: 'https://id.example.org/#x' })] }, /needs an "issuer"/],
      [{ providers: [provider({ issuer: 'http://192.168.1.5' })] }, /needs an "issuer"/],
      [{ providers: [provider({ clientId: '' })] }, /needs a "clientId"/],
      [{ providers: [provider({ clientSecret: '' })] }, /needs a "clientSecret"/],
      [{ providers: [provider({ mailProven: 'yes' })] }, /"mailProven" that is not true or false/],
      [{ providers: [provider(), provider()] }, /named twice/],
      [{ providers: [provider(), provider({ id: 'other' })] }, /the issuer of another provider/],
    ];
    for (const [content, message] of refusals) {
      const file = await write(content);
      let thrown: Error | null = null;
      try {
        loadConfig({ MODE: 'server', DATA_DIR: '/tmp/unused', OIDC_FILE: file }, []);
      } catch (error) {
        thrown = error as Error;
      }
      expect(thrown?.message, JSON.stringify(content).slice(0, 80)).toMatch(message);
      expect(thrown!.message).toContain('docker/README.md');
      expect(thrown!.message).not.toContain('made-up-secret-value');
    }
    expect(() => loadConfig({ MODE: 'server', DATA_DIR: '/tmp/unused', OIDC_FILE: '/no/such/oidc.json' }, [])).toThrow(/OIDC_FILE \/no\/such\/oidc\.json cannot be read by the hub's user \(ENOENT\)/);
  });
});
