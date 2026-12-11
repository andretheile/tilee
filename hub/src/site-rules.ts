// What a site of an account is: a folder `sites/<name>/` of static
// files with `site.json` beside them. The hub checks an upload by these rules, the runner checks a
// folder by the same ones before it uploads (runner/src/sites.ts, compared by hub/test/sites.test.ts),
// and `bin/board check` repeats them for the builder.
//
// A file's kind, and so its content type, comes from its name's ending alone, never from what it
// holds: the hub serves it with that type and `X-Content-Type-Options: nosniff`.

import { publishedFromOf, WIDGET_NAME_PATTERN, type PublishedFrom } from './shared/types.ts';

/** A site's name: the same as a widget's. */
export const SITE_NAME_PATTERN = WIDGET_NAME_PATTERN;
/** At most 5 sites an account, 1 MB a file, 16 MB and 500 files a site. */
export const SITES_MAX = 5;
export const SITE_FILE_MAX_BYTES = 1024 * 1024;
export const SITE_MAX_BYTES = 16 * 1024 * 1024;
export const SITE_MAX_FILES = 500;
/** A file's path inside its site: at most 200 characters and 10 folders deep. */
const SITE_PATH_MAX = 200;
const SITE_DEPTH_MAX = 10;
/** The manifest beside a site's files; it is read, never served. */
const SITE_MANIFEST = 'site.json';
/** At most this much of `site.json` is read. */
export const SITE_MANIFEST_MAX_BYTES = 16 * 1024;

/**
 * The kinds of file a site may have (what a browser needs and nothing else), by the ending
 * of the name, with the type each is served as.
 */
export const SITE_TYPES: Readonly<Record<string, string>> = {
  // pages
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  // scripts
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  // styles
  css: 'text/css; charset=utf-8',
  // JSON, a source map being JSON too
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  // text
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  // pictures
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  // fonts
  woff: 'font/woff',
  woff2: 'font/woff2',
  // a web manifest
  webmanifest: 'application/manifest+json; charset=utf-8',
};

/** One part of a path: letters, digits and `. _ - ~ @ +`, never starting with a dot. */
const SEGMENT = /^[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]{0,99}$/;

type SitePathProblem = 'path' | 'dot' | 'kind';

/** The type a file of a site is served as, by its name; null for a kind a site may not have. */
export function siteFileType(rel: string): string | null {
  const leaf = rel.slice(rel.lastIndexOf('/') + 1);
  const dot = leaf.lastIndexOf('.');
  if (dot <= 0) return null;
  const ending = leaf.slice(dot + 1).toLowerCase();
  return Object.hasOwn(SITE_TYPES, ending) ? SITE_TYPES[ending]! : null;
}

/**
 * Why a path cannot be a file of a site, or null when it can: `dot` for a name (of the file or of
 * a folder on its way) that starts with a dot, `path` for one that climbs out, is empty, too long
 * or too deep, or has a character the hub does not serve, `kind` for a kind of file a site may
 * not have. `site.json` is the manifest, not a file of the site.
 */
export function sitePathProblem(rel: string): SitePathProblem | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > SITE_PATH_MAX) return 'path';
  const parts = rel.split('/');
  if (parts.length > SITE_DEPTH_MAX + 1) return 'path';
  for (const part of parts) {
    if (part.startsWith('.')) return 'dot';
    if (!SEGMENT.test(part)) return 'path';
  }
  if (rel === SITE_MANIFEST) return 'path';
  return siteFileType(rel) === null ? 'kind' : null;
}

/** What `site.json` says, normalised. */
export interface SiteManifest {
  version: 1;
  title: string;
  description?: string;
  /** The page the site's own address opens: a file of the site ending in .html or .htm. */
  entry: string;
  /** A site a source published: the source and its word. */
  from?: PublishedFrom;
}

interface SiteManifestCheck {
  manifest: SiteManifest | null;
  /** Each with its level; an error keeps the site from being uploaded. */
  problems: { level: 'error' | 'warning'; message: string }[];
}

const KNOWN_FIELDS = ['version', 'title', 'description', 'entry', 'from'];

/** `site.json`: `{ "version": 1, "title", "description", "entry": "index.html" }`. */
function checkSiteManifest(text: string): SiteManifestCheck {
  const problems: SiteManifestCheck['problems'] = [];
  const error = (message: string): SiteManifestCheck => ({ manifest: null, problems: [...problems, { level: 'error', message }] });
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (failure) {
    return error(`is not valid JSON: ${(failure as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return error('must be a JSON object { "version": 1, "title", "description", "entry" }');
  const value = raw as Record<string, unknown>;
  const unknown = Object.keys(value).filter((key) => !KNOWN_FIELDS.includes(key));
  for (const key of unknown.slice(0, 10)) problems.push({ level: 'warning', message: `${key.slice(0, 80)} is not a known field and is ignored` });
  if (value.version !== undefined && value.version !== 1) return error(`version must be 1, found ${JSON.stringify(value.version)?.slice(0, 40)}`);
  if (typeof value.title !== 'string' || !value.title.trim()) return error('title is required: a short name of the site');
  const title = value.title.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ');
  if (title.length > 80) return error('title must be at most 80 characters');
  if (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 500)) {
    return error('description must be a text of at most 500 characters');
  }
  const entry = value.entry === undefined ? 'index.html' : value.entry;
  if (typeof entry !== 'string' || sitePathProblem(entry) !== null || !/\.html?$/i.test(entry)) {
    return error('entry must be the path of a page of the site, such as "index.html"');
  }
  const manifest: SiteManifest = { version: 1, title, entry };
  if (typeof value.description === 'string' && value.description.trim()) manifest.description = value.description.trim();
  // Written by a publish; a malformed one marks nothing.
  if (value.from !== undefined) {
    const from = publishedFromOf(value.from);
    if (from) manifest.from = from;
    else problems.push({ level: 'warning', message: 'from must be { "source": "<name>", "version": "<word>" }, as a publish writes it; it is ignored' });
  }
  return { manifest, problems };
}

/** One file of a site as it is uploaded. */
interface SiteFileEntry {
  path: string;
  size: number;
}

type SiteFilesCheck =
  | { ok: true; manifest: SiteManifest; warnings: string[] }
  | { ok: false; status: 400 | 413; code: string; message: string };

/**
 * A whole site checked: every path allowed, each once, within the limits, with a `site.json`
 * that says what the site is and names one of its pages as its entry. `manifestText` is the text
 * of `site.json`, null when there is none.
 */
export function checkSiteFiles(files: readonly SiteFileEntry[], manifestText: string | null): SiteFilesCheck {
  if (files.length > SITE_MAX_FILES) return { ok: false, status: 413, code: 'too_many_files', message: `a site has at most ${SITE_MAX_FILES} files; this one has ${files.length}` };
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const problem = sitePathProblem(file.path);
    const shown = JSON.stringify(String(file.path).slice(0, 200));
    if (problem === 'dot') return { ok: false, status: 400, code: 'invalid_path', message: `${shown} starts with a dot, and a site has no such file` };
    if (problem === 'kind') return { ok: false, status: 400, code: 'invalid_kind', message: `${shown} is of a kind a site may not have (${Object.keys(SITE_TYPES).join(', ')})` };
    if (problem === 'path') return { ok: false, status: 400, code: 'invalid_path', message: `${shown} is not a path of a site: letters, digits and . _ - ~ @ + in at most ${SITE_DEPTH_MAX} folders, ${SITE_PATH_MAX} characters` };
    if (seen.has(file.path)) return { ok: false, status: 400, code: 'invalid_path', message: `${shown} is there twice` };
    seen.add(file.path);
    if (!Number.isSafeInteger(file.size) || file.size < 0) return { ok: false, status: 400, code: 'invalid_body', message: `${shown} has no size` };
    if (file.size > SITE_FILE_MAX_BYTES) return { ok: false, status: 413, code: 'file_too_large', message: `${shown} has ${file.size} bytes; a file of a site has at most 1 MB` };
    total += file.size;
  }
  if (total > SITE_MAX_BYTES) return { ok: false, status: 413, code: 'site_too_large', message: `the site has ${total} bytes; a site has at most 16 MB` };
  if (manifestText === null) return { ok: false, status: 400, code: 'invalid_site', message: `a site needs a ${SITE_MANIFEST} beside its files` };
  const check = checkSiteManifest(manifestText);
  if (!check.manifest) return { ok: false, status: 400, code: 'invalid_site', message: `${SITE_MANIFEST} ${check.problems.find((p) => p.level === 'error')?.message ?? 'is not valid'}` };
  if (!seen.has(check.manifest.entry)) return { ok: false, status: 400, code: 'invalid_site', message: `${SITE_MANIFEST} names "${check.manifest.entry}" as its entry, which is not a file of the site` };
  return { ok: true, manifest: check.manifest, warnings: check.problems.map((p) => p.message) };
}
