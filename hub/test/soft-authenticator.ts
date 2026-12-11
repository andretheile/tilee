// A software authenticator and browser for the tests of passkeys: it makes the JSON a browser's side
// of the WebAuthn library sends, from keys made here, and lets a test change any part of it, as a
// hostile client that sends what it likes in place of a browser would. Tests only: the hub itself has
// no code of this kind.

import { constants, createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

export type SoftAlgorithm = 'ES256' | 'EdDSA' | 'RS256' | 'ML-DSA-44';

/** Flags of the authenticator data. */
export const UP = 0x01;
export const UV = 0x04;
export const BE = 0x08;
export const BS = 0x10;
export const AT = 0x40;

export interface SoftCredential {
  id: Buffer;
  alg: SoftAlgorithm;
  privateKey: KeyObject;
  cose: Uint8Array;
  userHandle: string;
  counter: number;
}

export interface KeyOptions {
  alg?: SoftAlgorithm;
  /** RSA only: the modulus' bits. */
  rsaBits?: number;
  /** A COSE key of one's own instead of the key's own (the signatures are still the key's). */
  cose?: Map<number, unknown>;
}

/** A key pair and its COSE public key. */
export function makeKey(options: KeyOptions = {}): { alg: SoftAlgorithm; privateKey: KeyObject; cose: Uint8Array } {
  const alg = options.alg ?? 'ES256';
  let pair: { publicKey: KeyObject; privateKey: KeyObject };
  let map: Map<number, unknown>;
  if (alg === 'ES256') {
    pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    map = new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
  } else if (alg === 'EdDSA') {
    pair = generateKeyPairSync('ed25519');
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { x: string };
    map = new Map<number, unknown>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]]);
  } else if (alg === 'RS256') {
    pair = generateKeyPairSync('rsa', { modulusLength: options.rsaBits ?? 2048 });
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { n: string; e: string };
    map = new Map<number, unknown>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]]);
  } else {
    pair = generateKeyPairSync('ml-dsa-44' as 'ed25519');
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { pub: string };
    map = new Map<number, unknown>([[1, 7], [3, -48], [-1, Buffer.from(jwk.pub, 'base64url')]]);
  }
  return { alg, privateKey: pair.privateKey, cose: isoCBOR.encode((options.cose ?? map) as never) };
}

function signWith(alg: SoftAlgorithm, key: KeyObject, data: Buffer): Buffer {
  if (alg === 'ES256') return sign('sha256', data, key);
  if (alg === 'RS256') return sign('sha256', data, { key, padding: constants.RSA_PKCS1_PADDING });
  return sign(null, data, key);
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const b64 = (data: Buffer | Uint8Array) => Buffer.from(data).toString('base64url');

export interface ClientOverrides {
  /** clientDataJSON as sent; any field may be replaced or added. */
  client?: Record<string, unknown>;
  /** The relying party whose hash is in the authenticator data. */
  rpId?: string;
  flags?: number;
  counter?: number;
}

export interface RegisterOverrides extends ClientOverrides, KeyOptions {
  fmt?: string;
  attStmt?: Map<string, unknown>;
  /** The credential's id; random 32 bytes when left out. */
  id?: Buffer;
  /** The browser's word on whether it made a discoverable credential (credProps.rk); left out when undefined. */
  rk?: boolean | null;
  transports?: string[];
}

export interface SignInOverrides extends ClientOverrides {
  /** The user handle the answer carries; the credential's own when left out, none for null. */
  userHandle?: string | null;
  /** Signs with this key instead of the credential's. */
  signWith?: { alg: SoftAlgorithm; privateKey: KeyObject };
  /** Sends this signature as it is. */
  signature?: Buffer;
}

/** A browser with its authenticator: what it makes, and the credentials it keeps. */
export class SoftAuthenticator {
  readonly credentials: SoftCredential[] = [];
  readonly origin: string;
  readonly rpId: string;

  constructor(origin: string) {
    this.origin = origin;
    this.rpId = new URL(origin).hostname;
  }

  /** What `startRegistration` would send for these options. */
  register(options: Record<string, any>, overrides: RegisterOverrides = {}): Record<string, unknown> {
    const key = makeKey(overrides);
    const id = overrides.id ?? randomBytes(32);
    const counter = overrides.counter ?? 0;
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: this.origin, crossOrigin: false, ...overrides.client }));
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(id.length);
    const authData = Buffer.concat([sha256(overrides.rpId ?? options.rp?.id ?? this.rpId), Buffer.from([overrides.flags ?? UP | UV | AT]), count, Buffer.alloc(16), idLength, id, Buffer.from(key.cose)]);
    const attestation = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', overrides.fmt ?? 'none'],
        ['attStmt', overrides.attStmt ?? new Map()],
        ['authData', authData],
      ]) as never,
    );
    const userHandle = typeof options.user?.id === 'string' ? options.user.id : b64(randomBytes(32));
    this.credentials.push({ id, alg: key.alg, privateKey: key.privateKey, cose: key.cose, userHandle, counter });
    return {
      id: b64(id),
      rawId: b64(id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: overrides.rk === null ? {} : { credProps: { rk: overrides.rk ?? true } },
      response: { clientDataJSON: b64(clientData), attestationObject: b64(attestation), transports: overrides.transports ?? ['internal', 'hybrid'] },
    };
  }

  /** What `startAuthentication` would send for these options, with this credential (the last one made when left out). */
  signIn(options: Record<string, any>, credential: SoftCredential | undefined = this.credentials.at(-1), overrides: SignInOverrides = {}): Record<string, unknown> {
    if (!credential) throw new Error('no credential to sign in with');
    if (overrides.counter === undefined && credential.counter > 0) credential.counter += 1;
    const counter = overrides.counter ?? credential.counter;
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: this.origin, crossOrigin: false, ...overrides.client }));
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const authData = Buffer.concat([sha256(overrides.rpId ?? options.rpId ?? this.rpId), Buffer.from([overrides.flags ?? UP | UV]), count]);
    const signed = Buffer.concat([authData, sha256(clientData)]);
    const signature = overrides.signature ?? signWith(overrides.signWith?.alg ?? credential.alg, overrides.signWith?.privateKey ?? credential.privateKey, signed);
    return {
      id: b64(credential.id),
      rawId: b64(credential.id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(signature),
        userHandle: overrides.userHandle === undefined ? credential.userHandle : overrides.userHandle,
      },
    };
  }
}
