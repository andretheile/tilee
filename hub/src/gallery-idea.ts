// An idea of a gallery: what it is, how a gallery lists it, and how it is
// judged. One module for every side that reads an idea, so that they cannot disagree: the
// hub, for the ideas its build carries and those it fetches (galleries.ts, in a worker), and for a
// person's contribution; and the repository's check (gallery/shared.mjs), which imports this file as
// it is. Nothing here touches the network, and nothing of an idea is ever run: its files are read,
// hashed and parsed, never imported or evaluated.
//
// A gallery is a folder that holds its ideas in `tiles/` and the projects of packages they name in
// `projects/` (gallery-project.ts), served as plain files:
//
//   <gallery>/index.json               { "format": 1, "ideas": [{ "name", "version", "en": { "title", "description" },
//                                        "de"?: { … }, "files": [{ "path", "sha256", "size" }] }],
//                                        "projects": [{ "name", "version", "files": [...] }] },
//                                        each path the file's in the gallery: tiles/<name>/<file>, projects/<name>/<file>
//   <gallery>/tiles/<name>/idea.json   { "version", "size": { "w", "h" }, "tags", "credit"?, "licence",
//                                        "en": { "title", "description" }, "de"?: { … } }
//   <gallery>/tiles/<name>/index.html, widget.json, example.json, the scripts widget.json names, and
//                                        playbook.md, the tile's instructions for the assistant, when it has them
//   <gallery>/projects/<name>/project.json, lock.txt
//
// Inside the hub an idea's files are named by their path in the idea's folder (index.html); index.json
// and a published gallery name them under tiles/<name>/ (ideaPath). A gallery's repository may keep its
// games in games/<name>/ (IDEA_DIRS): publishing puts them under tiles/ with the others, so that a hub
// needs to know nothing of it, and a name is one idea's in both folders together.
//
// An idea is what a library entry is: the same files under the same names, read by the
// same code (library-check.ts, readCopy and scanCopy), within an entry's limits; idea.json beside
// them holds what a card needs. It is judged as an offer is (without an owner's
// data), its page by the page rules (page-rules.ts), and its files must be the ones the index names, hash
// for hash. A tile that names a project of packages names one of its gallery's, which is judged on its
// own, and may then have jobs as an entry with a project may. A playbook.md is judged by the form of
// a playbook (rules/playbook.ts, through readCopy) and is at most PLAYBOOK_LIMITS.bytes. Every function
// here takes any bytes and never throws on them.

import { CONTROL_OR_BIDI } from '@tilee/rules/text';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { coverWarnings } from './cover-check.ts';
import { say, type Sentence } from './said.ts';
import { PROBLEMS_KEPT, orderedProblems, readCopy, scanCopy } from './library-check.ts';
import {
  checkIndexProject,
  GALLERY_PROJECT_LIMITS,
  indexProjectJson,
  judgeProject,
  looseInProjects,
  projectDigest,
  projectEntryOf,
  projectFolders,
  PROJECTS_DIR,
  readProjectFolder,
  type IndexProject,
  type IndexProjectCheck,
  type ProjectInput,
  type ProjectVerdict,
} from './gallery-project.ts';
import { checkPage, type StepBudget } from './page-rules.ts';
import { PLAYBOOK_LIMITS } from '@tilee/rules/playbook';
import { ENTRY_FILE_PATTERN, GALLERY_LICENCE, LIBRARY_LIMITS, PLAYBOOK_FILE, projectNameProblem, type LibraryFault, type LibraryFile, type LibraryProblem } from './shared/types.ts';

export const IDEA_JSON = 'idea.json';
export const INDEX_JSON = 'index.json';
/** Beside the copy of the product's gallery in the product's repository: where it came from. */
export const SOURCE_JSON = 'source.json';
/** The folder of a gallery that holds its ideas, one folder each. */
export const TILES_DIR = 'tiles';
/** The folder of a gallery's repository for the ideas that are games; a published gallery has them in tiles/. */
export const GAMES_DIR = 'games';
/** Where a gallery's repository keeps its ideas. */
export const IDEA_DIRS = [TILES_DIR, GAMES_DIR] as const;
export type IdeaDir = (typeof IDEA_DIRS)[number];
/** The format of index.json this hub reads. */
const GALLERY_INDEX_FORMAT = 1;
/** An idea's name: its folder in the gallery, as a widget's name is. */
export const IDEA_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The languages a card may have: English always, German when given. */
const IDEA_LANGUAGES = ['en', 'de'] as const;
type IdeaLanguage = (typeof IDEA_LANGUAGES)[number];
/**
 * The version of these rules. A hub that judged an idea with other rules judges it again; one that
 * judged it with these keeps the verdict while the idea's index entry stays the same. The same
 * version holds for a gallery's projects.
 */
export const IDEA_JUDGE_VERSION = 4;
/**
 * The work one judgment of an idea may do, in steps: every byte hashed, decoded
 * and read, every character the page check passes. The same in the repository's check and in a hub,
 * so that what one cannot judge the other cannot either; an idea that needs more fails with
 * `too_costly`. The largest idea there may be (512 KB of files and 16 KB of idea.json) takes about
 * 6,000,000; the search for addresses and keys has a budget of its own (JUDGE_STEP_BUDGET).
 */
export const IDEA_STEP_BUDGET = 12_000_000;

/** The bounds of the galleries, and an idea's own (never larger than an entry). */
export const GALLERY_LIMITS = {
  /** Galleries a hub follows, the product's own counted. */
  galleries: 8,
  /** index.json of one gallery. */
  indexBytes: 1024 * 1024,
  /** Ideas a hub takes from one gallery: an index with more is not taken. */
  ideasPerGallery: 500,
  /** One request, and all of one gallery's requests of a round. */
  requestMs: 10_000,
  galleryMs: 2 * 60_000,
  /** How often the hub asks, and how long after its start it asks first. */
  everyMs: 6 * 60 * 60_000,
  firstMs: 60_000,
  /** idea.json, beside the entry's files (each at most LIBRARY_LIMITS.fileBytes, together copyBytes). */
  ideaJsonBytes: 16 * 1024,
  /** idea.json and the seven files an entry may have (the page, the manifest, the example, three scripts, the playbook). */
  filesPerIdea: 8,
  /** What the hub keeps of one gallery's ideas, all files together. */
  galleryBytes: 64 * 1024 * 1024,
  title: 80,
  description: 500,
  tags: 12,
  credit: 60,
} as const;

interface CardText {
  title: string;
  description: string;
}

/** idea.json, checked. */
export interface IdeaCard {
  version: number;
  size: { w: number; h: number };
  tags: string[];
  /** The name the maker typed to be credited by; null for none. */
  credit: string | null;
  licence: string;
  en: CardText;
  de: CardText | null;
}

export interface IndexFile {
  path: string;
  sha256: string;
  size: number;
}

/** One idea of index.json. */
export interface IndexIdea {
  name: string;
  version: number;
  en: CardText;
  de?: CardText;
  /** Each by its path in the idea's folder; index.json writes it under tiles/<name>/. */
  files: IndexFile[];
}

interface GalleryIndex {
  format: typeof GALLERY_INDEX_FORMAT;
  ideas: IndexIdea[];
  projects: ReturnType<typeof indexProjectJson>[];
}

/** A file of an idea as it came: its path in the idea's folder and its bytes. */
export interface IdeaFile {
  path: string;
  bytes: Uint8Array;
}

/** What judging one idea gave: everything the hub keeps of it and shows, and every fault. */
export interface IdeaVerdict {
  name: string;
  version: number;
  ok: boolean;
  /** Ordered, at most PROBLEMS_KEPT; empty when ok. */
  problems: LibraryProblem[];
  /** idea.json as checked; null when it is missing or not taken. */
  card: IdeaCard | null;
  /** The entry's files as text, in the library's order (index.html, widget.json, example.json, the scripts, playbook.md). */
  files: LibraryFile[];
  /** idea.json as text; '' when it is missing or not text. */
  ideaJson: string;
  example: unknown;
  hasScript: boolean;
  contacts: string[];
  wantsSecrets: string[];
  /** The project of its gallery widget.json names, when the gallery has it and it passed; null for none. */
  project: string | null;
  /** The project widget.json names, whether the gallery has it or not; null for none or a name that is not one. */
  namedProject: string | null;
  /** The UTF-8 bytes of the entry's files, the example included (the library's `size`). */
  size: number;
  /** The index entry's hash (ideaDigest). */
  digest: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInteger = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const HEX64 = /^[0-9a-f]{64}$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** A licence by its SPDX identifier, such as Apache-2.0. */
const LICENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,39}$/;
/** The tile's size, as widget.json's. */
const MAX_COLUMNS = 12;
const MAX_ROWS = 48;

/** The files an idea's folder may hold: idea.json and an entry's. */
function isIdeaFilePath(file: string): boolean {
  return file === IDEA_JSON || ENTRY_FILE_PATTERN.test(file);
}

/** A file of an idea by its path in a published gallery, and in its index: tiles/<name>/<file>. */
export const ideaPath = (name: string, file: string): string => `${TILES_DIR}/${name}/${file}`;

/** The largest a file of an idea may be, as its index entry names it. */
const fileLimit = (file: string): number => (file === IDEA_JSON ? GALLERY_LIMITS.ideaJsonBytes : file === PLAYBOOK_FILE ? PLAYBOOK_LIMITS.bytes : LIBRARY_LIMITS.fileBytes);
/** The most of a file of an idea's folder that is read: a playbook over its limit is read, so that its judgment says by how much. */
const readLimit = (file: string): number => (file === IDEA_JSON ? GALLERY_LIMITS.ideaJsonBytes : LIBRARY_LIMITS.fileBytes);

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

const ORDER = [IDEA_JSON, 'index.html', 'widget.json', 'example.json'];
/** A file's place: idea.json, the page, the manifest and the example first, then the scripts by name, the playbook last. */
const rank = (file: string): number => (file === PLAYBOOK_FILE ? ORDER.length + 1 : ORDER.includes(file) ? ORDER.indexOf(file) : ORDER.length);
function fileOrder(a: string, b: string): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  return a < b ? -1 : a > b ? 1 : 0;
}

// --- idea.json ---------------------------------------------------------------------------------

function cardText(raw: unknown, lang: string, problems: string[]): CardText | null {
  if (!isObject(raw) || Object.keys(raw).some((k) => k !== 'title' && k !== 'description')) {
    problems.push(`"${lang}" must be { "title", "description" }`);
    return null;
  }
  const { title, description } = raw;
  if (typeof title !== 'string' || !title.trim() || title.length > GALLERY_LIMITS.title) problems.push(`"${lang}".title must be 1 to ${GALLERY_LIMITS.title} characters`);
  else if (CONTROL_OR_BIDI.test(title)) problems.push(`"${lang}".title has a control character or one that changes the direction of text`);
  if (typeof description !== 'string' || !description.trim() || description.length > GALLERY_LIMITS.description) problems.push(`"${lang}".description must be 1 to ${GALLERY_LIMITS.description} characters`);
  else if (CONTROL_OR_BIDI.test(description)) problems.push(`"${lang}".description has a control character or one that changes the direction of text`);
  return typeof title === 'string' && typeof description === 'string' ? { title, description } : null;
}

/**
 * Why a name to be credited by is not one: a name as typed, never a handle, an address or
 * a link. Null when it is one.
 */
export function creditProblem(credit: string): string | null {
  if (!credit.trim() || credit.length > GALLERY_LIMITS.credit) return `"credit" must be 1 to ${GALLERY_LIMITS.credit} characters, or left out`;
  if (CONTROL_OR_BIDI.test(credit)) return '"credit" has a control character or one that changes the direction of text';
  if (/[@/:<>\\]/.test(credit) || /[\p{L}\p{N}-]\.[\p{L}]{2,}(?![\p{L}])/u.test(credit)) {
    return '"credit" is a name as its maker wants to be credited, never a handle, a mail address or an address of a site';
  }
  return null;
}

/** idea.json read strictly: an unknown field is a fault. The problems are for whoever wrote it, in English. */
function readIdeaJson(text: string): { card: IdeaCard | null; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { card: null, problems: [`it is not valid JSON: ${(error as Error).message.slice(0, 200)}`] };
  }
  const problems: string[] = [];
  if (!isObject(raw)) return { card: null, problems: ['it must be an object'] };
  const known = new Set(['version', 'size', 'tags', 'credit', 'licence', ...IDEA_LANGUAGES]);
  for (const key of Object.keys(raw)) if (!known.has(key)) problems.push(`it has a field "${key.slice(0, 40)}", which idea.json does not have`);
  if (!isInteger(raw.version, 1, 1_000_000)) problems.push('"version" must be a whole number from 1');
  const size = raw.size;
  if (!isObject(size) || !isInteger(size.w, 1, MAX_COLUMNS) || !isInteger(size.h, 1, MAX_ROWS) || Object.keys(size).length !== 2) {
    problems.push(`"size" must be { "w": 1 to ${MAX_COLUMNS}, "h": 1 to ${MAX_ROWS} }, the tile's size`);
  }
  const tags = raw.tags ?? [];
  if (!Array.isArray(tags) || tags.length > GALLERY_LIMITS.tags || !tags.every((t) => typeof t === 'string' && TAG_PATTERN.test(t)) || new Set(tags).size !== tags.length) {
    problems.push(`"tags" must be at most ${GALLERY_LIMITS.tags} different words of lowercase letters, digits and hyphens`);
  }
  let credit: string | null = null;
  if (raw.credit !== undefined && raw.credit !== null) {
    if (typeof raw.credit !== 'string') problems.push('"credit" must be a name, or left out');
    else {
      const problem = creditProblem(raw.credit);
      if (problem) problems.push(problem);
      else credit = raw.credit;
    }
  }
  if (typeof raw.licence !== 'string' || !LICENCE_PATTERN.test(raw.licence)) problems.push('"licence" must name the licence by its SPDX identifier, such as Apache-2.0');
  const en = raw.en === undefined ? (problems.push('"en" is required: the card\'s title and description in English'), null) : cardText(raw.en, 'en', problems);
  const de = raw.de === undefined ? null : cardText(raw.de, 'de', problems);
  if (problems.length > 0 || !en) return { card: null, problems };
  return {
    card: {
      version: raw.version as number,
      size: { w: (size as { w: number }).w, h: (size as { h: number }).h },
      tags: [...(tags as string[])],
      credit,
      licence: raw.licence as string,
      en: { title: en.title, description: en.description },
      de: de ? { title: de.title, description: de.description } : null,
    },
    problems,
  };
}

/** idea.json as the product writes it (a contribution): its fields in a fixed order. */
function ideaJsonText(card: IdeaCard): string {
  const out: Record<string, unknown> = { version: card.version, size: { w: card.size.w, h: card.size.h }, tags: [...card.tags] };
  if (card.credit !== null) out.credit = card.credit;
  out.licence = card.licence;
  out.en = { title: card.en.title, description: card.en.description };
  if (card.de) out.de = { title: card.de.title, description: card.de.description };
  return `${JSON.stringify(out, null, 2)}\n`;
}

// --- index.json --------------------------------------------------------------------------------

/** One idea of an index, checked; or why it is not one, with its name when it has one. */
type IndexEntryCheck = { ok: true; entry: IndexIdea } | { ok: false; name: string | null; problem: string };

function checkIndexEntry(raw: unknown): IndexEntryCheck {
  if (!isObject(raw)) return { ok: false, name: null, problem: 'an idea of the index must be an object' };
  const name = typeof raw.name === 'string' && IDEA_NAME_PATTERN.test(raw.name) ? raw.name : null;
  const bad = (problem: string): IndexEntryCheck => ({ ok: false, name, problem });
  if (!name) return bad('"name" must be an idea\'s name: lowercase letters, digits and hyphens, at most 40 characters');
  for (const key of Object.keys(raw)) if (!['name', 'version', 'files', ...IDEA_LANGUAGES].includes(key)) return bad(`it has a field "${key.slice(0, 40)}", which the index does not have`);
  if (!isInteger(raw.version, 1, 1_000_000)) return bad('"version" must be a whole number from 1');
  const texts: Partial<Record<IdeaLanguage, CardText>> = {};
  for (const lang of IDEA_LANGUAGES) {
    if (raw[lang] === undefined) continue;
    const problems: string[] = [];
    const text = cardText(raw[lang], lang, problems);
    if (problems.length > 0 || !text) return bad(problems[0] ?? `"${lang}" must be { "title", "description" }`);
    texts[lang] = text;
  }
  if (!texts.en) return bad('"en" is required');
  if (!Array.isArray(raw.files) || raw.files.length < 1 || raw.files.length > GALLERY_LIMITS.filesPerIdea) return bad(`"files" must list 1 to ${GALLERY_LIMITS.filesPerIdea} files`);
  const files: IndexFile[] = [];
  const seen = new Set<string>();
  let entryBytes = 0;
  for (const file of raw.files) {
    if (!isObject(file) || typeof file.path !== 'string' || typeof file.sha256 !== 'string' || !Number.isInteger(file.size) || Object.keys(file).length !== 3) {
      return bad('each file is { "path", "sha256", "size" }');
    }
    const folder = ideaPath(name, '');
    if (!file.path.startsWith(folder)) return bad(`"${file.path.slice(0, 80)}" is not in the idea's folder, ${folder}`);
    const inFolder = file.path.slice(folder.length);
    if (!isIdeaFilePath(inFolder)) return bad(`"${file.path.slice(0, 80)}" is not a file an idea may have`);
    if (seen.has(inFolder)) return bad(`${file.path} is named twice`);
    seen.add(inFolder);
    if (!HEX64.test(file.sha256)) return bad(`the sha256 of ${file.path} must be 64 lowercase hexadecimal digits`);
    const size = file.size as number;
    if (size < 0 || size > fileLimit(inFolder)) return bad(`${file.path} is larger than an idea's file may be`);
    if (inFolder !== IDEA_JSON) entryBytes += size;
    files.push({ path: inFolder, sha256: file.sha256, size });
  }
  if (!seen.has(IDEA_JSON)) return bad('the files must include idea.json');
  if (entryBytes > LIBRARY_LIMITS.copyBytes) return bad('the files are larger together than an entry may be');
  files.sort((a, b) => fileOrder(a.path, b.path));
  return { ok: true, entry: { name, version: raw.version as number, en: texts.en, ...(texts.de ? { de: texts.de } : {}), files } };
}

/** What reading an index gave: its ideas and its projects, each checked; or why the whole index is not taken. */
type IndexRead = { ok: true; ideas: IndexEntryCheck[]; projects: IndexProjectCheck[] } | { ok: false; error: string };

/**
 * index.json as it came (at most GALLERY_LIMITS.indexBytes): JSON in UTF-8, of this format, at most
 * GALLERY_LIMITS.ideasPerGallery ideas and GALLERY_PROJECT_LIMITS.projectsPerGallery projects, each
 * name once. An idea or a project that is not described as it should be is failed alone; an index
 * that is not one is not taken at all. An index without `projects` has none.
 */
function readIndex(bytes: Uint8Array): IndexRead {
  if (bytes.byteLength > GALLERY_LIMITS.indexBytes) return { ok: false, error: 'index.json is larger than 1 MB' };
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return { ok: false, error: 'index.json is not JSON in UTF-8' };
  }
  const rawProjects = isObject(raw) ? (raw.projects ?? []) : null;
  if (!isObject(raw) || raw.format !== GALLERY_INDEX_FORMAT || !Array.isArray(raw.ideas) || !Array.isArray(rawProjects) || Object.keys(raw).some((k) => k !== 'format' && k !== 'ideas' && k !== 'projects')) {
    return { ok: false, error: `index.json is not { "format": ${GALLERY_INDEX_FORMAT}, "ideas": [...], "projects": [...] }` };
  }
  if (raw.ideas.length > GALLERY_LIMITS.ideasPerGallery) return { ok: false, error: `index.json lists ${raw.ideas.length} ideas; a hub takes at most ${GALLERY_LIMITS.ideasPerGallery} from one gallery` };
  if (rawProjects.length > GALLERY_PROJECT_LIMITS.projectsPerGallery) return { ok: false, error: `index.json lists ${rawProjects.length} projects; a hub takes at most ${GALLERY_PROJECT_LIMITS.projectsPerGallery} from one gallery` };
  const ideas = raw.ideas.map(checkIndexEntry);
  const projects = rawProjects.map(checkIndexProject);
  for (const list of [ideas, projects] as const) {
    const names = new Set<string>();
    for (const item of list) {
      const name = item.ok ? item.entry.name : item.name;
      if (name === null) continue;
      if (names.has(name)) return { ok: false, error: `index.json lists ${list === ideas ? '' : 'the project '}${name} twice` };
      names.add(name);
    }
  }
  return { ok: true, ideas, projects };
}

/** The hash of an index entry: whether an idea changed since the hub last judged it. */
function ideaDigest(entry: IndexIdea): string {
  const canonical = {
    name: entry.name,
    version: entry.version,
    en: { title: entry.en.title, description: entry.en.description },
    de: entry.de ? { title: entry.de.title, description: entry.de.description } : null,
    files: [...entry.files].sort((a, b) => fileOrder(a.path, b.path)).map((f) => [f.path, f.sha256, f.size]),
  };
  return sha256(JSON.stringify(canonical));
}

/** The index entry of an idea's files as they are, when its idea.json can be read; else its problems. */
export function indexEntryOf(name: string, files: readonly IdeaFile[]): { entry: IndexIdea } | { problems: string[] } {
  const idea = files.find((f) => f.path === IDEA_JSON);
  if (!idea) return { problems: ['idea.json is missing'] };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(idea.bytes);
  } catch {
    return { problems: ['idea.json is not text in UTF-8'] };
  }
  const read = readIdeaJson(text);
  if (!read.card) return { problems: read.problems };
  const card = read.card;
  return {
    entry: {
      name,
      version: card.version,
      en: card.en,
      ...(card.de ? { de: card.de } : {}),
      files: files.map((f) => ({ path: f.path, sha256: sha256(f.bytes), size: f.bytes.byteLength })).sort((a, b) => fileOrder(a.path, b.path)),
    },
  };
}

const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** index.json as the product writes it: the ideas and the projects by name, each file by its path in the gallery, two spaces, a line end at the end. */
export function indexText(ideas: readonly IndexIdea[], projects: readonly IndexProject[] = []): string {
  const index: GalleryIndex = {
    format: GALLERY_INDEX_FORMAT,
    ideas: [...ideas]
      .sort(byName)
      .map((e) => ({ name: e.name, version: e.version, en: { title: e.en.title, description: e.en.description }, ...(e.de ? { de: { title: e.de.title, description: e.de.description } } : {}), files: e.files.map((f) => ({ path: ideaPath(e.name, f.path), sha256: f.sha256, size: f.size })) })),
    projects: [...projects].sort(byName).map(indexProjectJson),
  };
  return `${JSON.stringify(index, null, 2)}\n`;
}

// --- judging -----------------------------------------------------------------------------------

function problem(file: string, line: number | null, reason: LibraryFault, sentence: Sentence): LibraryProblem {
  return { file, line, reason, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

const PAGE_SENTENCES = {
  connects: () => say('gallery.problem.page.connects'),
  storage: () => say('gallery.problem.page.storage'),
  code: () => say('gallery.problem.page.code'),
  remote: () => say('gallery.problem.page.remote'),
  navigates: () => say('gallery.problem.page.navigates'),
  imports: () => say('gallery.problem.page.imports'),
  script_source: (host: string) => say('gallery.problem.page.script_source', { host }),
  unpinned: (address: string) => say('gallery.problem.page.unpinned', { address }),
  unhashed: (address: string) => say('gallery.problem.page.unhashed', { address }),
} as const;

export interface IdeaInput {
  name: string;
  /** The idea as the gallery's index describes it. */
  entry: IndexIdea;
  /** Its files as they came: those the index names, and nothing else. */
  files: readonly IdeaFile[];
  /** An idea of the product's own gallery: its licence must be Apache-2.0. */
  product?: boolean;
  /**
   * The projects of the idea's gallery by name: `ok` for one that passed, `failed` for one that did
   * not; a name that is not here the gallery does not have.
   */
  projects?: Readonly<Record<string, 'ok' | 'failed'>>;
  /** The steps the judgment may take (IDEA_STEP_BUDGET; tests give less). */
  budget?: number;
}

/**
 * Judges one idea: its files must be those its index entry names, hash for hash and size
 * for size, and text; idea.json must be one and say what the index says; the entry's files are
 * judged as an offer is (without an owner's data: readCopy and scanCopy, which
 * also refuse queries, an embed, a site and any script widget.json does not name), the page by the
 * page rules, and widget.json may not say where it was taken from. A project it names must be one of
 * its gallery's that passed (`projects`); with one, it may have jobs as an entry with a project may.
 * The texts of idea.json are searched for an address and a key as the files are. Work that grows
 * with the size of the idea.
 */
export function judgeIdea(input: IdeaInput): IdeaVerdict {
  const { name, entry } = input;
  const problems: LibraryProblem[] = [];
  const digest = ideaDigest(entry);
  const budget: StepBudget = { left: input.budget ?? IDEA_STEP_BUDGET };
  /** What is left when the budget ran out: the idea fails with that fault alone and nothing else of it is read. */
  const tooCostly = (): IdeaVerdict => ({
    name,
    version: entry.version,
    ok: false,
    problems: [problem('.', null, 'too_costly', say('gallery.problem.too_costly'))],
    card: null,
    files: [],
    ideaJson: '',
    example: null,
    hasScript: false,
    contacts: [],
    wantsSecrets: [],
    project: null,
    namedProject: null,
    size: 0,
    digest,
  });
  if (!IDEA_NAME_PATTERN.test(name) || name !== entry.name) problems.push(problem('.', null, 'name', say('gallery.problem.name', { name: name.slice(0, 60) })));
  const given = new Map<string, IdeaFile>();
  for (const file of input.files) {
    if (typeof file?.path !== 'string' || !(file.bytes instanceof Uint8Array)) continue;
    if (!given.has(file.path)) given.set(file.path, file);
  }
  for (const file of given.keys()) {
    if (!entry.files.some((f) => f.path === file)) problems.push(problem(file.slice(0, 200), null, 'index', say('gallery.problem.index', { problem: `it does not name ${file.slice(0, 60)}` })));
  }
  const texts = new Map<string, string>();
  for (const named of entry.files) {
    const file = given.get(named.path);
    if (!file) {
      problems.push(problem(named.path, null, 'missing', say('gallery.problem.missing_file')));
      continue;
    }
    // Hashed and decoded: twice its bytes.
    budget.left -= 2 * file.bytes.byteLength;
    if (budget.left < 0) return tooCostly();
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

  // idea.json: the card, and what the index says of it.
  const ideaJson = texts.get(IDEA_JSON) ?? '';
  let card: IdeaCard | null = null;
  if (!texts.has(IDEA_JSON)) {
    if (!problems.some((p) => p.file === IDEA_JSON)) problems.push(problem(IDEA_JSON, null, 'missing', say('gallery.problem.idea_json_missing')));
  } else {
    const read = readIdeaJson(ideaJson);
    for (const p of read.problems) problems.push(problem(IDEA_JSON, null, 'idea_json', say('gallery.problem.idea_json', { problem: p })));
    card = read.card;
    if (card && input.product && card.licence !== GALLERY_LICENCE) problems.push(problem(IDEA_JSON, null, 'licence', say('gallery.problem.licence', { licence: card.licence })));
    if (card) {
      if (card.version !== entry.version) problems.push(problem(IDEA_JSON, null, 'index', say('gallery.problem.index', { problem: `its version is ${entry.version}, and idea.json says ${card.version}` })));
      for (const lang of IDEA_LANGUAGES) {
        const a = lang === 'en' ? card.en : card.de;
        const b = entry[lang] ?? null;
        if ((a === null) !== (b === null) || (a && b && (a.title !== b.title || a.description !== b.description))) {
          problems.push(problem(IDEA_JSON, null, 'index', say('gallery.problem.index', { problem: `its ${lang === 'en' ? 'English' : 'German'} title and description are not those of idea.json` })));
        }
      }
    }
  }

  // The entry's files, as an offer's.
  const entryFiles: LibraryFile[] = [...texts].filter(([p]) => p !== IDEA_JSON).map(([p, content]) => ({ path: p, content }));
  // Read as an offer is, and searched for addresses and keys below: each about once more over its text.
  budget.left -= 2 * entryFiles.reduce((sum, f) => sum + f.content.length, 0) + 2 * ideaJson.length;
  if (budget.left < 0) return tooCostly();
  const projects = input.projects ?? {};
  const read = readCopy(entryFiles, [], name, (project) => ({
    kind: 'gallery',
    problem: !Object.hasOwn(projects, project)
      ? say('gallery.problem.project_missing', { name: project.slice(0, 40) })
      : projects[project] !== 'ok'
        ? say('gallery.problem.project_failed', { name: project.slice(0, 40) })
        : null,
  }));
  problems.push(...read.problems);
  if (read.manifest) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(texts.get('widget.json') ?? 'null');
    } catch {
      raw = null;
    }
    if (isObject(raw) && raw.from !== undefined) problems.push(problem('widget.json', null, 'from', say('gallery.problem.from')));
    if (card && (read.manifest.size.w !== card.size.w || read.manifest.size.h !== card.size.h)) {
      problems.push(problem(IDEA_JSON, null, 'idea_json', say('gallery.problem.idea_json', { problem: `"size" is ${card.size.w} by ${card.size.h}, and widget.json gives the tile ${read.manifest.size.w} by ${read.manifest.size.h}` })));
    }
  }
  // The page rules for its page, and what a page shared with everyone loads from elsewhere.
  const page = texts.get('index.html');
  if (page !== undefined) {
    const checked = checkPage(page, { pinned: true, budget });
    if (checked.exhausted) return tooCostly();
    for (const p of checked.problems) problems.push(problem('index.html', p.line, 'page', PAGE_SENTENCES[p.fault](p.host ?? '?')));
  }
  // An address or a key, in the files and in idea.json's texts.
  const scanned: LibraryFile[] = [...read.files, ...(texts.has(IDEA_JSON) ? [{ path: IDEA_JSON, content: ideaJson }] : [])];
  problems.push(...scanCopy(scanned, null, LIBRARY_LIMITS.copyBytes + GALLERY_LIMITS.ideaJsonBytes));

  const ordered = dedupe(orderedProblems(problems)).slice(0, PROBLEMS_KEPT);
  return {
    name,
    version: entry.version,
    ok: ordered.length === 0,
    problems: ordered,
    card,
    files: read.files,
    ideaJson,
    example: read.example,
    hasScript: read.hasScript,
    contacts: read.contacts,
    wantsSecrets: read.wantsSecrets,
    project: read.projectName,
    namedProject: (() => {
      const named = namedProject([...given.values()]);
      return named !== null && projectNameProblem(named) === null ? named : null;
    })(),
    size: read.size,
    digest,
  };
}

function dedupe(problems: LibraryProblem[]): LibraryProblem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const key = `${p.file}\u0000${p.line}\u0000${p.reason}\u0000${p.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// --- a gallery as a folder (the repository's check, the build's copy, a contribution) ---------

/** One fault as a line for a person at a terminal: `<folder>/<file>:<line>: <sentence>`. */
export function problemLine(folder: string, p: Pick<LibraryProblem, 'file' | 'line' | 'message'>): string {
  const where = p.file === '.' ? folder : `${folder}/${p.file}`;
  return `${where}${p.line === null ? '' : `:${p.line}`}: ${p.message}`;
}

/**
 * What an idea is told about its cover, from its page and its default size (widget.json's, else
 * idea.json's): warnings, which stop nothing.
 */
function ideaCoverWarnings(files: readonly IdeaFile[]): Pick<LibraryProblem, 'file' | 'line' | 'message'>[] {
  const text = (name: string) => {
    const file = files.find((f) => f.path === name);
    return file ? new TextDecoder().decode(file.bytes) : null;
  };
  const sizeOf = (name: string): { w: number; h: number } | null => {
    try {
      const value: unknown = JSON.parse(text(name) ?? 'null');
      const size = value && typeof value === 'object' ? (value as { size?: unknown }).size : null;
      return size && typeof size === 'object' ? (size as { w: number; h: number }) : null;
    } catch {
      return null;
    }
  };
  return coverWarnings(text('index.html'), sizeOf('widget.json') ?? sizeOf(IDEA_JSON));
}

/**
 * An idea's folder as files: regular files only, each within its limit. A folder, a link or anything
 * else in it, and a file too large to be read, is a fault; nothing of such a thing is read.
 */
function readIdeaFolder(dir: string): { files: IdeaFile[]; problems: LibraryProblem[] } {
  const files: IdeaFile[] = [];
  const problems: LibraryProblem[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files, problems: [problem('.', null, 'missing', say('gallery.problem.missing_file'))] };
  }
  for (const item of entries.sort((a, b) => fileOrder(a.name, b.name))) {
    const file = item.name;
    if (!item.isFile()) {
      problems.push(problem(file, null, item.isSymbolicLink() ? 'link' : 'not_allowed', say('gallery.problem.folder')));
      continue;
    }
    if (!isIdeaFilePath(file)) {
      problems.push(problem(file, null, 'not_allowed', say('gallery.problem.not_allowed')));
      continue;
    }
    const full = path.join(dir, file);
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) {
      problems.push(problem(file, null, 'not_allowed', say('gallery.problem.folder')));
      continue;
    }
    if (stat.size > readLimit(file)) {
      problems.push(problem(file, null, 'too_large', say('library.problem.too_large')));
      continue;
    }
    files.push({ path: file, bytes: new Uint8Array(fs.readFileSync(full)) });
  }
  return { files, problems };
}

/**
 * What is in the folders of a gallery's ideas, tiles/ and games/, each by name: the ideas' folders (every
 * folder and link there) and what else is there. A gallery without one of them, or without both, has none.
 */
function ideaFolders(dir: string): { ideas: { dir: IdeaDir; name: string }[]; loose: { dir: IdeaDir; name: string }[] } {
  const ideas: { dir: IdeaDir; name: string }[] = [];
  const loose: { dir: IdeaDir; name: string }[] = [];
  for (const top of IDEA_DIRS) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(dir, top), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) (e.isDirectory() || e.isSymbolicLink() ? ideas : loose).push({ dir: top, name: e.name });
  }
  return { ideas, loose };
}

/** What checking a gallery's folder gave: each idea's and project's verdict, every fault as a line, and the index of what passes. */
export interface FolderCheck {
  /** `dir`: the folder the idea is in, tiles/ or games/. */
  ideas: { dir: IdeaDir; name: string; verdict: IdeaVerdict | null; problems: string[] }[];
  projects: { name: string; verdict: ProjectVerdict | null; problems: string[] }[];
  /** Every fault, as lines: what fails the check. */
  faults: string[];
  /** What is wanted and not a fault (a card without German). */
  notes: string[];
  /** index.json of the ideas and projects that pass, as indexText writes it. */
  index: string;
}

/** The project a widget.json names, read as it is (any text); null for none. */
function namedProject(files: readonly IdeaFile[]): string | null {
  const file = files.find((f) => f.path === 'widget.json');
  if (!file) return null;
  try {
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.bytes)) as unknown;
    return isObject(raw) && typeof raw.project === 'string' ? raw.project : null;
  } catch {
    return null;
  }
}

/**
 * Checks every project and idea of a gallery's folder, in its projects/, tiles/ and games/, by the hub's own
 * judgments (judgeProject, judgeIdea), with each index entry made from its files as they are; for the
 * product's own gallery (`product`) as the hub judges that gallery's ideas (their licence
 * Apache-2.0), and a card without German is noted. An idea that names a project the folder does not
 * have, or one that failed, fails with it; a project no idea names is a fault. A folder in tiles/, games/ or
 * projects/ that is not a name, a link, and anything there that is not a folder are faults, and so is a
 * name that is in both tiles/ and games/. Each fault line names the file by its path in the folder. What
 * else is at the top of the folder is its owner's to check (gallery/shared.mjs). Only reads: nothing of
 * an idea or a project is run.
 */
export function checkGalleryFolder(dir: string, options: { product?: boolean } = {}): FolderCheck {
  const ideas: FolderCheck['ideas'] = [];
  const projects: FolderCheck['projects'] = [];
  const faults: string[] = [];
  const notes: string[] = [];
  const passed: IndexIdea[] = [];
  const passedProjects: IndexProject[] = [];
  const standings: Record<string, 'ok' | 'failed'> = {};

  for (const name of looseInProjects(dir)) faults.push(`${PROJECTS_DIR}/${name}: ${PROJECTS_DIR}/ holds only projects' folders, ${PROJECTS_DIR}/<name>/`);
  for (const name of projectFolders(dir)) {
    const where = `${PROJECTS_DIR}/${name}`;
    const full = path.join(dir, PROJECTS_DIR, name);
    const lines: string[] = [];
    if (fs.lstatSync(full).isSymbolicLink()) {
      lines.push(problemLine(where, { file: '.', line: null, message: say('gallery.problem.project_files').text }));
    } else {
      const read = readProjectFolder(full);
      for (const p of read.problems) lines.push(problemLine(where, p));
      const made = projectEntryOf(name, read.files);
      if ('problems' in made) {
        for (const p of made.problems) lines.push(problemLine(where, { file: '.', line: null, message: say('gallery.problem.project_json', { problem: p }).text }));
      } else {
        const verdict = judgeProject({ name, entry: made.entry, files: read.files });
        for (const p of verdict.problems) lines.push(problemLine(where, p));
        if (verdict.card && !verdict.card.purpose.de && options.product) notes.push(`${where}: project.json has no German purpose; the product's gallery wants both languages`);
        projects.push({ name, verdict, problems: lines });
        faults.push(...lines);
        standings[name] = lines.length === 0 ? 'ok' : 'failed';
        if (lines.length === 0) passedProjects.push(made.entry);
        continue;
      }
    }
    projects.push({ name, verdict: null, problems: lines });
    faults.push(...lines);
    standings[name] = 'failed';
  }

  const folders = ideaFolders(dir);
  for (const { dir: top, name } of folders.loose) faults.push(`${top}/${name}: ${top}/ holds only ideas' folders, ${top}/<name>/`);
  const named = new Set<string>();
  const inTiles = new Set(folders.ideas.filter((idea) => idea.dir === TILES_DIR).map((idea) => idea.name));
  for (const { dir: top, name } of folders.ideas) {
    const lines: string[] = [];
    const where = `${top}/${name}`;
    const full = path.join(dir, top, name);
    if (top === GAMES_DIR && inTiles.has(name)) lines.push(`${where}: ${TILES_DIR}/${name}/ is there too; an idea is in one of the two, since both are published as ${TILES_DIR}/${name}/`);
    const nameFault = IDEA_NAME_PATTERN.test(name) ? null : problemLine(where, { file: '.', line: null, message: say('gallery.problem.name', { name: name.slice(0, 60) }).text });
    if (nameFault) lines.push(nameFault);
    if (fs.lstatSync(full).isSymbolicLink()) {
      lines.push(problemLine(where, { file: '.', line: null, message: say('gallery.problem.folder').text }));
      ideas.push({ dir: top, name, verdict: null, problems: lines });
      faults.push(...lines);
      continue;
    }
    const read = readIdeaFolder(full);
    const project = namedProject(read.files);
    if (project !== null) named.add(project);
    for (const p of read.problems) lines.push(problemLine(where, p));
    const made = indexEntryOf(name, read.files);
    if ('problems' in made) {
      for (const p of made.problems) lines.push(problemLine(where, { file: IDEA_JSON, line: null, message: say('gallery.problem.idea_json', { problem: p }).text }));
      ideas.push({ dir: top, name, verdict: null, problems: lines });
      faults.push(...lines);
      continue;
    }
    const verdict = judgeIdea({ name, entry: made.entry, files: read.files, product: options.product === true, projects: standings });
    // judgeIdea names a wrong name itself.
    if (nameFault) lines.splice(lines.indexOf(nameFault), 1);
    for (const p of verdict.problems) lines.push(problemLine(where, p));
    if (options.product && verdict.card && !verdict.card.de) notes.push(`${where}: idea.json has no German title and description; the product's gallery wants both languages`);
    for (const w of ideaCoverWarnings(read.files)) notes.push(problemLine(where, w));
    ideas.push({ dir: top, name, verdict, problems: lines });
    faults.push(...lines);
    if (lines.length === 0) passed.push(made.entry);
  }
  // Nothing unused: a project is in a gallery for the tiles that name it.
  for (const project of projects) {
    if (named.has(project.name)) continue;
    const line = `${PROJECTS_DIR}/${project.name}: no tile names this project ("project": "${project.name}" in its widget.json); a gallery holds a project only for its tiles`;
    project.problems.push(line);
    faults.push(line);
  }
  const kept = passedProjects.filter((p) => named.has(p.name));
  return { ideas, projects, faults, notes, index: indexText(passed, kept) };
}

// --- a contribution --------------------------------------------------------

/** What the person typed for their contribution, checked by the route. */
interface ContributionTyped {
  name: string;
  version: number;
  credit: string | null;
  en: CardText;
  de: CardText | null;
  tags: string[];
}

/**
 * The folder of a contribution, as a gallery holds it: the entry's files exactly as the library holds
 * them (its page, its manifest, its example, its scripts), and idea.json from what the person typed,
 * under the product's licence, with the tile's size from widget.json.
 */
export function contributionFiles(entryFiles: readonly LibraryFile[], exampleText: string, typed: ContributionTyped, size: { w: number; h: number }): LibraryFile[] {
  const card: IdeaCard = { version: typed.version, size: { w: size.w, h: size.h }, tags: [...typed.tags], credit: typed.credit, licence: GALLERY_LICENCE, en: typed.en, de: typed.de };
  const files: LibraryFile[] = [{ path: IDEA_JSON, content: ideaJsonText(card) }];
  for (const file of entryFiles) if (file.path !== 'example.json' && ENTRY_FILE_PATTERN.test(file.path)) files.push({ path: file.path, content: file.content });
  files.push({ path: 'example.json', content: exampleText });
  return files.sort((a, b) => fileOrder(a.path, b.path));
}

/** A folder's files as an idea's input: their bytes, and the index entry made from them. */
export function ideaInputOf(name: string, files: readonly LibraryFile[]): { input: IdeaInput } | { problems: string[] } {
  const asBytes: IdeaFile[] = files.map((f) => ({ path: f.path, bytes: new TextEncoder().encode(f.content) }));
  const made = indexEntryOf(name, asBytes);
  return 'problems' in made ? made : { input: { name, entry: made.entry, files: asBytes } };
}

// --- in a worker ---------------------------------------------------------

/** What the hub hands a worker of kind `gallery`: an index's bytes to read, an idea or a project to judge. */
export type GalleryTask = { op: 'index'; bytes: Uint8Array } | { op: 'idea'; input: IdeaInput } | { op: 'project'; input: ProjectInput };

/** An index as a worker answers it: each idea and project checked, with its digest when it is one. */
export type IndexAnswer =
  | { ok: true; ideas: (IndexEntryCheck & { digest?: string })[]; projects: (IndexProjectCheck & { digest?: string })[] }
  | { ok: false; error: string };

export function galleryTask(task: GalleryTask): IndexAnswer | IdeaVerdict | ProjectVerdict {
  if (task.op === 'index') {
    const read = readIndex(task.bytes);
    if (!read.ok) return read;
    return {
      ok: true,
      ideas: read.ideas.map((idea) => (idea.ok ? { ...idea, digest: ideaDigest(idea.entry) } : idea)),
      projects: read.projects.map((project) => (project.ok ? { ...project, digest: projectDigest(project.entry) } : project)),
    };
  }
  if (task.op === 'project') return judgeProject(task.input);
  return judgeIdea(task.input);
}
