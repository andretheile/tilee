// What a site of an account is: a folder `sites/<name>/` of static files with `site.json` beside
// them. The hub checks an upload by these rules (hub/src/site-rules.ts) and serves by them, the
// runner checks a folder by the same ones before it uploads (runner/src/sites.ts), and
// `bin/board check` repeats them for the builder.
//
// A file's kind, and so its content type, comes from its name's ending alone, never from what it
// holds: the hub serves it with that type and `X-Content-Type-Options: nosniff`.

import { WIDGET_NAME_PATTERN } from './board-rules.ts';

/** A site's name: the same as a widget's. */
export const SITE_NAME_PATTERN = WIDGET_NAME_PATTERN;
/** At most 5 sites an account, 1 MB a file, 16 MB and 500 files a site. */
export const SITES_MAX = 5;
export const SITE_FILE_MAX_BYTES = 1024 * 1024;
export const SITE_MAX_BYTES = 16 * 1024 * 1024;
export const SITE_MAX_FILES = 500;
/** A file's path inside its site: at most 200 characters and 10 folders deep. */
export const SITE_PATH_MAX = 200;
export const SITE_DEPTH_MAX = 10;
/** The manifest beside a site's files; it is read, never served. */
export const SITE_MANIFEST = 'site.json';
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

export type SitePathProblem = 'path' | 'dot' | 'kind';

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

/**
 * Of a site's files, the first path that lies inside another one as if that were a folder, such as
 * `a.html/b.html` beside `a.html`, with that other path; null when there is none. Each path alone
 * passes sitePathProblem, but a name in a folder is a file or a folder, never both: a file system
 * cannot hold the two, and git keeps a tree with both as corrupt. `site.json` beside the files is
 * taken too, so no path starts with `site.json/`. Names that differ only in case are different
 * files here, as the hub and the workspace keep and serve them.
 */
export function siteFolderClash(paths: readonly string[]): { file: string; inside: string } | null {
  const taken = new Set<string>([SITE_MANIFEST, ...paths]);
  for (const rel of paths) {
    for (let slash = rel.indexOf('/'); slash !== -1; slash = rel.indexOf('/', slash + 1)) {
      const folder = rel.slice(0, slash);
      if (taken.has(folder)) return { file: folder, inside: rel };
    }
  }
  return null;
}
