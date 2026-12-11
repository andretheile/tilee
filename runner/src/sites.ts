// The sites of a workspace: `sites/<name>/`, static files with `site.json`
// beside them, which the hub serves. The runner uploads each site of the working folder (the draft)
// and of the latest commit (published) on a path of its own beside the snapshot, binary files as
// they are, and checks a site's rules before it sends: a file of another kind, too large, with a
// dot, or a link keeps the whole site from being uploaded, and the problem goes with the draft as a
// snapshot's problems do. A site of the latest commit that breaks a rule is not
// published; its last good version stays, as for a snapshot.
//
// The rules are the hub's (hub/src/site-rules.ts); hub/test/sites.test.ts compares the two. The
// working folder is read through the repo's helper, which follows no link on the way.
//
// A site is read and sent only when it changed: otherwise every change under sites/ would read all
// five sites of the working folder and all five of the commit, up to 160 MB.
// Of the working folder, a site whose entries look as they did when it was last read (every entry's
// size, times, inode and mode, by lstat, no file read) is not read again; of the latest commit, only
// when HEAD changed, and then only a site whose tree changed. The hub takes an account's sites at
// most 30 times an hour; beyond, the runner says so with the draft's problems and tries again once,
// when the hub says, not in a loop.

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Git } from './git.ts';
import { HubError, type HubClient } from './hub.ts';
import { WIDGET_NAME } from './limits.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import type { RepoFiles } from './repo-files.ts';
import type { Problem } from './snapshot.ts';

export const SITES_DIR = 'sites';
export const SITE_MANIFEST = 'site.json';
export const SITES_MAX = 5;
export const SITE_FILE_MAX_BYTES = 1024 * 1024;
export const SITE_MAX_BYTES = 16 * 1024 * 1024;
export const SITE_MAX_FILES = 500;
const SITE_PATH_MAX = 200;
const SITE_DEPTH_MAX = 10;
export const SITE_MANIFEST_MAX_BYTES = 16 * 1024;

/** The endings of the kinds of file a site may have; the hub serves each with its type. */
export const SITE_KINDS: readonly string[] = [
  'html', 'htm', 'js', 'mjs', 'css', 'json', 'map', 'txt', 'csv', 'md',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico', 'woff', 'woff2', 'webmanifest',
];

const SEGMENT = /^[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]{0,99}$/;

type SitePathProblem = 'path' | 'dot' | 'kind';

/** As the hub's sitePathProblem. */
export function sitePathProblem(rel: string): SitePathProblem | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > SITE_PATH_MAX) return 'path';
  const parts = rel.split('/');
  if (parts.length > SITE_DEPTH_MAX + 1) return 'path';
  for (const part of parts) {
    if (part.startsWith('.')) return 'dot';
    if (!SEGMENT.test(part)) return 'path';
  }
  if (rel === SITE_MANIFEST) return 'path';
  const leaf = parts.at(-1) ?? '';
  const dot = leaf.lastIndexOf('.');
  return dot > 0 && SITE_KINDS.includes(leaf.slice(dot + 1).toLowerCase()) ? null : 'kind';
}

/** As the hub's checkSiteManifest, as far as the runner needs it: the entry, or why there is none. */
function siteManifestProblem(text: string): { entry: string } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    return { problem: `site.json is not valid JSON: ${(error as Error).message}` };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { problem: 'site.json must be a JSON object { "version": 1, "title", "description", "entry" }' };
  const value = raw as Record<string, unknown>;
  if (value.version !== undefined && value.version !== 1) return { problem: 'site.json: version must be 1' };
  if (typeof value.title !== 'string' || !value.title.trim()) return { problem: 'site.json: title is required, a short name of the site' };
  if (value.title.trim().length > 80) return { problem: 'site.json: title must be at most 80 characters' };
  if (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 500)) return { problem: 'site.json: description must be a text of at most 500 characters' };
  const entry = value.entry === undefined ? 'index.html' : value.entry;
  if (typeof entry !== 'string' || sitePathProblem(entry) !== null || !/\.html?$/i.test(entry)) return { problem: 'site.json: entry must be the path of a page of the site, such as "index.html"' };
  return { entry };
}

/** One entry of a site's folder as it was found. */
export interface SiteEntry {
  /** The path inside the site's folder. */
  path: string;
  kind: 'file' | 'link' | 'other' | 'deep';
  size: number;
}

/** A site ready to go up. */
interface BuiltSite {
  name: string;
  manifestText: string;
  files: { path: string; bytes: Buffer }[];
  /** Of what goes up; the hub keeps it, and an upload that would change nothing is skipped. */
  hash: string;
}

/** Why a site cannot go up: the file it is about and the reason, for the board's problems. */
interface SiteFault {
  file: string;
  reason: string;
}

const MB = 1024 * 1024;

/** A site's rules on its entries, before anything is read. Null when they may go up. */
export function siteFault(name: string, entries: readonly SiteEntry[], manifestSize: number | null): SiteFault | null {
  const at = (rel: string) => `${SITES_DIR}/${name}/${rel}`;
  if (manifestSize === null) return { file: at(SITE_MANIFEST), reason: `a site needs a ${SITE_MANIFEST} beside its files: { "version": 1, "title", "entry": "index.html" }` };
  if (manifestSize > SITE_MANIFEST_MAX_BYTES) return { file: at(SITE_MANIFEST), reason: 'site.json has at most 16 KB' };
  const files = entries.filter((e) => e.path !== SITE_MANIFEST);
  if (files.length > SITE_MAX_FILES) return { file: `${SITES_DIR}/${name}`, reason: `a site has at most ${SITE_MAX_FILES} files; this one has ${files.length}` };
  let total = 0;
  for (const entry of files) {
    if (entry.kind === 'link') return { file: at(entry.path), reason: 'it is a symbolic link, and a site has none (a link could lead out of the folder)' };
    if (entry.kind === 'other') return { file: at(entry.path), reason: 'it is not a regular file' };
    if (entry.kind === 'deep') return { file: at(entry.path), reason: `a site's files are at most ${SITE_DEPTH_MAX} folders deep` };
    const problem = sitePathProblem(entry.path);
    if (problem === 'dot') return { file: at(entry.path), reason: 'its name, or a folder on its way, starts with a dot, and a site has no such file' };
    if (problem === 'kind') return { file: at(entry.path), reason: `a site has only ${SITE_KINDS.join(', ')} files` };
    if (problem === 'path') return { file: at(entry.path), reason: `a path of a site has letters, digits and . _ - ~ @ + only, at most ${SITE_PATH_MAX} characters` };
    if (entry.size > SITE_FILE_MAX_BYTES) return { file: at(entry.path), reason: `larger than 1 MB (${(entry.size / MB).toFixed(2)} MB)` };
    total += entry.size;
  }
  if (total > SITE_MAX_BYTES) return { file: `${SITES_DIR}/${name}`, reason: `the site has ${(total / MB).toFixed(2)} MB; a site has at most 16 MB` };
  return null;
}

/** The site from its manifest's text and its files' bytes; a fault when the manifest is not one. */
export function buildSite(name: string, manifestText: string, files: { path: string; bytes: Buffer }[]): BuiltSite | SiteFault {
  const manifest = siteManifestProblem(manifestText);
  if ('problem' in manifest) return { file: `${SITES_DIR}/${name}/${SITE_MANIFEST}`, reason: manifest.problem.replace(/^site\.json:? ?/, '') };
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!sorted.some((f) => f.path === manifest.entry)) {
    return { file: `${SITES_DIR}/${name}/${SITE_MANIFEST}`, reason: `it names "${manifest.entry}" as the entry, which is not a file of the site` };
  }
  const hash = createHash('sha256');
  hash.update(`site\u0000${manifestText}\u0000`);
  for (const file of sorted) hash.update(`${file.path}\u0000${file.bytes.length}\u0000${createHash('sha256').update(file.bytes).digest('hex')}\u0000`);
  return { name, manifestText, files: sorted, hash: hash.digest('hex') };
}

/** The body of an upload: one line of JSON that names the files, then their bytes (hub/src/sites.ts). */
export function siteBody(site: BuiltSite, commit: string | null): Buffer {
  const header = JSON.stringify({ version: 1, commit: commit ?? '', hash: site.hash, site: site.manifestText, files: site.files.map((f) => ({ path: f.path, size: f.bytes.length })) });
  return Buffer.concat([Buffer.from(`${header}\n`), ...site.files.map((f) => f.bytes)]);
}

/** What was found under sites/: each site's folder, or why it is no site, by name. */
interface FoundSites {
  /** The sites that were read (all of `names`, unless only some were asked for). */
  sites: Map<string, BuiltSite | SiteFault>;
  /** Folders and files under sites/ that are no site, and sites beyond the fifth. */
  faults: SiteFault[];
  /** The first five sites by name, read or not. */
  names: string[];
  /** Of a commit: what each site's tree is, by its entries as git lists them, without reading one. */
  keys?: Map<string, string>;
}

function sortedNames(names: Iterable<string>): string[] {
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The first five names that can be sites; the others are named as faults. */
function chooseSites(names: Iterable<string>, faults: SiteFault[]): string[] {
  const chosen: string[] = [];
  for (const name of sortedNames(names)) {
    if (!WIDGET_NAME.test(name)) {
      faults.push({ file: `${SITES_DIR}/${name.slice(0, 60)}`, reason: 'not a site name: lowercase letters, digits and hyphens, at most 40 characters' });
      continue;
    }
    if (chosen.length >= SITES_MAX) {
      faults.push({ file: `${SITES_DIR}/${name}`, reason: `an account has at most ${SITES_MAX} sites` });
      continue;
    }
    chosen.push(name);
  }
  return chosen;
}

/**
 * The sites of the working folder, read through the repo's helper (no link is ever followed).
 * `only`: which of the first five to read, asked of each before anything below it is looked at.
 */
export async function draftSites(files: RepoFiles, only?: (name: string) => boolean): Promise<FoundSites> {
  const faults: SiteFault[] = [];
  const sites = new Map<string, BuiltSite | SiteFault>();
  const [top] = await files.batch([{ op: 'stat', path: SITES_DIR }]);
  if (!top?.ok || top.type === 'missing') return { sites, faults, names: [] };
  if (top.type !== 'dir') return { sites, faults: [{ file: SITES_DIR, reason: 'sites must be a folder, with one folder in it for each site' }], names: [] };
  const listed = await files.list(SITES_DIR);
  const chosen = chooseSites(listed.filter((e) => e.type === 'dir').map((e) => e.name), faults);
  for (const e of listed) if (e.type === 'link') faults.push({ file: `${SITES_DIR}/${e.name}`, reason: 'a site is a folder, not a symbolic link' });
  const names = only ? chosen.filter((name) => only(name)) : chosen;

  // Each site's tree, one level of every site at a time, each level one start of the helper.
  const entries = new Map<string, SiteEntry[]>(names.map((n) => [n, []]));
  const manifestSize = new Map<string, number | null>(names.map((n) => [n, null]));
  let level: { site: string; rel: string }[] = names.map((site) => ({ site, rel: '' }));
  for (let depth = 0; level.length > 0; depth++) {
    const results = await files.batch(level.map((l) => ({ op: 'list', path: `${SITES_DIR}/${l.site}${l.rel ? `/${l.rel}` : ''}` })));
    const next: typeof level = [];
    const sized: { site: string; rel: string }[] = [];
    results.forEach((result, i) => {
      const { site, rel } = level[i]!;
      const list = entries.get(site)!;
      for (const e of (result.ok ? (result.entries as { name: string; type: string }[]) : []) ?? []) {
        const child = rel ? `${rel}/${e.name}` : e.name;
        if (list.length > SITE_MAX_FILES + 1) break;
        if (e.type === 'dir') {
          if (depth >= SITE_DEPTH_MAX) list.push({ path: `${child}/`, kind: 'deep', size: 0 });
          else next.push({ site, rel: child });
        } else if (e.type === 'file') sized.push({ site, rel: child });
        else list.push({ path: child, kind: e.type === 'link' ? 'link' : 'other', size: 0 });
      }
    });
    if (sized.length > 0) {
      const stats = await files.batch(sized.map((s) => ({ op: 'stat', path: `${SITES_DIR}/${s.site}/${s.rel}` })));
      stats.forEach((stat, i) => {
        const { site, rel } = sized[i]!;
        if (!stat.ok || stat.type !== 'file') return; // gone meanwhile
        if (rel === SITE_MANIFEST) manifestSize.set(site, Number(stat.size));
        else entries.get(site)!.push({ path: rel, kind: 'file', size: Number(stat.size) });
      });
    }
    level = next.filter((n) => (entries.get(n.site)?.length ?? 0) <= SITE_MAX_FILES + 1);
  }

  for (const name of names) {
    const list = entries.get(name)!;
    const fault = siteFault(name, list, manifestSize.get(name) ?? null);
    if (fault) {
      sites.set(name, fault);
      continue;
    }
    const wanted = [SITE_MANIFEST, ...list.map((e) => e.path)];
    const read = await files.batch(wanted.map((rel) => ({ op: 'read', path: `${SITES_DIR}/${name}/${rel}`, max: rel === SITE_MANIFEST ? SITE_MANIFEST_MAX_BYTES : SITE_FILE_MAX_BYTES })));
    let changed: SiteFault | null = null;
    const bytes: { path: string; bytes: Buffer }[] = [];
    let manifestText = '';
    for (const [i, r] of read.entries()) {
      const rel = wanted[i]!;
      if (!r.ok || r.type !== 'file') {
        // Replaced by something else, or grown past the limit, since it was listed.
        changed = { file: `${SITES_DIR}/${name}/${rel}`, reason: r.ok ? 'it is not a regular file' : r.code === 'EFBIG' ? 'larger than 1 MB' : 'it could not be read' };
        break;
      }
      const data = Buffer.from(String(r.data ?? ''), 'base64');
      if (rel === SITE_MANIFEST) manifestText = data.toString('utf8');
      else bytes.push({ path: rel, bytes: data });
    }
    sites.set(name, changed ?? buildSite(name, manifestText, bytes));
  }
  return { sites, faults, names: chosen };
}

/**
 * The sites of a commit: `sites/<name>/…` of its tree, regular files with their bytes, as git has them.
 * `only`: which of the first five to read, by name and the key of its tree (`keys`), asked before a
 * blob of it is read.
 */
export async function commitSites(git: Git, commit: string, only?: (name: string, key: string) => boolean): Promise<FoundSites> {
  const out = await git.text(['ls-tree', '-r', '-z', '-l', '--full-tree', commit, '--', SITES_DIR], undefined, { GIT_LITERAL_PATHSPECS: '1' });
  const faults: SiteFault[] = [];
  const tree = new Map<string, { rel: string; mode: string; type: string; oid: string; size: number }[]>();
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode = '', type = '', oid = '', size = ''] = record.slice(0, tab).trim().split(/\s+/);
    const parts = record.slice(tab + 1).split('/');
    if (parts[0] !== SITES_DIR || parts.length < 3) continue; // a file directly in sites/ is no site's
    const list = tree.get(parts[1] ?? '') ?? [];
    list.push({ rel: parts.slice(2).join('/'), mode, type, oid, size: size === '-' ? 0 : Number(size) });
    tree.set(parts[1] ?? '', list);
  }
  const sites = new Map<string, BuiltSite | SiteFault>();
  const keys = new Map<string, string>();
  const names = chooseSites(tree.keys(), faults);
  for (const name of names) {
    const items = tree.get(name)!;
    const key = createHash('sha256');
    for (const i of items) key.update(`${i.rel}\u0000${i.mode}\u0000${i.type}\u0000${i.oid}\u0000${i.size}\n`);
    keys.set(name, key.digest('hex'));
    if (only && !only(name, keys.get(name)!)) continue;
    const blob = (i: { mode: string; type: string }) => i.type === 'blob' && (i.mode === '100644' || i.mode === '100755');
    const manifest = items.find((i) => i.rel === SITE_MANIFEST && blob(i));
    const entries: SiteEntry[] = items
      .filter((i) => i.rel !== SITE_MANIFEST)
      .map((i) => ({
        path: i.rel,
        kind: blob(i) ? (i.rel.split('/').length > SITE_DEPTH_MAX + 1 ? 'deep' : 'file') : i.mode === '120000' ? 'link' : 'other',
        size: i.size,
      }));
    const fault = siteFault(name, entries, manifest ? manifest.size : null);
    if (fault) {
      sites.set(name, fault);
      continue;
    }
    const wanted = items.filter((i) => blob(i));
    const blobs = await git.readBlobs(wanted.map((i) => i.oid));
    const files = wanted.filter((i) => i.rel !== SITE_MANIFEST).map((i) => ({ path: i.rel, bytes: blobs.get(i.oid) ?? Buffer.alloc(0) }));
    sites.set(name, buildSite(name, (blobs.get(manifest!.oid) ?? Buffer.alloc(0)).toString('utf8'), files));
  }
  return { sites, faults, names, keys };
}

/**
 * How a site's folder in the working folder looks, without reading a file: every entry's size,
 * modification and change time, inode and mode, by lstat, a link never followed, at most 2,000
 * entries. A site whose folder cannot be looked at all the way gets a new value every time, so it is
 * read every time rather than missed.
 */
function siteSignature(root: string, name: string, budget = 2000): string {
  const top = path.join(root, SITES_DIR);
  const folder = path.join(top, name);
  try {
    if (!fs.lstatSync(top).isDirectory() || !fs.lstatSync(folder).isDirectory()) return 'not a folder';
  } catch {
    return 'not there';
  }
  const parts: string[] = [];
  let left = budget;
  let whole = true;
  const walk = (dir: string, rel: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      whole = false;
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (--left < 0) return;
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      try {
        const st = fs.lstatSync(path.join(dir, entry.name), { bigint: true });
        parts.push(`${at}\u0000${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}:${st.mode}`);
      } catch {
        whole = false;
      }
      if (entry.isDirectory() && depth < SITE_DEPTH_MAX + 1) walk(path.join(dir, entry.name), at, depth + 1);
    }
  };
  walk(folder, '', 0);
  return whole ? createHash('sha256').update(parts.join('\n')).digest('hex') : `not all of it could be looked at ${randomUUID()}`;
}

type View = 'draft' | 'published';

/** What a site came to when it was last read: its hash, or why it cannot go up. */
type SiteResult = string | SiteFault;

/** A site of the last round, not read again: its hash only (the hub has it), or its fault. */
interface Unchanged {
  name: string;
  hash: string;
  unchanged: true;
}

/** Thrown inside a round when the hub takes no more sites this hour (429). */
class SitesLimited extends Error {
  readonly ms: number;
  constructor(ms: number) {
    super('the hub takes no more sites this hour');
    this.ms = ms;
  }
}

/** When the hub does not say: a quarter of an hour. Never sooner than a minute, never later than an hour. */
const LIMITED_DEFAULT_MS = 15 * 60_000;
const LIMITED_MIN_MS = 60_000;
const LIMITED_MAX_MS = 60 * 60_000;

/**
 * Keeps the hub's sites as the workspace has them: after a connect it asks the hub what it has, then
 * sends each site that differs and removes what is gone.
 */
export class SiteUploads {
  private readonly hub: HubClient;
  private readonly git: Git;
  private readonly log: Logger;
  private readonly onProblems: () => void;
  private readonly onRetry: (ms: number) => void;
  private readonly now: () => number;
  private known: Record<View, Map<string, string>> | null = null;
  private faults: { draft: SiteFault[]; published: { commit: string; faults: SiteFault[] } | null; limited: number | null } = { draft: [], published: null, limited: null };
  /** Of each site of the working folder: how its folder looked when it was read, and what it came to. */
  private readonly draftSeen = new Map<string, { signature: string; result: SiteResult }>();
  /** Of each site of the latest commit: the key of its tree when it was read, and what it came to. */
  private readonly publishedSeen = new Map<string, { key: string; result: SiteResult }>();
  /** The commit whose sites the hub was last brought up to; `undefined` before the first. */
  private publishedHead: string | null | undefined = undefined;
  /** The hub takes no more sites before then (its Retry-After). */
  private limitedUntil = 0;

  constructor(opts: { hub: HubClient; git: Git; log: Logger; onProblems: () => void; onRetry?: (ms: number) => void; now?: () => number }) {
    this.hub = opts.hub;
    this.git = opts.git;
    this.log = opts.log;
    this.onProblems = opts.onProblems;
    this.onRetry = opts.onRetry ?? (() => {});
    this.now = opts.now ?? Date.now;
  }

  /**
   * The hub's state is to be asked again (after a connect, or for a sync), and the latest commit's
   * sites looked at again; what the working folder's sites came to is kept, and a site the hub no
   * longer has is read and sent again.
   */
  forget(): void {
    this.known = null;
    this.publishedHead = undefined;
  }

  /** What keeps a site out, for the draft's problems: the draft's own, then the latest commit's. */
  problems(): Problem[] {
    const out: Problem[] = this.faults.draft.map((f) => ({ level: 'error', file: f.file, message: `Not uploaded: ${f.reason}` }));
    const published = this.faults.published;
    for (const f of published?.faults ?? []) {
      out.push({ level: 'error', file: f.file, message: `Commit ${published!.commit.slice(0, 7)} was not published for this site because of this file (${f.reason}); visitors still see its last published version` });
    }
    if (this.faults.limited !== null) {
      const minutes = Math.max(1, Math.round(this.faults.limited / 60_000));
      out.push({
        level: 'warning',
        file: SITES_DIR,
        message: `Not uploaded yet: the hub takes an account's sites at most 30 times an hour, and this hour's are used up; what changed goes up by itself in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`,
      });
    }
    return out;
  }

  async upload(head: string | null): Promise<void> {
    // The hub said when it takes sites again, and the runner's timer comes back then: nothing is read before.
    if (this.now() < this.limitedUntil) return;
    if (this.known === null) {
      const answer = (await this.hub.listSites()) as Partial<Record<View, Record<string, unknown>>> | null;
      const read = (view: View) => new Map(Object.entries(answer?.[view] ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'));
      this.known = { draft: read('draft'), published: read('published') };
    }
    const before = JSON.stringify(this.faults);
    try {
      const known = this.known!;
      // A site is read again when its folder looks otherwise, or when the hub lacks what it came to.
      const wanted = (seen: { result: SiteResult } | undefined, has: string | undefined) => !seen || (typeof seen.result === 'string' && seen.result !== has);

      const signatures = new Map<string, string>();
      const draft = await draftSites(this.git.files, (name) => {
        const signature = siteSignature(this.git.files.root, name);
        signatures.set(name, signature);
        const seen = this.draftSeen.get(name);
        return seen?.signature !== signature || wanted(seen, known.draft.get(name));
      });
      const draftFaults = [...draft.faults];
      for (const name of [...this.draftSeen.keys()]) if (!draft.names.includes(name)) this.draftSeen.delete(name);
      await this.sync('draft', head, this.merged(draft, this.draftSeen), draftFaults, false, (name, result) => {
        if (draft.sites.has(name)) this.draftSeen.set(name, { signature: signatures.get(name)!, result });
      });

      let published = this.faults.published;
      if (!head) {
        published = null;
        this.publishedHead = null;
      } else if (head !== this.publishedHead) {
        const committed = await commitSites(this.git, head, (name, key) => {
          const seen = this.publishedSeen.get(name);
          return seen?.key !== key || wanted(seen, known.published.get(name));
        });
        const faults = [...committed.faults];
        for (const name of [...this.publishedSeen.keys()]) if (!committed.names.includes(name)) this.publishedSeen.delete(name);
        await this.sync('published', head, this.merged(committed, this.publishedSeen), faults, true, (name, result) => {
          if (committed.sites.has(name)) this.publishedSeen.set(name, { key: committed.keys!.get(name)!, result });
        });
        published = faults.length > 0 ? { commit: head, faults } : null;
        this.publishedHead = head;
      }
      this.faults = { draft: draftFaults, published, limited: null };
    } catch (error) {
      if (!(error instanceof SitesLimited)) throw error;
      // Said with the draft's problems; what was not sent goes at the hub's time, as it is then.
      this.limitedUntil = this.now() + error.ms;
      this.faults = { ...this.faults, limited: error.ms };
      this.log.warn('upload.sites-limited', { retryInMs: error.ms });
      this.onRetry(error.ms);
    }
    if (JSON.stringify(this.faults) !== before) this.onProblems();
  }

  /** The sites read this round, and for the others of the five what they came to the last time. */
  private merged(found: FoundSites, seen: Map<string, { result: SiteResult }>): Map<string, BuiltSite | SiteFault | Unchanged> {
    const out = new Map<string, BuiltSite | SiteFault | Unchanged>();
    for (const name of found.names) {
      const read = found.sites.get(name);
      const last = seen.get(name)?.result;
      if (read) out.set(name, read);
      else if (typeof last === 'string') out.set(name, { name, hash: last, unchanged: true });
      else if (last) out.set(name, last);
    }
    return out;
  }

  /**
   * Sends each site of `sites` that differs from what the hub has, and removes the hub's sites that
   * are not there. A site that breaks a rule is named in `faults`; in the draft it is removed from
   * the hub, in the latest commit its last good version stays (`keepBroken`). `record` is told what
   * each site came to as soon as the hub has it; one the hub refused is not read or sent again until
   * it changes. When the hub takes no more this hour, it stops at once (SitesLimited).
   */
  private async sync(
    view: View,
    head: string | null,
    sites: Map<string, BuiltSite | SiteFault | Unchanged>,
    faults: SiteFault[],
    keepBroken: boolean,
    record: (name: string, result: SiteResult) => void,
  ): Promise<void> {
    const known = this.known![view];
    const keep = new Set<string>();
    for (const [name, site] of sites) {
      if (!('hash' in site)) {
        faults.push(site);
        record(name, site);
        if (keepBroken) keep.add(name);
        continue;
      }
      keep.add(name);
      if (known.get(name) === site.hash || 'unchanged' in site) {
        record(name, site.hash);
        continue;
      }
      try {
        await this.hub.putSite(view, name, siteBody(site, head));
        known.set(name, site.hash);
        record(name, site.hash);
        this.log.info('upload.site', { view, site: name, files: site.files.length, bytes: site.files.reduce((n, f) => n + f.bytes.length, 0) });
      } catch (error) {
        if (error instanceof HubError && error.status === 429) {
          throw new SitesLimited(Math.min(LIMITED_MAX_MS, Math.max(LIMITED_MIN_MS, error.retryAfterMs ?? LIMITED_DEFAULT_MS)));
        }
        if (error instanceof HubError && !error.retryable) {
          // The hub refused it (it checks the site's rules again): said with the problems, not sent again until it changes.
          const fault = { file: `${SITES_DIR}/${name}`, reason: `the hub refused it: ${error.message.replace(/^PUT \S+ answered /, '')}` };
          faults.push(fault);
          record(name, fault);
          this.log.warn('upload.site-rejected', { view, site: name, error: errorText(error) });
          continue;
        }
        throw error;
      }
    }
    for (const name of [...known.keys()]) {
      if (keep.has(name)) continue;
      await this.hub.deleteSite(view, name);
      known.delete(name);
      this.log.info('upload.site-deleted', { view, site: name });
    }
  }
}

/**
 * Notices a change under sites/ of the working folder: a stat of every entry, a few levels and a
 * few thousand entries deep at most, every two seconds, and a watch of the folder (with its
 * subfolders) for a quicker answer; a build that writes many files is told once, a second after it
 * is done. It reads no file.
 */
export class SitesWatcher {
  private readonly dir: string;
  private readonly onChange: () => void;
  private poll: ReturnType<typeof setInterval> | undefined;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private watcher: fs.FSWatcher | null = null;
  private signature = '';

  constructor(dir: string, onChange: () => void) {
    this.dir = path.join(dir, SITES_DIR);
    this.onChange = onChange;
  }

  start(pollMs = 2000): void {
    this.signature = this.read();
    this.poll = setInterval(() => this.check(), pollMs);
    this.poll.unref?.();
    this.rewatch();
  }

  stop(): void {
    if (this.poll) clearInterval(this.poll);
    if (this.quiet) clearTimeout(this.quiet);
    this.watcher?.close();
    this.watcher = null;
  }

  private rewatch(): void {
    if (this.watcher) return;
    try {
      if (!fs.lstatSync(this.dir).isDirectory()) return;
      this.watcher = fs.watch(this.dir, { persistent: false, recursive: true }, () => this.soon());
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = null;
      });
    } catch {
      // No sites/ yet, or no watch here: the poll sees it.
    }
  }

  private soon(): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.check(), 1000);
    this.quiet.unref?.();
  }

  private check(): void {
    const now = this.read();
    if (!this.watcher) this.rewatch();
    if (now === this.signature) return;
    this.signature = now;
    this.onChange();
  }

  private read(): string {
    const parts: string[] = [];
    let budget = 5000;
    const walk = (dir: string, depth: number): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        parts.push(`${dir}:-`);
        return;
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (--budget < 0) return;
        const full = path.join(dir, entry.name);
        try {
          const s = fs.lstatSync(full);
          parts.push(`${full}=${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.ino}:${s.mode}`);
        } catch {
          parts.push(`${full}=-`);
        }
        // A link is never followed; a folder is, a few levels down.
        if (entry.isDirectory() && depth < SITE_DEPTH_MAX + 1) walk(full, depth + 1);
      }
    };
    walk(this.dir, 0);
    return parts.join('|');
  }
}
