// What a tile's page names of the two code hosts, and where the hub serves it instead. A tile names
// a script by its full address at `cdn.jsdelivr.net` or `cdnjs.cloudflare.com`, as it always has;
// the hub serves such a script from the tiles' origin at the same path, so that the absolute paths
// a module of jsDelivr names its parts by (`/npm/d3-array@3.2.4/+esm`) are found at the hub
// unchanged, and puts its own address in place of the host's wherever the page names one.
//
// The layout of the tiles' origin (WIDGET_ORIGIN): `/npm/…` and `/gh/…` are jsDelivr's paths, and
// `/ajax/libs/…` is cdnjs's, each exactly as the host has it. The two hosts' paths do not overlap,
// and nothing else of the tiles' origin lives under them (`/w/ /s/ /p/ /v/ /l/ /a/ /f/ /probe/
// /site/ /sites/`). A host name of a site's own is answered with that site
// before anything of the tiles' origin, so the mirror is never at such a host.
//
// Nothing here keeps state or reads anything: the page check of the gallery's tests uses it too.
// Every regular expression with a flag that keeps a position is made anew for each use.

import { createHash } from 'node:crypto';

/** The two code hosts, by a short name. */
export const CODE_HOSTS = { jsdelivr: 'https://cdn.jsdelivr.net', cdnjs: 'https://cdnjs.cloudflare.com' } as const;
export type CodeHost = keyof typeof CODE_HOSTS;

/** TILE_LIBRARIES: `hub` serves the scripts from the tiles' origin; `direct` lets the browser ask the hosts themselves. */
export type TileLibrariesMode = 'hub' | 'direct';

/** The paths of the tiles' origin that mirror a host's, each the host's own. */
export const MIRROR_PREFIXES = ['/npm/', '/gh/', '/ajax/libs/'] as const;

/** Whether a path of the tiles' origin is the mirror's. */
export function isMirrorPath(pathname: string): boolean {
  return MIRROR_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * The sources of `script-src` beside `'unsafe-inline'`, the only places a tile's scripts may come from:
 * the mirror's three paths of the tiles' origin, or with `direct` the two hosts. A source
 * with a path that ends in `/` admits that path and what lies under it, and nothing under these
 * paths ever answers with a redirect, after which a browser would compare the origin alone.
 */
export function scriptSources(widgetOrigin: string, mode: TileLibrariesMode): string {
  if (mode === 'direct') return `${CODE_HOSTS.jsdelivr} ${CODE_HOSTS.cdnjs}`;
  return MIRROR_PREFIXES.map((prefix) => `${widgetOrigin}${prefix}`).join(' ');
}

/** The type every mirrored file is served with: what its path says it is, a script. */
export const MIRROR_TYPE = 'text/javascript; charset=utf-8';

/** An exact version: a release, never a range, a tag such as `latest`, or a branch. */
const SEMVER = String.raw`\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,64})?(?:\+[0-9A-Za-z.-]{1,64})?`;
/** A package of npm, scoped or not (npm's names: lower case, at most 214 characters). */
const NPM_NAME = String.raw`(?:@[a-z0-9][a-z0-9._~-]{0,213}/)?[a-z0-9][a-z0-9._~-]{0,213}`;
/** One part of a file's path: never `.` or `..`, never an escape (`%`), never empty. */
const SEGMENT = String.raw`[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]{0,199}`;
/** A file that is a script, at most 16 folders deep. */
const SCRIPT_FILE = String.raw`(?:${SEGMENT}/){0,15}${SEGMENT}\.(?:js|mjs|cjs)`;

/**
 * The forms of an address the hub fetches and serves, each a file of one exact version of
 * a package, as the hosts document them (jsDelivr's documentation and its ESM service; cdnjs's
 * `/ajax/libs/<library>/<version>/<file>`, where every version is one release):
 * - jsDelivr from npm: `/npm/<package>@<version>` (the package's default file), `/npm/<package>@<version>/+esm`
 *   (the package as a module), `/npm/<package>@<version>/<file>.js|.mjs|.cjs`, and that file as a module (`…/+esm`);
 * - jsDelivr from GitHub: `/gh/<user>/<repository>@<version or full commit>/<file>.js|.mjs|.cjs`;
 * - cdnjs: `/ajax/libs/<library>/<version>/<file>.js|.mjs|.cjs`, the version not `latest`.
 * A folder (whose listing is a page), a range, `latest`, a branch, `/combine/`, `/wp/`, a style
 * sheet, a font, a source map and anything with a query are none of them.
 */
const FORMS: readonly [CodeHost, RegExp][] = [
  ['jsdelivr', new RegExp(String.raw`^/npm/${NPM_NAME}@${SEMVER}(?:/\+esm|/${SCRIPT_FILE}(?:/\+esm)?)?$`)],
  ['jsdelivr', new RegExp(String.raw`^/gh/[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}@(?:${SEMVER}|[0-9a-f]{40})/${SCRIPT_FILE}$`)],
  ['cdnjs', new RegExp(String.raw`^/ajax/libs/[A-Za-z0-9][A-Za-z0-9._-]{0,99}/(?!latest/)(?=[^/]*\d)[A-Za-z0-9][A-Za-z0-9._+-]{0,63}/${SCRIPT_FILE}$`)],
];

/** The longest path the hub looks at. */
export const MAX_PATH_LENGTH = 512;

/**
 * Why an address at a host is not one the hub serves: no exact version, not a script, no form of the
 * host's, a query or a fragment, or put together while the page runs (`${…}` in its path).
 */
export type PathFault = 'version' | 'kind' | 'form' | 'query' | 'built';

export type MirrorPath = { ok: true; host: CodeHost; path: string } | { ok: false; fault: PathFault };

const EXACT = new RegExp(String.raw`^${SEMVER}$`);

/** A path at a host (from its first `/`), as the hub serves it, or why not. */
export function mirrorPath(path: string): MirrorPath {
  if (path.length > MAX_PATH_LENGTH) return { ok: false, fault: 'form' };
  for (const [host, form] of FORMS) if (form.test(path)) return { ok: true, host, path };
  return { ok: false, fault: pathFault(path) };
}

/** Why a path is not one of the forms: no exact version, not a script, or no form at all. */
function pathFault(path: string): PathFault {
  const npm = /^\/npm\/(?:@[^/@]+\/)?[^/@]+(?:@([^/]*))?(\/.*)?$/.exec(path);
  if (npm) return npm[1] !== undefined && EXACT.test(npm[1]) ? 'kind' : 'version';
  const gh = /^\/gh\/[^/]+\/[^/@]+(?:@([^/]*))?(\/.*)?$/.exec(path);
  if (gh) return gh[1] !== undefined && (EXACT.test(gh[1]) || /^[0-9a-f]{40}$/.test(gh[1])) ? 'kind' : 'version';
  const cdnjs = /^\/ajax\/libs\/[^/]+\/([^/]+)(\/.*)?$/.exec(path);
  if (cdnjs) return cdnjs[1] === 'latest' || !/\d/.test(cdnjs[1]!) ? 'version' : 'kind';
  return 'form';
}

/**
 * Where a page names a host: `https://`, `http://` or `//` and one of the two hosts' names,
 * in any case of letters, standing whole: not part of a longer scheme or word before it, and
 * followed by its path (`/`) or by a character that cannot go on a host's name (not a letter, a
 * digit, `.`, `-`, `_`, `~`, `%`, a port's `:` or a name's `@`). `//` counts only right after a
 * quote, `=`, `(` or a space, where it begins an address. So `https://cdn.jsdelivr.net.example`,
 * `https://cdn.jsdelivr.net:443/`, `https://cdn.jsdelivr.net@example.org/` and `xhttps://…` name
 * no host, and the page's policy refuses whatever they would load.
 */
/** Whether a text names either host at all: one quick look before the slower ones. */
const MENTIONS = /cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com/i;

/** Whether a text has either host's name anywhere. */
export function mentionsHost(text: string): boolean {
  return MENTIONS.test(text);
}

function hostPattern(): RegExp {
  return /(?:(?<![A-Za-z0-9+.-])https?:|(?<=^|["'`=(\s]))\/\/(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)(?![A-Za-z0-9._~%:@-])/gi;
}

/** What ends an address in a page: a quote, a space, markup, or a sign no path of the forms has. */
const ADDRESS_END = /["'`\s<>\\^{}|()[\],;]/;

/** One address a page names at a host, as it reads there. */
export interface NamedAddress {
  /** As written in the page, from its scheme to its end, without control characters, at most 200 characters. */
  address: string;
  host: CodeHost;
  /** The path at the host (from its `/`), or '' when the page names the host alone (a preconnect). */
  path: string;
  /** Why the hub does not serve it; undefined when it does. */
  fault?: PathFault;
}

/** What one page names: at most `max` addresses, each once, in the order they stand. */
export interface PageNames {
  addresses: NamedAddress[];
  /** More occurrences than were looked at, or more addresses than were kept. */
  cut: boolean;
}

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * Every address at a host that a page names, whatever it stands in: an attribute, a
 * script (a static or a dynamic import, a string), a style, a comment, plain text. The page's text is
 * passed once; at most `occurrences` places are looked at and `max` addresses kept.
 */
export function pageNames(html: string, max = 64, occurrences = 1000): PageNames {
  const found = new Map<string, NamedAddress>();
  if (!MENTIONS.test(html)) return { addresses: [], cut: false };
  const pattern = hostPattern();
  let cut = false;
  let seen = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    if (++seen > occurrences) {
      cut = true;
      break;
    }
    const hostName = match[1]!.toLowerCase();
    const host: CodeHost = hostName === 'cdn.jsdelivr.net' ? 'jsdelivr' : 'cdnjs';
    const start = match.index + match[0].length;
    let end = start;
    const limit = Math.min(html.length, start + MAX_PATH_LENGTH + 1);
    while (end < limit && !ADDRESS_END.test(html[end]!) && html[end] !== '?' && html[end] !== '#') end++;
    const rest = html.slice(start, end);
    const query = html[end] === '?' || html[end] === '#';
    const path = rest === '/' ? '' : rest;
    const address = `${match[0]}${rest}${query ? html[end] : ''}`.replace(HIDDEN, '').slice(0, 200);
    const key = `${host} ${path}${query ? '?' : ''}`;
    if (found.has(key)) continue;
    if (found.size >= max) {
      cut = true;
      break;
    }
    let fault: PathFault | undefined;
    if (path === '') fault = undefined;
    else if (rest.endsWith('$') && html[end] === '{') fault = 'built';
    else if (query) fault = 'query';
    else if (end >= limit && end < html.length) fault = 'form';
    else {
      const mirrored = mirrorPath(path);
      if (!mirrored.ok) fault = mirrored.fault;
      // A path of one host at the other is no address of either (`https://cdnjs.cloudflare.com/npm/…`).
      else if (mirrored.host !== host) fault = 'form';
    }
    found.set(key, { address, host, path, ...(fault ? { fault } : {}) });
  }
  return { addresses: [...found.values()], cut };
}

/** The paths of a page's addresses that the hub serves, each once: what the hub may fetch for it. */
export function servedPaths(names: PageNames): string[] {
  return names.addresses.filter((a) => a.path !== '' && !a.fault).map((a) => a.path);
}

/**
 * The page as a tile's frame gets it with `hub`: the tiles' origin in place of the host's
 * wherever the page names one, and every other byte as it was. With `direct` the page as it is.
 */
export function replaceHosts(html: string, widgetOrigin: string, mode: TileLibrariesMode): string {
  if (mode === 'direct' || !MENTIONS.test(html)) return html;
  return html.replace(hostPattern(), () => widgetOrigin);
}

/**
 * A host's name that stands in a page without `//` right before it: most likely the start of
 * an address the page puts together while it runs (`"https://" + "cdn.jsdelivr.net/…"`), which the
 * hub cannot replace and the page's policy refuses. The host's name in lower case, or null. A name
 * split into pieces (`"cdn.jsdelivr" + ".net"`) is not found here; the policy refuses it all the same.
 */
export function looseHost(html: string, occurrences = 1000): string | null {
  if (!MENTIONS.test(html)) return null;
  const pattern = /(?<![A-Za-z0-9._~%@-])(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)/gi;
  let match: RegExpExecArray | null;
  let seen = 0;
  while ((match = pattern.exec(html)) && ++seen <= occurrences) {
    if (html.slice(Math.max(0, match.index - 2), match.index) !== '//') return match[1]!.toLowerCase();
  }
  return null;
}

/**
 * At most this many parts are taken of one kept script (its parts are named by it); what it
 * names beyond is not followed, and a tile that names it is told (200
 * would let one script and its parts name 40,000 more).
 */
export const MAX_PARTS = 50;

/**
 * What a kept script names in turn: the modules it imports by a literal (`import … from`,
 * `export … from`, `import "…"`, `import("…")`) at an absolute path of its host (jsDelivr's modules
 * name their parts `/npm/<package>@<version>/+esm`) or relative to itself (`./part.js`, `../x.js`),
 * each resolved as a browser resolves it against the script's own address, and kept only where it is
 * one of the forms the hub serves at the same host. Read by expressions that cannot go back over the
 * text; a word in a comment or a string counts too, and every such part is bounded like any other.
 */
export function scriptParts(text: string, path: string, host: CodeHost, max: number = MAX_PARTS): string[] {
  const parts = new Set<string>();
  const take = (specifier: string): void => {
    if (parts.size >= max) return;
    let resolved: string;
    if (specifier.startsWith('/') && !specifier.startsWith('//')) resolved = specifier;
    else if (specifier.startsWith('./') || specifier.startsWith('../')) {
      try {
        resolved = new URL(specifier, `https://host.invalid${path}`).pathname;
      } catch {
        return;
      }
    } else return;
    if (/[?#%]/.test(resolved)) return;
    const mirrored = mirrorPath(resolved);
    if (mirrored.ok && mirrored.host === host && resolved !== path) parts.add(resolved);
  };
  for (const pattern of [/\b(?:from|import)\s*(["'])([^"'\\\n]{1,512})\1/g, /\bimport\s*\(\s*(["'`])([^"'`\\\n$]{1,512})\1\s*\)/g]) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) && parts.size < max) take(match[2]!);
  }
  return [...parts];
}

/** What the hub keeps of a fetched file: its bytes' SHA-256 and what it names in turn (at most MAX_PARTS; `more` when it names more). */
export interface FetchedScan {
  sha256: string;
  parts: string[];
  more: boolean;
}

/**
 * A fetched file read beside the main loop (worker.ts, the kind `library`): its hash, and
 * its parts by scriptParts, its text read as UTF-8 (a byte that is none reads as U+FFFD, which no
 * part's path holds).
 */
export function scanFetched(payload: { bytes: Uint8Array; path: string; host: CodeHost }): FetchedScan {
  const sha256 = createHash('sha256').update(payload.bytes).digest('hex');
  const text = new TextDecoder('utf-8', { fatal: false }).decode(payload.bytes);
  const parts = scriptParts(text, payload.path, payload.host, MAX_PARTS + 1);
  return { sha256, parts: parts.slice(0, MAX_PARTS), more: parts.length > MAX_PARTS };
}
