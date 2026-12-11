// What the hub refuses in an offer, and what it
// reads of a copy: its title and description, the hosts its scripts name (`contacts`), the secrets
// it declares (`wantsSecrets`), and the hash of all of it that the offer dialog shows (`shown`).
//
// A copy is code that one person's agent prepared and that every account of the server will see and
// may take into its workspace. Everything in it is hostile input, and so is the owner's stored data
// it is compared with, which the same person (and their builder) writes: these functions take any
// text, never throw on it, and do work that grows with the size of the copy plus the size of the
// data, never with their product, within a fixed budget. A copy that cannot be judged
// within it is refused with a fault that says so. A fault is never waved through; the copy is
// changed instead. The faults:
//
//   - a file that is not index.html, widget.json, example.json or a script widget.json names (at most
//     one refresh.* and one connect.*, and one job.* for an entry that goes with a project of
//     packages), a folder, a link, a file that is not text, one over 256 KB, or all of them over
//     512 KB (the runner says so, and the hub checks the names and sizes again);
//   - the value of one of the owner's secrets (the runner's, which redacted it before upload);
//   - a string value of 12 or more characters from the owner's stored data of that widget, and an
//     email address, also with HTML entities and the escapes of JSON and JavaScript resolved, without
//     regard to case, and with the full-width @;
//   - anything that looks like a key or a token: the hub's own patterns for what it keeps off a page
//     (shared/model-names.ts, looksPrivate), with the well-known shapes of keys besides;
//   - a widget.json the hub's own check refuses or warns about; queries and an embed; jobs, and a
//     project, unless the caller vouches for the project (below); a title or a description with a
//     control character or one that changes the direction of text; a script named by widget.json
//     that is not in the copy; index.html, widget.json or example.json missing, or example.json not JSON;
//   - an example.json with a top-level key `setup`: a take makes the example the tile's first data,
//     and the set-up card reads its steps from that key, so the taker's card would show steps as done
//     that nobody did.
//
// A tile that names a project (`"project"`) is an entry only when the project is, in the record of
// the person who offers it, a project of packages that is ready: only the caller can know that, and
// it says so with `projectOf`; without it, every project is refused. Such an entry may then have
// jobs, whose commands all name its one job.* script, and the hub keeps a copy of that record with
// it (`project`); nothing of the files decides it. An idea of a gallery names a project of the same
// gallery instead, judged on its own (gallery-project.ts): the caller says whether the gallery has
// one of that name that passed, and nothing of it goes with the copy.

import { createHash, randomBytes, randomFillSync } from 'node:crypto';
import { say, type Sentence } from './said.ts';
import type { ProjectStanding } from './projects.ts';
import {
  ENTRY_FILE_PATTERN,
  ENTRY_SCRIPT_PATTERN,
  LIBRARY_LIMITS,
  type EntryProjectPart,
  type LibraryFault,
  type LibraryFile,
  type LibraryProblem,
  type Problem,
  type WidgetManifest,
} from './shared/types.ts';
import { validateManifest } from './validate.ts';

/** The faults a runner may report: those only it can find, and those of the files it left out. */
const RUNNER_FAULTS = ['not_allowed', 'too_large', 'too_large_total', 'not_text', 'link', 'secret_value'] as const;
export type RunnerFault = (typeof RUNNER_FAULTS)[number];

export interface RunnerProblem {
  file: string;
  line: number | null;
  reason: RunnerFault;
  secret?: string;
}

/** At most this many faults are kept of one copy: enough to fix it by, and a bounded answer. */
export const PROBLEMS_KEPT = 100;
/** Strings of the owner's data that count. */
const DATA_STRING_MIN = 12;
/**
 * How many steps the search for the owner's data may take in all, for one
 * judgment: every look at a slot of its table, in filling it and in looking up (so a window that
 * has to go past others counts for each one it passes), every place a string could start, and the
 * hashing and comparing of text. A copy of the largest size takes about two steps a character, and
 * an ordinary string a handful. A copy and data made so that every string could start at thousands
 * of places use it up, and are refused for it.
 */
export const JUDGE_STEP_BUDGET = 4_000_000;
/** A file's name as a fault names it: at most this long, without control characters. */
const FILE_NAME_MAX = 200;

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/** C0 and C1 controls, DEL, the line and paragraph separators and every character that changes the direction of text. */
export const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const CONTROL_OR_BIDI_ALL = new RegExp(CONTROL_OR_BIDI.source, 'g');

const NAMED_ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** Such characters made visible (`\n`, `\r`, `\t`, else `\u00XX`), for the administrator's terminal and an agent's. */
export function visibleText(text: string): string {
  return text.replace(CONTROL_OR_BIDI_ALL, (c) => NAMED_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** The runner's faults of a copy, as it reported them, checked: anything else is dropped. */
export function runnerProblemsOf(raw: unknown): RunnerProblem[] {
  if (!Array.isArray(raw)) return [];
  const out: RunnerProblem[] = [];
  for (const item of raw.slice(0, PROBLEMS_KEPT)) {
    if (!item || typeof item !== 'object') continue;
    const { file, line, reason, secret } = item as Record<string, unknown>;
    if (typeof file !== 'string' || !(RUNNER_FAULTS as readonly unknown[]).includes(reason)) continue;
    const at = Number.isInteger(line) && (line as number) >= 1 && (line as number) <= 10_000_000 ? (line as number) : null;
    const name = cleanName(file);
    if (!name) continue;
    const problem: RunnerProblem = { file: name, line: at, reason: reason as RunnerFault };
    if (reason === 'secret_value' && typeof secret === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(secret)) problem.secret = secret;
    out.push(problem);
  }
  return out;
}

function cleanName(file: string): string {
  return file.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, FILE_NAME_MAX);
}

/** What the hub reads of a copy without looking into its text (cheap, and enough for `shown`). */
export interface ReadCopy {
  /** The copy's files that may be in an entry, in a fixed order: index.html, widget.json, example.json, the scripts. */
  files: LibraryFile[];
  manifest: WidgetManifest | null;
  /** example.json, parsed; null when it is missing or not JSON. */
  example: unknown;
  title: string;
  description: string;
  contacts: string[];
  wantsSecrets: string[];
  hasScript: boolean;
  /** The project of packages it goes with, a copy of the record `projectOf` gave; null for none. */
  project: EntryProjectPart | null;
  /** The name of the project the caller vouched for (a record's or a gallery's); null for none. */
  projectName: string | null;
  /** The UTF-8 bytes of the files. */
  size: number;
  shown: string;
  /** What is wrong with its files and its widget.json. */
  problems: LibraryProblem[];
}

/**
 * A project of a gallery, for an idea of the same gallery that names it: `problem` says why it may not
 * go with the idea (the gallery has none of that name, or it failed); null when it may.
 */
export interface GalleryProjectStanding {
  kind: 'gallery';
  problem: Sentence | null;
}

/** What the record of the person who offers says of a project, or a gallery of its own, by its name; see the top of this file. */
export type ProjectLookup = (name: string) => ProjectStanding | GalleryProjectStanding;

/** Everything the hub reads of a copy, and all its faults. */
export type JudgedCopy = ReadCopy;

const ORDER = ['index.html', 'widget.json', 'example.json'];
function fileOrder(a: { path: string }, b: { path: string }): number {
  const ra = ORDER.indexOf(a.path);
  const rb = ORDER.indexOf(b.path);
  if (ra !== rb) return (ra === -1 ? ORDER.length : ra) - (rb === -1 ? ORDER.length : rb);
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function problem(file: string, line: number | null, reason: LibraryFault, sentence: Sentence): LibraryProblem {
  return { file, line, reason, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

/** The runner's fault as the hub says it. */
function fromRunner(p: RunnerProblem): LibraryProblem {
  switch (p.reason) {
    case 'not_allowed':
      return problem(p.file, null, 'not_allowed', p.file.endsWith('/') ? say('library.problem.folder') : say('library.problem.not_allowed'));
    case 'too_large':
      return problem(p.file, null, 'too_large', say('library.problem.too_large'));
    case 'too_large_total':
      return problem(p.file, null, 'too_large_total', say('library.problem.too_large_total'));
    case 'not_text':
      return problem(p.file, null, 'not_text', say('library.problem.not_text'));
    case 'link':
      return problem(p.file, null, 'link', say('library.problem.link'));
    case 'secret_value':
      return problem(p.file, p.line, 'secret_value', say('library.problem.secret_value', { secret: p.secret ?? '?' }));
  }
}

/** The script a command names (`./refresh.mjs --x`): its file, when it is one of `kind` an offer may hold. */
function scriptOf(command: string, kind: 'refresh' | 'connect' | 'job'): string | null {
  const first = command.trim().split(/\s+/)[0] ?? '';
  const file = first.startsWith('./') ? first.slice(2) : first;
  return ENTRY_SCRIPT_PATTERN.test(file) && file.startsWith(`${kind}.`) ? file : null;
}

/**
 * Reads a copy: its files, its widget.json and what an offer may not have in them, without
 * looking into the text of its files. The work grows with the size of the copy.
 */
export function readCopy(given: readonly LibraryFile[], runnerProblems: readonly RunnerProblem[], fallbackTitle: string, projectOf?: ProjectLookup): ReadCopy {
  const problems: LibraryProblem[] = runnerProblems.map(fromRunner);
  const candidates: LibraryFile[] = [];
  const seen = new Set<string>();
  for (const file of given) {
    if (typeof file?.path !== 'string' || typeof file.content !== 'string') continue;
    const name = cleanName(file.path);
    if (seen.has(name)) continue;
    seen.add(name);
    if (!ENTRY_FILE_PATTERN.test(name)) {
      problems.push(problem(name, null, 'not_allowed', say('library.problem.not_allowed')));
      continue;
    }
    if (bytes(file.content) > LIBRARY_LIMITS.fileBytes) {
      problems.push(problem(name, null, 'too_large', say('library.problem.too_large')));
      continue;
    }
    candidates.push({ path: name, content: file.content });
  }

  // widget.json first: it says which scripts belong to the copy.
  const widgetJson = candidates.find((f) => f.path === 'widget.json');
  let manifest: WidgetManifest | null = null;
  const named = new Set<string>();
  let project: EntryProjectPart | null = null;
  let projectName: string | null = null;
  /** Whether jobs are judged rather than refused: a project was vouched for, or named of a gallery. */
  let jobsMay = false;
  if (widgetJson) {
    const parsed = parseJson(widgetJson.content);
    if ('error' in parsed) {
      problems.push(problem('widget.json', parsed.line, 'invalid_json', say('library.problem.invalid_json', { error: parsed.error })));
    } else {
      const raw = parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value) ? (parsed.value as Record<string, unknown>) : null;
      const found: Problem[] = [];
      manifest = validateManifest(parsed.value, 'widget.json', found);
      for (const p of found) {
        problems.push(problem('widget.json', null, 'widget_json', say('library.problem.widget_json', { problem: { text: p.message, said: p.messageSaid ?? null } })));
      }
      if (raw?.kind === 'site' || (raw && raw.site !== undefined)) problems.push(problem('widget.json', null, 'embed', say('library.problem.site')));
      else if (raw?.kind === 'embed' || (raw && raw.embed !== undefined)) problems.push(problem('widget.json', null, 'embed', say('library.problem.embed')));
      if (raw && raw.queries !== undefined) problems.push(problem('widget.json', null, 'queries', say('library.problem.queries')));
      // A project goes with an entry only as the caller vouches for it: a project of packages of the
      // record of the person who offers it, ready. Its name alone is never enough.
      if (raw && raw.project !== undefined) {
        const standing = projectOf && typeof raw.project === 'string' && manifest?.project === raw.project ? projectOf(raw.project) : null;
        if (!standing) problems.push(problem('widget.json', null, 'project', say('library.problem.project')));
        else if (standing.kind === 'gallery') {
          // Its jobs are judged as with any project: the project's own fault is the tile's fault.
          if (standing.problem) problems.push(problem('widget.json', null, 'project', standing.problem));
          else projectName = raw.project as string;
          jobsMay = true;
        } else if (standing.kind === 'none') problems.push(problem('widget.json', null, 'project', say('library.problem.project_unknown', { name: raw.project as string })));
        else if (standing.kind === 'repository') problems.push(problem('widget.json', null, 'project', say('library.problem.project_repository', { name: raw.project as string })));
        else if (!standing.ready) problems.push(problem('widget.json', null, 'project', say('library.problem.project_not_ready', { name: raw.project as string })));
        else {
          project = { ...standing.part, hosts: [...standing.part.hosts] };
          projectName = project.name;
          jobsMay = true;
        }
      }
      // Jobs only with such a project, all of them run by its one job.* script.
      if (raw && raw.jobs !== undefined) {
        if (!jobsMay) problems.push(problem('widget.json', null, 'jobs', say('library.problem.jobs')));
        else {
          const scripts = new Set<string>();
          for (const job of Object.values(manifest?.jobs ?? {})) {
            const script = scriptOf(job.command, 'job');
            if (script && candidates.some((f) => f.path === script)) scripts.add(script);
            else problems.push(problem('widget.json', null, 'script_missing', say('library.problem.script_missing', { command: job.command.slice(0, 120) })));
          }
          if (scripts.size > 1) problems.push(problem('widget.json', null, 'jobs', say('library.problem.jobs_one_script')));
          else for (const script of scripts) named.add(script);
        }
      }
      // A title or a description that would print as something else.
      for (const field of ['title', 'description'] as const) {
        const value = raw?.[field];
        if (typeof value === 'string' && CONTROL_OR_BIDI.test(value)) problems.push(problem('widget.json', null, 'control_characters', say(`library.problem.control_characters.${field}`)));
      }
      for (const [kind, command] of [['refresh', manifest?.refresh?.command], ['connect', manifest?.connect?.command]] as const) {
        if (command === undefined) continue;
        const script = scriptOf(command, kind);
        if (script && candidates.some((f) => f.path === script)) named.add(script);
        else problems.push(problem('widget.json', null, 'script_missing', say('library.problem.script_missing', { command: command.slice(0, 120) })));
      }
    }
  }
  // Exactly the page, the manifest, the example and the scripts widget.json names.
  const files: LibraryFile[] = [];
  for (const file of candidates) {
    if (ENTRY_SCRIPT_PATTERN.test(file.path) && !named.has(file.path)) {
      problems.push(problem(file.path, null, 'not_allowed', say('library.problem.not_named')));
      continue;
    }
    files.push(file);
  }
  files.sort(fileOrder);
  const size = files.reduce((sum, f) => sum + bytes(f.content), 0);
  if (size > LIBRARY_LIMITS.copyBytes && !problems.some((p) => p.reason === 'too_large_total')) {
    problems.push(problem('.', null, 'too_large_total', say('library.problem.too_large_total')));
  }
  const byName = new Map(files.map((f) => [f.path, f]));
  if (!byName.has('index.html') && !problems.some((p) => p.file === 'index.html')) problems.push(problem('index.html', null, 'missing', say('library.problem.missing_index')));
  if (!widgetJson && !problems.some((p) => p.file === 'widget.json')) problems.push(problem('widget.json', null, 'missing', say('library.problem.missing_widget_json')));
  const exampleJson = byName.get('example.json');
  if (!exampleJson && !problems.some((p) => p.file === 'example.json')) problems.push(problem('example.json', null, 'missing', say('library.problem.missing_example')));
  let example: unknown = null;
  if (exampleJson) {
    const parsed = parseJson(exampleJson.content);
    if ('error' in parsed) problems.push(problem('example.json', parsed.line, 'invalid_json', say('library.problem.invalid_json', { error: parsed.error })));
    else example = parsed.value;
    if (example !== null && typeof example === 'object' && !Array.isArray(example) && Object.hasOwn(example, 'setup')) {
      const at = /"setup"\s*:/.exec(exampleJson.content);
      problems.push(problem('example.json', at ? lineAt(exampleJson.content, at.index) : null, 'example_setup', say('library.problem.example_setup')));
    }
  }

  const title = (manifest?.title ?? '').trim() || fallbackTitle;
  const description = manifest?.description?.trim() ?? '';
  const scripts = files.filter((f) => ENTRY_SCRIPT_PATTERN.test(f.path));
  const contacts = contactsOf(scripts.map((f) => f.content));
  const jobSecrets = projectName !== null ? Object.values(manifest?.jobs ?? {}).flatMap((j) => j.secrets ?? []) : [];
  const wantsSecrets = [...new Set([...(manifest?.refresh?.secrets ?? []), ...(manifest?.connect?.secrets ?? []), ...jobSecrets])].sort();
  const hasScript = scripts.length > 0;
  const shown = shownHash({ files, title, description, contacts, wantsSecrets, hasScript, project });
  return { files, manifest, example, title, description, contacts, wantsSecrets, hasScript, project, projectName, size, shown, problems };
}

/**
 * The faults inside the text of a copy's files: an address, a key or a token, the owner's own data.
 * Each file is searched as it is written and, when it has entities or
 * escapes, also as they resolve; a fault names the line of the file it stands on. The work grows
 * with the size of the files plus the size of the data, within JUDGE_STEP_BUDGET; a copy too large
 * to be offered is not looked into.
 */
export function scanCopy(files: readonly LibraryFile[], ownerData: unknown, maxBytes: number = LIBRARY_LIMITS.copyBytes): LibraryProblem[] {
  const problems: LibraryProblem[] = [];
  // A published widget is scanned with a snapshot's larger sizes and no owner's data.
  if (files.reduce((sum, f) => sum + bytes(f.content), 0) > maxBytes) return problems;
  // Every text that is searched: the file as written, and as resolved when that is another text.
  const texts: { file: number; text: string; lower: string; lineOf: (at: number) => number }[] = [];
  files.forEach((file, i) => {
    const lineOf = lineFinder(file.content);
    const d = decode(file.content);
    if (d.origin) {
      texts.push({ file: i, text: file.content, lower: lowered(file.content), lineOf });
      const origin = d.origin;
      texts.push({ file: i, text: d.text, lower: d.lower, lineOf: (at) => lineOf(at < origin.length ? origin[at]! : file.content.length) });
    } else texts.push({ file: i, text: d.text, lower: d.lower, lineOf });
  });
  for (const t of texts) {
    const path = files[t.file]!.path;
    for (const at of emailOffsets(t.text)) problems.push(problem(path, t.lineOf(at), 'email', say('library.problem.email')));
    for (const line of keyLines(t.text, path === 'index.html', t.lineOf)) problems.push(problem(path, line, 'looks_like_key', say('library.problem.looks_like_key')));
  }
  const found = searchOwnerData(texts.map((t) => t.lower), dataStrings(ownerData));
  for (const [k, at] of found.matches) problems.push(problem(files[texts[k]!.file]!.path, texts[k]!.lineOf(at), 'owner_data', say('library.problem.owner_data')));
  if (found.exhausted) problems.push(problem('.', null, 'too_costly', say('library.problem.too_costly')));
  return dedupe(problems);
}

function dedupe(problems: LibraryProblem[]): LibraryProblem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const key = `${p.file}\u0000${p.line}\u0000${p.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The faults of a copy in order, at most PROBLEMS_KEPT. */
export function orderedProblems(problems: readonly LibraryProblem[]): LibraryProblem[] {
  return [...problems].sort((a, b) => fileOrder({ path: a.file }, { path: b.file }) || (a.line ?? 0) - (b.line ?? 0)).slice(0, PROBLEMS_KEPT);
}

/**
 * Judges a copy: the files the runner uploaded (or a builder's run sent for `--check`), the faults
 * the runner found, and the owner's stored data of that widget (null when none). `fallbackTitle`
 * is the widget's name, for a copy whose widget.json gives none. `scanned` is a scan of the same
 * files and data made earlier, else the files are scanned now.
 */
export function judgeCopy(given: readonly LibraryFile[], runnerProblems: readonly RunnerProblem[], ownerData: unknown, fallbackTitle: string, scanned?: readonly LibraryProblem[]): JudgedCopy {
  const read = readCopy(given, runnerProblems, fallbackTitle);
  const content = scanned ?? scanCopy(read.files, ownerData);
  return { ...read, problems: orderedProblems([...read.problems, ...content]) };
}

/**
 * The hash the offer dialog shows and an offer sends back: of every file and of what the hub read of
 * them, and of the project part that goes with it, when one does.
 */
export function shownHash(copy: { files: readonly LibraryFile[]; title: string; description: string; contacts: readonly string[]; wantsSecrets: readonly string[]; hasScript: boolean; project?: EntryProjectPart | null }): string {
  const body = JSON.stringify({
    files: copy.files.map((f) => [f.path, f.content]),
    title: copy.title,
    description: copy.description,
    contacts: copy.contacts,
    wantsSecrets: copy.wantsSecrets,
    hasScript: copy.hasScript,
    ...(copy.project ? { project: [copy.project.name, copy.project.package, copy.project.lockSha256, copy.project.hosts, copy.project.purpose] } : {}),
  });
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

/** A hash of what a scan depends on: the files (as `shown` covers them) and the owner's data, by its version. */
export function scanKey(files: readonly LibraryFile[], dataVersion: string | null): string {
  const hash = createHash('sha256');
  for (const f of files) hash.update(`${f.path}\u0000${f.content}\u0000`);
  hash.update(`data\u0000${dataVersion ?? 'none'}`);
  return hash.digest('hex');
}

function parseJson(text: string): { value: unknown } | { error: string; line: number | null } {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    const message = (error as Error).message.slice(0, 200);
    // Node names the position: "at position 42" or "(line 3 column 5)".
    const lineMatch = /line (\d+)/.exec(message);
    const position = /position (\d+)/.exec(message);
    const line = lineMatch ? Number(lineMatch[1]) : position ? lineFinder(text)(Number(position[1])) : null;
    return { error: message, line };
  }
}

/** The 1-based line of a character of `text`. */
export function lineAt(text: string, index: number): number {
  return lineFinder(text)(index);
}

/** The 1-based line of any character of `text`, by the offsets of its line ends (made once per text). */
function lineFinder(text: string): (index: number) => number {
  const ends: number[] = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) ends.push(i);
  return (index) => {
    // How many line ends lie before `index`.
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid]! < index) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

/** Each line (once) on which `pattern` matches, in order; `accept` may refuse a match; `lineOf` gives a match's line. */
function linesWith(text: string, pattern: RegExp, accept: (match: RegExpExecArray) => boolean = () => true, lineOf: (index: number) => number = lineFinder(text)): number[] {
  const lines = new Set<number>();
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = re.exec(text)) && count < 10_000) {
    count++;
    if (match[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    if (accept(match)) lines.add(lineOf(match.index));
    if (lines.size >= PROBLEMS_KEPT) break;
  }
  return [...lines];
}

// --- the text as a reader would take it -------------------------------------------------

/** The entities of HTML that a person might write instead of a character. */
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.', hyphen: '-', dash: '-', lowbar: '_', num: '#',
  excl: '!', colon: ':', semi: ';', comma: ',', sol: '/', bsol: '\\', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lcub: '{', rcub: '}', plus: '+',
  equals: '=', percnt: '%', dollar: '$', ast: '*', grave: '`', verbar: '|', tilde: '~', hat: '^', middot: '·', ndash: '–', mdash: '—', hellip: '…',
  szlig: 'ß', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ccedil: 'ç',
  euro: '€', deg: '°', times: '×', shy: '',
};

/** `&#64;`, `&#x40;`, also without the `;` and with leading zeros. */
const NUMERIC_REFERENCE = /&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/y;
/** A CSS escape of two to six hexadecimal digits and the one space, tab or line end that may end it. */
const CSS_ESCAPE = /\\([0-9a-fA-F]{2,6})(?:\r\n|[ \t\n\r\f])?/y;
const SIMPLE_ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\u0000' };

/** A code unit lower-cased on its own, or kept when lower-casing would change its length. */
const lowerCache = new Map<number, number>();
function lowerUnit(code: number): number {
  if (code < 128) return code >= 65 && code <= 90 ? code + 32 : code;
  let lower = lowerCache.get(code);
  if (lower === undefined) {
    const l = String.fromCharCode(code).toLowerCase();
    lower = l.length === 1 ? l.charCodeAt(0) : code;
    lowerCache.set(code, lower);
  }
  return lower;
}

/** A text with its entities and escapes resolved, and where each of its characters came from. */
interface Decoded {
  text: string;
  /** The same, lower-cased code unit by code unit, the full-width @ as @. */
  lower: string;
  /** For each code unit of `text`, its offset in the original; null when they are the same text. */
  origin: Int32Array | null;
}

/** Code units as a string, in pieces: String.fromCharCode takes a bounded number of arguments. */
function unitsText(units: Uint16Array, length: number): string {
  let out = '';
  for (let k = 0; k < length; k += 8192) out += String.fromCharCode(...units.subarray(k, Math.min(length, k + 8192)));
  return out;
}

/** Lower-cased code unit by code unit (the length stays), the full-width @ as @. */
function lowered(text: string): string {
  // ASCII alone lower-cases without changing the length, and fast.
  if (!/[^\u0000-\u007f]/.test(text)) return text.toLowerCase();
  const units = new Uint16Array(text.length);
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    units[k] = c === 0xff20 ? 0x40 : lowerUnit(c);
  }
  return unitsText(units, units.length);
}

/**
 * Resolves `&…;` entities (named, decimal, hex), the escapes of JSON and JavaScript (`\\uXXXX`,
 * `\\u{…}`, `\\xHH`, `\\n`, `\\"` and the like) and the full-width @, in one pass that keeps where every
 * character came from; then the entities once more in what that made (`"\\u0026#64;"` is
 * `&#64;` in the string, which innerHTML shows as @). The text never grows: every escape is longer
 * than what it stands for.
 */
function decode(source: string): Decoded {
  if (!/[&\\\uff20]/.test(source)) return { text: source, lower: lowered(source), origin: null };
  const n = source.length;
  const units = new Uint16Array(n);
  const origin = new Int32Array(n);
  let length = 0;
  const push = (text: string, from: number) => {
    for (let k = 0; k < text.length; k++) {
      units[length] = text.charCodeAt(k);
      origin[length++] = from;
    }
  };
  let i = 0;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 0x26 /* & */) {
      // A numeric reference as a browser reads it: its digits, then a `;` or not; a named one with its `;`.
      const entity = entityAt(source, i);
      if (entity) {
        push(entity.text, i);
        i += entity.length;
        continue;
      }
    } else if (c === 0x5c /* \\ */ && i + 1 < n) {
      const next = source[i + 1]!;
      let m: RegExpExecArray | null;
      if (next === 'u' && (m = /^\\u([0-9a-fA-F]{4})/.exec(source.slice(i, i + 6)))) {
        push(String.fromCharCode(Number.parseInt(m[1]!, 16)), i);
        i += 6;
        continue;
      }
      if (next === 'u' && (m = /^\\u\{([0-9a-fA-F]{1,6})\}/.exec(source.slice(i, i + 10)))) {
        const cp = Number.parseInt(m[1]!, 16);
        if (cp <= 0x10ffff) {
          push(String.fromCodePoint(cp), i);
          i += m[0].length;
          continue;
        }
      }
      if (next === 'x' && (m = /^\\x([0-9a-fA-F]{2})/.exec(source.slice(i, i + 4)))) {
        push(String.fromCharCode(Number.parseInt(m[1]!, 16)), i);
        i += 4;
        continue;
      }
      // A CSS escape: two to six hexadecimal digits, and one space after them that belongs to it
      // (`\\40 ` is @). One digit stays JavaScript's (`\\b`, `\\f`, `\\0`).
      CSS_ESCAPE.lastIndex = i;
      if ((m = CSS_ESCAPE.exec(source))) {
        const cp = Number.parseInt(m[1]!, 16);
        if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          push(String.fromCodePoint(cp), i);
          i += m[0].length;
          continue;
        }
      }
      push(Object.hasOwn(SIMPLE_ESCAPES, next) ? SIMPLE_ESCAPES[next]! : next, i);
      i += 2;
      continue;
    } else if (c === 0xff20 /* full-width @ */) {
      push('@', i);
      i++;
      continue;
    }
    units[length] = c;
    origin[length++] = i;
    i++;
  }
  const once = unitsText(units, length);
  const text = once.includes('&') ? entitiesAgain(once, units, origin, length) : once;
  return { text, lower: lowered(text), origin: origin.subarray(0, text.length) };
}

/** An entity of HTML at `at` of `text`, as decode reads it: what it stands for and how long it is, or null. */
function entityAt(text: string, at: number): { text: string; length: number } | null {
  NUMERIC_REFERENCE.lastIndex = at;
  const numeric = NUMERIC_REFERENCE.exec(text);
  if (numeric) {
    const cp = numeric[1] !== undefined ? Number.parseInt(numeric[1], 16) : Number.parseInt(numeric[2]!, 10);
    if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) return { text: String.fromCodePoint(cp), length: numeric[0].length };
  }
  const named = /^&([A-Za-z]{2,8});/.exec(text.slice(at, at + 11));
  return named && Object.hasOwn(ENTITIES, named[1]!) ? { text: ENTITIES[named[1]!]!, length: named[0].length } : null;
}

/**
 * The second pass of decode: the entities of `text` (the first pass's result, in `units`, with
 * `origin`) resolved in place, each character keeping the place in the file of the first character
 * of what it came from. Only entities: an escape that the first pass made is a character of the
 * string, not code.
 */
function entitiesAgain(text: string, units: Uint16Array, origin: Int32Array, length: number): string {
  let out = 0;
  let i = 0;
  while (i < length) {
    if (units[i] === 0x26 /* & */) {
      const entity = entityAt(text, i);
      if (entity) {
        const from = origin[i]!;
        for (let k = 0; k < entity.text.length; k++) {
          units[out] = entity.text.charCodeAt(k);
          origin[out++] = from;
        }
        i += entity.length;
        continue;
      }
    }
    units[out] = units[i]!;
    origin[out++] = origin[i]!;
    i++;
  }
  return unitsText(units, out);
}

/** A data string as the text is compared: lower-cased code unit by code unit, the full-width @ as @. */
const normalize = lowered;

// --- an email address --------------------------------------------------------------------------

const LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const DOMAIN_CHAR = /[A-Za-z0-9.-]/;
/** A domain with a top level of letters; a package's version on a CDN (`chart.js@4.4.1`) has none. */
const DOMAIN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;

/**
 * Where an email address starts in a (decoded) text: a local part, `@`, a domain with a top level of
 * letters, not followed by a `/` (`npm/x@1.2.3-beta.ab/dist`). Found from each `@` outwards, at most
 * 64 characters to the left and 253 to the right, so that a long run of letters cannot make it slow.
 */
function emailOffsets(text: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf('@'); at !== -1 && found.length < PROBLEMS_KEPT; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > 0 && at - start < 64 && LOCAL_CHAR.test(text[start - 1]!)) start--;
    if (start === at) continue;
    let end = at + 1;
    while (end < text.length && end - at <= 253 && DOMAIN_CHAR.test(text[end]!)) end++;
    let domain = text.slice(at + 1, end);
    // A full stop at the end is the sentence's, not the domain's.
    while (domain.endsWith('.') || domain.endsWith('-')) domain = domain.slice(0, -1);
    const after = text[at + 1 + domain.length] ?? '';
    if (!DOMAIN.test(domain) || after === '/') continue;
    found.push(start);
  }
  return found;
}

// --- a key or a token --------------------------------------------------------------------------

/** Shapes of keys and tokens that are not ordinary code. */
const KEY_SHAPES: readonly RegExp[] = [
  // The hub's own (shared/model-names.ts, looksPrivate): a typical key prefix.
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
];
/** The hub's own (looksPrivate): a long run of letters and digits with both in it, such as a token. */
const LONG_RUN = /[A-Za-z0-9_\-+=]{32,}/;
/** A picture or a font as a `data:` address in base64 (a widget's page may hold them): no key, though it looks like a long run. */
const DATA_PICTURE = /data:(?:image|font)\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*;base64,[A-Za-z0-9+/=]*/gi;
/**
 * A `<script>` tag on one line, of index.html: its `integrity` hash is no key. A tag holds
 * no `<`, so that a text of many `<script` without an end is passed in one go, not once for each.
 */
const SCRIPT_TAG = /<script\b[^<>\n]*>/gi;
const INTEGRITY = /\bintegrity\s*=\s*(?:"[^"\n>]*"|'[^'\n>]*')/gi;

/** The lines of a text with something like a key; `lineOf` gives the line of an offset of `text` (of the file, for a resolved text). */
function keyLines(text: string, isPage: boolean, lineOf: (index: number) => number = lineFinder(text)): number[] {
  // The parts that are no key are blanked out, keeping every character where it is.
  const blank = (whole: string) => whole.replace(/[^\n]/g, ' ');
  let masked = text.replace(DATA_PICTURE, blank);
  if (isPage) masked = masked.replace(SCRIPT_TAG, (tag) => tag.replace(INTEGRITY, blank));
  const lines = new Set<number>();
  for (const shape of KEY_SHAPES) for (const line of linesWith(masked, shape, undefined, lineOf)) lines.add(line);
  for (const line of linesWith(masked, LONG_RUN, (match) => /\d/.test(match[0]) && /[a-z]/i.test(match[0]), lineOf)) lines.add(line);
  return [...lines].sort((a, b) => a - b);
}

// --- the owner's own data ---------------------------------------------------------------------

/** Every distinct string value of 12 characters or more in the owner's data of the widget (its stored data is at most 1 MB). */
export function dataStrings(data: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown, depth: number): void => {
    if (depth > 64) return;
    if (typeof value === 'string') {
      if (value.length >= DATA_STRING_MIN) found.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) walk(item, depth + 1);
    }
  };
  walk(data, 0);
  return [...found];
}

const WINDOW = DATA_STRING_MIN;
/** The base of the hashes, chosen anew for every start of the hub, so that nobody can choose texts whose hashes meet. */
const BASE = (randomBytes(4).readUInt32LE(0) | 1) >>> 0;
/**
 * What each code unit counts in a hash: a random number per code unit, also chosen anew at every
 * start. With the code units themselves, a text of characters that are all multiples of
 * 2^14 had hashes that were all multiples of 2^14 too, whatever the base.
 */
const UNIT_VALUES = new Uint32Array(65536);
randomFillSync(UNIT_VALUES);
const SEPARATOR = '\uffff';

/** What the search for the owner's data found, and what it spent of its budget. */
interface OwnerDataSearch {
  /** For each match the index of its text and the offset in it. */
  matches: [number, number][];
  /** The budget ran out before every string was looked for. */
  exhausted: boolean;
  steps: number;
}

/**
 * Where strings of the owner's data stand in the texts (lower-cased, as `lowered` makes them): for
 * each match the index of its text and the offset in it. In time that grows with the texts plus the
 * data: one rolling hash of the texts, one table of their windows of 12
 * characters, and for every string only the places where the rarest of its 12-character pieces
 * stands, each looked at by a comparison of hashes. A string with a piece that is nowhere in the
 * texts is passed at once. Every step counts against `budget` (JUDGE_STEP_BUDGET): when it runs out,
 * the search stops and says so.
 */
export function searchOwnerData(texts: readonly string[], strings: readonly string[], budget: number = JUDGE_STEP_BUDGET): OwnerDataSearch {
  const matches: [number, number][] = [];
  const allowed = budget;
  const done = (exhausted: boolean): OwnerDataSearch => ({ matches, exhausted, steps: allowed - budget });
  if (strings.length === 0) return done(false);
  const starts: number[] = [];
  let all = '';
  for (const text of texts) {
    starts.push(all.length);
    all += text + SEPARATOR;
  }
  const n = all.length;
  if (n < WINDOW) return done(false);
  budget -= Math.ceil(n / 64);

  // Prefix hashes, and the powers up to the longest string that could stand in the texts, modulo 2^32.
  const prefix = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = (Math.imul(prefix[i]!, BASE) + UNIT_VALUES[all.charCodeAt(i)]!) >>> 0;
  let longest = WINDOW;
  for (const value of strings) if (value.length <= n && value.length > longest) longest = value.length;
  const pow = new Uint32Array(longest + 1);
  pow[0] = 1;
  for (let i = 1; i <= longest; i++) pow[i] = Math.imul(pow[i - 1]!, BASE) >>> 0;
  const span = (at: number, length: number) => (prefix[at + length]! - Math.imul(prefix[at]!, pow[length]!)) >>> 0;

  // An open table of every window of 12: its hash, the last place it stands, how often; `next` chains
  // the places. A slot is the high bits of the hash times an odd constant, which every bit of the
  // hash reaches; every slot looked at is a step.
  let bits = 1;
  while (1 << bits < 2 * n) bits++;
  const size = 1 << bits;
  const mask = size - 1;
  const shift = 32 - bits;
  const keys = new Uint32Array(size);
  const heads = new Int32Array(size).fill(-1);
  const counts = new Int32Array(size);
  const next = new Int32Array(n);
  const slotOf = (hash: number): number => {
    let slot = Math.imul(hash, 0x9e3779b1) >>> shift;
    budget--;
    while (heads[slot] !== -1 && keys[slot] !== hash) {
      slot = (slot + 1) & mask;
      budget--;
    }
    return slot;
  };
  for (let i = 0; i + WINDOW <= n; i++) {
    const hash = span(i, WINDOW);
    const slot = slotOf(hash);
    if (heads[slot] === -1) keys[slot] = hash;
    next[i] = heads[slot]!;
    heads[slot] = i;
    counts[slot]! += 1;
    if (budget < 0) return done(true);
  }

  let own = new Uint32Array(Math.min(longest, n) + 1);
  for (const original of strings) {
    if (matches.length >= PROBLEMS_KEPT) break;
    const length = original.length;
    if (length < WINDOW || length > n) continue;
    budget -= Math.ceil(length / 64);
    if (own.length < length + 1) own = new Uint32Array(length + 1);
    // Hashed as the texts are compared: lower-cased code unit by code unit, the full-width @ as @.
    let separator = false;
    for (let k = 0; k < length; k++) {
      const c = original.charCodeAt(k);
      if (c === 0xffff) separator = true;
      own[k + 1] = (Math.imul(own[k]!, BASE) + UNIT_VALUES[c === 0xff20 ? 0x40 : lowerUnit(c)]!) >>> 0;
    }
    if (separator) continue;
    const whole = own[length]!;
    // Every piece of 12 at offsets 0, 12, 24 … and the last one must stand somewhere; the rarest gives the places.
    let rarest = -1;
    let rarestAt = 0;
    let missing = false;
    for (let offset = 0; ; offset = Math.min(offset + WINDOW, length - WINDOW)) {
      const piece = (own[offset + WINDOW]! - Math.imul(own[offset]!, pow[WINDOW]!)) >>> 0;
      const slot = slotOf(piece);
      if (heads[slot] === -1) {
        missing = true;
        break;
      }
      if (rarest === -1 || counts[slot]! < counts[rarest]!) {
        rarest = slot;
        rarestAt = offset;
      }
      if (offset === length - WINDOW) break;
    }
    if (budget < 0) return done(true);
    if (missing) continue;
    for (let q = heads[rarest]!; q !== -1; q = next[q]!) {
      if (--budget < 0) return done(true);
      const at = q - rarestAt;
      if (at < 0 || at + length > n || span(at, length) !== whole) continue;
      budget -= Math.ceil(length / 16);
      if (!all.startsWith(normalize(original), at)) continue;
      const text = fileOf(starts, at);
      matches.push([text, at - starts[text]!]);
      break;
    }
    if (budget < 0) return done(true);
  }
  return done(false);
}

/** Which of the texts, by where each starts in their joined text, holds the offset `at`. */
function fileOf(starts: readonly number[], at: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// --- what the scripts contact ----------------------------------------------------------------

/** The hosts the scripts name in an address (http, https, ws, wss), lower-case, sorted, at most 20. */
export function contactsOf(scripts: readonly string[]): string[] {
  const hosts = new Set<string>();
  for (const text of scripts) {
    for (const match of text.matchAll(/\b(?:https?|wss?):\/\/(?:[^\s/@"'`]{0,64}@)?(\[[0-9a-f:.]{2,45}\]|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)/gi)) {
      const host = (match[1] ?? '').toLowerCase().replace(/\.$/, '');
      if (host) hosts.add(host);
      if (hosts.size >= 20) break;
    }
  }
  return [...hosts].sort();
}
