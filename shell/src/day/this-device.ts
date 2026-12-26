// Notifications on this device (the channel `device`, crates/channels/src/devices.rs): the browser's part. The
// page asks for permission only from the person's press on "Turn on" in Settings, and registers the small worker
// (public/sw.js, no fetch handler) only then. The number on the icon follows the bell (notices.ts), where the browser
// has the Badging API.

import { ask, type DeviceSubscription } from '../server/index.ts';

/** What this browser can do: push, push only once the page is on the home screen (an iPhone's or iPad's tab), or none. */
export type PushSupport = 'ok' | 'home-screen' | 'none';

const nav = () => navigator as Navigator & { standalone?: boolean; setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'none';
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'ok'; // i18n-ignore: names of the browser's parts
  // Safari on an iPhone or iPad has push only for a page opened from the home screen (iOS 16.4 and later).
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const standalone = nav().standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
  return ios && !standalone ? 'home-screen' : 'none';
}

/** Whether the person blocked notifications for this page in the browser. */
export function pushBlocked(): boolean {
  return typeof Notification !== 'undefined' && Notification.permission === 'denied';
}

const storageKey = (account: string) => `tilee.device.${account}`;

/** The id the hub gave this browser's device for the account, while notifications are allowed here. */
export function thisDevice(account: string): string | null {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return null;
  try {
    return window.localStorage.getItem(storageKey(account));
  } catch {
    return null;
  }
}

export function rememberDevice(account: string, id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(storageKey(account));
    else window.localStorage.setItem(storageKey(account), id);
  } catch {
    // Without storage the page only does not mark this device.
  }
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '=');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Why allowing did not work, for the page's sentence. */
export class PushRefused extends Error {
  readonly reason: 'denied' | 'failed';
  constructor(reason: 'denied' | 'failed') {
    super(reason);
    this.reason = reason;
  }
}

/**
 * Called from the press itself: asks for permission first (while the press counts), then registers
 * the worker and subscribes with the hub's key. The subscription as the hub takes it.
 */
export async function subscribeHere(key: string): Promise<DeviceSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new PushRefused('denied');
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const registration = await navigator.serviceWorker.ready;
    const subscription =
      (await registration.pushManager.getSubscription()) ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
    const json = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('no subscription'); // i18n-ignore
    return { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } };
  } catch {
    throw new PushRefused('failed');
  }
}

/**
 * This browser gets nothing more of these accounts on its lock screen: it leaves each one's list, while the hub still
 * knows who asks, and its own subscription ends.
 */
export async function forgetThisDevice(accounts: Iterable<string>): Promise<void> {
  for (const account of new Set(accounts)) {
    const device = thisDevice(account);
    if (device === null) continue;
    // Gone there already, or the hub not reached: the browser's own subscription ends all the same.
    await ask('DELETE /api/channels/device/{device}', { device }).catch(() => {});
    await unsubscribeHere();
    rememberDevice(account, null);
  }
  setIconBadge(0);
}

/** This browser's subscription ends too when the person removes this device. */
export async function unsubscribeHere(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  } catch {
    // The hub forgot the device already: nothing more goes to it.
  }
}

/** The number on the icon: what waits for the person; nothing where the browser has no badge. */
export function setIconBadge(waiting: number): void {
  const n = nav();
  try {
    if (waiting > 0) void n.setAppBadge?.(waiting)?.catch(() => {});
    else void n.clearAppBadge?.()?.catch(() => {});
  } catch {
    // Not allowed here (no permission, or not installed): the icon stays as it is.
  }
}
