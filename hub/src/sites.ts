// The sites of an account: what the runner uploads of `sites/<name>/`, for
// the draft and for the latest commit, kept on disk beside the snapshots:
//
//   {DATA_DIR}/users/<user>/sites/<view>/<name>/index.json   what the site is, and its files' sizes and tags
//   {DATA_DIR}/users/<user>/sites/<view>/<name>/files/...    the files, as they came
//
// Like a snapshot, a site is written whole into a fresh folder and swapped in, so that no request
// sees half of an old and half of a new one; the hub writes every file itself and never follows a
// link. Its files count toward nothing but the sites' own bounds: 5 sites of at most 16 MB in each
// view. They go with the account's data folder.
//
// The wire form of an upload (`PUT /api/workspace/sites/:view/:name`, application/octet-stream):
// one line of JSON, `{ "version": 1, "commit", "hash", "site": "<the text of site.json>",
// "files": [{ "path", "size" }] }`, a newline, then the bytes of every file one after the other in
// that order. Binary files go as they are, and nothing has to be decoded.

import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';
import { USER_ID_PATTERN } from './config.ts';
import { isNotFound } from './files.ts';
import { randomSecret } from './secrets.ts';
import { BOARD_VIEWS, type BoardView } from './shared/types.ts';
import { SITE_MANIFEST_MAX_BYTES, SITE_MAX_FILES, SITE_NAME_PATTERN, SITES_MAX, siteFileType, sitePathProblem } from '@tilee/rules/sites';
import { checkSiteFiles, type SiteManifest } from './site-rules.ts';

/** The header line of an upload is at most this long. */
export const SITE_HEADER_MAX_BYTES = 256 * 1024;

export interface SiteIndex {
  name: string;
  /** The commit the files belong to; for a draft, the HEAD it was made on. */
  commit: string | null;
  /** The runner's own hash of what it sent, which it compares to skip an upload that changes nothing. */
  hash: string;
  /** The hub's: of every path, size and content. It names this state of the site in its owner's addresses. */
  version: string;
  manifest: SiteManifest;
  uploadedAt: string;
  bytes: number;
  files: Record<string, { size: number; tag: string }>;
}

interface SiteUpload {
  commit: string | null;
  hash: string;
  manifestText: string;
  files: { path: string; bytes: Uint8Array }[];
}

type SiteUploadParse = { ok: true; upload: SiteUpload; manifest: SiteManifest } | { ok: false; status: 400 | 413; code: string; message: string };

const SHA = /^[0-9a-f]{4,64}$/;
const HASH = /^[0-9a-f]{16,128}$/;

/** Reads an upload's body and checks it as a site (site-rules.ts), before anything is stored. */
export function parseSiteUpload(body: Uint8Array): SiteUploadParse {
  const bad = (message: string): SiteUploadParse => ({ ok: false, status: 400, code: 'invalid_body', message });
  const end = body.subarray(0, SITE_HEADER_MAX_BYTES + 1).indexOf(10);
  if (end < 0) return bad(`the body starts with one line of JSON of at most ${SITE_HEADER_MAX_BYTES} bytes, then the files' bytes`);
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, end)));
  } catch {
    return bad('the first line of the body must be JSON');
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) return bad('the first line must be { "version": 1, "commit", "hash", "site", "files": [{ "path", "size" }] }');
  const h = header as Record<string, unknown>;
  if (h.version !== 1) return bad('version must be 1');
  const commit = h.commit === undefined || h.commit === null || h.commit === '' ? null : h.commit;
  if (commit !== null && (typeof commit !== 'string' || !SHA.test(commit))) return bad('commit must be a commit sha');
  if (typeof h.hash !== 'string' || !HASH.test(h.hash)) return bad('hash must be the hex of a hash of the site');
  if (typeof h.site !== 'string') return bad('site must be the text of site.json');
  if (Buffer.byteLength(h.site) > SITE_MANIFEST_MAX_BYTES) return { ok: false, status: 413, code: 'invalid_site', message: 'site.json has at most 16 KB' };
  if (!Array.isArray(h.files)) return bad('files must be a list of { "path", "size" }');
  if (h.files.length > SITE_MAX_FILES) return { ok: false, status: 413, code: 'too_many_files', message: `a site has at most ${SITE_MAX_FILES} files` };
  const entries: { path: string; size: number }[] = [];
  for (const [index, file] of h.files.entries()) {
    const f = file as { path?: unknown; size?: unknown } | null;
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || typeof f.size !== 'number') return bad(`files[${index}] must be { "path", "size" }`);
    entries.push({ path: f.path, size: f.size });
  }
  const checked = checkSiteFiles(entries, h.site);
  if (!checked.ok) return checked;
  const total = entries.reduce((sum, f) => sum + f.size, 0);
  if (body.length - end - 1 !== total) return bad(`the files' sizes add up to ${total} bytes, and ${body.length - end - 1} follow the first line`);
  const files: SiteUpload['files'] = [];
  let at = end + 1;
  for (const entry of entries) {
    files.push({ path: entry.path, bytes: body.subarray(at, at + entry.size) });
    at += entry.size;
  }
  return { ok: true, upload: { commit, hash: h.hash, manifestText: h.site, files }, manifest: checked.manifest };
}

/** The body of an upload, as the runner makes it (and the tests). */
export function siteUploadBody(upload: { commit: string | null; hash: string; manifestText: string; files: { path: string; bytes: Uint8Array }[] }): Buffer {
  const header = JSON.stringify({ version: 1, commit: upload.commit ?? '', hash: upload.hash, site: upload.manifestText, files: upload.files.map((f) => ({ path: f.path, size: f.bytes.length })) });
  return Buffer.concat([Buffer.from(`${header}\n`), ...upload.files.map((f) => Buffer.from(f.bytes))]);
}

/** A file of a site as the widget origin serves it. */
interface SiteFile {
  bytes: Buffer;
  type: string;
  tag: string;
}

const INDEX_FILE = 'index.json';
const FILES_DIR = 'files';

/** Lets the main loop answer others between the steps of a large upload. */
const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class SiteStore {
  readonly #dataDir: string;
  readonly #cache = new Map<string, SiteIndex | null>();
  /** The names of each user's sites in a view, once read from disk. */
  readonly #names = new Map<string, Set<string>>();
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(dataDir: string) {
    this.#dataDir = dataDir;
  }

  /** `{DATA_DIR}/users/<user>/sites` */
  baseDir(user: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error(`invalid user id: ${JSON.stringify(user)}`);
    return path.join(this.#dataDir, 'users', user, 'sites');
  }

  #viewDir(user: string, view: BoardView): string {
    return path.join(this.baseDir(user), view);
  }

  #siteDir(user: string, view: BoardView, name: string): string {
    if (!SITE_NAME_PATTERN.test(name)) throw new Error(`invalid site name: ${JSON.stringify(name)}`);
    return path.join(this.#viewDir(user, view), name);
  }

  /** The site's index as the hub holds it this moment; undefined when it has not been read yet. */
  current(user: string, view: BoardView, name: string): SiteIndex | null | undefined {
    const key = `${user}/${view}/${name}`;
    return this.#cache.has(key) ? (this.#cache.get(key) ?? null) : undefined;
  }

  /** What the hub has of a site in a view, or null. */
  get(user: string, view: BoardView, name: string): Promise<SiteIndex | null> {
    if (!USER_ID_PATTERN.test(user) || !SITE_NAME_PATTERN.test(name)) return Promise.resolve(null);
    const key = `${user}/${view}/${name}`;
    if (this.#cache.has(key)) return Promise.resolve(this.#cache.get(key) ?? null);
    return this.#serial(`${user}/${view}`, async () => {
      await this.#ready(user, view);
      if (!this.#cache.has(key)) this.#cache.set(key, await this.#readIndex(user, view, name));
      return this.#cache.get(key) ?? null;
    });
  }

  /** The names of the user's sites in a view, read from disk once. */
  async names(user: string, view: BoardView): Promise<string[]> {
    if (!USER_ID_PATTERN.test(user)) return [];
    return this.#serial(`${user}/${view}`, async () => {
      await this.#ready(user, view);
      return [...(this.#names.get(`${user}/${view}`) ?? [])].sort();
    });
  }

  /** For the runner: the hash of each site it uploaded, by view. */
  async list(user: string): Promise<Record<BoardView, Record<string, string>>> {
    const out = { draft: {}, published: {} } as Record<BoardView, Record<string, string>>;
    for (const view of BOARD_VIEWS) {
      for (const name of await this.names(user, view)) {
        const index = await this.get(user, view, name);
        if (index) out[view][name] = index.hash;
      }
    }
    return out;
  }

  /**
   * Stores an upload that parseSiteUpload read and checked. Refuses a site beyond the fifth of the
   * view. Returns the new index, or `too_many` without writing anything.
   */
  put(user: string, view: BoardView, name: string, upload: SiteUpload, manifest: SiteManifest, now = Date.now): Promise<SiteIndex | 'too_many'> {
    return this.#serial(`${user}/${view}`, async () => {
      await this.#ready(user, view);
      const names = this.#names.get(`${user}/${view}`) ?? new Set<string>();
      if (!names.has(name) && names.size >= SITES_MAX) return 'too_many';
      const index = await this.#write(user, view, name, upload, manifest, new Date(now()).toISOString());
      names.add(name);
      this.#names.set(`${user}/${view}`, names);
      this.#cache.set(`${user}/${view}/${name}`, index);
      return index;
    });
  }

  /**
   * What memory holds of a deleted account's sites goes (its folder is the
   * deletion's to remove).
   */
  forget(user: string): void {
    for (const key of [...this.#cache.keys()]) if (key.startsWith(`${user}/`)) this.#cache.delete(key);
    for (const key of [...this.#names.keys()]) if (key.startsWith(`${user}/`)) this.#names.delete(key);
  }

  /** Removes a site from a view; true when there was one. */
  delete(user: string, view: BoardView, name: string): Promise<boolean> {
    if (!SITE_NAME_PATTERN.test(name)) return Promise.resolve(false);
    return this.#serial(`${user}/${view}`, async () => {
      await this.#ready(user, view);
      const names = this.#names.get(`${user}/${view}`) ?? new Set<string>();
      const had = names.delete(name);
      this.#cache.set(`${user}/${view}/${name}`, null);
      const dir = this.#siteDir(user, view, name);
      const old = path.join(this.#viewDir(user, view), `.old-${name}-${randomSecret().slice(0, 10)}`);
      try {
        fsSync.renameSync(dir, old);
        await fs.rm(old, { recursive: true, force: true });
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      return had;
    });
  }

  /** A file of a site, or null when the site has no such file. `rel` is a path inside the site. */
  async file(user: string, view: BoardView, name: string, rel: string, index?: SiteIndex): Promise<SiteFile | null> {
    const site = index ?? (await this.get(user, view, name));
    if (!site || !Object.hasOwn(site.files, rel)) return null;
    const type = siteFileType(rel);
    if (!type || sitePathProblem(rel) !== null) return null;
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(path.join(this.#siteDir(user, view, name), FILES_DIR, ...rel.split('/')), fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile()) return null;
      return { bytes: await handle.readFile(), type, tag: site.files[rel]!.tag };
    } catch {
      // Replaced since the index was read: a request a moment later gets the new site.
      return null;
    } finally {
      await handle?.close();
    }
  }

  #serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.then(
      () => {},
      () => {},
    );
    this.#queues.set(key, settled);
    void settled.then(() => {
      if (this.#queues.get(key) === settled) this.#queues.delete(key);
    });
    return next;
  }

  /** Reads which sites a view has, once, cleaning up after a crash in the middle of a write. */
  async #ready(user: string, view: BoardView): Promise<void> {
    const key = `${user}/${view}`;
    if (this.#names.has(key)) return;
    const names = new Set<string>();
    const dir = this.#viewDir(user, view);
    let entries: fsSync.Dirent[] = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      // No site yet.
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.old-') || entry.name.startsWith('.incoming-')) {
        const site = /^\.old-([a-z0-9][a-z0-9-]{0,39})-[A-Za-z0-9_-]{10}$/.exec(entry.name)?.[1];
        // A swap that was cut between its two renames: the old one comes back.
        if (site && !entries.some((e) => e.name === site)) {
          try {
            fsSync.renameSync(path.join(dir, entry.name), path.join(dir, site));
            names.add(site);
            continue;
          } catch {
            // Removed below.
          }
        }
        await fs.rm(path.join(dir, entry.name), { recursive: true, force: true });
        continue;
      }
      if (entry.isDirectory() && SITE_NAME_PATTERN.test(entry.name)) names.add(entry.name);
    }
    this.#names.set(key, names);
  }

  async #readIndex(user: string, view: BoardView, name: string): Promise<SiteIndex | null> {
    try {
      const text = await fs.readFile(path.join(this.#siteDir(user, view, name), INDEX_FILE), 'utf8');
      const index = JSON.parse(text) as SiteIndex;
      return index && typeof index === 'object' && index.name === name && typeof index.version === 'string' ? index : null;
    } catch {
      return null;
    }
  }

  /** Refuses to write through a link: every folder on the way must be a real folder. */
  async #ensureDirs(user: string, view: BoardView): Promise<string> {
    // No folder for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    const userDir = path.join(this.#dataDir, 'users', user);
    const dirs = [path.join(this.#dataDir, 'users'), userDir, this.baseDir(user), this.#viewDir(user, view)];
    for (const dir of dirs) {
      try {
        const stat = await fs.lstat(dir);
        if (!stat.isDirectory()) throw new Error(`${dir} is not a directory (links are not followed)`);
      } catch (error) {
        if (!isNotFound(error)) throw error;
        await fs.mkdir(dir, { recursive: false }).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw e;
        });
      }
    }
    return this.#viewDir(user, view);
  }

  async #write(user: string, view: BoardView, name: string, upload: SiteUpload, manifest: SiteManifest, uploadedAt: string): Promise<SiteIndex> {
    const base = await this.#ensureDirs(user, view);
    // A fresh folder only this call writes to: nothing in it can be a link.
    const incoming = await fs.mkdtemp(path.join(base, `.incoming-${name}-`));
    const files: SiteIndex['files'] = {};
    const version = createHash('sha256');
    let bytes = 0;
    try {
      for (const file of [...upload.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
        const target = path.join(incoming, FILES_DIR, ...file.path.split('/'));
        await fs.mkdir(path.dirname(target), { recursive: true });
        // 'wx' creates the file and fails if anything is at that path, link or not.
        await fs.writeFile(target, file.bytes, { flag: 'wx', mode: 0o644 });
        const tag = createHash('sha256').update(file.bytes).digest('base64url').slice(0, 22);
        files[file.path] = { size: file.bytes.length, tag };
        version.update(`${file.path}\u0000${file.bytes.length}\u0000${tag}\u0000`);
        bytes += file.bytes.length;
        // At most 1 MB was hashed: the next file waits for the loop's other work.
        await breathe();
      }
      version.update(JSON.stringify(manifest));
      const index: SiteIndex = { name, commit: upload.commit, hash: upload.hash, version: version.digest('hex').slice(0, 16), manifest, uploadedAt, bytes, files };
      await fs.writeFile(path.join(incoming, INDEX_FILE), JSON.stringify(index), { flag: 'wx', mode: 0o644 });
      // The account is checked again in the step that swaps: it may have been deleted meanwhile.
      if (!accountStands(this.#dataDir, user)) {
        await fs.rm(path.join(this.#dataDir, 'users', user), { recursive: true, force: true });
        throw new AccountGone(user);
      }
      const target = path.join(base, name);
      const old = path.join(base, `.old-${name}-${randomSecret().slice(0, 10)}`);
      let moved = false;
      try {
        fsSync.renameSync(target, old);
        moved = true;
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      try {
        fsSync.renameSync(incoming, target);
      } catch (error) {
        if (moved) fsSync.renameSync(old, target);
        throw error;
      }
      if (moved) await fs.rm(old, { recursive: true, force: true });
      return index;
    } catch (error) {
      await fs.rm(incoming, { recursive: true, force: true });
      throw error;
    }
  }
}
