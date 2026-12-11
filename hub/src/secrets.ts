// Secrets in server mode: random codes and tokens, their hashes at
// rest, password hashing with scrypt, and the HMAC that signs widget document URLs. Everything
// here uses node:crypto only, and every comparison of a secret is constant-time.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BoardView } from './shared/types.ts';

/** 32 random bytes as 43 url-safe characters: session ids, invite and reset codes, workspace tokens. */
export function randomSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** How secrets are stored: only their SHA-256, so a copy of the database grants nothing. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Constant-time equality for strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  // Comparing fixed-length digests keeps the time independent of where, and whether, they differ.
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

// ---------------------------------------------------------------------------------------------
// Passwords

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 1024;

const SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_BYTES = 64;
// 128 * N * r = 32 MiB, just above Node's default limit.
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** `scrypt$N$r$p$salt$key`, with a fresh 16-byte salt per password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFC'), salt, SCRYPT_KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (![N, r, p].every((n) => Number.isSafeInteger(n) && n > 0)) return false;
  const salt = Buffer.from(parts[4] ?? '', 'base64url');
  const expected = Buffer.from(parts[5] ?? '', 'base64url');
  if (salt.length === 0 || expected.length === 0) return false;
  const actual = await scryptAsync(password.normalize('NFC'), salt, expected.length, {
    N,
    r,
    p,
    maxmem: Math.max(SCRYPT_MAXMEM, 256 * N * r),
  });
  return timingSafeEqual(actual, expected);
}


// ---------------------------------------------------------------------------------------------
// The hub secret and signed widget URLs

const SECRET_FILE = 'secret';

/** `{DATA_DIR}/secret`: 32 random bytes, created on first start and readable only by the hub. */
export function loadOrCreateSecret(dataDir: string): Buffer {
  const file = path.join(dataDir, SECRET_FILE);
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    fs.writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error(`${file} must be a regular file`);
  const hex = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64,}$/.test(hex)) throw new Error(`${file} is damaged: delete it and restart (open widget frames will need a reload)`);
  return Buffer.from(hex, 'hex');
}

const WIDGET_URL_TTL_MS = 12 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

/**
 * Tokens for widget document URLs: an HMAC over user, widget, view and an
 * expiry, written as `<expiry in unix seconds>.<mac>`.
 */
export class UrlSigner {
  readonly #secret: Buffer;
  readonly #now: () => number;

  constructor(secret: Buffer, now: () => number = Date.now) {
    this.#secret = secret;
    this.#now = now;
  }

  sign(user: string, widget: string, view: BoardView, ttlMs = WIDGET_URL_TTL_MS): string {
    const expires = Math.floor((this.#now() + ttlMs) / 1000);
    return `${expires}.${this.#mac(user, widget, view, expires)}`;
  }

  verify(token: string, user: string, widget: string, view: BoardView): boolean {
    const match = TOKEN_PATTERN.exec(token);
    if (!match) return false;
    const expires = Number(match[1]);
    const expected = Buffer.from(this.#mac(user, widget, view, expires));
    const actual = Buffer.from(match[2] ?? '');
    const valid = actual.length === expected.length && timingSafeEqual(actual, expected);
    return valid && expires * 1000 > this.#now();
  }

  /**
   * A token for one of the owner's pictures, valid 12 to 13 hours. The expiry is
   * rounded up to the hour, so the address stays the same for an hour and the browser can cache it.
   */
  signAsset(user: string, name: string, version: string): string {
    const hour = 60 * 60 * 1000;
    const expires = Math.ceil((this.#now() + WIDGET_URL_TTL_MS) / hour) * (hour / 1000);
    return `${expires}.${this.#assetMac(user, name, version, expires)}`;
  }

  verifyAsset(token: string, user: string, name: string, version: string): boolean {
    const match = TOKEN_PATTERN.exec(token);
    if (!match) return false;
    const expires = Number(match[1]);
    const expected = Buffer.from(this.#assetMac(user, name, version, expires));
    const actual = Buffer.from(match[2] ?? '');
    const valid = actual.length === expected.length && timingSafeEqual(actual, expected);
    return valid && expires * 1000 > this.#now();
  }

  #assetMac(user: string, name: string, version: string, expires: number): string {
    return createHmac('sha256', this.#secret).update(`asset\n${user}\n${name}\n${version}\n${expires}`).digest('base64url');
  }

  #mac(user: string, widget: string, view: BoardView, expires: number): string {
    return createHmac('sha256', this.#secret).update(`widget\n${user}\n${widget}\n${view}\n${expires}`).digest('base64url');
  }
}

const SEAL_PATTERN = /^[A-Za-z0-9_-]{40,600}$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/**
 * Every sealed value is made from this many bytes, padded with spaces (which JSON.parse ignores):
 * enough for two handles of 40 characters, a widget name of 40 and the expiry. So an address has
 * one length whoever looks, and a widget cannot tell its viewers apart
 * by the length of its own address. A longer value (none the hub makes) takes the next 64 bytes.
 */
const SEALED_PLAIN_BYTES = 192;

/**
 * Sealed addresses for shared and public widget documents: the
 * fields are encrypted and authenticated with AES-256-GCM under a key derived from the hub secret,
 * with an expiry 12 hours ahead. A document can read its own address, so a sealed one keeps the
 * viewer's handle away from the owner's widget, and the owner's handle away from a public page.
 * `purpose` is authenticated too, so a sealed value made for one kind of address opens no other.
 */
export class Sealer {
  readonly #key: Buffer;
  readonly #nonceKey: Buffer;
  readonly #now: () => number;

  constructor(secret: Buffer, now: () => number = Date.now) {
    this.#key = createHmac('sha256', secret).update('sealed widget addresses v1').digest();
    this.#nonceKey = createHmac('sha256', secret).update('sealed widget addresses, steady nonces v1').digest();
    this.#now = now;
  }

  seal(purpose: string, fields: Record<string, string>, ttlMs = WIDGET_URL_TTL_MS): string {
    return this.#seal(purpose, this.#plain(fields, Math.floor((this.#now() + ttlMs) / 1000)), randomBytes(IV_BYTES));
  }

  /**
   * The same fields sealed the same way for an hour: the
   * expiry is rounded up to the hour, 12 to 13 hours ahead, and the nonce is an HMAC of the purpose and
   * of what is sealed, under a key of its own (a synthetic nonce, as AES-GCM-SIV makes one). So one
   * viewer's address of a picture is the same within the hour and can be part of what a document's
   * version is remembered by; two different values never share a nonce, and what the same value
   * sealed twice shows is only that it is the same, which its viewer knows.
   */
  sealSteady(purpose: string, fields: Record<string, string>, ttlMs = WIDGET_URL_TTL_MS): string {
    const hour = 60 * 60 * 1000;
    const plain = this.#plain(fields, Math.ceil((this.#now() + ttlMs) / hour) * (hour / 1000));
    const iv = createHmac('sha256', this.#nonceKey).update(purpose, 'utf8').update('\0').update(plain).digest().subarray(0, IV_BYTES);
    return this.#seal(purpose, plain, iv);
  }

  #plain(fields: Record<string, string>, expires: number): Buffer {
    const json = Buffer.from(JSON.stringify({ ...fields, e: expires }), 'utf8');
    const size = json.length <= SEALED_PLAIN_BYTES ? SEALED_PLAIN_BYTES : Math.ceil(json.length / 64) * 64;
    return Buffer.concat([json, Buffer.alloc(size - json.length, ' ')]);
  }

  #seal(purpose: string, plain: Buffer, iv: Buffer): string {
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(purpose, 'utf8'));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
  }

  /** The fields, or null when the value is malformed, tampered with, made for another purpose, or expired. */
  open(purpose: string, sealed: string): Record<string, string> | null {
    if (!SEAL_PATTERN.test(sealed)) return null;
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length <= IV_BYTES + TAG_BYTES) return null;
    let plain: string;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(purpose, 'utf8'));
      decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
      plain = Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
    let value: unknown;
    try {
      value = JSON.parse(plain);
    } catch {
      return null;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const { e, ...fields } = value as Record<string, unknown>;
    if (typeof e !== 'number' || e * 1000 <= this.#now()) return null;
    const out: Record<string, string> = {};
    for (const [key, field] of Object.entries(fields)) {
      if (typeof field !== 'string') return null;
      out[key] = field;
    }
    return out;
  }
}
