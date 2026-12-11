#!/usr/bin/env node
// Writes docs/test-vectors/login-code.json: one encrypted sign-in code made with Web Crypto
// (globalThis.crypto.subtle), exactly as the page encrypts a code for the runner.
//
// The runner decrypts with node:crypto (runner/src/login-crypto.ts), so this file is a second,
// independent implementation of the scheme. The shell can check its own encryption against the
// vector: with the page key pair and the iv from the file, it must produce the same ciphertext.
//
//   node runner/scripts/login-code-vector.mjs            print the vector
//   node runner/scripts/login-code-vector.mjs --write    write it to docs/test-vectors/login-code.json
//
// Every key and code in the vector is a made-up test value.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { subtle } = globalThis.crypto;
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const utf8 = (text) => new TextEncoder().encode(text);

const LOGIN = 'lg_TEST_ONLY_7f3a9c2e';
const CODE = 'TEST-ONLY-made-up-code-4b1d9e#test-only-state-2c7f';
const INFO = 'board-login-code';

const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
const runner = await subtle.generateKey(ecdh, true, ['deriveBits']);
const page = await subtle.generateKey(ecdh, true, ['deriveBits']);
const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));

const jwk = async (key) => {
  const { kty, crv, x, y, d } = await subtle.exportKey('jwk', key);
  return d === undefined ? { kty, crv, x, y } : { kty, crv, x, y, d };
};
const runnerPublic = await jwk(runner.publicKey);

// The page's side: the runner's public key arrives as a JWK in the need-code step.
async function encrypt(pagePrivateKey, runnerPublicJwk, login, code, ivBytes) {
  const runnerKey = await subtle.importKey('jwk', runnerPublicJwk, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: runnerKey }, pagePrivateKey, 256);
  const hkdfKey = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const hkdf = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO) };
  const aesKey = await subtle.deriveKey(hkdf, hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const rawAes = await subtle.deriveBits(hkdf, hkdfKey, 256);
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv: ivBytes, additionalData: utf8(login), tagLength: 128 }, aesKey, utf8(code));
  return { secret: new Uint8Array(secret), aesKey: new Uint8Array(rawAes), ciphertext: new Uint8Array(ciphertext) };
}

// The runner's side, also in Web Crypto, as a self-check of the vector.
async function decrypt(runnerPrivateKey, pagePublicJwk, login, ivBytes, ciphertext) {
  const pageKey = await subtle.importKey('jwk', pagePublicJwk, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: pageKey }, runnerPrivateKey, 256);
  const hkdfKey = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const aesKey = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO) }, hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: ivBytes, additionalData: utf8(login), tagLength: 128 }, aesKey, ciphertext);
  return new TextDecoder().decode(plain);
}

const { secret, aesKey, ciphertext } = await encrypt(page.privateKey, runnerPublic, LOGIN, CODE, iv);
const pagePublic = await jwk(page.publicKey);
if ((await decrypt(runner.privateKey, pagePublic, LOGIN, iv, ciphertext)) !== CODE) throw new Error('self-check failed');

const vector = {
  description:
    'TEST VALUES ONLY. A login code encrypted as the page encrypts one for the runner. Every key, id and code here was made up for this file and protects nothing. ' +
    'Made with Web Crypto by runner/scripts/login-code-vector.mjs; the runner decrypts it with node:crypto (runner/src/login-crypto.ts).',
  scheme: {
    curve: 'P-256',
    sharedSecret: 'ECDH(page private key, runner public key), 32 bytes',
    kdf: 'HKDF-SHA-256, salt empty, info "board-login-code", 32 bytes',
    cipher: 'AES-256-GCM, 12-byte iv, additional data = login id as UTF-8, ciphertext = encrypted bytes followed by the 16-byte tag',
    encoding: 'JWK for keys; base64url without padding for iv, ciphertext and the intermediate values',
  },
  testOnly: true,
  runnerKey: { privateJwk: await jwk(runner.privateKey), publicJwk: runnerPublic },
  pageKey: { privateJwk: await jwk(page.privateKey), publicJwk: pagePublic },
  login: LOGIN,
  code: CODE,
  iv: b64url(iv),
  intermediate: { sharedSecret: b64url(secret), aesKey: b64url(aesKey) },
  request: { ephemeralKey: pagePublic, iv: b64url(iv), ciphertext: b64url(ciphertext) },
};

const text = `${JSON.stringify(vector, null, 2)}\n`;
if (process.argv.includes('--write')) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = path.resolve(here, '..', '..', 'docs', 'test-vectors', 'login-code.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  console.log(`wrote ${out}`);
} else {
  process.stdout.write(text);
}
