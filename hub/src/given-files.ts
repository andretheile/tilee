// Files and pictures handed from a workspace to its person.
//
// - Kept apart from everything else: the bytes under `{DATA_DIR}/users/<user>/given/<id>` (mode 600),
//   what is known of them in the table `given_files`, which goes with its account.
// - A picture is what the hub's own encoder wrote (pictures.ts, in a worker): never the bytes that
//   came. Everything else is a download only, `application/octet-stream`.
// - Limits: 20 MB a file, 20 pictures a widget, a chat's file 30 days; and what an account
//   keeps of them counts toward its UPLOADS_LIMIT_MB with its snapshots, sites and history (one
//   limit for all that a workspace keeps on the hub; runner-uploads.ts). And what is on its way: at
//   most 2 bodies of an account arriving at once and GIVEN_FILES_ARRIVING_MB from
//   everyone, each reserved by its declared length before a byte of it is read; and at most
//   GIVEN_FILES_MB_PER_DAY an account takes in a day, counted as the bytes arrive.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';
import { transaction } from './accounts.ts';
import { USER_ID_PATTERN } from './config.ts';
import type { Sealer } from './secrets.ts';
import { revisionOf } from './workspace.ts';
import {
  cleanShownName,
  GIVEN_FILE_ID_PATTERN,
  GIVEN_FILE_MAX_BYTES,
  GIVEN_FILE_REF_PATTERN,
  GIVEN_FILE_TTL_MS,
  PICTURE_KEY_PATTERN,
  WIDGET_NAME_PATTERN,
  WIDGET_PICTURES_MAX,
  type GivenFileInfo,
  type GivenFileRef,
  type GivenFilesResponse,
} from './shared/types.ts';

/** Sealer purpose for `/f/<sealed>` addresses on WIDGET_ORIGIN. */
export const GIVEN_FILE_PURPOSE = 'given';

/** How often expired chat files are swept from disk. */
const GIVEN_SWEEP_MS = 10 * 60_000;

const GIVEN_NAME_MAX = 120;

/** How long a body has to arrive whole, from the moment the hub starts to read it. */
const GIVE_BODY_MS = 60_000;
/** At most this many bodies of one account arrive at once. */
const GIVE_ARRIVING_PER_ACCOUNT = 2;
/** What a refused arrival is told to wait (`Retry-After`). */
const GIVE_ARRIVING_RETRY_MS = 10_000;
/** What an account may give in a day unless set (GIVEN_FILES_MB_PER_DAY). */
const GIVE_DEFAULT_BYTES_PER_DAY = 1024 * 1024 * 1024;
/** The bytes of bodies that may arrive at once from everyone unless set (GIVEN_FILES_ARRIVING_MB). */
const GIVE_DEFAULT_ARRIVING_BYTES = 64 * 1024 * 1024;

const DAY_MS = 24 * 60 * 60 * 1000;

interface GivenFileRow {
  id: string;
  user_id: string;
  kind: 'chat' | 'widget';
  name: string;
  size: number;
  picture: number;
  type: string;
  width: number | null;
  height: number | null;
  frames: number | null;
  widget: string | null;
  pic_key: string | null;
  created_at: number;
  expires_at: number | null;
  expired: number;
}

export interface StoredGivenFile {
  id: string;
  user: string;
  kind: 'chat' | 'widget';
  name: string;
  size: number;
  picture: boolean;
  type: string;
  width: number | null;
  height: number | null;
  frames: number | null;
  widget: string | null;
  key: string | null;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
}

/** What a picture became once the hub encoded it anew (pictures.ts). */
export interface KeptPicture {
  type: string;
  width: number;
  height: number;
  frames: number;
}

export type GiveRefusal = { ok: false; status: 400 | 413; code: 'workspace_uploads_full' | 'too_many_pictures'; message: string };

/** UPLOADS_LIMIT_MB when the store is made without one (tests). */
const DEFAULT_LIMIT_BYTES = 100 * 1024 * 1024;

interface GivenFileStoreOptions {
  db: DatabaseSync;
  dataDir: string;
  /** UPLOADS_LIMIT_MB, in bytes: for all that the account's workspace keeps on the hub. */
  limitBytes?: number;
  /** What the account's workspace keeps on the hub besides its given files: its snapshots, sites and history. */
  othersBytes?: (user: string) => Promise<number>;
  maxFileBytes?: number;
  ttlMs?: number;
  /** GIVEN_FILES_ARRIVING_MB, in bytes. */
  arrivingBytes?: number;
  /** GIVEN_FILES_MB_PER_DAY, in bytes. */
  bytesPerDay?: number;
  /** How long a body has to arrive (GIVE_BODY_MS; tests make it short). */
  bodyMs?: number;
  now?: () => number;
  /** 0 starts no background timer (tests call sweep() directly). */
  sweepMs?: number;
}

/**
 * What `/f/` answered since the hub started: served, refused as no valid address (403), refused as none that is there (404), and refused
 * for its limits (429).
 */
export interface GivenAnswers {
  served: number;
  notValid: number;
  notFound: number;
  tooMany: number;
}

/** A body on its way: the bytes reserved for it, and what of it arrived. */
interface GiveArrival {
  id: number;
  user: string;
  reserved: number;
}

/**
 * Cleans a given file's name, as a run's note is cleaned: decoded
 * when URI-encoded, its last path part only, every letter that shows nothing or acts on a terminal
 * (control and format characters, bidi marks, default-ignorable code points, U+2800) taken out,
 * quotation marks plain, no leading dots, at most GIVEN_NAME_MAX characters with its extension kept.
 */
export function cleanGivenName(raw: string | undefined, uriEncoded = false): string {
  if (!raw) return 'file';
  let text = raw;
  if (uriEncoded) {
    try {
      text = decodeURIComponent(raw);
    } catch {
      return 'file';
    }
  }
  const parts = text.split(/[\\/]+/).filter(Boolean);
  let name = cleanShownName(parts[parts.length - 1] ?? '');
  name = name.replace(/^[.\s]+/, '').trim();
  if (!name) return 'file';
  const chars = [...name];
  if (chars.length > GIVEN_NAME_MAX) {
    const extIdx = name.lastIndexOf('.');
    if (extIdx > 0 && name.length - extIdx <= 12) {
      const ext = name.slice(extIdx);
      const base = [...name.slice(0, extIdx)].slice(0, Math.max(1, GIVEN_NAME_MAX - [...ext].length)).join('');
      name = `${base}${ext}`;
    } else {
      name = chars.slice(0, GIVEN_NAME_MAX).join('');
    }
  }
  return name || 'file';
}

/** A safe RFC 6266 Content-Disposition that forces a download under the cleaned name. */
export function contentDispositionAttachment(name: string): string {
  const cleaned = cleanGivenName(name);
  const ascii = cleaned.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || 'file';
  const encoded = encodeURIComponent(cleaned).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The unique `file:<24 hex>` ids a chat message's text names, in order of appearance. */
export function extractFileRefs(text: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  const pattern = new RegExp(GIVEN_FILE_REF_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * The revision a page is told of `owner`'s widget, with its pictures folded in, so that a
 * picture given, replaced or removed makes every open frame of it load anew (the owner's board, a
 * board it is shared with, a page, a public link). A widget without pictures keeps its revision.
 */
export function shownRevision(store: GivenFileStore | null | undefined, owner: string, widget: string, revision: string): string {
  const version = store?.picturesVersion(owner, widget) ?? '';
  return version ? revisionOf(`${revision}\npictures ${version}`) : revision;
}

export function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export class GivenFileStore {
  readonly #db: DatabaseSync;
  readonly #dataDir: string;
  readonly #arrivingDir: string;
  readonly #limitBytes: number;
  readonly #othersBytes: (user: string) => Promise<number>;
  readonly #maxFileBytes: number;
  readonly #ttlMs: number;
  readonly #arrivingBytes: number;
  readonly #bytesPerDay: number;
  readonly bodyMs: number;
  readonly #now: () => number;
  readonly #timer: NodeJS.Timeout | null;
  /** What `/f/` answered (widget-server.ts counts, the metrics read). */
  readonly answers: GivenAnswers = { served: 0, notValid: 0, notFound: 0, tooMany: 0 };
  /** The bodies on their way, by their arrival's number. */
  readonly #arrivals = new Map<number, GiveArrival>();
  #arrivalIds = 0;

  constructor(options: GivenFileStoreOptions) {
    this.#db = options.db;
    this.#dataDir = options.dataDir;
    this.#limitBytes = options.limitBytes ?? DEFAULT_LIMIT_BYTES;
    this.#othersBytes = options.othersBytes ?? (async () => 0);
    this.#maxFileBytes = options.maxFileBytes ?? GIVEN_FILE_MAX_BYTES;
    this.#ttlMs = options.ttlMs ?? GIVEN_FILE_TTL_MS;
    this.#arrivingBytes = options.arrivingBytes ?? GIVE_DEFAULT_ARRIVING_BYTES;
    this.#bytesPerDay = options.bytesPerDay ?? GIVE_DEFAULT_BYTES_PER_DAY;
    this.bodyMs = options.bodyMs ?? GIVE_BODY_MS;
    this.#now = options.now ?? Date.now;
    // What a hub before this one had on its way went with it; and what a crash left between writing a
    // file and noting it (a file of no row) goes now.
    this.#arrivingDir = path.join(this.#dataDir, 'given-arriving');
    fs.rmSync(this.#arrivingDir, { recursive: true, force: true });
    fs.mkdirSync(this.#arrivingDir, { recursive: true, mode: 0o700 });
    this.#removeOrphans();

    const sweepMs = options.sweepMs ?? GIVEN_SWEEP_MS;
    if (sweepMs > 0) {
      this.#timer = setInterval(() => {
        try {
          this.sweep();
        } catch {
          // The next tick tries again.
        }
      }, sweepMs);
      this.#timer.unref();
    } else {
      this.#timer = null;
    }
  }

  get limitBytes(): number {
    return this.#limitBytes;
  }

  get maxFileBytes(): number {
    return this.#maxFileBytes;
  }

  get bytesPerDay(): number {
    return this.#bytesPerDay;
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
  }

  #userDir(user: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error('invalid user id');
    return path.join(this.#dataDir, 'users', user, 'given');
  }

  #filePath(user: string, id: string): string {
    if (!GIVEN_FILE_ID_PATTERN.test(id)) throw new Error('invalid file id');
    return path.join(this.#userDir(user), id);
  }

  /** Files in a `given` folder that no row knows, and parts a crash left: gone at the start. */
  #removeOrphans(): void {
    const users = path.join(this.#dataDir, 'users');
    let names: string[];
    try {
      names = fs.readdirSync(users);
    } catch {
      return;
    }
    const known = this.#db.prepare('SELECT 1 FROM given_files WHERE id = ? AND user_id = ?');
    for (const user of names) {
      if (!USER_ID_PATTERN.test(user)) continue;
      let files: string[];
      try {
        files = fs.readdirSync(path.join(users, user, 'given'));
      } catch {
        continue;
      }
      for (const file of files) {
        if (GIVEN_FILE_ID_PATTERN.test(file) && known.get(file, user)) continue;
        fs.rmSync(path.join(users, user, 'given', file), { force: true });
      }
    }
  }

  #isExpired(row: GivenFileRow, now = this.#now()): boolean {
    if (row.expired === 1) return true;
    return row.kind === 'chat' && row.expires_at !== null && row.expires_at <= now;
  }

  #toStored(row: GivenFileRow, now = this.#now()): StoredGivenFile {
    const expired = this.#isExpired(row, now);
    return {
      id: row.id,
      user: row.user_id,
      kind: row.kind,
      name: row.name,
      size: expired ? 0 : row.size,
      picture: row.picture === 1,
      type: row.picture === 1 ? row.type : 'application/octet-stream',
      width: row.width,
      height: row.height,
      frames: row.frames,
      widget: row.widget,
      key: row.pic_key,
      createdAt: new Date(row.created_at).toISOString(),
      expiresAt: row.expires_at !== null ? new Date(row.expires_at).toISOString() : null,
      expired,
    };
  }

  /** Bytes held for `user` (files not expired). */
  usedBytes(user: string): number {
    const row = this.#db
      .prepare('SELECT COALESCE(SUM(size), 0) AS total FROM given_files WHERE user_id = ? AND expired = 0 AND (expires_at IS NULL OR expires_at > ?)')
      .get(user, this.#now()) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  // --- What is on its way ------------------------------------------------------------

  /**
   * A place for a body that is about to arrive, holding `reserve` bytes (its declared length) of the
   * hub's room; refused while the account has 2 arriving, its bodies hold its share, or the room is
   * taken. Given back with `arrived`.
   */
  arrive(user: string, reserve: number): { ok: true; arrival: GiveArrival } | { ok: false; retryAfterMs: number } {
    let mine = 0;
    let mineBytes = 0;
    let held = 0;
    for (const a of this.#arrivals.values()) {
      if (a.user === user) {
        mine++;
        mineBytes += a.reserved;
      }
      held += a.reserved;
    }
    // One account's bodies hold at most a quarter of the room, but always one file at its largest.
    const share = Math.max(Math.floor(this.#arrivingBytes / 4), this.#maxFileBytes);
    if (mine >= GIVE_ARRIVING_PER_ACCOUNT || mineBytes + reserve > share || held + reserve > Math.max(this.#arrivingBytes, this.#maxFileBytes)) {
      return { ok: false, retryAfterMs: GIVE_ARRIVING_RETRY_MS };
    }
    const arrival: GiveArrival = { id: ++this.#arrivalIds, user, reserved: reserve };
    this.#arrivals.set(arrival.id, arrival);
    return { ok: true, arrival };
  }

  arrived(arrival: GiveArrival): void {
    this.#arrivals.delete(arrival.id);
  }

  /** The bytes of `user`'s bodies on their way now, as declared: the day counts them before they arrive. */
  arrivingOf(user: string): number {
    let bytes = 0;
    for (const a of this.#arrivals.values()) if (a.user === user) bytes += a.reserved;
    return bytes;
  }

  /** How many bodies arrive now (`hub admin load`, tests). */
  arriving(): { bodies: number; bytes: number } {
    let bytes = 0;
    for (const a of this.#arrivals.values()) bytes += a.reserved;
    return { bodies: this.#arrivals.size, bytes };
  }

  /** A new file in the folder where bodies arrive and pictures are encoded anew (inside the hub's volume). */
  arrivingPath(suffix: string): string {
    return path.join(this.#arrivingDir, `${randomBytes(12).toString('hex')}.${suffix}`);
  }

  /** The bytes the account gave in the last day, as they arrived. */
  bytesToday(user: string): number {
    const row = this.#db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM given_log WHERE user_id = ? AND at > ?').get(user, this.#now() - DAY_MS) as { n: number };
    return Number(row.n);
  }

  /** How long until the account's day has room for `more` bytes again: when enough of its oldest bytes leave the day. */
  dayOpensInMs(user: string, more = 0): number {
    const rows = this.#db.prepare('SELECT at, bytes FROM given_log WHERE user_id = ? AND at > ? ORDER BY at').all(user, this.#now() - DAY_MS) as { at: number; bytes: number }[];
    let left = rows.reduce((sum, r) => sum + r.bytes, 0);
    for (const row of rows) {
      left -= row.bytes;
      if (left + more <= this.#bytesPerDay) return Math.max(1000, row.at + DAY_MS - this.#now());
    }
    return 60_000;
  }

  /** Bytes that arrived, whole or not, counted toward the account's day. */
  addBytes(user: string, bytes: number): void {
    if (bytes <= 0) return;
    const now = this.#now();
    this.#db.prepare('DELETE FROM given_log WHERE at <= ?').run(now - DAY_MS);
    this.#db.prepare('INSERT INTO given_log (user_id, at, bytes) VALUES (?, ?, ?)').run(user, now, bytes);
  }

  // --- Limits that are known before the body --------------------------------

  /**
   * The refusal for `needed` bytes more than the account's workspace may keep on the hub (its
   * snapshots, sites and history count too), with what makes room.
   */
  #storageFull(used: number, needed: number): GiveRefusal {
    return {
      ok: false,
      status: 413,
      code: 'workspace_uploads_full',
      message:
        `what this workspace keeps on the hub (its snapshots, sites and history, and the files and pictures it gave) may take ${formatMb(this.#limitBytes)} (${formatMb(used)} used, ${formatMb(needed)} more needed); ` +
        'make room with `bin/board file list` and `bin/board file remove <file:id>`, by replacing a widget picture under its key, by making a site or the board smaller, or ask the person to delete some in Settings, Database, "Files given to you"; a file of the chat also goes by itself after 30 days',
    };
  }

  /**
   * What refuses a file before its body is read: the room the account's workspace has on the hub for
   * `declared` bytes more (a widget's picture replaced under its key gives its own bytes back), and a
   * widget's 20 pictures.
   */
  async refusalBefore(user: string, kind: 'chat' | 'widget', declared: number, widget?: string, key?: string): Promise<GiveRefusal | null> {
    this.sweep(user);
    const existing = kind === 'widget' && widget && key ? this.#widgetRow(user, widget, key) : undefined;
    if (kind === 'widget' && widget && !existing && this.#pictureCount(user, widget) >= WIDGET_PICTURES_MAX) return this.#tooMany(widget);
    const used = (await this.#othersBytes(user)) + this.usedBytes(user);
    if (used - (existing?.size ?? 0) + declared > this.#limitBytes) return this.#storageFull(used, declared);
    return null;
  }

  #tooMany(widget: string): GiveRefusal {
    return {
      ok: false,
      status: 400,
      code: 'too_many_pictures',
      message: `widget "${widget}" keeps ${WIDGET_PICTURES_MAX} pictures already (the most); replace one under its key with --as <key>`,
    };
  }

  #widgetRow(user: string, widget: string, key: string): GivenFileRow | undefined {
    return this.#db.prepare("SELECT * FROM given_files WHERE user_id = ? AND kind = 'widget' AND widget = ? AND pic_key = ?").get(user, widget, key) as GivenFileRow | undefined;
  }

  #pictureCount(user: string, widget: string): number {
    return Number((this.#db.prepare("SELECT COUNT(*) AS n FROM given_files WHERE user_id = ? AND kind = 'widget' AND widget = ?").get(user, widget) as { n: number }).n);
  }

  // --- Keeping ----------------------------------------------------------------------------------

  /**
   * Keeps the file at `from` (in the arriving folder: a picture the hub encoded anew, or a download's
   * body as it came) for the account: moved into its folder and noted in one step with the limits
   * looked at again with its real size. A widget's picture replaces the one under its key.
   */
  async keep(
    user: string,
    file: { kind: 'chat' | 'widget'; name: string; from: string; size: number; picture: KeptPicture | null; widget?: string; key?: string },
  ): Promise<{ ok: true; file: StoredGivenFile; replaced: string | null } | GiveRefusal> {
    if (!USER_ID_PATTERN.test(user)) throw new Error('invalid user id');
    if (file.kind === 'widget' && (!file.widget || !WIDGET_NAME_PATTERN.test(file.widget) || !file.key || !PICTURE_KEY_PATTERN.test(file.key) || !file.picture)) {
      throw new Error('a widget keeps pictures only, under a widget name and a key');
    }
    const id = randomBytes(12).toString('hex');
    const dir = this.#userDir(user);
    // What the workspace keeps besides, read before the step that notes the file.
    const others = await this.#othersBytes(user);
    // Nothing is kept for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!accountStands(this.#dataDir, user)) {
      await fs.promises.rm(path.join(this.#dataDir, 'users', user), { recursive: true, force: true });
      throw new AccountGone(user);
    }
    const target = this.#filePath(user, id);
    await fs.promises.rename(file.from, target);
    const now = this.#now();
    const expiresAt = file.kind === 'chat' ? now + this.#ttlMs : null;
    let replaced: GivenFileRow | undefined;
    let refusal: GiveRefusal | null = null;
    try {
      transaction(this.#db, () => {
        replaced = file.kind === 'widget' ? this.#widgetRow(user, file.widget!, file.key!) : undefined;
        if (file.kind === 'widget' && !replaced && this.#pictureCount(user, file.widget!) >= WIDGET_PICTURES_MAX) {
          refusal = this.#tooMany(file.widget!);
          return;
        }
        const used = others + this.usedBytes(user);
        if (used - (replaced?.size ?? 0) + file.size > this.#limitBytes) {
          refusal = this.#storageFull(used, file.size);
          return;
        }
        if (replaced) this.#db.prepare('DELETE FROM given_files WHERE id = ?').run(replaced.id);
        this.#db
          .prepare(
            `INSERT INTO given_files (id, user_id, kind, name, size, picture, type, width, height, frames, widget, pic_key, created_at, expires_at, expired)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          )
          .run(
            id,
            user,
            file.kind,
            file.name,
            file.size,
            file.picture ? 1 : 0,
            file.picture ? file.picture.type : 'application/octet-stream',
            file.picture?.width ?? null,
            file.picture?.height ?? null,
            file.picture?.frames ?? null,
            file.widget ?? null,
            file.key ?? null,
            now,
            expiresAt,
          );
      });
    } catch (error) {
      await fs.promises.rm(target, { force: true });
      throw error;
    }
    if (refusal) {
      await fs.promises.rm(target, { force: true });
      return refusal;
    }
    const old = replaced as GivenFileRow | undefined;
    if (old) await fs.promises.rm(this.#filePath(user, old.id), { force: true });
    const row = this.#db.prepare('SELECT * FROM given_files WHERE id = ?').get(id) as unknown as GivenFileRow;
    return { ok: true, file: this.#toStored(row), replaced: old?.id ?? null };
  }

  // --- Reading ----------------------------------------------------------------------------------

  /** One given file of `user`. */
  get(user: string, id: string): StoredGivenFile | null {
    if (!USER_ID_PATTERN.test(user) || !GIVEN_FILE_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare('SELECT * FROM given_files WHERE id = ? AND user_id = ?').get(id, user) as GivenFileRow | undefined;
    return row ? this.#toStored(row) : null;
  }

  /** A widget's picture by its key. */
  getWidgetPicture(user: string, widget: string, key: string): StoredGivenFile | null {
    if (!USER_ID_PATTERN.test(user) || !WIDGET_NAME_PATTERN.test(widget) || !PICTURE_KEY_PATTERN.test(key)) return null;
    const row = this.#widgetRow(user, widget, key);
    return row ? this.#toStored(row) : null;
  }

  /** A widget's pictures: each key with the id of the file it holds now. */
  widgetPictures(user: string, widget: string): { key: string; id: string }[] {
    if (!USER_ID_PATTERN.test(user) || !WIDGET_NAME_PATTERN.test(widget)) return [];
    return (
      this.#db.prepare("SELECT pic_key, id FROM given_files WHERE user_id = ? AND kind = 'widget' AND widget = ? ORDER BY pic_key ASC").all(user, widget) as {
        pic_key: string;
        id: string;
      }[]
    ).map((r) => ({ key: r.pic_key, id: r.id }));
  }

  /**
   * What changes when one of the widget's pictures is given, replaced or removed, folded
   * into the revision a page is told of the widget, so that an open widget is loaded anew with the
   * new addresses. Empty for a widget that keeps no picture: its revision stays as it was.
   */
  picturesVersion(user: string, widget: string): string {
    const pictures = this.widgetPictures(user, widget);
    return pictures.length === 0 ? '' : pictures.map((p) => `${p.key}=${p.id}`).join(',');
  }

  /** Where a file that is not expired lies, with what is known of it; null when it is missing or expired. */
  file(user: string, id: string): { file: StoredGivenFile; path: string } | null {
    if (!USER_ID_PATTERN.test(user) || !GIVEN_FILE_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare('SELECT * FROM given_files WHERE id = ? AND user_id = ?').get(id, user) as GivenFileRow | undefined;
    if (!row || this.#isExpired(row)) return null;
    return { file: this.#toStored(row), path: this.#filePath(user, id) };
  }

  /** The bytes of a file that is not expired (Telegram's upload: at most 20 MB, one at a time). */
  async read(user: string, id: string): Promise<{ file: StoredGivenFile; bytes: Buffer } | null> {
    const found = this.file(user, id);
    if (!found) return null;
    try {
      return { file: found.file, bytes: await fs.promises.readFile(found.path) };
    } catch {
      return null;
    }
  }

  /** The account's given files (`GET /api/files` and `bin/board file list`). */
  /**
   * The account's given files, newest first, with their bytes (`used`), and what its workspace keeps
   * on the hub in all (`kept`, its snapshots, sites and history with them) beside the one limit.
   */
  async list(user: string): Promise<GivenFilesResponse> {
    this.sweep(user);
    const others = await this.#othersBytes(user);
    const now = this.#now();
    const rows = this.#db.prepare('SELECT * FROM given_files WHERE user_id = ? ORDER BY created_at DESC, id').all(user) as unknown as GivenFileRow[];
    const files: GivenFileInfo[] = rows.map((r) => {
      const s = this.#toStored(r, now);
      return {
        id: s.id,
        ref: s.kind === 'chat' ? `file:${s.id}` : null,
        kind: s.kind,
        name: s.name,
        size: s.size,
        picture: s.picture,
        type: s.type,
        widget: s.widget,
        key: s.key,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        expired: s.expired,
      };
    });
    const used = this.usedBytes(user);
    return { used, kept: others + used, limit: this.#limitBytes, files };
  }

  /** Deletes one given file of `user` (the page, `bin/board file remove`); its row and its bytes. */
  async remove(user: string, id: string): Promise<StoredGivenFile | null> {
    if (!USER_ID_PATTERN.test(user) || !GIVEN_FILE_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare('SELECT * FROM given_files WHERE id = ? AND user_id = ?').get(id, user) as GivenFileRow | undefined;
    if (!row) return null;
    this.#db.prepare('DELETE FROM given_files WHERE id = ? AND user_id = ?').run(id, user);
    await fs.promises.rm(this.#filePath(user, id), { force: true });
    return this.#toStored(row);
  }

  /** A widget's pictures go with the widget, when it is in neither snapshot. The widgets that lost pictures. */
  pruneRemovedWidgets(user: string, keepWidgets: Iterable<string>): string[] {
    if (!USER_ID_PATTERN.test(user)) return [];
    const keep = new Set(keepWidgets);
    const rows = this.#db.prepare("SELECT id, widget FROM given_files WHERE user_id = ? AND kind = 'widget'").all(user) as { id: string; widget: string | null }[];
    const gone = new Set<string>();
    for (const row of rows) {
      if (row.widget && !keep.has(row.widget)) {
        this.#db.prepare('DELETE FROM given_files WHERE id = ?').run(row.id);
        fs.rmSync(this.#filePath(user, row.id), { force: true });
        gone.add(row.widget);
      }
    }
    return [...gone];
  }

  /** The bytes of chat files past their 30 days go; their rows stay, so that the chat says what went. */
  sweep(user?: string): number {
    const now = this.#now();
    const rows = (
      user
        ? this.#db
            .prepare("SELECT id, user_id FROM given_files WHERE user_id = ? AND kind = 'chat' AND expired = 0 AND expires_at IS NOT NULL AND expires_at <= ?")
            .all(user, now)
        : this.#db.prepare("SELECT id, user_id FROM given_files WHERE kind = 'chat' AND expired = 0 AND expires_at IS NOT NULL AND expires_at <= ?").all(now)
    ) as { id: string; user_id: string }[];
    for (const row of rows) {
      fs.rmSync(this.#filePath(row.user_id, row.id), { force: true });
      this.#db.prepare('UPDATE given_files SET expired = 1, size = 0 WHERE id = ?').run(row.id);
    }
    return rows.length;
  }

  /**
   * The `file:<id>` references of a chat message, each with an address sealed for the signed-in
   * session; a reference to anything but this account's own chat file shows nothing.
   */
  resolveRefsForChat(user: string, text: string, sessionHash: string | undefined, sealer: Sealer, widgetOrigin: string): GivenFileRef[] {
    const ids = extractFileRefs(text);
    if (ids.length === 0) return [];
    const now = this.#now();
    const out: GivenFileRef[] = [];
    for (const id of ids) {
      const row = this.#db.prepare("SELECT * FROM given_files WHERE id = ? AND user_id = ? AND kind = 'chat'").get(id, user) as GivenFileRow | undefined;
      if (!row) continue;
      const base = { id: row.id, name: row.name, picture: row.picture === 1, type: row.picture === 1 ? row.type : 'application/octet-stream' };
      if (this.#isExpired(row, now)) {
        out.push({ ...base, size: 0, url: null, expired: true });
        continue;
      }
      // Without a session (a token's stream) there is no address: the file is named, not shown.
      const sealed = sessionHash ? sealer.seal(GIVEN_FILE_PURPOSE, { k: 'cf', o: user, id: row.id, s: sessionHash }) : null;
      out.push({ ...base, size: row.size, url: sealed ? `${widgetOrigin}/f/${sealed}` : null });
    }
    return out;
  }

  /**
   * The `pictures` map (`key -> address`) a widget's document gets for one viewer. Each
   * address names the file it was made for: a picture replaced under its key has a new
   * address, and the old one answers 404. For the same viewer and file an address stays the same for
   * an hour (Sealer.sealSteady), so that the map is part of what the document's version is remembered
   * by, and a browser keeps the picture while the address holds.
   */
  sealWidgetPictures(
    owner: string,
    widget: string,
    sealer: Sealer,
    widgetOrigin: string,
    access: { kind: 'owner'; view: 'draft' | 'published' } | { kind: 'shared'; viewer: string } | { kind: 'page'; visitorCode: string } | { kind: 'public'; linkHash: string },
  ): Record<string, string> {
    const pictures: Record<string, string> = {};
    for (const { key, id } of this.widgetPictures(owner, widget)) {
      const fields: Record<string, string> =
        access.kind === 'owner'
          ? { k: 'wp', o: owner, w: widget, p: key, i: id, a: 'o', bv: access.view }
          : access.kind === 'shared'
            ? { k: 'wp', o: owner, w: widget, p: key, i: id, a: 's', u: access.viewer }
            : access.kind === 'page'
              ? { k: 'wp', o: owner, w: widget, p: key, i: id, a: 'v', v: access.visitorCode }
              : { k: 'wp', o: owner, w: widget, p: key, i: id, a: 'p', h: access.linkHash };
      pictures[key] = `${widgetOrigin}/f/${sealer.sealSteady(GIVEN_FILE_PURPOSE, fields)}`;
    }
    return pictures;
  }
}
