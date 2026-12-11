// The runner's side of the encryption of sign-in codes, secrets and connections, with node:crypto
// only, for the tests that play a runner: a key pair whose public half goes into a report or a
// need-code step, and the decryption of what the page sent.

import { createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from 'node:crypto';
import type { EncryptedCode, PublicJwk } from '../src/shared/types.ts';

export interface RunnerKey {
  publicJwk: PublicJwk;
  privateKey: KeyObject;
  /** Opens what the page encrypted: `info` is "board-secret" or "board-login-code", `aad` the name or the id. */
  open(info: string, aad: string, encrypted: EncryptedCode): string;
}

export function runnerKey(): RunnerKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  return {
    publicJwk: { kty: 'EC', crv: 'P-256', x, y },
    privateKey,
    open(info, aad, encrypted) {
      const secret = diffieHellman({ privateKey, publicKey: createPublicKey({ key: { ...encrypted.ephemeralKey }, format: 'jwk' }) });
      const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
      const sealed = Buffer.from(encrypted.ciphertext, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64url'));
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString('utf8');
    },
  };
}

/** A well-formed encrypted body of `bytes` bytes of ciphertext (with tag), which opens with no key. */
export function fakeEncrypted(bytes: number): EncryptedCode {
  const key = runnerKey().publicJwk;
  return { ephemeralKey: key, iv: Buffer.alloc(12, 7).toString('base64url'), ciphertext: Buffer.alloc(bytes, 9).toString('base64url') };
}
