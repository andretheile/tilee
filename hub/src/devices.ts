// Notifications on a person's own devices: the channel `device` beside Telegram and mail
// (channels.ts). Web push (web-push.ts) to every browser on a device the person allowed
// notifications on, in Settings, Notifications, by their own press there.
//
// - What goes: what goes to Telegram too (a routine's result when its `tell` names `device`, what an
//   assistant's run tells when the account's switch is on, a tile's Today lines it switched on for
//   the phone), as one notification: the tile's name as the title (a routine without a tile: the
//   routine's name; the assistant's own message: the board's name) and the first line of what is
//   told as the body, the address of the tile or the board to open, and the number of what waits for
//   the person (the bell's Waiting, read when it goes) for the icon.
// - One message is one of the account's 40 a day for the channel, however many devices it has; it
//   waits in device_outbox per device, so that a device whose push service answers later gets it
//   later. Its Topic is one per account and kind, so that a later message replaces one a push service
//   still holds for an offline device.
// - Sent from the hub's one process (start() to close()). 201 (any 2xx) is sent. 404 and 410: the
//   device's subscription ended, and the device goes. 429: again after its Retry-After. 5xx and no
//   answer: again after 10 s, 1 and 5 minutes from when it was queued, then given up. Any other
//   answer, or an address the hub does not post to (any more), is refused. A message not sent within
//   an hour is dropped. The board says it of what it tells (a routine's result, a tell), never of a
//   tile's line.
// - At most DEVICES_MAX devices an account; the same browser allowing again keeps its entry, and a
//   browser another account had moves to this one. The endpoint and keys never go back to the page.

import { createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountStore } from './accounts.ts';
import type { ServerParts } from './context.ts';
import { say } from './said.ts';
import { DEFAULT_BOARD_TITLE, DEVICES_MAX, manifestTitle, type Conversation, type DeviceEntry, type Language } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';
import { cutChars, keysProblem, pushMessage, type DeviceKeys, type WebPush } from './web-push.ts';

/** Tried again after these, counted from when it was queued; and dropped when not sent within an hour (as Telegram's). */
const SEND_TRIES = [0, 10_000, 60_000, 5 * 60_000];
const SEND_DROP_MS = 60 * 60_000;
/** How often the outbox is looked at besides when something is queued. */
const TICK_MS = 5_000;
/** The body of a notification: the first line, at most this many characters. */
const BODY_MAX = 240;

/** What a message is, for its Topic and its title. */
export type DeviceKind = 'routine' | 'tell' | 'line' | 'waits';

/** What waits in device_outbox.body. */
interface Queued {
  kind: DeviceKind;
  /** The title as it was known when it was queued (the routine's name, a tile's title), or null for the board's name. */
  title: string | null;
  /** The tile whose current title it takes when it goes, where there is one of the account's own. */
  widget: string | null;
  body: string;
  /** A path on the hub's own origin. */
  navigate: string;
  conversation: Conversation;
}

interface DeviceRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  created_at: string;
  last_ok: string | null;
}

interface OutRow {
  id: number;
  user_id: string;
  device: string;
  topic: string;
  body: string;
  notify: number;
  queued_at: number;
  tries: number;
  due_at: number;
  sending: number;
}

/** A device's browser and system from its User-Agent, as a label ("Safari · iPhone"); never the header itself. */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const system = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /CrOS/.test(ua)
          ? 'ChromeOS'
          : /Macintosh|Mac OS X/.test(ua)
            ? 'Mac'
            : /Windows/.test(ua)
              ? 'Windows'
              : /Linux/.test(ua)
                ? 'Linux'
                : null;
  const browser = /Edg(?:A|iOS)?\//.test(ua)
    ? 'Edge'
    : /SamsungBrowser\//.test(ua)
      ? 'Samsung Internet'
      : /OPR\//.test(ua)
        ? 'Opera'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /CriOS\/|Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : null;
  return [browser, system].filter((part): part is string => part !== null).join(' · ');
}

/** The first line of a text that is told, as the body of a notification. */
export function firstLine(text: string): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  return cutChars(line, BODY_MAX);
}

/** Where a tile opens on the board: one of the account's own, or one shared with it (`@owner/name`). */
export function tilePath(widget: string): string {
  const shared = /^@([^/]+)\/(.+)$/.exec(widget);
  return shared ? `/shared/${encodeURIComponent(shared[1]!)}/${encodeURIComponent(shared[2]!)}` : `/widget/${encodeURIComponent(widget)}`;
}

export interface DevicesOptions {
  db: DatabaseSync;
  accounts: AccountStore;
  push: WebPush;
  /** The hub's secret: the Topics come from it, so that they name no account. */
  secret: Buffer;
  /** The hub's public address: every notification opens a path there. */
  publicOrigin: string;
  server: () => ServerParts;
  /** How many things wait for the person now (the bell's Waiting). */
  waiting: (user: string) => Promise<number>;
  /** The account's devices changed (the `channels` event). */
  publish: (user: string) => void;
  /** The account has no device any more (by whatever way). */
  noneLeft: (user: string) => void;
  /** A device was allowed: what waits for the account now is looked at (device-waits.ts). */
  allowed?: (user: string) => void;
  log: (line: string) => void;
  now?: () => number;
  /** 0 starts no timer; tests call pump() themselves. */
  tickMs?: number;
}

export class Devices {
  readonly #db: DatabaseSync;
  readonly #options: DevicesOptions;
  readonly #now: () => number;
  readonly #topicKey: Buffer;
  #timer: NodeJS.Timeout | null = null;
  #next: NodeJS.Timeout | null = null;
  #running: AbortController | null = null;
  #pumping = false;
  #again = false;
  #closed = false;

  constructor(options: DevicesOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#topicKey = createHmac('sha256', options.secret).update('device topics v1').digest();
  }

  /** The hub's public key, for the page's subscription. */
  get key(): string {
    return this.#options.push.key.publicKey;
  }

  list(user: string): DeviceEntry[] {
    const rows = this.#db.prepare('SELECT id, label, created_at FROM devices WHERE user_id = ? ORDER BY created_at, id').all(user) as { id: string; label: string; created_at: string }[];
    return rows.map((r) => ({ id: r.id, label: r.label, since: r.created_at }));
  }

  has(user: string): boolean {
    return this.#db.prepare('SELECT 1 FROM devices WHERE user_id = ? LIMIT 1').get(user) !== undefined;
  }

  /**
   * A browser the person allowed notifications on: kept, or its keys renewed when it is there already
   * (by its endpoint). One another account had moves to this one. Refused: an address the hub does
   * not post to, keys of the wrong form, an 11th device.
   */
  allow(user: string, endpoint: string, keys: DeviceKeys, label: string): { ok: true; device: DeviceEntry } | { ok: false; code: 'not_push_service' | 'bad_keys' | 'too_many'; detail: string } {
    const problem = this.#options.push.problem(endpoint);
    if (problem) return { ok: false, code: 'not_push_service', detail: problem };
    const bad = keysProblem(keys);
    if (bad) return { ok: false, code: 'bad_keys', detail: bad };
    const iso = new Date(this.#now()).toISOString();
    let other: string | null = null;
    const result = transaction(this.#db, () => {
      const known = this.#db.prepare('SELECT * FROM devices WHERE endpoint = ?').get(endpoint) as DeviceRow | undefined;
      if (known && known.user_id === user) {
        this.#db.prepare('UPDATE devices SET p256dh = ?, auth = ?, label = ? WHERE id = ?').run(keys.p256dh, keys.auth, label, known.id);
        return { ok: true as const, device: { id: known.id, label, since: known.created_at } };
      }
      const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ?').get(user) as { n: number }).n;
      if (count >= DEVICES_MAX) return { ok: false as const, code: 'too_many' as const, detail: `at most ${DEVICES_MAX} devices` };
      if (known) {
        // The same browser, now signed in to this account: it is no longer the other one's.
        this.#db.prepare('DELETE FROM devices WHERE id = ?').run(known.id);
        other = known.user_id;
      }
      const id = `dev_${randomBytes(12).toString('base64url')}`;
      this.#db.prepare('INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, user, endpoint, keys.p256dh, keys.auth, label, iso);
      this.#db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES (?, 'device', NULL, 0, ?) ON CONFLICT (user_id, channel) DO NOTHING").run(user, iso);
      return { ok: true as const, device: { id, label, since: iso } };
    });
    if (result.ok) {
      this.#options.log(`device.allowed @${user}`);
      this.#options.publish(user);
      this.#options.allowed?.(user);
      if (other !== null) this.#afterGone(other);
    }
    return result;
  }

  /** The person removes a device. Returns whether it was theirs. */
  remove(user: string, id: string): boolean {
    const gone = this.#db.prepare('DELETE FROM devices WHERE user_id = ? AND id = ?').run(user, id).changes > 0;
    if (gone) {
      this.#options.log(`device.removed @${user}`);
      this.#afterGone(user);
    }
    return gone;
  }

  /** A device went: without one left, the account's switch goes too, and whoever needs to hears of it. */
  #afterGone(user: string): void {
    if (!this.has(user)) {
      this.#db.prepare("DELETE FROM channel_links WHERE user_id = ? AND channel = 'device'").run(user);
      this.#db.prepare('DELETE FROM device_waits WHERE user_id = ?').run(user);
      this.#options.noneLeft(user);
    }
    this.#options.publish(user);
  }

  #topic(user: string, kind: DeviceKind): string {
    return createHmac('sha256', this.#topicKey).update(`${user}\n${kind}`).digest('base64url').slice(0, 32);
  }

  /**
   * One message to every device of the account; the caller has counted it toward the day. Returns how
   * many devices it waits for (0: none).
   */
  queue(user: string, message: { kind: DeviceKind; title: string | null; widget: string | null; text: string; navigate: string; conversation?: Conversation; notify: boolean }): number {
    const devices = this.#db.prepare('SELECT id FROM devices WHERE user_id = ?').all(user) as { id: string }[];
    if (devices.length === 0) return 0;
    const body: Queued = {
      kind: message.kind,
      title: message.title,
      widget: message.widget,
      body: firstLine(message.text),
      navigate: message.navigate,
      conversation: message.conversation ?? 'assistant',
    };
    const now = this.#now();
    const topic = this.#topic(user, message.kind);
    const insert = this.#db.prepare('INSERT INTO device_outbox (user_id, device, topic, body, notify, queued_at, due_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    transaction(this.#db, () => {
      for (const device of devices) insert.run(user, device.id, topic, JSON.stringify(body), message.notify ? 1 : 0, now, now);
    });
    queueMicrotask(() => void this.pump());
    return devices.length;
  }

  // --- Sending ------------------------------------------------------------------------------------

  /** Sends from now until close(); without a timer (tickMs 0) only when something is queued or pump() is called. */
  start(): void {
    if (this.#closed || this.#running) return;
    this.#running = new AbortController();
    // A send that was going when the hub ended may have arrived: not sent again (as Telegram's).
    const left = this.#db.prepare('SELECT id, user_id FROM device_outbox WHERE sending = 1').all() as { id: number; user_id: string }[];
    for (const row of left) {
      this.#db.prepare('DELETE FROM device_outbox WHERE id = ?').run(row.id);
      this.#options.log(`device.send-unknown @${row.user_id}: the hub ended while sending; not sent again`);
    }
    const tickMs = this.#options.tickMs ?? TICK_MS;
    if (tickMs > 0) {
      this.#timer = setInterval(() => void this.pump(), tickMs);
      this.#timer.unref();
    }
    void this.pump();
  }

  close(): void {
    this.#closed = true;
    this.#running?.abort();
    this.#running = null;
    if (this.#timer) clearInterval(this.#timer);
    if (this.#next) clearTimeout(this.#next);
    this.#timer = null;
    this.#next = null;
  }

  /** Sends what is due, one message after another. Resolves when nothing more is due. */
  async pump(): Promise<void> {
    const running = this.#running;
    if (!running || this.#closed) return;
    if (this.#pumping) {
      this.#again = true;
      return;
    }
    this.#pumping = true;
    try {
      do {
        this.#again = false;
        await this.#rows(running);
      } while (this.#again && this.#running === running && !this.#closed);
    } catch (error) {
      if (!this.#closed) this.#options.log(`device.outbox-failed: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
    } finally {
      this.#pumping = false;
      this.#schedule();
    }
  }

  async #rows(running: AbortController): Promise<void> {
    // The number of what waits, read once per account in a round.
    const waiting = new Map<string, number>();
    for (;;) {
      if (this.#running !== running || this.#closed) return;
      this.#dropOld();
      const row = this.#db.prepare('SELECT * FROM device_outbox WHERE sending = 0 AND due_at <= ? ORDER BY id LIMIT 1').get(this.#now()) as OutRow | undefined;
      if (!row) return;
      if (this.#db.prepare('UPDATE device_outbox SET sending = 1 WHERE id = ? AND sending = 0').run(row.id).changes !== 1) continue;
      if (this.#options.accounts.suspended(row.user_id)) {
        this.#db.prepare('DELETE FROM device_outbox WHERE id = ?').run(row.id);
        this.#options.log(`device.dropped @${row.user_id}: the account is suspended`);
        continue;
      }
      const device = this.#db.prepare('SELECT * FROM devices WHERE id = ?').get(row.device) as DeviceRow | undefined;
      if (!device) {
        this.#db.prepare('DELETE FROM device_outbox WHERE id = ?').run(row.id);
        continue;
      }
      const queued = JSON.parse(row.body) as Queued;
      if (!waiting.has(row.user_id)) waiting.set(row.user_id, await this.#waiting(row.user_id));
      const plaintext = pushMessage({
        title: await this.#title(row.user_id, queued),
        body: queued.body,
        navigate: new URL(queued.navigate, this.#options.publicOrigin).href,
        badge: waiting.get(row.user_id)!,
        lang: this.#language(row.user_id),
      });
      const answer = await this.#options.push.send(device, plaintext, { topic: row.topic, nowMs: this.#now(), signal: running.signal });
      if (this.#running !== running || this.#closed) return;
      this.#answered(row, device, queued, answer);
    }
  }

  async #waiting(user: string): Promise<number> {
    try {
      return await this.#options.waiting(user);
    } catch {
      return 0;
    }
  }

  #language(user: string): Language {
    return this.#options.accounts.language(user) ?? 'en';
  }

  /** The tile's title as it is now, else the title it was queued with, else the board's name. */
  async #title(user: string, queued: Queued): Promise<string> {
    const lang = this.#language(user);
    let draft: Awaited<ReturnType<ServerParts['snapshots']['get']>> = null;
    try {
      draft = await this.#options.server().snapshots.get(user, 'draft');
    } catch {
      draft = null;
    }
    if (queued.widget !== null) {
      const manifest = draft?.snapshot.widgets[queued.widget]?.manifest;
      if (manifest) return manifestTitle(manifest, lang);
    }
    if (queued.title !== null) return queued.title;
    const board = draft?.snapshot.board.title;
    if (board && board !== DEFAULT_BOARD_TITLE) return board;
    return lang === 'de' ? 'Mein Board' : DEFAULT_BOARD_TITLE;
  }

  #answered(row: OutRow, device: DeviceRow, queued: Queued, answer: Awaited<ReturnType<WebPush['send']>>): void {
    const now = this.#now();
    const done = () => this.#db.prepare('DELETE FROM device_outbox WHERE id = ?').run(row.id);
    const notSent = (why: 'refused' | 'gave_up') => {
      done();
      if (row.notify === 1) this.#options.server().chat.channelNotice(row.user_id, 'channel', 'device', say(`channel.device.${why}`), null, queued.conversation);
    };
    if ('status' in answer) {
      const { status } = answer;
      if (status >= 200 && status < 300) {
        done();
        this.#db.prepare('UPDATE devices SET last_ok = ? WHERE id = ?').run(new Date(now).toISOString(), device.id);
        return;
      }
      if (status === 404 || status === 410) {
        // The subscription ended (the app was removed, the browser renewed it): the device goes.
        this.#db.prepare('DELETE FROM devices WHERE id = ?').run(device.id);
        this.#options.log(`device.gone @${row.user_id}: its push service answered ${status}`);
        this.#options.server().chat.channelNotice(row.user_id, 'channel', 'device', say('channel.device.gone', { label: device.label || '?' }), null, 'assistant');
        this.#afterGone(row.user_id);
        return;
      }
      if (status === 429) {
        const wait = Math.min((answer.retryAfterS ?? 60) * 1000, SEND_DROP_MS);
        this.#db.prepare('UPDATE device_outbox SET sending = 0, due_at = ? WHERE id = ?').run(now + wait, row.id);
        return;
      }
      if (status < 500) {
        this.#options.log(`device.not-sent @${row.user_id}: its push service answered ${status}`);
        return notSent('refused');
      }
    } else if (answer.failed === 'address' || answer.failed === 'not_public') {
      this.#options.log(`device.not-sent @${row.user_id}: ${answer.failed}`);
      return notSent('refused');
    }
    const tries = row.tries + 1;
    if (tries >= SEND_TRIES.length) {
      this.#options.log(`device.not-sent @${row.user_id}: ${'status' in answer ? `its push service answered ${answer.status}` : answer.failed}, given up`);
      return notSent('gave_up');
    }
    this.#db.prepare('UPDATE device_outbox SET sending = 0, tries = ?, due_at = ? WHERE id = ?').run(tries, row.queued_at + SEND_TRIES[tries]!, row.id);
  }

  /** What was not sent within an hour goes, and the board says so of what it tells. */
  #dropOld(): void {
    for (const old of this.#db.prepare('SELECT * FROM device_outbox WHERE sending = 0 AND queued_at <= ? ORDER BY id').all(this.#now() - SEND_DROP_MS) as unknown as OutRow[]) {
      if (this.#db.prepare('DELETE FROM device_outbox WHERE id = ? AND sending = 0').run(old.id).changes !== 1) continue;
      this.#options.log(`device.dropped @${old.user_id}: not sent within an hour`);
      const queued = JSON.parse(old.body) as Queued;
      if (old.notify === 1) this.#options.server().chat.channelNotice(old.user_id, 'channel', 'device', say('channel.device.gave_up'), null, queued.conversation);
    }
  }

  /** The next look: when the next row falls due. */
  #schedule(): void {
    if (this.#next) clearTimeout(this.#next);
    this.#next = null;
    if (!this.#running || this.#closed) return;
    let next: { at: number | null };
    try {
      next = this.#db.prepare('SELECT MIN(due_at) AS at FROM device_outbox WHERE sending = 0').get() as { at: number | null };
    } catch {
      return;
    }
    if (next.at === null) return;
    this.#next = setTimeout(() => void this.pump(), Math.max(0, next.at - this.#now()));
    this.#next.unref();
  }
}

