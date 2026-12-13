// What the page encrypts for the runner: the code of a guided
// sign-in or of a connect script, and a secret's value. The hub only relays bytes it cannot read.
// One scheme for all three:
//
//   shared secret  ECDH(page private key, runner public key), P-256
//   AES key        HKDF-SHA-256(secret, salt = empty, info), 32 bytes
//   cipher         AES-256-GCM, 12-byte iv, additional data (UTF-8)
//   ciphertext     encrypted bytes followed by the 16-byte tag
//   encoding       ephemeralKey: the page's public key as a JWK; iv, ciphertext: base64url, no padding
//
//   what               info                additional data   key
//   sign-in code       "board-login-code"  the login id      one-time, per need-code step
//   connect code       "board-login-code"  the connect id    one-time, per need-code step
//   secret value       "board-secret"      the secret's name the runner's key, made on start
//   mail connection    "board-mail"        the server's name the runner's key, made on start
//
// docs/test-vectors/login-code.json and secret.json were made with Web Crypto (runner/scripts/);
// this file uses node:crypto, so the two are independent implementations of the same scheme.

import { say, type Sentence } from './said.ts';
import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from 'node:crypto';

const HKDF_INFO = 'board-login-code';
/** A secret's value: the same scheme with this info string. */
export const SECRET_INFO = 'board-secret';
/** The user name and password of the mail connection: the same scheme with this info string. */
export const MAIL_INFO = 'board-mail';
/** An encrypted code is at most 2 KB: the ciphertext with its tag, in bytes. */
export const MAX_CIPHERTEXT_BYTES = 2048;
/** The longest code the runner writes to a CLI. */
const MAX_CODE_LENGTH = 1024;
/** Wrong or tampered codes accepted per sign-in or connect before it ends. */
export const MAX_CODE_ATTEMPTS = 3;

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/** What the page sends, as the runner receives it in a trigger. */
export interface EncryptedCode {
  ephemeralKey: unknown;
  iv: unknown;
  ciphertext: unknown;
}

/** The input could not be read. The message is fixed text and never contains any of the input. */
export class CodeError extends Error {}

const B64URL = /^[A-Za-z0-9_-]+$/;

function decodeB64url(value: unknown, what: string): Buffer {
  if (typeof value !== 'string' || !B64URL.test(value) || value.length % 4 === 1) throw new CodeError(`${what} is not base64url`);
  return Buffer.from(value, 'base64url');
}

/** A P-256 public key as a JWK, with nothing else in it. */
function parsePublicJwk(value: unknown): PublicJwk {
  const jwk = value as Partial<Record<string, unknown>> | null;
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) throw new CodeError('ephemeralKey is not a JWK');
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') throw new CodeError('ephemeralKey is not a P-256 key');
  if ('d' in jwk) throw new CodeError('ephemeralKey must be a public key');
  for (const c of ['x', 'y'] as const) {
    const v = jwk[c];
    if (typeof v !== 'string' || !B64URL.test(v) || Buffer.from(v, 'base64url').length !== 32) throw new CodeError(`ephemeralKey.${c} is not a P-256 coordinate`);
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x as string, y: jwk.y as string };
}

/** A sign-in code as text the CLI can take: printable ASCII only, so it can never carry a control key. */
export function checkCode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > MAX_CODE_LENGTH || !/^[\x20-\x7e]+$/.test(trimmed)) throw new CodeError('the code has characters a sign-in code never has');
  return trimmed;
}

export class EcdhKey {
  readonly publicJwk: PublicJwk;
  private privateKey: KeyObject | null;

  private constructor(privateKey: KeyObject) {
    this.privateKey = privateKey;
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string; y: string };
    this.publicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  }

  /** A fresh key pair. The private key lives only in this object, in memory. */
  static generate(): EcdhKey {
    return new EcdhKey(generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey);
  }

  /** For tests and the test vectors only. */
  static fromPrivateJwk(jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string }): EcdhKey {
    return new EcdhKey(createPrivateKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, format: 'jwk' }));
  }

  get usable(): boolean {
    return this.privateKey !== null;
  }

  /**
   * Decrypts what the page sealed for this key with `info` and the additional data `aad`, as UTF-8
   * text. Throws CodeError when it cannot be read.
   */
  openText(info: string, aad: string, encrypted: EncryptedCode, maxCiphertextBytes: number): string {
    if (!this.privateKey) throw new CodeError('the key was already used');
    if (!encrypted || typeof encrypted !== 'object') throw new CodeError('the encrypted value is missing');
    const pageKey = parsePublicJwk(encrypted.ephemeralKey);
    const iv = decodeB64url(encrypted.iv, 'iv');
    if (iv.length !== 12) throw new CodeError('iv must be 12 bytes');
    const sealed = decodeB64url(encrypted.ciphertext, 'ciphertext');
    if (sealed.length <= 16 || sealed.length > maxCiphertextBytes) throw new CodeError('ciphertext has the wrong size');

    let secret: Buffer | undefined;
    let key: Buffer | undefined;
    let plain: Buffer | undefined;
    try {
      let publicKey: KeyObject;
      try {
        publicKey = createPublicKey({ key: { ...pageKey }, format: 'jwk' });
      } catch {
        throw new CodeError('ephemeralKey is not a point on P-256');
      }
      secret = diffieHellman({ privateKey: this.privateKey, publicKey });
      key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      try {
        plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
      } catch {
        throw new CodeError('it does not decrypt with this key (wrong key, id or name, or tampered bytes)');
      }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(plain);
      } catch {
        throw new CodeError('it is not UTF-8');
      }
    } finally {
      secret?.fill(0);
      key?.fill(0);
      plain?.fill(0);
    }
  }

  /** Decrypts the code of the sign-in `login`. Throws CodeError when it cannot be read. */
  decrypt(login: string, encrypted: EncryptedCode): string {
    return checkCode(this.openText(HKDF_INFO, login, encrypted, MAX_CIPHERTEXT_BYTES));
  }

  /** Forgets the private key; later decrypts fail. */
  destroy(): void {
    this.privateKey = null;
  }
}

/** The name the sign-in code has always used. */
export { EcdhKey as LoginKey };

/** `reason`: `message` with its code. */
type CodeOutcome = { ok: true; code: string } | { ok: false; message: string; reason: Sentence; exhausted: boolean };

/**
 * The one-time keys of a flow that asks for a pasted code (the guided sign-in and a connect
 * script): a fresh key for every `need-code` step, each key decrypts at most one
 * code, and after MAX_CODE_ATTEMPTS codes that cannot be read the flow ends.
 */
export class CodeRequests {
  private key: EcdhKey | null = null;
  private failures = 0;

  /** A key is out and waits for its code. */
  get waiting(): boolean {
    return this.key !== null;
  }

  /** A fresh key for the next `need-code` step; the previous one is forgotten. */
  next(): PublicJwk {
    this.key?.destroy();
    this.key = EcdhKey.generate();
    return this.key.publicJwk;
  }

  /**
   * Decrypts the code for the flow `id` with the key that is out, which is forgotten either way.
   * `check` turns the text into what may be passed on, or throws CodeError. The message on failure
   * is fixed text; `exhausted` says that the flow must end.
   */
  take(id: string, encrypted: EncryptedCode, check: (text: string) => string): CodeOutcome {
    const key = this.key;
    this.key = null;
    if (!key) {
      const reason = say('code.none_waiting');
      return { ok: false, message: reason.text, reason, exhausted: false };
    }
    try {
      return { ok: true, code: check(key.openText(HKDF_INFO, id, encrypted, MAX_CIPHERTEXT_BYTES)) };
    } catch (error) {
      this.failures += 1;
      const reason = say(error instanceof CodeError ? 'code.not_decrypted' : 'code.not_read');
      return { ok: false, message: reason.text, reason, exhausted: this.failures >= MAX_CODE_ATTEMPTS };
    } finally {
      key.destroy();
    }
  }

  forget(): void {
    this.key?.destroy();
    this.key = null;
  }
}
