// A project of a gallery: packages from PyPI named by a lock, and what else sets them up in a
// workspace, in `projects/<name>/` beside the tiles that name it (`"project": "<name>"` in their
// widget.json, as in a workspace). One module for every side that reads one: the hub, for the
// projects its build carries and those it fetches (galleries.ts, in a worker), and for a person's
// proposal; and the repository's check (gallery/shared.mjs, through gallery-idea.ts). Nothing of a
// project's code is in a gallery, and nothing here touches the network or runs anything: the files
// are read, hashed and parsed. Every function takes any bytes and never throws on them.
//
//   <gallery>/projects/<name>/project.json   { "version", "package", "hosts", "purpose": { "en", "de"? } }
//   <gallery>/projects/<name>/lock.txt       the lock as a workspace has it: name==version --hash=sha256:…
//
// A project is judged by the code that judges a workspace's (shared/project-request.ts): its lock by
// packageLock, its main package as a line of it, its hosts by a project's pattern and number; besides,
// a host is a public name (never an address or a name only a private network has), and its purpose
// is judged as an idea's texts are (bounds, no hidden character, no address, nothing like a key).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scanCopy } from './library-check.ts';
import { say, type Sentence } from './said.ts';
import { hiddenCharacterIn, packageKey, packageLock, PACKAGE_LOCK_MAX_BYTES, type LockedPackage } from './shared/project-request.ts';
import { GALLERY_PROJECT_PURPOSE_MAX, PROJECT_HOST_PATTERN, projectNameProblem, type EntryProjectPart, type LibraryFault, type LibraryProblem } from './shared/types.ts';
import type { IdeaFile, IndexFile } from './gallery-idea.ts';

/** The folder of a gallery that holds its projects, one folder each. */
export const PROJECTS_DIR = 'projects';
export const PROJECT_JSON = 'project.json';
export const LOCK_TXT = 'lock.txt';
/** The files of a project's folder, both of them always. */
const PROJECT_FILES = [PROJECT_JSON, LOCK_TXT] as const;

export const GALLERY_PROJECT_LIMITS = {
  /** Projects a hub takes from one gallery: an index with more is not taken. */
  projectsPerGallery: 100,
  projectJsonBytes: 8 * 1024,
  /** The lock, as a workspace's (shared/project-request.ts). */
  lockBytes: PACKAGE_LOCK_MAX_BYTES,
  /** A purpose, as a workspace's (shared/project-request.ts, `purpose`), and as the page lets one be typed. */
  purpose: GALLERY_PROJECT_PURPOSE_MAX,
  /** Hosts, as a workspace's. */
  hosts: 20,
} as const;

/**
 * The last parts of a name that only a private network, the machine itself or a test has (RFC 6761,
 * 6762, 8375, 9476, and the names private networks use by custom). A gallery's project reaches
 * public hosts only.
 */
const PRIVATE_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'test', 'invalid', 'example', 'onion', 'alt', 'arpa'];

/** project.json, checked. */
export interface ProjectCard {
  version: number;
  /** The main package, as project.json writes it (the lock names it the same, by PyPI's comparison of names). */
  package: string;
  hosts: string[];
  purpose: { en: string; de: string | null };
}

/** One project of index.json. */
export interface IndexProject {
  name: string;
  version: number;
  /** Each by its path in the project's folder; index.json writes it under projects/<name>/. */
  files: IndexFile[];
}

/** What judging one project gave: everything the hub keeps of it, and every fault. */
export interface ProjectVerdict {
  name: string;
  version: number;
  ok: boolean;
  problems: LibraryProblem[];
  card: ProjectCard | null;
  /** The main package as the lock names it; '' when there is none. */
  package: string;
  /** lock.txt as text, and its sha256 as a workspace computes it; '' when it is missing or not text. */
  lock: string;
  lockSha256: string;
  projectJson: string;
  /** The index entry's hash (projectDigest). */
  digest: string;
}

export interface ProjectInput {
  name: string;
  entry: IndexProject;
  /** Its files as they came: those the index names, and nothing else. */
  files: readonly IdeaFile[];
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInteger = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const HEX64 = /^[0-9a-f]{64}$/;
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const codePoints = (text: string): number => [...text].length;

/** A file of a project by its path in the gallery: projects/<name>/<file>. */
export const projectPath = (name: string, file: string): string => `${PROJECTS_DIR}/${name}/${file}`;

const isProjectFile = (file: string): boolean => (PROJECT_FILES as readonly string[]).includes(file);
const fileLimit = (file: string): number => (file === PROJECT_JSON ? GALLERY_PROJECT_LIMITS.projectJsonBytes : GALLERY_PROJECT_LIMITS.lockBytes);
const fileOrder = (a: string, b: string): number => PROJECT_FILES.indexOf(a as (typeof PROJECT_FILES)[number]) - PROJECT_FILES.indexOf(b as (typeof PROJECT_FILES)[number]);

function problem(file: string, line: number | null, reason: LibraryFault, sentence: Sentence): LibraryProblem {
  return { file, line, reason, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

/** Why a host of a gallery's project is not one; null when it is. */
export function projectHostProblem(host: unknown): string | null {
  if (typeof host !== 'string' || host.length > 253) return 'each host is a name of at most 253 characters';
  if (/^[0-9.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return `${host.slice(0, 60)} is an address; a project names the hosts it reaches by their names`;
  if (!PROJECT_HOST_PATTERN.test(host)) return `${host.slice(0, 60)} is not a host's name: lowercase letters, digits, hyphens and dots, or *. before a name`;
  const last = host.split('.').at(-1)!;
  const lastTwo = host.split('.').slice(-2).join('.');
  if (PRIVATE_SUFFIXES.includes(last) || lastTwo === 'home.arpa') return `${host.slice(0, 60)} is a name of a private network, of the machine itself or of a test; a project shared with everyone reaches public hosts only`;
  return null;
}

/** A purpose, as an idea's texts are judged; the problem, or null. */
export function purposeProblem(raw: unknown, lang: string): string | null {
  if (typeof raw !== 'string' || !raw.trim() || codePoints(raw) > GALLERY_PROJECT_LIMITS.purpose) return `"purpose".${lang} must be 1 to ${GALLERY_PROJECT_LIMITS.purpose} characters`;
  if (hiddenCharacterIn(raw)) return `"purpose".${lang} has a control character, one that changes the direction of text, or another that does not show`;
  return null;
}

/** project.json read strictly: an unknown field is a fault. The problems are for whoever wrote it, in English. */
export function readProjectJson(text: string): { card: ProjectCard | null; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { card: null, problems: [`it is not valid JSON: ${(error as Error).message.slice(0, 200)}`] };
  }
  if (!isObject(raw)) return { card: null, problems: ['it must be an object'] };
  const problems: string[] = [];
  for (const key of Object.keys(raw)) if (!['version', 'package', 'hosts', 'purpose'].includes(key)) problems.push(`it has a field "${key.slice(0, 40)}", which project.json does not have`);
  if (!isInteger(raw.version, 1, 1_000_000)) problems.push('"version" must be a whole number from 1');
  if (typeof raw.package !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/.test(raw.package)) problems.push('"package" must be the name of the main package, as a line of lock.txt names it');
  const hosts = raw.hosts;
  if (!Array.isArray(hosts) || hosts.length > GALLERY_PROJECT_LIMITS.hosts) problems.push(`"hosts" must be a list of at most ${GALLERY_PROJECT_LIMITS.hosts} hosts the project may reach (an empty list for none)`);
  else {
    for (const host of hosts) {
      const p = projectHostProblem(host);
      if (p) problems.push(`"hosts": ${p}`);
    }
    if (new Set(hosts).size !== hosts.length) problems.push('"hosts" names a host twice');
  }
  const purpose = raw.purpose;
  let en = '';
  let de: string | null = null;
  if (!isObject(purpose) || Object.keys(purpose).some((k) => k !== 'en' && k !== 'de')) problems.push('"purpose" must be { "en": "<what the project is for>", "de": "<the same in German>" }, the German wanted');
  else {
    const pEn = purposeProblem(purpose.en, 'en');
    if (pEn) problems.push(pEn);
    else en = purpose.en as string;
    if (purpose.de !== undefined) {
      const pDe = purposeProblem(purpose.de, 'de');
      if (pDe) problems.push(pDe);
      else de = purpose.de as string;
    }
  }
  if (problems.length > 0) return { card: null, problems };
  return { card: { version: raw.version as number, package: raw.package as string, hosts: [...(hosts as string[])], purpose: { en, de } }, problems };
}

/** project.json as the product writes it (a proposal): its fields in a fixed order. */
export function projectJsonText(card: ProjectCard): string {
  const purpose: Record<string, string> = { en: card.purpose.en };
  if (card.purpose.de !== null) purpose.de = card.purpose.de;
  return `${JSON.stringify({ version: card.version, package: card.package, hosts: [...card.hosts], purpose }, null, 2)}\n`;
}

// --- index.json --------------------------------------------------------------------------------

export type IndexProjectCheck = { ok: true; entry: IndexProject } | { ok: false; name: string | null; problem: string };

/** One project of an index, checked; or why it is not one, with its name when it has one. */
export function checkIndexProject(raw: unknown): IndexProjectCheck {
  if (!isObject(raw)) return { ok: false, name: null, problem: 'a project of the index must be an object' };
  const name = typeof raw.name === 'string' && projectNameProblem(raw.name) === null ? raw.name : null;
  const bad = (p: string): IndexProjectCheck => ({ ok: false, name, problem: p });
  if (!name) return bad('"name" must be a project\'s name: lowercase letters, digits and _, starting with a letter, at most 32 characters');
  for (const key of Object.keys(raw)) if (!['name', 'version', 'files'].includes(key)) return bad(`it has a field "${key.slice(0, 40)}", which the index does not have for a project`);
  if (!isInteger(raw.version, 1, 1_000_000)) return bad('"version" must be a whole number from 1');
  if (!Array.isArray(raw.files) || raw.files.length !== PROJECT_FILES.length) return bad(`"files" must list ${PROJECT_FILES.join(' and ')}`);
  const files: IndexFile[] = [];
  const seen = new Set<string>();
  const folder = projectPath(name, '');
  for (const file of raw.files) {
    if (!isObject(file) || typeof file.path !== 'string' || typeof file.sha256 !== 'string' || !Number.isInteger(file.size) || Object.keys(file).length !== 3) return bad('each file is { "path", "sha256", "size" }');
    if (!file.path.startsWith(folder)) return bad(`"${file.path.slice(0, 80)}" is not in the project's folder, ${folder}`);
    const inFolder = file.path.slice(folder.length);
    if (!isProjectFile(inFolder)) return bad(`"${file.path.slice(0, 80)}" is not a file a project has`);
    if (seen.has(inFolder)) return bad(`${file.path} is named twice`);
    seen.add(inFolder);
    if (!HEX64.test(file.sha256)) return bad(`the sha256 of ${file.path} must be 64 lowercase hexadecimal digits`);
    const size = file.size as number;
    if (size < 0 || size > fileLimit(inFolder)) return bad(`${file.path} is larger than a project's file may be`);
    files.push({ path: inFolder, sha256: file.sha256, size });
  }
  files.sort((a, b) => fileOrder(a.path, b.path));
  return { ok: true, entry: { name, version: raw.version as number, files } };
}

/** The hash of a project's index entry: whether it changed since the hub last judged it. */
export function projectDigest(entry: IndexProject): string {
  return sha256(JSON.stringify({ name: entry.name, version: entry.version, files: [...entry.files].sort((a, b) => fileOrder(a.path, b.path)).map((f) => [f.path, f.sha256, f.size]) }));
}

/** The index entry of a project's files as they are, when its project.json can be read for its version; else its problems. */
export function projectEntryOf(name: string, files: readonly IdeaFile[]): { entry: IndexProject } | { problems: string[] } {
  const json = files.find((f) => f.path === PROJECT_JSON);
  if (!json) return { problems: ['project.json is missing'] };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(json.bytes);
  } catch {
    return { problems: ['project.json is not text in UTF-8'] };
  }
  let version: unknown;
  try {
    version = (JSON.parse(text) as { version?: unknown })?.version;
  } catch (error) {
    return { problems: [`project.json is not valid JSON: ${(error as Error).message.slice(0, 200)}`] };
  }
  if (!isInteger(version, 1, 1_000_000)) return { problems: ['"version" of project.json must be a whole number from 1'] };
  return { entry: { name, version, files: files.map((f) => ({ path: f.path, sha256: sha256(f.bytes), size: f.bytes.byteLength })).sort((a, b) => fileOrder(a.path, b.path)) } };
}

/** The entry as index.json writes it: each file by its path in the gallery. */
export function indexProjectJson(entry: IndexProject): { name: string; version: number; files: IndexFile[] } {
  return { name: entry.name, version: entry.version, files: entry.files.map((f) => ({ path: projectPath(entry.name, f.path), sha256: f.sha256, size: f.size })) };
}

// --- judging -----------------------------------------------------------------------------------

/**
 * Judges one project: its files must be those its index entry names, hash for hash and size for
 * size, and text; project.json must be one and say the index's version; lock.txt is judged as a
 * workspace's lock (packageLock) and must name the main package; project.json is searched for an
 * address and a key (its lock is not: every hash of it would look like a key). Work that grows with
 * the size of the files, which are small.
 */
export function judgeProject(input: ProjectInput): ProjectVerdict {
  const { name, entry } = input;
  const problems: LibraryProblem[] = [];
  const digest = projectDigest(entry);
  const nameProblem = projectNameProblem(name);
  if (nameProblem || name !== entry.name) problems.push(problem('.', null, 'name', say('gallery.problem.project_name', { name: name.slice(0, 60) })));
  const given = new Map<string, IdeaFile>();
  for (const file of input.files) if (typeof file?.path === 'string' && file.bytes instanceof Uint8Array && !given.has(file.path)) given.set(file.path, file);
  for (const file of given.keys()) {
    if (!entry.files.some((f) => f.path === file)) problems.push(problem(file.slice(0, 200), null, 'index', say('gallery.problem.project_index', { problem: `it does not name ${file.slice(0, 60)}` })));
  }
  const texts = new Map<string, string>();
  for (const named of entry.files) {
    const file = given.get(named.path);
    if (!file) {
      problems.push(problem(named.path, null, 'missing', say('gallery.problem.missing_file')));
      continue;
    }
    if (file.bytes.byteLength !== named.size || sha256(file.bytes) !== named.sha256) {
      problems.push(problem(named.path, null, 'hash', say('gallery.problem.hash')));
      continue;
    }
    try {
      texts.set(named.path, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.bytes));
    } catch {
      problems.push(problem(named.path, null, 'not_text', say('library.problem.not_text')));
    }
  }
  const projectJson = texts.get(PROJECT_JSON) ?? '';
  let card: ProjectCard | null = null;
  if (texts.has(PROJECT_JSON)) {
    const read = readProjectJson(projectJson);
    for (const p of read.problems) problems.push(problem(PROJECT_JSON, null, 'project_json', say('gallery.problem.project_json', { problem: p })));
    card = read.card;
    if (card && card.version !== entry.version) problems.push(problem(PROJECT_JSON, null, 'index', say('gallery.problem.project_index', { problem: `its version is ${entry.version}, and project.json says ${card.version}` })));
  }
  const lock = texts.get(LOCK_TXT) ?? '';
  let main: LockedPackage | undefined;
  if (texts.has(LOCK_TXT)) {
    const read = packageLock(lock);
    if ('error' in read) problems.push(problem(LOCK_TXT, null, 'lock', say('gallery.problem.lock', { problem: read.error })));
    else if (card) {
      main = read.packages.find((p) => packageKey(p.name) === packageKey(card!.package));
      if (!main) problems.push(problem(PROJECT_JSON, null, 'project_json', say('gallery.problem.project_json', { problem: `"package" is ${card.package}, which is not a line of lock.txt` })));
    }
  }
  if (texts.has(PROJECT_JSON)) problems.push(...scanCopy([{ path: PROJECT_JSON, content: projectJson }], null));
  const seen = new Set<string>();
  const kept = problems.filter((p) => {
    const key = `${p.file}\u0000${p.reason}\u0000${p.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    name,
    version: entry.version,
    ok: kept.length === 0,
    problems: kept,
    card,
    package: main?.name ?? '',
    lock: texts.has(LOCK_TXT) ? lock : '',
    lockSha256: texts.has(LOCK_TXT) ? sha256(new TextEncoder().encode(lock)) : '',
    projectJson,
    digest,
  };
}

/** The part a take sets up in a workspace from a gallery's project that passed: its purpose in the taker's language. */
export function galleryProjectPart(name: string, card: ProjectCard, packageName: string, lock: string, lockSha256: string, lang: 'en' | 'de'): EntryProjectPart {
  return { name, package: packageName, lock, lockSha256, hosts: [...card.hosts], purpose: lang === 'de' && card.purpose.de ? card.purpose.de : card.purpose.en, galleryVersion: card.version };
}

// --- a project as a folder (the repository's check, the build's copy) -----------------------------

/**
 * A project's folder as files: project.json and lock.txt, each within its limit. A folder, a link,
 * any other file, and a file too large to be read, is a fault; nothing of such a thing is read.
 */
export function readProjectFolder(dir: string): { files: IdeaFile[]; problems: LibraryProblem[] } {
  const files: IdeaFile[] = [];
  const problems: LibraryProblem[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files, problems: [problem('.', null, 'missing', say('gallery.problem.project_files'))] };
  }
  for (const item of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = item.name;
    if (!item.isFile() || !isProjectFile(file)) {
      problems.push(problem(file, null, item.isSymbolicLink() ? 'link' : 'not_allowed', say('gallery.problem.project_files')));
      continue;
    }
    const full = path.join(dir, file);
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) {
      problems.push(problem(file, null, 'not_allowed', say('gallery.problem.project_files')));
      continue;
    }
    if (stat.size > fileLimit(file)) {
      problems.push(problem(file, null, 'too_large', say('gallery.problem.project_too_large', { kb: fileLimit(file) / 1024, file })));
      continue;
    }
    files.push({ path: file, bytes: new Uint8Array(fs.readFileSync(full)) });
  }
  for (const needed of PROJECT_FILES) if (!entries.some((e) => e.name === needed)) problems.push(problem(needed, null, 'missing', say('gallery.problem.project_files')));
  return { files: files.sort((a, b) => fileOrder(a.path, b.path)), problems };
}

/** The project folders of a gallery's folder, in its projects/: every folder and link there, by name. */
export function projectFolders(dir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(dir, PROJECTS_DIR), { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** What is in projects/ that is not a folder: each a fault. */
export function looseInProjects(dir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(dir, PROJECTS_DIR), { withFileTypes: true })
      .filter((e) => !e.isDirectory() && !e.isSymbolicLink())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** The files of a project's folder, as text, made from a person's record of a project (a proposal). */
export function projectFolderFiles(card: ProjectCard, lock: string): { path: string; content: string }[] {
  return [
    { path: PROJECT_JSON, content: projectJsonText(card) },
    { path: LOCK_TXT, content: lock },
  ];
}
