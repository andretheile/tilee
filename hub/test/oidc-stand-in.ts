// A stand-in for an identity provider (OpenID Connect), started by the tests themselves on
// 127.0.0.1: a discovery document, a JWKS, an authorization endpoint that a test "visits" (it
// answers with the redirect back to the hub, carrying a code), and a token endpoint that checks the
// client's secret, the code (once), the redirect address and PKCE as a provider does, and answers
// an ID token signed with keys the test made. Every request is counted by its path. It can be made
// to misbehave: a header, claims or a whole token of the test's own, a discovery document changed,
// a redirect, an answer too large, one that never comes. No test ever reaches a real provider.

import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, constants, type KeyObject } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type StandInAlgorithm = 'RS256' | 'PS256' | 'ES256' | 'EdDSA';

/** A key pair made for one test: the private key the stand-in signs with, and its public JWK. */
export interface StandInKey {
  kid: string;
  alg: StandInAlgorithm;
  privateKey: KeyObject;
  publicKey: KeyObject;
  jwk: Record<string, unknown>;
}

/** A key pair for an algorithm: RSA of 2048 bits for RS256 and PS256, P-256 for ES256, Ed25519 for EdDSA. */
export function makeKey(alg: StandInAlgorithm, kid = `key-${randomBytes(4).toString('hex')}`, rsaBits = 2048): StandInKey {
  const pair =
    alg === 'ES256'
      ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
      : alg === 'EdDSA'
        ? generateKeyPairSync('ed25519')
        : generateKeyPairSync('rsa', { modulusLength: rsaBits });
  const jwk = { ...(pair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, use: 'sig', alg };
  return { kid, alg, privateKey: pair.privateKey, publicKey: pair.publicKey, jwk };
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * A JWT as written by `signer`: a key of the stand-in for the four algorithms, a secret for HS256,
 * or nothing for `none` (an empty signature).
 */
export function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>, signer: { key?: KeyObject; secret?: string | Buffer } = {}): string {
  const signed = `${b64(header)}.${b64(payload)}`;
  const data = Buffer.from(signed, 'ascii');
  let signature: Buffer;
  switch (header.alg) {
    case 'none':
      signature = Buffer.alloc(0);
      break;
    case 'HS256':
      signature = createHmac('sha256', signer.secret ?? '').update(data).digest();
      break;
    case 'RS256':
      signature = sign('sha256', data, signer.key!);
      break;
    case 'PS256':
      signature = sign('sha256', data, { key: signer.key!, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
      break;
    case 'ES256':
      signature = sign('sha256', data, { key: signer.key!, dsaEncoding: 'ieee-p1363' });
      break;
    case 'EdDSA':
      signature = sign(null, data, signer.key!);
      break;
    default:
      throw new Error(`the stand-in signs no ${String(header.alg)}`);
  }
  return `${signed}.${signature.toString('base64url')}`;
}

/** How the stand-in misbehaves at a path, every time until it is set back to null. */
export type Misbehaviour = 'redirect' | 'too_large' | 'silent' | 'error';

interface Code {
  used: boolean;
  redirectUri: string;
  challenge: string;
  nonce: string;
  subject: string;
}

export const DISCOVERY_PATH = '/.well-known/openid-configuration';

export class OidcStandIn {
  readonly #server: http.Server;
  readonly #codes = new Map<string, Code>();
  /** Requests per path. */
  readonly counts = new Map<string, number>();
  issuer = '';
  clientId = 'board-example-org';
  clientSecret = 'made-up-client-secret';
  /** The keys of the JWKS; the first signs. */
  keys: StandInKey[] = [makeKey('RS256', 'first')];
  /** The algorithms the discovery document names. */
  algorithms: string[] = ['RS256', 'PS256', 'ES256', 'EdDSA'];
  /** The subject of whoever signs in at the next visit. */
  subject = 'subject-of-anna';
  /** The stand-in's clock, in ms (a test moves it with the hub's). */
  now: () => number = Date.now;
  /** Changes the discovery document. */
  discovery: (document: Record<string, unknown>) => Record<string, unknown> = (document) => document;
  /** Changes the JWKS as served. */
  jwks: (keys: Record<string, unknown>[]) => unknown = (keys) => ({ keys });
  /** Changes a token's header and claims before it is signed. */
  header: (header: Record<string, unknown>) => Record<string, unknown> = (header) => header;
  claims: (claims: Record<string, unknown>) => Record<string, unknown> = (claims) => claims;
  /** Writes the whole ID token instead. */
  token: ((header: Record<string, unknown>, claims: Record<string, unknown>) => string) | null = null;
  /** What each path does wrong, if anything. */
  readonly misbehave = new Map<string, Misbehaviour>();
  /** The bodies of the token requests, as the hub sent them. */
  readonly tokenRequests: { authorization: string | undefined; body: URLSearchParams }[] = [];

  private constructor() {
    this.#server = http.createServer((req, res) => void this.#answer(req, res));
  }

  static async start(): Promise<OidcStandIn> {
    const standIn = new OidcStandIn();
    await new Promise<void>((resolve) => standIn.#server.listen(0, '127.0.0.1', resolve));
    standIn.issuer = `http://127.0.0.1:${(standIn.#server.address() as AddressInfo).port}`;
    return standIn;
  }

  /** The provider as OIDC_FILE names it. */
  provider(id = 'example', name = 'Example ID') {
    return { id, name, issuer: this.issuer, clientId: this.clientId, clientSecret: this.clientSecret, mailProven: false };
  }

  count(path: string): number {
    return this.counts.get(path) ?? 0;
  }

  /** The claims a good token has for `nonce`, now. */
  goodClaims(nonce: string, subject = this.subject): Record<string, unknown> {
    const now = Math.floor(this.now() / 1000);
    return { iss: this.issuer, aud: this.clientId, sub: subject, nonce, iat: now, exp: now + 300 };
  }

  /** An ID token as the token endpoint would answer it, signed with `key` (the first key when left out). */
  idToken(claims: Record<string, unknown>, key: StandInKey = this.keys[0]!): string {
    const header = this.header({ alg: key.alg, typ: 'JWT', kid: key.kid });
    const changed = this.claims(claims);
    return this.token ? this.token(header, changed) : signJwt(header, changed, { key: key.privateKey });
  }

  /**
   * A browser at the authorization address: the stand-in answers with its redirect, and this returns
   * the path and query of that redirect at the hub. `deny` answers as a person who said no.
   */
  async visit(url: string, options: { deny?: boolean; extra?: Record<string, string> } = {}): Promise<string> {
    const target = new URL(url);
    if (options.deny) target.searchParams.set('deny', '1');
    const res = await fetch(target, { redirect: 'manual' });
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (res.status !== 302 || !location) throw new Error(`the stand-in's authorization answered ${res.status}`);
    const back = new URL(location);
    for (const [name, value] of Object.entries(options.extra ?? {})) back.searchParams.set(name, value);
    return `${back.pathname}${back.search}`;
  }

  async #answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.issuer);
    this.counts.set(url.pathname, this.count(url.pathname) + 1);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const wrong = this.misbehave.get(url.pathname);
    if (wrong === 'silent') return; // never answers; the hub's timeout ends it
    if (wrong === 'redirect') {
      res.writeHead(302, { location: `${this.issuer}/elsewhere` }).end();
      return;
    }
    if (wrong === 'too_large') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ padding: 'x'.repeat(200_000) }));
      return;
    }
    if (wrong === 'error') {
      res.writeHead(500, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    const json = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    switch (url.pathname) {
      case DISCOVERY_PATH:
        return void json(
          200,
          this.discovery({
            issuer: this.issuer,
            authorization_endpoint: `${this.issuer}/authorize`,
            token_endpoint: `${this.issuer}/token`,
            jwks_uri: `${this.issuer}/jwks`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: this.algorithms,
            code_challenge_methods_supported: ['S256'],
          }),
        );
      case '/jwks':
        return void json(200, this.jwks(this.keys.map((key) => key.jwk)));
      case '/authorize':
        return this.#authorize(url, res);
      case '/token':
        return this.#token(req, body, json);
      default:
        return void json(404, { error: 'not_found' });
    }
  }

  #authorize(url: URL, res: http.ServerResponse): void {
    const q = url.searchParams;
    const redirect = q.get('redirect_uri') ?? '';
    const back = new URL(redirect);
    back.searchParams.set('state', q.get('state') ?? '');
    if (q.get('deny')) {
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('error_description', 'The person said no. <script>alert(1)</script>');
    } else {
      const ok = q.get('response_type') === 'code' && q.get('client_id') === this.clientId && q.get('scope') === 'openid email' && q.get('code_challenge_method') === 'S256' && !!q.get('nonce') && !!q.get('code_challenge');
      if (!ok) {
        res.writeHead(400).end('bad authorization request');
        return;
      }
      const code = randomBytes(16).toString('base64url');
      this.#codes.set(code, { used: false, redirectUri: redirect, challenge: q.get('code_challenge')!, nonce: q.get('nonce')!, subject: this.subject });
      back.searchParams.set('code', code);
    }
    res.writeHead(302, { location: back.href }).end();
  }

  #token(req: http.IncomingMessage, body: string, json: (status: number, value: unknown) => void): void {
    const form = new URLSearchParams(body);
    this.tokenRequests.push({ authorization: req.headers.authorization, body: form });
    const expected = `Basic ${Buffer.from(`${encodeURIComponent(this.clientId)}:${encodeURIComponent(this.clientSecret)}`).toString('base64')}`;
    if (req.method !== 'POST' || req.headers.authorization !== expected) return json(401, { error: 'invalid_client' });
    const code = this.#codes.get(form.get('code') ?? '');
    if (form.get('grant_type') !== 'authorization_code' || !code || code.used) return json(400, { error: 'invalid_grant' });
    code.used = true;
    if (form.get('redirect_uri') !== code.redirectUri) return json(400, { error: 'invalid_grant' });
    const verifier = form.get('code_verifier') ?? '';
    if (createHash('sha256').update(verifier, 'ascii').digest('base64url') !== code.challenge) return json(400, { error: 'invalid_grant' });
    json(200, { access_token: randomBytes(16).toString('base64url'), token_type: 'Bearer', expires_in: 3600, id_token: this.idToken(this.goodClaims(code.nonce, code.subject)) });
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }
}
