// The request a workspace's runner sends the hub about a project: the one description of its
// fields and their bounds, for both kinds of project (a repository at a commit, or packages from
// PyPI named by a lock), and of the lock itself. One file that both import (the workspace package
// @tilee/rules): the hub checks with it what a runner sends, the runner checks what it sends
// before it goes, and the mock hub of the runner's tests checks with it too.
//
// No imports but the rules' own: Node runs it as it is in the hub's image and in a workspace's.

import { SECRET_NAME_PATTERN } from './secret-names.ts';
import { codePoints } from './text.ts';

export const PROJECT_REQUEST_MAX_BYTES = 256 * 1024;
const PROJECT_REQUEST_LOCK_FILES = ['requirements.lock', 'requirements.txt', 'uv.lock', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'] as const;

/**
 * The image's users for projects, and so the most projects a workspace holds. Each is a
 * user, an exec service that runs all the time, a rule of the packet filter and a port of the proxy;
 * four leave room beside the cases in view (a sync, a converter, a tool).
 */
export const PROJECT_SLOTS = 4;

/** A project's name, which is also its schema's in the workspace's database. */
export const PROJECT_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
/** Names of the database's own schemas, which no project takes; nor one that starts with `pg_`. */
const PROJECT_RESERVED_NAMES: readonly string[] = ['public', 'board', 'information_schema'];
/** A full commit: SHA-1 or SHA-256. */
export const PROJECT_COMMIT_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/**
 * A host of a project's list: a name, or `*.` and a name for that name and every name below it. Its
 * last part has a letter: an address (127.0.0.1) is no host name.
 */
export const PROJECT_HOST_PATTERN = /^(\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Whether `name`, a project's name by its pattern, is one the database keeps for itself. */
export function projectNameReserved(name: string): boolean {
  return PROJECT_RESERVED_NAMES.includes(name) || name.startsWith('pg_');
}


/**
 * What no text from a repository shows as it is: Unicode's
 * control characters (Cc, the C1 controls among them), its format characters (Cf: those that change
 * the direction of text, U+061C included, the invisible ones, the whole block of tag characters), and
 * the line and paragraph separators. The same list, range for range, is HIDDEN in
 * runner/exec/board-project; runner/test/projects-hub.test.ts holds the two equal. A playbook
 * (playbook.ts) holds none of them either.
 */
export const HIDDEN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f], [0x007f, 0x009f], [0x00ad, 0x00ad], [0x0600, 0x0605], [0x061c, 0x061c], [0x06dd, 0x06dd],
  [0x070f, 0x070f], [0x0890, 0x0891], [0x08e2, 0x08e2], [0x180e, 0x180e], [0x200b, 0x200f], [0x2028, 0x202e],
  [0x2060, 0x2064], [0x2066, 0x206f], [0xfeff, 0xfeff], [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd],
  [0x13430, 0x1343f], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0000, 0xe007f],
];

/** A class of the hidden characters, without those of `keep` (a line feed and a tab, where a text may have lines). */
function hiddenClass(keep: readonly number[], flags: string): RegExp {
  const hex = (n: number) => `\\u{${n.toString(16)}}`;
  const parts: string[] = [];
  for (const [a, b] of HIDDEN_RANGES) {
    let from = a;
    for (let c = a; c <= b + 1; c++) {
      if (c === b + 1 || keep.includes(c)) {
        if (from <= c - 1) parts.push(from === c - 1 ? hex(from) : `${hex(from)}-${hex(c - 1)}`);
        from = c + 1;
      }
    }
  }
  return new RegExp(`[${parts.join('')}]`, flags);
}

const CONTROL = hiddenClass([0x09, 0x0a], 'u');
const CONTROL_LINE = hiddenClass([], 'u');
const HIDDEN_IN_TEXT = hiddenClass([0x09, 0x0a], 'gu');

/** Whether a text holds a hidden character (with `lines`, a line feed and a tab are allowed). */
export function hiddenCharacterIn(text: string, lines = false): boolean {
  return (lines ? CONTROL : CONTROL_LINE).test(text);
}

/**
 * A request about a repository at a commit: what the runner fetched and checked, as the page shows
 * it. It carries no `source`; a request about packages says `source: 'packages'`.
 */
export interface RepositoryRequestBody {
  kind: 'add' | 'update';
  source?: never;
  name: string;
  url: string;
  commit: string;
  /** An update: the commit of the record it starts from. */
  fromCommit?: string;
  /** How the builder named the commit: `commit`, or `tag <name>`. */
  how?: string;
  hosts: string[];
  /** An add of a repository that is not public: the secret the person is asked to agree to, and its one host. */
  fetchSecret?: { name: string; host: string } | null;
  /** The builder's words (an update repeats the record's). */
  purpose: string;
  committedAt?: string;
  licence?: { file?: string; line?: string; spdx?: string } | null;
  bytes?: number;
  fileCount?: number;
  locks?: string[];
  /** Whether every package the lock file pins carries a hash: without, "the same version" need not be the same file. */
  hashed?: boolean;
  history?: 'continues' | 'rewritten' | 'unknown' | 'gone';
  commits?: number | null;
  subjects?: Array<{ commit: string; subject: string }>;
  subjectsMore?: number;
  changed?: Array<{ path: string; added: number | null; removed: number | null }>;
  changedMore?: number;
  lockFiles?: string[];
  lockDiff?: string | null;
  lockDiffBytes?: number;
  lockDiffCut?: boolean;
}

/**
 * A request about packages from PyPI named by a lock: the lock's text, its main package and the
 * hosts, nothing the runner found out about them (nothing is fetched before the yes). What the
 * page shows of the packages the hub reads from the lock itself.
 */
export interface PackagesRequestBody {
  kind: 'add' | 'update';
  source: 'packages';
  name: string;
  /** The main package, as a line of the lock names it. */
  package: string;
  /** The lock: PACKAGE_LOCK_LINE on every line. */
  lock: string;
  /** An update: the sha256 of the record's lock it starts from. */
  fromLock?: string;
  hosts: string[];
  /** The builder's words (an update repeats the record's). */
  purpose: string;
}

export type ProjectRequestBody = RepositoryRequestBody | PackagesRequestBody;

/**
 * The bounds of a lock. Measured on PyPI's records: pandas and matplotlib with everything below them
 * (numpy among them) are 12 packages and 42 KB with the sha256 of every wheel of each version; with
 * pydantic, fastapi, sqlalchemy, psycopg and a watch's sync added, 35 packages and 90 KB.
 */
export const PACKAGE_LOCK_MAX_BYTES = 192 * 1024;
export const PACKAGE_LOCK_MAX_LINES = 300;
const PACKAGE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const PACKAGE_VERSION = /^[A-Za-z0-9](?:[A-Za-z0-9._+!-]{0,62}[A-Za-z0-9])?$/;
/** One line of a lock: a package, its exact version, and the sha256 of each file that may be installed for it. */
const PACKAGE_LOCK_LINE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?)==([A-Za-z0-9](?:[A-Za-z0-9._+!-]{0,62}[A-Za-z0-9])?)((?: --hash=sha256:[0-9a-f]{64})+)$/;
export const LOCK_SHA256 = /^[0-9a-f]{64}$/;

/** A package's name as PyPI compares names: lower case, every run of `-`, `_` and `.` one `-`. */
export function packageKey(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

export interface LockedPackage {
  name: string;
  version: string;
  hashes: string[];
}

/**
 * The packages of a lock, or why it is not one: UTF-8 text within the bounds, every line
 * `name==version --hash=sha256:<hex>` with one or more hashes and nothing else (no option, address,
 * path, comment or empty line), each package once. A last line feed is allowed.
 */
export function packageLock(text: unknown): { packages: LockedPackage[] } | { error: string } {
  if (typeof text !== 'string' || !text) return { error: 'the lock must be text that names at least one package' };
  if (text.length > PACKAGE_LOCK_MAX_BYTES || new TextEncoder().encode(text).length > PACKAGE_LOCK_MAX_BYTES) return { error: `the lock is larger than ${PACKAGE_LOCK_MAX_BYTES / 1024} KB` };
  if (hiddenCharacterIn(text, true)) return { error: 'the lock holds a control character, one that changes the direction of text, or another that does not show' };
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  if (lines.length > PACKAGE_LOCK_MAX_LINES) return { error: `the lock names more than ${PACKAGE_LOCK_MAX_LINES} packages` };
  const packages: LockedPackage[] = [];
  const seen = new Set<string>();
  for (const [i, line] of lines.entries()) {
    const m = PACKAGE_LOCK_LINE.exec(line);
    if (!m) return { error: `line ${i + 1} of the lock is not name==version followed by --hash=sha256:<64 hex digits>, once or more, separated by single spaces` };
    const key = packageKey(m[1]!);
    if (seen.has(key)) return { error: `line ${i + 1} of the lock names ${m[1]} a second time` };
    seen.add(key);
    packages.push({ name: m[1]!, version: m[2]!, hashes: m[3]!.trim().split(' ').map((h) => h.slice('--hash=sha256:'.length)) });
  }
  return { packages };
}

type Check = (value: unknown) => string | null;

const text = (max: number, lines = false): Check => (v) =>
  typeof v !== 'string'
    ? 'must be text'
    : v.length > 2 * max || codePoints(v) > max
      ? `is longer than ${max} characters`
      : hiddenCharacterIn(v, lines)
        ? 'holds a control character, one that changes the direction of text, or another that does not show'
        : null;
const pattern = (re: RegExp, what: string): Check => (v) => (typeof v === 'string' && re.test(v) ? null : `must be ${what}`);
const int = (max: number): Check => (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? null : `must be a whole number from 0 to ${max}`);
const oneOf = (values: readonly string[]): Check => (v) => (typeof v === 'string' && values.includes(v) ? null : `must be one of ${values.join(', ')}`);
const bool: Check = (v) => (typeof v === 'boolean' ? null : 'must be true or false');
const nullable = (check: Check): Check => (v) => (v === null ? null : check(v));
const list = (check: Check, max: number): Check => (v) => {
  if (!Array.isArray(v)) return 'must be a list';
  if (v.length > max) return `has more than ${max} entries`;
  for (const [i, item] of v.entries()) {
    const problem = check(item);
    if (problem) return `[${i}] ${problem}`;
  }
  return null;
};
const object = (fields: Record<string, Check>, optional: readonly string[] = []): Check => (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'must be an object';
  for (const key of Object.keys(v)) if (!(key in fields)) return `has a field it may not have: ${key.slice(0, 40)}`;
  for (const [key, check] of Object.entries(fields)) {
    const value = (v as Record<string, unknown>)[key];
    if (value === undefined) {
      if (optional.includes(key)) continue;
      return `${key} is missing`;
    }
    const problem = check(value);
    if (problem) return `${key} ${problem}`;
  }
  return null;
};

/** A repository's address: https, a host name, a path of letters, digits and . _ ~ -; nothing else. */
const address: Check = (v) => {
  if (typeof v !== 'string' || v.length > 300) return 'must be an https address of a repository';
  try {
    const u = new URL(v);
    const ok = u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') && !u.search && !u.hash && PROJECT_HOST_PATTERN.test(u.hostname) && !u.hostname.startsWith('*.') && /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)+$/.test(u.pathname) && !u.pathname.split('/').includes('..');
    return ok ? null : 'must be an https address of a repository';
  } catch {
    return 'must be an https address of a repository';
  }
};

const PROJECT_REQUEST_FIELDS: Readonly<Record<Exclude<keyof RepositoryRequestBody, 'source'>, Check>> = {
  kind: oneOf(['add', 'update']),
  name: pattern(PROJECT_NAME_PATTERN, 'a project name'),
  url: address,
  commit: pattern(PROJECT_COMMIT_PATTERN, 'a full commit'),
  fromCommit: pattern(PROJECT_COMMIT_PATTERN, 'a full commit'),
  how: text(210),
  hosts: list(pattern(PROJECT_HOST_PATTERN, 'a host name'), 20),
  fetchSecret: nullable(object({ name: pattern(SECRET_NAME_PATTERN, 'a secret name'), host: pattern(PROJECT_HOST_PATTERN, 'a host name') })),
  purpose: text(300),
  committedAt: text(40),
  licence: nullable(object({ file: text(100), line: text(160), spdx: text(80) }, ['file', 'line', 'spdx'])),
  bytes: int(Number.MAX_SAFE_INTEGER),
  fileCount: int(Number.MAX_SAFE_INTEGER),
  locks: list(oneOf(PROJECT_REQUEST_LOCK_FILES), PROJECT_REQUEST_LOCK_FILES.length),
  hashed: bool,
  history: oneOf(['continues', 'rewritten', 'unknown', 'gone']),
  commits: nullable(int(10_000_000)),
  subjects: list(object({ commit: pattern(PROJECT_COMMIT_PATTERN, 'a full commit'), subject: text(200) }), 200),
  subjectsMore: int(Number.MAX_SAFE_INTEGER),
  changed: list(object({ path: text(300), added: nullable(int(Number.MAX_SAFE_INTEGER)), removed: nullable(int(Number.MAX_SAFE_INTEGER)) }), 300),
  changedMore: int(Number.MAX_SAFE_INTEGER),
  lockFiles: list(oneOf(PROJECT_REQUEST_LOCK_FILES), PROJECT_REQUEST_LOCK_FILES.length),
  lockDiff: nullable(text(64 * 1024, true)),
  lockDiffBytes: int(Number.MAX_SAFE_INTEGER),
  lockDiffCut: bool,
};

const OPTIONAL: readonly string[] = [
  'fromCommit', 'how', 'fetchSecret', 'committedAt', 'licence', 'bytes', 'fileCount', 'locks', 'hashed', 'history', 'commits',
  'subjects', 'subjectsMore', 'changed', 'changedMore', 'lockFiles', 'lockDiff', 'lockDiffBytes', 'lockDiffCut',
];

const lockText: Check = (v) => {
  const lock = packageLock(v);
  return 'error' in lock ? lock.error.replace(/^the lock /, '') : null;
};

const PACKAGES_REQUEST_FIELDS: Readonly<Record<keyof PackagesRequestBody, Check>> = {
  kind: oneOf(['add', 'update']),
  source: oneOf(['packages']),
  name: pattern(PROJECT_NAME_PATTERN, 'a project name'),
  package: pattern(PACKAGE_NAME, 'the name of a package'),
  lock: lockText,
  fromLock: pattern(LOCK_SHA256, 'the sha256 of a lock'),
  hosts: list(pattern(PROJECT_HOST_PATTERN, 'a host name'), 20),
  purpose: text(300),
};

/** Whether a request is about packages (it says so); every other request is about a repository. */
function aboutPackages(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) && 'source' in raw;
}

function packagesRequestProblem(raw: unknown): string | null {
  const problem = object(PACKAGES_REQUEST_FIELDS, ['fromLock'])(raw);
  if (problem) return problem;
  if (projectRequestBytes(raw) > PROJECT_REQUEST_MAX_BYTES) return `is larger than ${PROJECT_REQUEST_MAX_BYTES / 1024} KB`;
  const body = raw as PackagesRequestBody;
  if (body.kind === 'update' && !body.fromLock) return 'an update names the lock it starts from (fromLock)';
  if (body.kind === 'add' && body.fromLock !== undefined) return 'an add starts from no lock';
  const lock = packageLock(body.lock) as { packages: LockedPackage[] };
  if (!lock.packages.some((p) => packageKey(p.name) === packageKey(body.package))) return `package ${body.package} is not a line of the lock`;
  return null;
}

/** Its size as the hub's limit counts it: the bytes of its JSON text. */
export function projectRequestBytes(raw: unknown): number {
  return new TextEncoder().encode(JSON.stringify(raw)).length;
}

/** Why `raw` is not a request the hub takes; null when it is one. */
export function projectRequestProblem(raw: unknown): string | null {
  if (aboutPackages(raw)) return packagesRequestProblem(raw);
  const problem = object(PROJECT_REQUEST_FIELDS, OPTIONAL)(raw);
  if (problem) return problem;
  if (projectRequestBytes(raw) > PROJECT_REQUEST_MAX_BYTES) return `is larger than ${PROJECT_REQUEST_MAX_BYTES / 1024} KB`;
  const body = raw as RepositoryRequestBody;
  if (body.kind === 'update' && !body.fromCommit) return 'an update names the commit it starts from (fromCommit)';
  if (body.kind === 'add' && body.fromCommit !== undefined) return 'an add starts from no commit';
  if (body.kind === 'update' && body.fetchSecret) return 'an update keeps the secret the person agreed to';
  return null;
}

/**
 * A text of the repository's own (the lock files'
 * change) as the page may show it: every hidden character (HIDDEN_RANGES) but a line feed and a tab
 * written out as its code (`<U+202E>`), so that nothing of it is hidden and nothing reorders.
 */
export function cleanCardText(text: string): string {
  return text.replace(HIDDEN_IN_TEXT, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);
}

/**
 * A request as the hub takes it, within PROJECT_REQUEST_MAX_BYTES. What is too
 * much of a repository's is cut where the page says that it is: the lock files' change first (marked
 * as cut), then the subjects and the files from their end (counted as more); nothing of a request
 * about packages is cut. Null when even that does not fit.
 */
export function fitProjectRequest(body: ProjectRequestBody, limit = PROJECT_REQUEST_MAX_BYTES - 512): ProjectRequestBody | null {
  if (body.source === 'packages') return projectRequestBytes(body) <= limit ? { ...body } : null;
  let out: RepositoryRequestBody = { ...body };
  if (projectRequestBytes(out) <= limit) return out;
  if (typeof out.lockDiff === 'string' && out.lockDiff) {
    const chars = Array.from(out.lockDiff);
    const over = projectRequestBytes(out) - limit;
    // Cut by at least the bytes over (a character is at most 4 bytes, an escape at most 6), then halve while needed.
    let keep = Math.max(0, chars.length - Math.ceil(over / 6));
    for (;;) {
      out = { ...out, lockDiff: chars.slice(0, keep).join(''), lockDiffCut: true };
      if (projectRequestBytes(out) <= limit || keep === 0) break;
      keep = Math.floor(keep / 2);
    }
  }
  for (const [list, more] of [['subjects', 'subjectsMore'], ['changed', 'changedMore']] as const) {
    while (projectRequestBytes(out) > limit && Array.isArray(out[list]) && (out[list] as unknown[]).length > 0) {
      const items = out[list] as unknown[];
      const drop = Math.max(1, Math.ceil(items.length / 4));
      out = { ...out, [list]: items.slice(0, items.length - drop), [more]: (out[more] ?? 0) + drop } as RepositoryRequestBody;
    }
  }
  return projectRequestBytes(out) <= limit ? out : null;
}
