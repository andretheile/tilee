// A stand-in for the push services, and what a device does: its keys, the message taken apart as a
// browser does (RFC 8291 with RFC 8188), and a verifier of the hub's token (RFC 8292). The stand-in is
// an HTTPS server on this machine (gallery-stand-in.ts) that the hub reaches only because a test gives
// it, in code, a lookup, an address policy, an authority and a check of the address; the hub's own
// wiring gives none of them, and no test ever reaches a real push service.

import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { expect } from 'vitest';
import { pushServiceProblem, type PushNet } from '../src/web-push.ts';
import { galleryStandIn, type GalleryStandIn } from './gallery-stand-in.ts';

const b64u = (text: string) => Buffer.from(text, 'base64url');

export const PUSH_HOST = 'push.test';

/** A device: its key pair and secret, as a browser makes them. */
export function makeDevice(): { p256dh: string; auth: string; privateKey: Buffer } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url'), privateKey: ecdh.getPrivateKey() };
}

/** What the device does with a message: RFC 8291 and RFC 8188, taken apart. */
export function decryptAsDevice(body: Buffer, device: { p256dh: string; auth: string; privateKey: Buffer }): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body.readUInt8(20);
  const as = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(device.privateKey);
  const shared = ecdh.computeSecret(as);
  const ua = b64u(device.p256dh);
  const ikm = Buffer.from(hkdfSync('sha256', shared, b64u(device.auth), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const padded = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  // The last record ends with 0x02 and any zeros after it.
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  expect(padded[end]).toBe(2);
  return padded.subarray(0, end);
}

/** A verifier of RFC 8292's token, written here: ES256 by the key in `k`, `aud`, `exp` within a day, `sub`. */
export function verifyVapid(header: string, audience: string, nowMs: number): { sub: string; exp: number; key: string } {
  const match = /^vapid t=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(header);
  expect(match).not.toBeNull();
  const [, head, claims, signature, key] = match!;
  expect(JSON.parse(b64u(head!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
  const point = b64u(key!);
  expect(point.length).toBe(65);
  const publicKey = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
  const sig = b64u(signature!);
  expect(sig.length).toBe(64);
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig)).toBe(true);
  const body = JSON.parse(b64u(claims!).toString()) as { aud: string; exp: number; sub: string };
  expect(body.aud).toBe(audience);
  expect(body.exp).toBeGreaterThan(nowMs / 1000);
  expect(body.exp).toBeLessThanOrEqual(nowMs / 1000 + 24 * 60 * 60);
  expect(body.sub).toMatch(/^(?:https:\/\/|http:\/\/localhost|mailto:)/);
  return { sub: body.sub, exp: body.exp, key: key! };
}


/** One message the stand-in took: the device's path, its headers, its body. */
export interface Pushed {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export interface PushStandIn {
  server: GalleryStandIn;
  /** The hub's way to it. */
  net: PushNet;
  /** A device's endpoint at the stand-in. */
  endpoint(name: string): string;
  /** What each device's path answers next (201 when not set). */
  status: Map<string, number | { status: number; retryAfter: number }>;
  pushed: Pushed[];
  close(): Promise<void>;
}

/** A push service on this machine: every path under /sub/ takes a message and answers its status. */
export async function pushStandIn(): Promise<PushStandIn> {
  const server = await galleryStandIn([PUSH_HOST, 'localhost', '127.0.0.1']);
  const status: PushStandIn['status'] = new Map();
  const pushed: Pushed[] = [];
  const answer: Parameters<GalleryStandIn['answers']['set']>[1] = (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]!;
      pushed.push({ path, headers: { ...req.headers }, body: Buffer.concat(chunks) });
      const next = status.get(path) ?? 201;
      if (typeof next === 'number') res.writeHead(next).end();
      else res.writeHead(next.status, { 'retry-after': String(next.retryAfter) }).end();
    });
  };
  return {
    server,
    net: {
      policy: { allows: () => true },
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      ca: server.ca,
      problem: (endpoint) => {
        try {
          if (new URL(endpoint).hostname === PUSH_HOST) return null;
        } catch {
          // Judged below.
        }
        return pushServiceProblem(endpoint);
      },
      timeoutMs: 3000,
    },
    endpoint: (name) => {
      server.answers.set(`/sub/${name}`, answer);
      return `https://${PUSH_HOST}:${server.port}/sub/${name}`;
    },
    status,
    pushed,
    close: () => server.close(),
  };
}
