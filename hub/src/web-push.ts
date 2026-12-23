// Web push, the protocol: how the hub sends a notification to a person's device (the channel
// `device`, devices.ts). Node's own crypto, no library.
//
// - The hub's key (VAPID, RFC 8292) is one P-256 key pair the hub makes at its first start and keeps
//   in its data folder, beside hub.sqlite, as `vapid-key.pem` (PKCS #8, mode 0600), so that the
//   backup of the data folder holds it. Every subscription a browser made is bound to its public key:
//   a hub that starts without the file makes a new one, and every device has to be allowed again.
// - A message is encrypted for the device (RFC 8291: ECDH P-256 with the device's key and its
//   authentication secret, HKDF, aes128gcm of RFC 8188 in one record), and the request carries a
//   token signed with the hub's key (ES256; `aud` the push service's origin, `exp` at most a day
//   ahead, `sub` the hub's public address).
// - The address a device names is not trusted: the hub posts only to an https address of a known
//   push service (PUSH_SERVICES, the one list), and only to a public address (net-guard.ts), the
//   address it checked, as the gallery's fetches do (gallery-fetch.ts). The push service is checked
//   when the device is allowed (devices.ts) and again at each send; the address is looked up and
//   checked to be public only at each send, right before the post, as a look when the device is
//   allowed would say nothing about the address a later send reaches.
// - What the push service learns: the device's address, the time and size of each message, its
//   TTL, Urgency and Topic, the hub's public key and address (`sub`), and the hub's IP address. Not
//   what the message says.

import { createCipheriv, createECDH, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import path from 'node:path';
import { resolveChecked, type AddressPolicy, type Lookup } from './net-guard.ts';

/** The file of the hub's key in its data folder. */
export const VAPID_KEY_FILE = 'vapid-key.pem';

/** A push service need not take more than 4096 octets (RFC 8291, section 4): 86 of header, 16 of tag, 1 of padding. */
export const PUSH_BODY_MAX = 4096;
export const PUSH_PLAINTEXT_MAX = PUSH_BODY_MAX - 86 - 16 - 1;

/** The longest address of a device the hub keeps. */
export const ENDPOINT_MAX = 2048;

/**
 * The push services the hub posts to, the one list: an endpoint's host must be one of these, on
 * https at port 443. Sources, read on 2026-12-18:
 * - Apple: "allow *.push.apple.com" (WebKit, "Web Push for Web Apps on iOS and iPadOS",
 *   https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
 * - Google (Chrome, Android): fcm.googleapis.com, the host of Firebase Cloud Messaging
 *   (https://firebase.google.com/docs/cloud-messaging/send/v1-api).
 * - Mozilla (Firefox): "Endpoint: https://updates.push.services.mozilla.com/" (autopush,
 *   https://mozilla-services.github.io/autopush-rs/); its names under push.services.mozilla.com.
 * - Microsoft (Edge on Windows): the cloud services' name "*.notify.windows.com" (WNS,
 *   https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/firewall-allowlist-config).
 */
export const PUSH_SERVICES: readonly { name: string; host: RegExp }[] = [
  { name: 'Apple', host: /^(?:[a-z0-9-]+\.)+push\.apple\.com$/ },
  { name: 'Google', host: /^fcm\.googleapis\.com$/ },
  { name: 'Mozilla', host: /^(?:[a-z0-9-]+\.)+push\.services\.mozilla\.com$/ },
  { name: 'Microsoft', host: /^(?:[a-z0-9-]+\.)+notify\.windows\.com$/ },
];

/** Why an endpoint is not one the hub posts to; null when it is. */
export function pushServiceProblem(endpoint: string): string | null {
  if (endpoint.length > ENDPOINT_MAX) return 'the address is too long';
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'it is no address';
  }
  if (url.protocol !== 'https:') return 'it must be an https address';
  if (url.username || url.password) return 'it may not carry a name or a password';
  if (url.port !== '') return 'it must use the port of https';
  if (url.hash) return 'it may not have a fragment';
  if (!PUSH_SERVICES.some((service) => service.host.test(url.hostname))) return 'it is not the address of a known push service';
  return null;
}

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const fromB64u = (text: string) => Buffer.from(text, 'base64url');

/** A device's keys, as its browser gives them (base64url): its P-256 public key and its 16-byte secret. */
export interface DeviceKeys {
  p256dh: string;
  auth: string;
}

/** Whether a device's keys have the right form: an uncompressed P-256 point and 16 bytes. */
export function keysProblem(keys: DeviceKeys): string | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]+={0,2}$/.test(keys.auth)) return 'the keys must be base64url';
  const point = fromB64u(keys.p256dh);
  if (point.length !== 65 || point[0] !== 4) return 'p256dh must be an uncompressed P-256 point';
  if (fromB64u(keys.auth).length !== 16) return 'auth must be 16 bytes';
  try {
    // Node refuses a point that is not on the curve.
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(point);
  } catch {
    return 'p256dh is not a point of P-256';
  }
  return null;
}

/**
 * The body of a message for one device (RFC 8291 with RFC 8188's aes128gcm, one record of 4096).
 * `sender` and `salt` are for the RFC's own example only; otherwise both are new each time.
 */
export function encryptFor(keys: DeviceKeys, plaintext: Uint8Array, sender?: { privateKey: Buffer }, salt: Buffer = randomBytes(16)): Buffer {
  const ua = fromB64u(keys.p256dh);
  const secret = fromB64u(keys.auth);
  const ecdh = createECDH('prime256v1');
  if (sender) ecdh.setPrivateKey(sender.privateKey);
  else ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, secret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(as.length, 20);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([header, as, sealed]);
}

/** The hub's key pair for VAPID. */
export interface VapidKey {
  privateKey: KeyObject;
  /** The public key as browsers take it (`applicationServerKey`): the uncompressed point, base64url. */
  publicKey: string;
}

/** The hub's key, read from its data folder, or made there at the first start (mode 0600). */
export function loadOrCreateVapidKey(dataDir: string): VapidKey {
  const file = path.join(dataDir, VAPID_KEY_FILE);
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (!fs.lstatSync(file).isFile()) throw new Error(`${file} must be a regular file`);
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is damaged: restore it from a backup, or delete it and restart (every device then has to allow notifications again)`);
  }
  if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error(`${file} must hold a P-256 key`);
  return { privateKey, publicKey: rawPublicKey(privateKey) };
}

function rawPublicKey(privateKey: KeyObject): string {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string; y: string };
  return b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]));
}

/** A token's life: 12 hours, and it is made anew once less than an hour is left (Apple: no new one more often than hourly). */
const TOKEN_LIFE_S = 12 * 60 * 60;
const TOKEN_RENEW_S = 60 * 60;

/** The `Authorization` header for a push service at `audience` (its origin), RFC 8292. */
export function vapidAuthorization(key: VapidKey, audience: string, subject: string, nowMs: number): { header: string; exp: number } {
  const exp = Math.floor(nowMs / 1000) + TOKEN_LIFE_S;
  const head = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: audience, exp, sub: subject })));
  const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return { header: `vapid t=${head}.${claims}.${b64u(signature)}, k=${key.publicKey}`, exp };
}

/** What a notification says, before it is put into the message. */
export interface PushNotice {
  title: string;
  body: string;
  /** The address the notification opens: on the hub's own origin. */
  navigate: string;
  /** How many things wait for the person: the number on the icon. */
  badge: number;
  lang: 'en' | 'de';
}

const encoder = new TextEncoder();

/**
 * The message, in the declarative form (WebKit's Declarative Web Push and the Push API's draft:
 * `web_push: 8030`), which the service worker (shell/public/sw.js) reads too where the browser does
 * not show it by itself. A body too long for PUSH_PLAINTEXT_MAX is cut.
 */
export function pushMessage(notice: PushNotice): Buffer {
  const make = (title: string, body: string) =>
    Buffer.from(
      encoder.encode(
        JSON.stringify({
          web_push: 8030,
          notification: { title, body, navigate: notice.navigate, lang: notice.lang, dir: 'ltr', silent: false },
          app_badge: String(Math.max(0, Math.floor(notice.badge))),
        }),
      ),
    );
  const title = cutChars(notice.title, 120) || ' ';
  let body = notice.body;
  let made = make(title, body);
  while (made.length > PUSH_PLAINTEXT_MAX && body.length > 0) {
    const chars = Array.from(body);
    body = `${chars.slice(0, Math.max(0, Math.floor(chars.length * 0.8) - 1)).join('').trimEnd()}…`;
    if (chars.length <= 2) body = '';
    made = make(title, body);
  }
  return made;
}

/** At most `max` characters, with … when cut. */
export function cutChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** How the hub reaches the push services: public addresses only, in its wiring; a test gives its stand-in. */
export interface PushNet {
  policy: AddressPolicy;
  lookup: Lookup;
  /** Authorities beside the system's (the tests' stand-in only). */
  ca?: string | Buffer;
  /** Which endpoints may be posted to: pushServiceProblem unless a test gives its own. */
  problem?: (endpoint: string) => string | null;
  timeoutMs?: number;
}

/** What a push service answered, or why there was no answer. */
export type PushAnswer = { status: number; retryAfterS: number | null } | { failed: 'address' | 'not_public' | 'lookup' | 'connect' | 'timeout'; detail: string };

/**
 * Posts one encrypted message (`plaintext`, encrypted here) to the device's endpoint, with its
 * headers: TTL a day, Urgency normal, the Topic given, and VAPID. Never throws.
 */
export class WebPush {
  readonly key: VapidKey;
  readonly #subject: string;
  readonly #net: PushNet;
  readonly #tokens = new Map<string, { header: string; exp: number }>();

  constructor(key: VapidKey, subject: string, net: PushNet) {
    this.key = key;
    this.#subject = subject;
    this.#net = net;
  }

  /** Why the hub would not post to this endpoint; null when it would. */
  problem(endpoint: string): string | null {
    return (this.#net.problem ?? pushServiceProblem)(endpoint);
  }

  #authorization(audience: string, nowMs: number): string {
    const kept = this.#tokens.get(audience);
    if (kept && kept.exp - nowMs / 1000 > TOKEN_RENEW_S) return kept.header;
    const made = vapidAuthorization(this.key, audience, this.#subject, nowMs);
    if (this.#tokens.size > 100) this.#tokens.clear();
    this.#tokens.set(audience, made);
    return made.header;
  }

  async send(device: { endpoint: string } & DeviceKeys, plaintext: Uint8Array, options: { topic: string; nowMs: number; signal?: AbortSignal }): Promise<PushAnswer> {
    const problem = this.problem(device.endpoint);
    if (problem) return { failed: 'address', detail: problem };
    const url = new URL(device.endpoint);
    const body = encryptFor(device, plaintext);
    const resolved = await resolveChecked(url.hostname, this.#net.policy, this.#net.lookup);
    if (!resolved.ok) return { failed: resolved.reason, detail: url.hostname };
    const { address, family } = resolved;
    const pinned: LookupFunction = (_host, opts, callback) => {
      if ((opts as { all?: boolean }).all) (callback as (err: null, addresses: { address: string; family: number }[]) => void)(null, [{ address, family }]);
      else (callback as (err: null, address: string, family: number) => void)(null, address, family);
    };
    const headers = {
      'content-type': 'application/octet-stream',
      'content-encoding': 'aes128gcm',
      'content-length': String(body.length),
      ttl: '86400',
      urgency: 'normal',
      topic: options.topic,
      authorization: this.#authorization(url.origin, options.nowMs),
      'user-agent': 'Tilee-push/1',
    };
    const timeoutMs = this.#net.timeoutMs ?? 15_000;
    return new Promise<PushAnswer>((resolve) => {
      let done = false;
      const finish = (answer: PushAnswer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        // The signal lives as long as the hub: a listener left on it would keep every request sent, with its body.
        options.signal?.removeEventListener('abort', closing);
        request.destroy();
        resolve(answer);
      };
      const closing = () => finish({ failed: 'timeout', detail: 'the hub is closing' });
      const request = https.request({
        protocol: 'https:',
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        lookup: pinned,
        family,
        agent: false,
        ...(this.#net.ca ? { ca: this.#net.ca } : {}),
        maxHeaderSize: 16 * 1024,
        headers,
      });
      const timer = setTimeout(() => finish({ failed: 'timeout', detail: `${url.hostname} did not answer in time` }), timeoutMs);
      options.signal?.addEventListener('abort', closing, { once: true });
      request.on('error', (error: NodeJS.ErrnoException) => finish({ failed: 'connect', detail: `${url.hostname}: ${error.code ?? error.name}` }));
      request.on('response', (response) => {
        const status = response.statusCode ?? 0;
        const raw = Number(response.headers['retry-after']);
        const retryAfterS = Number.isFinite(raw) && raw >= 0 ? raw : null;
        // The body says nothing the hub needs; it is read away, at most a little of it.
        let read = 0;
        response.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read > 64 * 1024) finish({ status, retryAfterS });
        });
        response.on('end', () => finish({ status, retryAfterS }));
        response.on('error', () => finish({ status, retryAfterS }));
      });
      request.end(body);
    });
  }
}
