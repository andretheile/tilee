// The sites of an account: what the runner uploads of `sites/<name>/`, for the draft and for the latest
// commit. Here: what an upload may hold, and what each site is, as far as memory holds it. The files
// themselves, on the disk, are the work of crates/sites: a site is replaced whole, and a file comes
// with the tag of what it holds. They count toward the sites' own bounds, 5 sites of at most
// 16 MB in each view, and go with the account's data folder.
//
// The wire form of an upload (`PUT /api/workspace/sites/:view/:name`, application/octet-stream):
// one line of JSON, `{ "version": 1, "commit", "hash", "site": "<the text of site.json>",
// "files": [{ "path", "size" }] }`, a newline, then the bytes of every file one after the other in
// that order. Binary files go as they are, and nothing has to be decoded.

import { assertAccountStands, putInPlace } from './account-stands.ts';
import { USER_ID_PATTERN } from './config.ts';
import { native, type NativeSites } from './native.ts';
import { Recent } from './recent.ts';
import { BOARD_VIEWS, type BoardView } from './shared/types.ts';
import { SITE_MANIFEST_MAX_BYTES, SITE_MAX_FILES, SITE_NAME_PATTERN, SITES_MAX, siteFileType, sitePathProblem } from '@tilee/rules/sites';
import { checkSiteFiles, type SiteManifest } from './site-rules.ts';
import { isPlainObject } from './validate.ts';

/** The header line of an upload is at most this long. */
export const SITE_HEADER_MAX_BYTES = 256 * 1024;
/** The sites that are held in memory have at most this many files together: about 30 MB. */
const SITE_FILES_HELD = 200_000;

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

/** A file of a site as the widget origin serves it. */
interface SiteFile {
  /** Where it lies; gone when the site was replaced since its index was read, and a request a moment later gets the new site. */
  path: string;
  type: string;
  tag: string;
}

/** An account's sites in one view, by their names. */
type Sites = Map<string, SiteIndex>;

const keyOf = (user: string, view: BoardView): string => `${user}/${view}`;

export class SiteStore {
  readonly #dataDir: string;
  readonly #files: NativeSites;
  readonly #log: (line: string) => void;
  readonly #recent = new Recent<Sites>(SITE_FILES_HELD, (sites) => [...sites.values()].reduce((sum, site) => sum + Object.keys(site.files).length, 1));
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(dataDir: string, log: (line: string) => void = (line) => console.error(line)) {
    this.#dataDir = dataDir;
    this.#files = new native.Sites(dataDir);
    this.#log = log;
  }

  /** What the hub has of a site in a view, or null. */
  async get(user: string, view: BoardView, name: string): Promise<SiteIndex | null> {
    return (await this.#sites(user, view)).get(name) ?? null;
  }

  /** The names of the user's sites in a view. */
  async names(user: string, view: BoardView): Promise<string[]> {
    return [...(await this.#sites(user, view)).keys()].sort();
  }

  /** For the runner: the hash of each site it uploaded, by view. */
  async list(user: string): Promise<Record<BoardView, Record<string, string>>> {
    const out = { draft: {}, published: {} } as Record<BoardView, Record<string, string>>;
    for (const view of BOARD_VIEWS) {
      for (const [name, site] of await this.#sites(user, view)) out[view][name] = site.hash;
    }
    return out;
  }

  /**
   * Stores an upload that parseSiteUpload read and checked. Refuses a site beyond the fifth of the
   * view. Returns the new index, or `too_many` without writing anything.
   */
  put(user: string, view: BoardView, name: string, upload: SiteUpload, manifest: SiteManifest): Promise<SiteIndex | 'too_many'> {
    if (!SITE_NAME_PATTERN.test(name)) throw new Error(`invalid site name: ${JSON.stringify(name)}`);
    return this.#serial(user, view, async () => {
      const sites = await this.#held(user, view);
      if (!sites.has(name) && sites.size >= SITES_MAX) return 'too_many';
      // No folder for an account that is deleted or being deleted.
      assertAccountStands(this.#dataDir, user);
      const head = { commit: upload.commit ?? undefined, hash: upload.hash, manifest: JSON.stringify(manifest), uploadedAt: new Date().toISOString() };
      const written = await this.#files.write(user, view, name, head, upload.files);
      const index = JSON.parse(written.index()) as SiteIndex;
      await putInPlace(this.#dataDir, user, written, this.#log);
      this.#recent.set(keyOf(user, view), sites.set(name, index));
      return index;
    });
  }

  /**
   * What memory holds of a deleted account's sites goes (its folder is the
   * deletion's to remove).
   */
  forget(user: string): void {
    for (const view of BOARD_VIEWS) this.#recent.delete(keyOf(user, view));
  }

  /** Removes a site from a view; true when there was one. */
  delete(user: string, view: BoardView, name: string): Promise<boolean> {
    if (!SITE_NAME_PATTERN.test(name)) return Promise.resolve(false);
    return this.#serial(user, view, async () => {
      try {
        return await this.#files.remove(user, view, name);
      } finally {
        this.#recent.delete(keyOf(user, view));
      }
    });
  }

  /** A file of the site that `index` describes, or null when it has no such file. */
  file(user: string, view: BoardView, index: SiteIndex, rel: string): SiteFile | null {
    const type = siteFileType(rel);
    const known = Object.hasOwn(index.files, rel) ? index.files[rel] : undefined;
    if (!known || !type || sitePathProblem(rel) !== null) return null;
    return { path: this.#files.file(user, view, index.name, index.version, rel), type, tag: known.tag };
  }

  /** The sites of a view: from memory, or read in their turn, after the writes that wait. */
  #sites(user: string, view: BoardView): Promise<ReadonlyMap<string, SiteIndex>> | ReadonlyMap<string, SiteIndex> {
    if (!USER_ID_PATTERN.test(user)) return new Map();
    return this.#recent.get(keyOf(user, view)) ?? this.#serial(user, view, () => this.#held(user, view));
  }

  /** The same within a turn. */
  async #held(user: string, view: BoardView): Promise<Sites> {
    const held = this.#recent.get(keyOf(user, view));
    if (held) return held;
    const sites: Sites = new Map();
    for (const name of await this.#files.names(user, view)) {
      const index = SITE_NAME_PATTERN.test(name) ? siteIndexOf(name, await this.#files.index(user, view, name)) : null;
      if (index) sites.set(name, index);
    }
    this.#recent.set(keyOf(user, view), sites);
    return sites;
  }

  /** The reads and writes of one view one after another. */
  #serial<T>(user: string, view: BoardView, fn: () => Promise<T>): Promise<T> {
    const key = keyOf(user, view);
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
}

/** A stored site as its index says; null when that does not read. */
function siteIndexOf(name: string, text: string | null): SiteIndex | null {
  try {
    const index = JSON.parse(text ?? 'null') as SiteIndex | null;
    return index?.name === name && typeof index.version === 'string' && isPlainObject(index.files) ? index : null;
  } catch {
    return null;
  }
}
