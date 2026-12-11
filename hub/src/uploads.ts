// Files attached to a chat message, the hub's part: it keeps each file only
// until the user's runner has fetched it into the workspace's file space, for that user only, and
// never serves it to a browser again.
//
// - A file lives outside the hub's database, at DATA_DIR/uploads/<user>/<id>, readable only by the
//   hub. What the database keeps (chat_uploads) is its name, size and type, which message named it,
//   and when: what the chat shows and what the clean-up needs. Nothing of a file or its name is
//   logged.
// - A file is read as a stream and cut off at the limit (UPLOAD_MAX_BYTES), never held whole in
//   memory; it is written under a name of its own (`<id>.part`) and becomes the upload only when it
//   arrived whole. All of a user's uploads that wait take at most UPLOADS_WAITING_MAX_BYTES, those
//   that are arriving counted too.
// - The clean-up (sweep): an upload that no message named goes after an hour, one that a message
//   named and the runner never fetched after a day from its upload. When the runner has fetched a
//   file it tells the hub, which deletes it at once. Files without their row (an account removed, a
//   row deleted while the hub was down) and halves of files that were arriving when the hub stopped
//   go at the hub's start, and with every sweep.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';
import { USER_ID_PATTERN } from './config.ts';
import type { ChatAttachment } from './shared/types.ts';

/** At most this much per file, this many per message, this much waiting per user. */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
export const UPLOADS_PER_MESSAGE = 5;
export const UPLOADS_WAITING_MAX_BYTES = 200 * 1024 * 1024;
/** An upload no message named goes after this long; one that was named and never fetched after this long. */
export const UNNAMED_KEEP_MS = 60 * 60_000;
export const UNFETCHED_KEEP_MS = 24 * 60 * 60_000;
/** How often the clean-up looks. */
const UPLOAD_SWEEP_MS = 5 * 60_000;
/** A file's name as the page sends it, and its type, at most this long. */
export const UPLOAD_NAME_MAX = 255;
const UPLOAD_TYPE_MAX = 100;
/** A picture's preview that the page made, at most this many characters as a data URL (64 KB). */
const PREVIEW_MAX_CHARS = 64 * 1024;

const UPLOAD_ID_PATTERN = /^up_[A-Za-z0-9_-]{32}$/;

/** What the page and the runner are told of an upload. */
export interface UploadInfo {
  id: string;
  name: string;
  size: number;
  type: string;
}

interface Row {
  id: string;
  user_id: string;
  name: string;
  size: number;
  type: string;
  created_at: string;
  message_id: string | null;
}

type ReceiveResult =
  | { ok: true; upload: UploadInfo }
  | { ok: false; reason: 'too_large' | 'uploads_full' | 'aborted' };

interface UploadStoreOptions {
  db: DatabaseSync;
  dataDir: string;
  now?: () => number;
  /** 0 starts no timer (tests call sweep()). */
  sweepMs?: number;
  maxBytes?: number;
  waitingMaxBytes?: number;
}

/** A name as the page sends it: decoded, one line, without control characters; null when there is none. */
export function cleanUploadName(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  name = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!name || [...name].length > UPLOAD_NAME_MAX) return null;
  return name;
}

/** A type as the browser named it: a lower-case `type/subtype`, without parameters; anything else is application/octet-stream. */
export function cleanUploadType(raw: string | undefined): string {
  const type = (raw ?? '').split(';')[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type) && type.length <= UPLOAD_TYPE_MAX ? type : 'application/octet-stream';
}

const PREVIEW_TYPES: Record<string, (bytes: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

/**
 * Whether `preview` is what the page makes by drawing a picture to a canvas:
 * a data URL of PNG, JPEG or WebP, base64, at most PREVIEW_MAX_CHARS, whose bytes start as that
 * type's do. Never SVG, never anything else.
 */
export function validPreview(preview: unknown): preview is string {
  if (typeof preview !== 'string' || preview.length > PREVIEW_MAX_CHARS) return false;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(preview);
  if (!match) return false;
  const bytes = Buffer.from(match[2]!, 'base64');
  return bytes.length >= 12 && PREVIEW_TYPES[match[1]!]!(bytes);
}

export class UploadStore {
  readonly #db: DatabaseSync;
  readonly #dir: string;
  readonly #dataDir: string;
  readonly #now: () => number;
  readonly #maxBytes: number;
  readonly #waitingMax: number;
  readonly #timer: NodeJS.Timeout | null;
  /** Bytes of each user's uploads that are arriving now. */
  readonly #arriving = new Map<string, number>();

  constructor(options: UploadStoreOptions) {
    this.#db = options.db;
    this.#dir = path.join(options.dataDir, 'uploads');
    this.#dataDir = options.dataDir;
    this.#now = options.now ?? Date.now;
    this.#maxBytes = options.maxBytes ?? UPLOAD_MAX_BYTES;
    this.#waitingMax = options.waitingMaxBytes ?? UPLOADS_WAITING_MAX_BYTES;
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    // What a stop of the hub left behind: halves of files, and files without their row.
    this.#tidy(true);
    this.sweep();
    const every = options.sweepMs ?? UPLOAD_SWEEP_MS;
    this.#timer = every > 0 ? setInterval(() => this.sweep(), every) : null;
    this.#timer?.unref();
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
  }

  /** The largest file taken (UPLOAD_MAX_BYTES unless the tests set less). */
  get maxBytes(): number {
    return this.#maxBytes;
  }

  #userDir(user: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error('invalid user id');
    return path.join(this.#dir, user);
  }

  #file(user: string, id: string): string {
    return path.join(this.#userDir(user), id);
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  /** Bytes of the user's uploads that wait, those that are arriving included. */
  waitingBytes(user: string): number {
    const stored = (this.#db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM chat_uploads WHERE user_id = ?').get(user) as { bytes: number }).bytes;
    return stored + (this.#arriving.get(user) ?? 0);
  }

  /**
   * Takes a file from `body`, as a stream: cut off as soon as it is larger than the limit, or than
   * what the user may still have waiting. `declared` is the Content-Length, when the browser sent it.
   */
  async receive(user: string, name: string, type: string, body: ReadableStream<Uint8Array> | null, declared: number | null): Promise<ReceiveResult> {
    if (declared !== null && declared > this.#maxBytes) return { ok: false, reason: 'too_large' };
    const room = this.#waitingMax - this.waitingBytes(user);
    if (room <= 0 || (declared !== null && declared > room)) return { ok: false, reason: 'uploads_full' };
    const id = `up_${randomBytes(24).toString('base64url')}`;
    const dir = this.#userDir(user);
    // Nothing arrives for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const part = path.join(dir, `${id}.part`);
    const handle = await fs.promises.open(part, 'wx', 0o600);
    let size = 0;
    let outcome: ReceiveResult | null = null;
    const reader = body?.getReader() ?? null;
    try {
      while (reader) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        this.#arriving.set(user, (this.#arriving.get(user) ?? 0) + value.byteLength);
        // Cut off at the limit: nothing more is read or kept.
        if (size > this.#maxBytes) {
          outcome = { ok: false, reason: 'too_large' };
          break;
        }
        // All that waits, other uploads arriving at the same time included.
        if (this.waitingBytes(user) > this.#waitingMax) {
          outcome = { ok: false, reason: 'uploads_full' };
          break;
        }
        await handle.write(value);
      }
    } catch {
      outcome = { ok: false, reason: 'aborted' };
    } finally {
      this.#arriving.set(user, Math.max(0, (this.#arriving.get(user) ?? 0) - size));
      if ((this.#arriving.get(user) ?? 0) === 0) this.#arriving.delete(user);
      if (outcome) await reader?.cancel().catch(() => {});
      await handle.close();
    }
    if (outcome) {
      fs.rmSync(part, { force: true });
      return outcome;
    }
    if (!accountStands(this.#dataDir, user)) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new AccountGone(user);
    }
    fs.renameSync(part, this.#file(user, id));
    this.#db
      .prepare('INSERT INTO chat_uploads (id, user_id, name, size, type, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, user, name, size, type, this.#iso());
    return { ok: true, upload: { id, name, size, type } };
  }

  /** The user's uploads that no message named yet, by id, for a message to name; null when one is not such an upload. */
  unnamed(user: string, ids: readonly string[]): UploadInfo[] | null {
    const out: UploadInfo[] = [];
    for (const id of ids) {
      if (!UPLOAD_ID_PATTERN.test(id)) return null;
      const row = this.#db.prepare('SELECT * FROM chat_uploads WHERE id = ? AND user_id = ? AND message_id IS NULL').get(id, user) as Row | undefined;
      if (!row || !fs.existsSync(this.#file(user, id))) return null;
      out.push({ id: row.id, name: row.name, size: row.size, type: row.type });
    }
    return out;
  }

  /** A message names these uploads (they then wait for the runner, a day at most). */
  name(user: string, ids: readonly string[], message: string): void {
    for (const id of ids) this.#db.prepare('UPDATE chat_uploads SET message_id = ? WHERE id = ? AND user_id = ? AND message_id IS NULL').run(message, id, user);
  }

  /** Those of `attachments` that are still here to be fetched, in their order (the agent-run trigger). */
  present(user: string, attachments: readonly ChatAttachment[]): UploadInfo[] {
    return attachments.flatMap((a) => {
      const row = this.#db.prepare('SELECT * FROM chat_uploads WHERE id = ? AND user_id = ?').get(a.id, user) as Row | undefined;
      return row && fs.existsSync(this.#file(user, row.id)) ? [{ id: row.id, name: row.name, size: row.size, type: row.type }] : [];
    });
  }

  /** The file for the user's own runner (GET /api/workspace/uploads/:id), or null. */
  open(user: string, id: string): { info: UploadInfo; stream: fs.ReadStream } | null {
    if (!UPLOAD_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare('SELECT * FROM chat_uploads WHERE id = ? AND user_id = ?').get(id, user) as Row | undefined;
    if (!row) return null;
    const file = this.#file(user, id);
    if (!fs.existsSync(file)) return null;
    return { info: { id: row.id, name: row.name, size: row.size, type: row.type }, stream: fs.createReadStream(file) };
  }

  /** The runner has it in the workspace (DELETE /api/workspace/uploads/:id): the hub's copy goes. */
  delete(user: string, id: string): boolean {
    if (!UPLOAD_ID_PATTERN.test(id)) return false;
    const gone = this.#db.prepare('DELETE FROM chat_uploads WHERE id = ? AND user_id = ?').run(id, user).changes > 0;
    fs.rmSync(this.#file(user, id), { force: true });
    return gone;
  }

  /** Everything of a user, for an account that is removed (its rows go with the account as well). */
  forget(user: string): void {
    this.#db.prepare('DELETE FROM chat_uploads WHERE user_id = ?').run(user);
    fs.rmSync(this.#userDir(user), { recursive: true, force: true });
  }

  /** Deletes what waited too long: unnamed after an hour, never fetched after a day. Returns how many. */
  sweep(): number {
    const now = this.#now();
    const rows = this.#db
      .prepare('SELECT id, user_id, created_at, message_id FROM chat_uploads WHERE (message_id IS NULL AND created_at <= ?) OR created_at <= ?')
      .all(this.#iso(now - UNNAMED_KEEP_MS), this.#iso(now - UNFETCHED_KEEP_MS)) as unknown as Row[];
    for (const row of rows) {
      this.#db.prepare('DELETE FROM chat_uploads WHERE id = ?').run(row.id);
      fs.rmSync(this.#file(row.user_id, row.id), { force: true });
    }
    this.#tidy(false);
    return rows.length;
  }

  /** Files without their row go; at the start also the halves of files that were arriving. */
  #tidy(atStart: boolean): void {
    let users: string[];
    try {
      users = fs.readdirSync(this.#dir);
    } catch {
      return;
    }
    for (const user of users) {
      const dir = path.join(this.#dir, user);
      if (!USER_ID_PATTERN.test(user)) {
        fs.rmSync(dir, { recursive: true, force: true });
        continue;
      }
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const part = name.endsWith('.part');
        if (part && !atStart) continue;
        const known = !part && this.#db.prepare('SELECT 1 FROM chat_uploads WHERE id = ? AND user_id = ?').get(name, user) !== undefined;
        if (!known) fs.rmSync(path.join(dir, name), { force: true });
      }
    }
  }
}
