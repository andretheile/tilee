#!/usr/bin/env node
// Writes docs/test-vectors/secret.json: one secret's value encrypted with Web Crypto
// (globalThis.crypto.subtle), exactly as the page encrypts a secret for the runner: the scheme of
// the sign-in codes with the info string "board-secret" and the secret's name as additional data.
//
// The runner decrypts with node:crypto (runner/src/login-crypto.ts and secrets.ts), so this file is
// a second, independent implementation of the scheme. The shell can check its own encryption against
// the vector: with the page key pair and the iv from the file, it must produce the same ciphertext.
//
//   node runner/scripts/secret-vector.mjs            print the vector
//   node runner/scripts/secret-vector.mjs --write    write it to docs/test-vectors/secret.json
//
// Every key, name and value in the vector is a made-up test value.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { subtle } = globalThis.crypto;
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const utf8 = (text) => new TextEncoder().encode(text);

const NAME = 'TEST_ONLY_API_KEY';
const VALUE = 'test-only-made-up-value-9f2c41e7b05d3a68 (not a real key)';
const INFO = 'board-secret';

const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
const runner = await subtle.generateKey(ecdh, true, ['deriveBits']);
const page = await subtle.generateKey(ecdh, true, ['deriveBits']);
const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));

const jwk = async (key) => {
  const { kty, crv, x, y, d } = await subtle.exportKey('jwk', key);
  return d === undefined ? { kty, crv, x, y } : { kty, crv, x, y, d };
};
const runnerPublic = await jwk(runner.publicKey);

// The page's side: the runner's public key comes from GET /api/secrets.
async function encrypt(pagePrivateKey, runnerPublicJwk, name, value, ivBytes) {
  const runnerKey = await subtle.importKey('jwk', runnerPublicJwk, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: runnerKey }, pagePrivateKey, 256);
  const hkdfKey = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const hkdf = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO) };
  const aesKey = await subtle.deriveKey(hkdf, hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const rawAes = await subtle.deriveBits(hkdf, hkdfKey, 256);
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv: ivBytes, additionalData: utf8(name), tagLength: 128 }, aesKey, utf8(value));
  return { secret: new Uint8Array(secret), aesKey: new Uint8Array(rawAes), ciphertext: new Uint8Array(ciphertext) };
}

// The runner's side, also in Web Crypto, as a self-check of the vector.
async function decrypt(runnerPrivateKey, pagePublicJwk, name, ivBytes, ciphertext) {
  const pageKey = await subtle.importKey('jwk', pagePublicJwk, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: pageKey }, runnerPrivateKey, 256);
  const hkdfKey = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const aesKey = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO) }, hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: ivBytes, additionalData: utf8(name), tagLength: 128 }, aesKey, ciphertext);
  return new TextDecoder().decode(plain);
}

const { secret, aesKey, ciphertext } = await encrypt(page.privateKey, runnerPublic, NAME, VALUE, iv);
const pagePublic = await jwk(page.publicKey);
if ((await decrypt(runner.privateKey, pagePublic, NAME, iv, ciphertext)) !== VALUE) throw new Error('self-check failed');

const vector = {
  description:
    'TEST VALUES ONLY. A secret value encrypted as the page encrypts one for the runner (the scheme of the sign-in codes with the info string "board-secret" and the name as additional data). ' +
    'Every key, name and value here was made up for this file and protects nothing. Made with Web Crypto by runner/scripts/secret-vector.mjs; the runner decrypts it with node:crypto (runner/src/login-crypto.ts).',
  scheme: {
    curve: 'P-256',
    sharedSecret: 'ECDH(page private key, runner public key), 32 bytes',
    kdf: 'HKDF-SHA-256, salt empty, info "board-secret", 32 bytes',
    cipher: 'AES-256-GCM, 12-byte iv, additional data = the secret\'s name as UTF-8, ciphertext = encrypted bytes followed by the 16-byte tag',
    encoding: 'JWK for keys; base64url without padding for iv, ciphertext and the intermediate values',
  },
  testOnly: true,
  runnerKey: { privateJwk: await jwk(runner.privateKey), publicJwk: runnerPublic },
  pageKey: { privateJwk: await jwk(page.privateKey), publicJwk: pagePublic },
  name: NAME,
  value: VALUE,
  iv: b64url(iv),
  intermediate: { sharedSecret: b64url(secret), aesKey: b64url(aesKey) },
  request: { ephemeralKey: pagePublic, iv: b64url(iv), ciphertext: b64url(ciphertext) },
};

const text = `${JSON.stringify(vector, null, 2)}\n`;
if (process.argv.includes('--write')) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = path.resolve(here, '..', '..', 'docs', 'test-vectors', 'secret.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  console.log(`wrote ${out}`);
} else {
  process.stdout.write(text);
}
