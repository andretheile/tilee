// What the fake runner and the fake connector share of the hub's trigger streams: reading the
// stream's events, and opening a value the page sealed for the reader's key (ECDH on P-256, HKDF
// with SHA-256, AES-256-GCM), as the real runner does with node:crypto.

import { createDecipheriv, createPublicKey, diffieHellman, hkdfSync, type KeyObject } from 'node:crypto';

/** A trigger's sealed value: the page's one-time key, the IV and the ciphertext with its tag. */
export interface Sealed {
  ephemeralKey?: { kty: string; crv: string; x: string; y: string };
  iv?: string;
  ciphertext?: string;
}

/** Reads a trigger stream until it ends or is aborted, and hands each `trigger` event's data to `onTrigger`. */
export async function readTriggers(reader: ReadableStreamDefaultReader<string>, onTrigger: (data: string) => void): Promise<void> {
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let index: number;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        let event = '';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (event === 'trigger' && data) onTrigger(data);
      }
    }
  } catch {
    // Disconnected.
  }
}

/** Decrypts with `privateKey`, the info string and the additional data, as the runner does. */
export function openSealed(privateKey: KeyObject, info: string, aad: string, sealed: Sealed): string {
  if (!sealed.ephemeralKey) throw new Error('no key in the trigger');
  const publicKey = createPublicKey({ key: { ...sealed.ephemeralKey }, format: 'jwk' });
  const secret = diffieHellman({ privateKey, publicKey });
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
  const box = Buffer.from(sealed.ciphertext ?? '', 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv ?? '', 'base64url'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(box.subarray(box.length - 16));
  return Buffer.concat([decipher.update(box.subarray(0, box.length - 16)), decipher.final()]).toString('utf8');
}
