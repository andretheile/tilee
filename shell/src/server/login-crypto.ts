// Text encrypted in the browser for the user's runner, so that the hub only relays bytes it cannot
// read: the code a vendor shows after sign-in, what the user pastes for a
// widget's connect script, the value of a secret, and the sign-in of a mailbox. Web Crypto only:
//
//   shared secret  ECDH(page private key, runner public key), P-256
//   AES key        HKDF-SHA-256(secret, salt empty, info), 32 bytes; the info string is
//                  "board-login-code" for a sign-in code and a pasted connect value, "board-secret"
//                  for a secret's value, "board-mail" for a mailbox's user name and password
//   cipher         AES-256-GCM, a random 12-byte iv, additional data as UTF-8: the login id, the
//                  connect id, the secret's name, or the mail server's name
//   ciphertext     the encrypted bytes followed by the 16-byte tag
//   encoding       ephemeralKey: the page's public key as a JWK; iv, ciphertext: base64url, no padding
//
// Every text gets a fresh key pair; its private half is not extractable and lives only as long as
// this function runs. The tests check this file against docs/test-vectors/login-code.json and
// secret.json, and decrypt its output with node:crypto, as the runner does.
//
// It imports nothing but the page's sentences (i18n, which runs in Node too), so that the hub's tests
// can run it in Node as it is.

import { t } from '../i18n/index.ts';

/** A P-256 public key as a JWK, and nothing else. */
export interface LoginPublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/** What `POST /api/agents/logins/:login/code` carries. */
export interface EncryptedLoginCode {
  ephemeralKey: LoginPublicJwk;
  iv: string;
  ciphertext: string;
}

const LOGIN_CODE_INFO = 'board-login-code';
/** A secret's value is encrypted as a sign-in code is, with an info string of its own. */
const SECRET_INFO = 'board-secret';
/** So are a mailbox's user name and password, together as JSON (crates/runner/src/sealed.rs). */
const MAIL_INFO = 'board-mail';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** base64url without padding. */
export function base64url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += ALPHABET[n & 63]!;
  }
  return out;
}

/** The inverse of base64url(), for tests and for the iv of a test vector. */
export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.replace(/=+$/, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const char of clean) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new Error('not base64url');
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (value >> bits) & 0xff;
    }
  }
  return bytes;
}

/** The runner's key from a `need-code` step: a P-256 public key and nothing more. */
export function isLoginPublicJwk(value: unknown): value is LoginPublicJwk {
  const jwk = value as Partial<Record<string, unknown>> | null;
  const coordinate = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
  return Boolean(jwk && typeof jwk === 'object' && jwk.kty === 'EC' && jwk.crv === 'P-256' && coordinate(jwk.x) && coordinate(jwk.y) && !('d' in jwk));
}

interface EncryptOptions {
  /** Defaults to globalThis.crypto.subtle. */
  subtle?: SubtleCrypto;
  /** Test vectors only: a fixed page key pair instead of a fresh one. */
  pageKey?: { privateKey: CryptoKey; publicKey: CryptoKey };
  /** Test vectors only: a fixed iv instead of a random one. */
  iv?: Uint8Array<ArrayBuffer>;
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

/**
 * Encrypts `code` for the runner's one-time key of sign-in `login` (or of connection `login`, whose
 * pasted value is encrypted the same way). Spaces and line breaks around the
 * pasted code are dropped, since a code never starts or ends with them.
 */
export function encryptLoginCode(
  code: string,
  login: string,
  runnerKey: LoginPublicJwk,
  options: EncryptOptions = {},
): Promise<EncryptedLoginCode> {
  return encryptForRunner(code.trim(), LOGIN_CODE_INFO, login, runnerKey, options);
}

/**
 * Encrypts a secret's value for the runner's key, with its name as the
 * additional data, so that the bytes open only as the value of that name. Spaces and line breaks
 * around it are dropped, as the runner drops them.
 */
export function encryptSecretValue(value: string, name: string, runnerKey: LoginPublicJwk, options: EncryptOptions = {}): Promise<EncryptedLoginCode> {
  return encryptForRunner(value.trim(), SECRET_INFO, name, runnerKey, options);
}

/**
 * Encrypts a mailbox's user name and password for the runner's key, as `{"user", "password"}`, with
 * the server's name as the additional data, so that the bytes open only as the sign-in of that server.
 * Spaces and line breaks around either are dropped.
 */
export function encryptMailbox(server: string, user: string, password: string, runnerKey: LoginPublicJwk, options: EncryptOptions = {}): Promise<EncryptedLoginCode> {
  return encryptForRunner(JSON.stringify({ user: user.trim(), password: password.trim() }), MAIL_INFO, server, runnerKey, options);
}

/** Why the page could not encrypt, in a sentence for the person (in the page's language). */
export class EncryptionError extends Error {}

/** Encrypts `text` for `runnerKey`, as the comment at the top says. */
async function encryptForRunner(
  text: string,
  info: string,
  additionalData: string,
  runnerKey: LoginPublicJwk,
  options: EncryptOptions = {},
): Promise<EncryptedLoginCode> {
  if (!isLoginPublicJwk(runnerKey)) throw new EncryptionError(t('The sign-in cannot go on: what came back cannot be used here. Try again.'));
  const subtle = options.subtle ?? globalThis.crypto?.subtle;
  if (!subtle) throw new EncryptionError(t('This browser cannot encrypt here: the page must be opened over https.'));
  const encoder = new TextEncoder();

  const runner = await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: runnerKey.x, y: runnerKey.y }, ECDH, false, []);
  const page: { privateKey: CryptoKey; publicKey: CryptoKey } = options.pageKey ?? (await subtle.generateKey(ECDH, false, ['deriveBits']));
  const secret = await subtle.deriveBits({ name: 'ECDH', public: runner }, page.privateKey, 256);
  const hkdf = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const aes = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(info) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = options.iv ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(additionalData), tagLength: 128 }, aes, encoder.encode(text));
  const { x, y } = await subtle.exportKey('jwk', page.publicKey);
  if (typeof x !== 'string' || typeof y !== 'string') throw new EncryptionError(t('This browser could not export the encryption key.'));
  return { ephemeralKey: { kty: 'EC', crv: 'P-256', x, y }, iv: base64url(iv), ciphertext: base64url(new Uint8Array(sealed)) };
}
