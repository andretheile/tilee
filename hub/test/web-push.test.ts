// Web push, the protocol (web-push.ts): the encryption against RFC 8291's own example, the VAPID
// header as a verifier written here checks it (RFC 8292), the message's form and its bound, the
// hub's key in its data folder, the one list of push services, and a send to a stand-in push service
// on this machine (gallery-stand-in.ts): its headers, its body as the device decrypts it, and what
// each answer is. No real push service is ever reached.

import { randomBytes } from 'node:crypto';
import { getEventListeners } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PUBLIC_ONLY } from '../src/net-guard.ts';
import {
  encryptFor,
  keysProblem,
  loadOrCreateVapidKey,
  PUSH_PLAINTEXT_MAX,
  pushMessage,
  pushServiceProblem,
  VAPID_KEY_FILE,
  vapidAuthorization,
  WebPush,
  type PushNet,
} from '../src/web-push.ts';
import { galleryStandIn, type GalleryStandIn } from './gallery-stand-in.ts';
import { removeTempDirs, tempDir } from './helpers.ts';
import { decryptAsDevice, makeDevice, verifyVapid } from './push-stand-in.ts';

afterAll(removeTempDirs);

const vector = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/web-push.json', import.meta.url), 'utf8')) as Record<string, string>;
const b64u = (text: string) => Buffer.from(text, 'base64url');

describe('the encryption (RFC 8291)', () => {
  it('gives the RFC’s own example body from its keys, salt and plaintext', () => {
    const body = encryptFor({ p256dh: vector.receiverPublic!, auth: vector.auth! }, Buffer.from(vector.plaintext!), { privateKey: b64u(vector.senderPrivate!) }, b64u(vector.salt!));
    expect(body.toString('base64url')).toBe(vector.body);
    // The header names the sender's public key of the example.
    expect(body.subarray(21, 86).toString('base64url')).toBe(vector.senderPublic);
  });

  it('a message with a fresh key and salt is taken apart by the device alone, and is never the same twice', () => {
    const device = makeDevice();
    const plaintext = Buffer.from(JSON.stringify({ hello: 'Grüße 👋' }));
    const one = encryptFor(device, plaintext);
    const two = encryptFor(device, plaintext);
    expect(one.equals(two)).toBe(false);
    expect(decryptAsDevice(one, device).toString()).toBe(plaintext.toString());
    expect(() => decryptAsDevice(one, makeDevice())).toThrow();
  });

  it('a device’s keys must be an uncompressed P-256 point and 16 bytes', () => {
    const device = makeDevice();
    expect(keysProblem(device)).toBeNull();
    expect(keysProblem({ p256dh: device.p256dh, auth: randomBytes(8).toString('base64url') })).toContain('16 bytes');
    expect(keysProblem({ p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: device.auth })).toContain('not a point');
    expect(keysProblem({ p256dh: 'not base64!', auth: device.auth })).toContain('base64url');
  });
});

describe('the hub’s key and its token (RFC 8292)', () => {
  it('is made once in the data folder, readable by the hub alone, and the same at the next start', async () => {
    const dir = await tempDir('hub-vapid-');
    const first = loadOrCreateVapidKey(dir);
    const file = path.join(dir, VAPID_KEY_FILE);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, 'utf8')).toContain('BEGIN PRIVATE KEY');
    expect(loadOrCreateVapidKey(dir).publicKey).toBe(first.publicKey);
    expect(b64u(first.publicKey).length).toBe(65);
    fs.writeFileSync(file, 'garbage');
    expect(() => loadOrCreateVapidKey(dir)).toThrow(/damaged/);
  });

  it('signs a token a verifier accepts: ES256, the push service’s origin, a day at most, the hub’s address', async () => {
    const key = loadOrCreateVapidKey(await tempDir('hub-vapid-'));
    const now = Date.now();
    const made = vapidAuthorization(key, 'https://web.push.apple.com', 'https://board.example.org', now);
    const read = verifyVapid(made.header, 'https://web.push.apple.com', now);
    expect(read).toMatchObject({ sub: 'https://board.example.org', key: key.publicKey });
  });
});

describe('the message', () => {
  it('is the declarative form with the title, the first line, the address and the number', () => {
    const message = JSON.parse(pushMessage({ title: 'Sourdough', body: 'Feed the starter', navigate: 'https://board.example.org/widget/sourdough', badge: 3, lang: 'en' }).toString());
    expect(message).toEqual({
      web_push: 8030,
      notification: { title: 'Sourdough', body: 'Feed the starter', navigate: 'https://board.example.org/widget/sourdough', lang: 'en', dir: 'ltr', silent: false },
      app_badge: '3',
    });
  });

  it('is cut at its body to fit what a push service must take', () => {
    const long = 'ä'.repeat(5000);
    const made = pushMessage({ title: 'T', body: long, navigate: 'https://board.example.org/', badge: 0, lang: 'de' });
    expect(made.length).toBeLessThanOrEqual(PUSH_PLAINTEXT_MAX);
    const message = JSON.parse(made.toString());
    expect(message.notification.body.endsWith('…')).toBe(true);
    expect(message.app_badge).toBe('0');
    expect(encryptFor(makeDevice(), made).length).toBeLessThanOrEqual(4096);
  });
});

describe('the known push services', () => {
  it('takes Apple’s, Google’s, Mozilla’s and Microsoft’s https addresses, and refuses http, another host, another port, an address, credentials', () => {
    for (const ok of [
      'https://web.push.apple.com/QGw8abc',
      'https://api.push.apple.com/3/device/x',
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://fcm.googleapis.com/wp/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
      'https://web.push.apple.com:443/x',
    ]) {
      expect(pushServiceProblem(ok), ok).toBeNull();
    }
    expect(pushServiceProblem('http://web.push.apple.com/x')).toContain('https');
    expect(pushServiceProblem('https://web.push.apple.com:8443/x')).toContain('port');
    expect(pushServiceProblem('https://push.apple.com.evil.example/x')).toContain('known push service');
    expect(pushServiceProblem('https://evilfcm.googleapis.com/x')).toContain('known push service');
    expect(pushServiceProblem('https://notify.windows.com/x')).toContain('known push service');
    expect(pushServiceProblem('https://127.0.0.1/x')).toContain('known push service');
    expect(pushServiceProblem('https://10.0.0.1/x')).toContain('known push service');
    expect(pushServiceProblem('https://user:pw@web.push.apple.com/x')).toContain('name or a password');
    expect(pushServiceProblem(`https://web.push.apple.com/${'a'.repeat(3000)}`)).toContain('too long');
    expect(pushServiceProblem('not an address')).toContain('no address');
  });
});

describe('a send to a stand-in push service', () => {
  let standIn: GalleryStandIn;
  let push: WebPush;
  const device = makeDevice();
  const bodies: Buffer[] = [];
  let status = 201;

  beforeEach(async () => {
    standIn = await galleryStandIn(['push.test', 'localhost', '127.0.0.1']);
    bodies.length = 0;
    status = 201;
    standIn.answers.set('/sub/1', (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        bodies.push(Buffer.concat(chunks));
        res.writeHead(status, status === 429 ? { 'retry-after': '7' } : {}).end();
      });
    });
    const net: PushNet = {
      policy: { allows: () => true },
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      ca: standIn.ca,
      problem: (endpoint) => (new URL(endpoint).hostname === 'push.test' ? null : pushServiceProblem(endpoint)),
    };
    push = new WebPush(loadOrCreateVapidKey(await tempDir('hub-vapid-')), 'https://board.example.org', net);
  });
  afterEach(async () => {
    await standIn.close();
  });

  it('posts the encrypted message with TTL a day, Urgency normal, the Topic and VAPID; the device reads it', async () => {
    const endpoint = `https://push.test:${standIn.port}/sub/1`;
    const plaintext = pushMessage({ title: 'Plan', body: 'Leave at 8', navigate: 'https://board.example.org/', badge: 2, lang: 'en' });
    const now = Date.now();
    expect(await push.send({ endpoint, ...device }, plaintext, { topic: 'abcDEF_-123', nowMs: now })).toEqual({ status: 201, retryAfterS: null });
    const request = standIn.requests.at(-1)!;
    expect(request.headers).toMatchObject({ ttl: '86400', urgency: 'normal', topic: 'abcDEF_-123', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream' });
    // Nothing of the hub but its key and its address: no cookie, no referrer.
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers.referer).toBeUndefined();
    verifyVapid(String(request.headers.authorization), `https://push.test:${standIn.port}`, now);
    expect(JSON.parse(decryptAsDevice(bodies[0]!, device).toString())).toMatchObject({ notification: { title: 'Plan', body: 'Leave at 8' }, app_badge: '2' });
    // The same token for the same push service within the hour (Apple: not more often than hourly).
    await push.send({ endpoint, ...device }, plaintext, { topic: 't', nowMs: now + 60_000 });
    expect(standIn.requests.at(-1)!.headers.authorization).toBe(request.headers.authorization);
  });

  it('says each answer as it came: 410, 404, 429 with its Retry-After, 500, 400', async () => {
    const endpoint = `https://push.test:${standIn.port}/sub/1`;
    const plaintext = Buffer.from('{}');
    for (const s of [410, 404, 500, 400]) {
      status = s;
      expect(await push.send({ endpoint, ...device }, plaintext, { topic: 't', nowMs: Date.now() })).toEqual({ status: s, retryAfterS: null });
    }
    status = 429;
    expect(await push.send({ endpoint, ...device }, plaintext, { topic: 't', nowMs: Date.now() })).toEqual({ status: 429, retryAfterS: 7 });
  });

  it('leaves nothing on the signal it was given, which lives as long as the hub; an abort ends the send that is going', async () => {
    const closing = new AbortController();
    const plaintext = Buffer.from('{}');
    const options = { topic: 't', nowMs: Date.now(), signal: closing.signal };
    expect(await push.send({ endpoint: `https://push.test:${standIn.port}/sub/1`, ...device }, plaintext, options)).toMatchObject({ status: 201 });
    expect(getEventListeners(closing.signal, 'abort')).toEqual([]);
    // A push service that takes the message and never answers.
    standIn.answers.set('/sub/quiet', () => closing.abort());
    expect(await push.send({ endpoint: `https://push.test:${standIn.port}/sub/quiet`, ...device }, plaintext, options)).toEqual({ failed: 'timeout', detail: 'the hub is closing' });
    expect(getEventListeners(closing.signal, 'abort')).toEqual([]);
  });

  it('never posts to an address it does not know, nor to one inside: the hub’s own policy refuses this machine', async () => {
    const plaintext = Buffer.from('{}');
    expect(await push.send({ endpoint: 'https://evil.example/sub/1', ...device }, plaintext, { topic: 't', nowMs: Date.now() })).toMatchObject({ failed: 'address' });
    const inside = new WebPush(push.key, 'https://board.example.org', {
      policy: PUBLIC_ONLY,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      ca: standIn.ca,
      problem: () => null,
    });
    expect(await inside.send({ endpoint: `https://push.test:${standIn.port}/sub/1`, ...device }, plaintext, { topic: 't', nowMs: Date.now() })).toMatchObject({ failed: 'not_public' });
    expect(standIn.requests).toEqual([]);
  });
});
