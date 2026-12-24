// Files attached to a chat message, the hub's part: it keeps each file only
// until the user's runner has fetched it into the workspace's file space, for that user only, and
// never serves it to a browser again.
//
// - A file lives outside the hub's database, at DATA_DIR/uploads/<user>/<id>, readable only by the
//   hub. The account's records have its name, size and type, which message named it,
//   and when: what the chat shows and what the clean-up needs. Nothing of a file or its name is
//   logged.
// - A file is read as a stream and cut off at the limit (UPLOAD_MAX_BYTES), never held whole in
//   memory; it is written under a name of its own (`<id>.part`) and becomes the upload only when it
//   arrived whole. All of a user's uploads that wait take at most UPLOADS_WAITING_MAX_BYTES, those
//   that are arriving counted too.
// - The clean-up (sweep): an upload that no message named goes after an hour, one that a message
//   named and the runner never fetched after a day from its upload. When the runner has fetched a
//   file it tells the hub, which deletes it at once. Files without their record (an account removed, a
//   hub that stopped between the two) go at the hub's start and with every sweep, and at the start
//   halves of files that were arriving when the hub stopped.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AccountRecords, Kind, Records } from './account-records.ts';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';
import { isAccountId } from './account-ids.ts';
import { repeat, type Repeated } from './repeat.ts';
import { UPLOAD_MAX_BYTES, UPLOAD_PREVIEW_MAX_CHARS, UPLOADS_PER_MESSAGE, type ChatAttachment } from './shared/types.ts';

// What one file and one message may have is agreed with the page and the runner.
export { UPLOAD_MAX_BYTES, UPLOADS_PER_MESSAGE };
/** At most this much waiting per user. */
export const UPLOADS_WAITING_MAX_BYTES = 200 * 1024 * 1024;
/** An upload no message named goes after this long; one that was named and never fetched after this long. */
export const UNNAMED_KEEP_MS = 60 * 60_000;
export const UNFETCHED_KEEP_MS = 24 * 60 * 60_000;
/** How often the clean-up looks. */
const UPLOAD_SWEEP_MS = 5 * 60_000;
/** A file's name as the page sends it, and its type, at most this long. */
export const UPLOAD_NAME_MAX = 255;
const UPLOAD_TYPE_MAX = 100;

const UPLOAD_ID_PATTERN = /^up_[A-Za-z0-9_-]{32}$/;

/** What the page and the runner are told of an upload. */
export interface UploadInfo {
  id: string;
  name: string;
  size: number;
  type: string;
}

/** An upload as it is kept. */
interface UploadRecord extends UploadInfo {
  createdAt: string;
  /** The message that named it. */
  message: string | null;
}

export const UPLOAD: Kind<UploadRecord> = {
  name: 'upload',
  id: (upload) => upload.id,
  due: (upload) => new Date(Date.parse(upload.createdAt) + (upload.message === null ? UNNAMED_KEEP_MS : UNFETCHED_KEEP_MS)).toISOString(),
};

const infoOf = ({ id, name, size, type }: UploadRecord): UploadInfo => ({ id, name, size, type });

type ReceiveResult =
  | { ok: true; upload: UploadInfo }
  | { ok: false; reason: 'too_large' | 'uploads_full' | 'aborted' };

interface UploadStoreOptions {
  records: AccountRecords;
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
 * a data URL of PNG, JPEG or WebP, base64, at most UPLOAD_PREVIEW_MAX_CHARS, whose bytes start as that
 * type's do. Never SVG, never anything else.
 */
export function validPreview(preview: unknown): preview is string {
  if (typeof preview !== 'string' || preview.length > UPLOAD_PREVIEW_MAX_CHARS) return false;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(preview);
  if (!match) return false;
  const bytes = Buffer.from(match[2]!, 'base64');
  return bytes.length >= 12 && PREVIEW_TYPES[match[1]!]!(bytes);
}

export class UploadStore {
  readonly #records: AccountRecords;
  readonly #dir: string;
  readonly #dataDir: string;
  readonly #now: () => number;
  readonly #maxBytes: number;
  readonly #waitingMax: number;
  readonly #rounds: Repeated;
  /** Bytes of each user's uploads that are arriving now. */
  readonly #arriving = new Map<string, number>();

  constructor(options: UploadStoreOptions) {
    this.#records = options.records;
    this.#dir = path.join(options.dataDir, 'uploads');
    this.#dataDir = options.dataDir;
    this.#now = options.now ?? Date.now;
    this.#maxBytes = options.maxBytes ?? UPLOAD_MAX_BYTES;
    this.#waitingMax = options.waitingMaxBytes ?? UPLOADS_WAITING_MAX_BYTES;
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    for (const user of this.#users()) {
      for (const id of this.#ids(user)) if (id.endsWith('.part')) fs.rmSync(this.#file(user, id), { force: true });
    }
    this.#rounds = repeat({ name: 'uploads.sweep', everyMs: options.sweepMs ?? UPLOAD_SWEEP_MS, work: () => this.sweep() });
    void this.#rounds.now();
  }

  close(): void {
    this.#rounds.close();
  }

  /** The largest file taken (UPLOAD_MAX_BYTES unless the tests set less). */
  get maxBytes(): number {
    return this.#maxBytes;
  }

  #userDir(user: string): string {
    if (!isAccountId(user)) throw new Error('invalid user id');
    return path.join(this.#dir, user);
  }

  #file(user: string, id: string): string {
    return path.join(this.#userDir(user), id);
  }

  /** Bytes of the user's uploads that wait, those that are arriving included. */
  waitingBytes(own: Records): number {
    return own.all(UPLOAD).reduce((bytes, upload) => bytes + upload.size, this.#arriving.get(own.account) ?? 0);
  }

  /**
   * Takes a file from `body`, as a stream: cut off as soon as it is larger than the limit, or than
   * what the user may still have waiting. `declared` is the Content-Length, when the browser sent it.
   */
  async receive(own: Records, name: string, type: string, body: ReadableStream<Uint8Array> | null, declared: number | null): Promise<ReceiveResult> {
    if (declared !== null && declared > this.#maxBytes) return { ok: false, reason: 'too_large' };
    const user = own.account;
    const room = this.#waitingMax - this.waitingBytes(own);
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
        if (this.waitingBytes(own) > this.#waitingMax) {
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
    const upload = { id, name, size, type };
    own.put(UPLOAD, { ...upload, createdAt: new Date(this.#now()).toISOString(), message: null });
    await own.saved();
    return { ok: true, upload };
  }

  /** What is kept of an upload whose file is here. */
  #present(own: Records, id: string): UploadRecord | null {
    const upload = own.get(UPLOAD, id);
    return upload && fs.existsSync(this.#file(own.account, id)) ? upload : null;
  }

  /** The user's uploads that no message named yet, by id, for a message to name; null when one is not such an upload. */
  unnamed(own: Records, ids: readonly string[]): UploadInfo[] | null {
    const found = ids.flatMap((id) => this.#present(own, id) ?? []).filter((upload) => upload.message === null);
    return found.length === ids.length ? found.map(infoOf) : null;
  }

  /** A message names these uploads (they then wait for the runner, a day at most). */
  name(own: Records, ids: readonly string[], message: string): void {
    for (const id of ids) {
      const upload = own.get(UPLOAD, id);
      if (upload?.message === null) own.put(UPLOAD, { ...upload, message });
    }
  }

  /** Those of `attachments` that are still here to be fetched, in their order (the agent-run trigger). */
  present(own: Records, attachments: readonly ChatAttachment[]): UploadInfo[] {
    return attachments.flatMap(({ id }) => this.#present(own, id) ?? []).map(infoOf);
  }

  /** The file for the user's own runner (GET /api/workspace/uploads/:id), or null. */
  open(own: Records, id: string): { info: UploadInfo; file: string } | null {
    const upload = this.#present(own, id);
    return upload && { info: infoOf(upload), file: this.#file(own.account, id) };
  }

  /** The runner has it in the workspace (DELETE /api/workspace/uploads/:id): the hub's copy goes. Whether there was one. */
  delete(own: Records, id: string): boolean {
    if (!own.delete(UPLOAD, id)) return false;
    fs.rmSync(this.#file(own.account, id), { force: true });
    return true;
  }

  /** The files of an account that is removed. */
  forget(user: string): void {
    fs.rmSync(this.#userDir(user), { recursive: true, force: true });
  }

  /** Deletes what waited too long: unnamed after an hour, never fetched after a day. Returns how many. */
  async sweep(): Promise<number> {
    const due = await this.#records.due(UPLOAD, this.#now());
    let gone = 0;
    for (const { account, id } of due) if (this.delete(await this.#records.of(account), id)) gone += 1;
    await this.#tidy();
    return gone;
  }

  /** Files without their record go; one that is arriving has none yet. */
  async #tidy(): Promise<void> {
    for (const user of this.#users()) {
      const own = await this.#records.of(user);
      for (const id of this.#ids(user)) if (!id.endsWith('.part') && !own.get(UPLOAD, id)) fs.rmSync(this.#file(user, id), { force: true });
    }
  }

  /** The users who have a folder here. One that is no user's goes. */
  #users(): string[] {
    const [users, others] = [[] as string[], [] as string[]];
    for (const name of namesIn(this.#dir)) (isAccountId(name) ? users : others).push(name);
    for (const name of others) fs.rmSync(path.join(this.#dir, name), { recursive: true, force: true });
    return users;
  }

  #ids(user: string): string[] {
    return namesIn(this.#userDir(user));
  }
}

function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
