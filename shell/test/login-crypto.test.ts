// The shell's encryption of a pasted sign-in code (shell/src/server/login-crypto.ts, Web Crypto), checked
// against the shared test vector docs/test-vectors/login-code.json, and decrypted here with
// node:crypto as the runner does: two independent implementations of one encryption.

import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { base64url, encryptLoginCode, encryptSecretValue, fromBase64url, isLoginPublicJwk, type EncryptedLoginCode } from '../src/server/login-crypto.ts';

interface Vector {
  testOnly: boolean;
  runnerKey: { privateJwk: Record<string, string>; publicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string } };
  pageKey: { privateJwk: Record<string, string>; publicJwk: Record<string, string> };
  login: string;
  code: string;
  iv: string;
  request: EncryptedLoginCode;
}

const vector = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../docs/test-vectors/login-code.json', import.meta.url)), 'utf8')) as Vector;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

interface SecretVector {
  testOnly: boolean;
  runnerKey: Vector['runnerKey'];
  pageKey: Vector['pageKey'];
  name: string;
  value: string;
  iv: string;
  request: EncryptedLoginCode;
}

const secretVector = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../docs/test-vectors/secret.json', import.meta.url)), 'utf8')) as SecretVector;

/** The runner's side, with node:crypto only. */
function decrypt(runnerPrivateJwk: Record<string, string>, login: string, encrypted: EncryptedLoginCode, info = 'board-login-code'): string {
  const privateKey = createPrivateKey({ key: runnerPrivateJwk, format: 'jwk' });
  const publicKey = createPublicKey({ key: { ...encrypted.ephemeralKey }, format: 'jwk' });
  const secret = diffieHellman({ privateKey, publicKey });
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
  const sealed = Buffer.from(encrypted.ciphertext, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64url'));
  decipher.setAAD(Buffer.from(login, 'utf8'));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString('utf8');
}

describe('the encryption of a pasted sign-in code', () => {
  it('reproduces the shared test vector exactly, with its page key and iv', async () => {
    expect(vector.testOnly).toBe(true);
    const { subtle } = globalThis.crypto;
    const pageKey = {
      privateKey: await subtle.importKey('jwk', vector.pageKey.privateJwk, ECDH, false, ['deriveBits']),
      publicKey: await subtle.importKey('jwk', vector.pageKey.publicJwk, ECDH, true, []),
    };
    const request = await encryptLoginCode(vector.code, vector.login, vector.runnerKey.publicJwk, { pageKey, iv: fromBase64url(vector.iv) });
    expect(request).toEqual(vector.request);
    expect(decrypt(vector.runnerKey.privateJwk, vector.login, request)).toBe(vector.code);
  });

  it('uses a fresh key pair and iv for every code, which the runner key decrypts with node:crypto', async () => {
    const code = 'a-made-up#code with spaces, ümlauts and 🙂';
    const first = await encryptLoginCode(`  ${code}\n`, 'lg_abcdefgh12345678', vector.runnerKey.publicJwk);
    const second = await encryptLoginCode(code, 'lg_abcdefgh12345678', vector.runnerKey.publicJwk);
    expect(Object.keys(first.ephemeralKey).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(first.ephemeralKey).not.toEqual(second.ephemeralKey);
    expect(first.iv).not.toBe(second.iv);
    expect(first.iv).toMatch(/^[A-Za-z0-9_-]{16}$/);
    // The encrypted bytes and the 16-byte tag.
    expect(Buffer.from(first.ciphertext, 'base64url').length).toBe(Buffer.byteLength(code) + 16);
    expect(first.ciphertext).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decrypt(vector.runnerKey.privateJwk, 'lg_abcdefgh12345678', first)).toBe(code);
    expect(decrypt(vector.runnerKey.privateJwk, 'lg_abcdefgh12345678', second)).toBe(code);
    // The login id is bound in: the same bytes do not open for another sign-in.
    expect(() => decrypt(vector.runnerKey.privateJwk, 'lg_another_login_id', first)).toThrow();
  });

  it('refuses a runner key that is not a bare P-256 public key', async () => {
    const { publicJwk, privateJwk } = vector.runnerKey;
    expect(isLoginPublicJwk(publicJwk)).toBe(true);
    for (const bad of [privateJwk, { ...publicJwk, crv: 'P-384' }, { ...publicJwk, x: 'short' }, null, 'key']) {
      expect(isLoginPublicJwk(bad), JSON.stringify(bad)).toBe(false);
      await expect(encryptLoginCode('code', 'lg_x', bad as never)).rejects.toThrow(/^The sign-in cannot go on: what came back cannot be used here\./);
    }
  });

  it('encodes base64url without padding, both ways', () => {
    for (let n = 0; n < 40; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      expect(base64url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
      expect([...fromBase64url(base64url(bytes))]).toEqual([...bytes]);
    }
  });

  it('encrypts a secret’s value as the shared vector has it: the info string board-secret, the name bound in', async () => {
    expect(secretVector.testOnly).toBe(true);
    const { subtle } = globalThis.crypto;
    const pageKey = {
      privateKey: await subtle.importKey('jwk', secretVector.pageKey.privateJwk, ECDH, false, ['deriveBits']),
      publicKey: await subtle.importKey('jwk', secretVector.pageKey.publicJwk, ECDH, true, []),
    };
    const request = await encryptSecretValue(secretVector.value, secretVector.name, secretVector.runnerKey.publicJwk, { pageKey, iv: fromBase64url(secretVector.iv) });
    expect(request).toEqual(secretVector.request);
    expect(decrypt(secretVector.runnerKey.privateJwk, secretVector.name, request, 'board-secret')).toBe(secretVector.value);
    // Not as a sign-in code, and not as the value of another name.
    expect(() => decrypt(secretVector.runnerKey.privateJwk, secretVector.name, request)).toThrow();
    expect(() => decrypt(secretVector.runnerKey.privateJwk, 'OTHER_NAME', request, 'board-secret')).toThrow();
    const fresh = await encryptSecretValue(`  ${secretVector.value}\n`, secretVector.name, secretVector.runnerKey.publicJwk);
    expect(fresh.ephemeralKey).not.toEqual(request.ephemeralKey);
    expect(decrypt(secretVector.runnerKey.privateJwk, secretVector.name, fresh, 'board-secret')).toBe(secretVector.value);
  });
});
