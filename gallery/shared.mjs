#!/usr/bin/env node
// The product's gallery of shared ideas, from the command line. A gallery's folder holds its ideas
// in tiles/<name>/, the projects of packages they name in projects/<name>/ and, at its top, nothing
// else but its own files (GALLERY_OWN). The gallery's repository keeps its games apart, in
// games/<name>/; index and pull put them in tiles/ with the others, which is all a hub reads. It judges ideas and projects with the hub's own code
// (hub/src/gallery-idea.ts and gallery-project.ts, imported as they are), so that what it passes a
// hub lists and what a hub would leave out it fails. It only reads and parses their files: nothing
// of them is ever run. It has no network code: every path is a folder here.
//
//   node gallery/shared.mjs check                       the copy in gallery/shared: every idea, its
//                                                       index.json current, its source.json well formed;
//                                                       and a note for each starter's cover that wants a look
//   node gallery/shared.mjs check --dir <folder>        a checkout of the gallery's repository (or a
//                                                       proposed change to it): every idea, nothing at
//                                                       its top but the repository's own, and no
//                                                       index.json, which is made when it is published
//   node gallery/shared.mjs check --dir <folder> --published
//                                                       a published gallery: its index.json current
//   node gallery/shared.mjs index <folder> [--out <folder>]
//                                                       checks the ideas and projects and writes
//                                                       index.json; with --out, they and index.json go there
//   node gallery/shared.mjs pull <checkout> [--into <folder>] [--repository <address>]
//                                                       renews the copy (gallery/shared) from a clean
//                                                       checkout of the gallery's repository at its
//                                                       commit: checks it, replaces the ideas and
//                                                       projects, writes index.json and source.json
//
// `pnpm gallery:check`, `pnpm gallery:index` and `pnpm gallery:pull` run these. Exit 0 when all is
// well, 1 on a fault (each on a line of its own), 2 on a wrong call.
//
// An idea may bring instructions for the assistant, tiles/<name>/playbook.md (judged by the form of a
// playbook, rules/playbook.ts; anywhere else it is a fault like any unknown file). check prints a
// GitHub notice (`::notice file=...::`) for every idea with one: the assistant of everyone who takes the
// tile follows it, so it is read as instructions, and the names in backticks that look like commands
// are listed, since nothing here opens a package to see whether its project has them.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGalleryFolder, GAMES_DIR, INDEX_JSON, SOURCE_JSON, TILES_DIR } from '../hub/src/gallery-idea.ts';
import { PLAYBOOK_FILE } from '../hub/src/shared/types.ts';
import { PROJECTS_DIR } from '../hub/src/gallery-project.ts';
import { coverWarnings } from '../hub/src/cover-check.ts';
import { listStarters, loadStarter, renderStarter } from './render.mjs';

export const GALLERY_DIR = path.dirname(fileURLToPath(import.meta.url));
/** The copy of the product's gallery that every build carries. */
export const SHARED_DIR = path.join(GALLERY_DIR, 'shared');

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * What a gallery's folder may hold at its top beside tiles/ and projects/: the repository's own files, and what
 * starts with a dot (.git, .github, .nojekyll). The repository has games/ there too, a published gallery
 * index.json, and the product's copy index.json and source.json.
 */
export const GALLERY_OWN = ['README.md', 'LICENSE'];
const BESIDE = { checkout: [GAMES_DIR, INDEX_JSON], published: [INDEX_JSON], copy: [INDEX_JSON, SOURCE_JSON], publish: [GAMES_DIR, INDEX_JSON, SOURCE_JSON] };

/** What is at the top of a gallery's folder that is not its own: each a fault that says where an idea belongs. */
export function topFaults(dir, mode) {
  const own = new Set([TILES_DIR, PROJECTS_DIR, ...GALLERY_OWN, ...BESIDE[mode]]);
  const folders = [TILES_DIR, ...(own.has(GAMES_DIR) ? [GAMES_DIR] : []), PROJECTS_DIR].map((name) => `${name}/`);
  const faults = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith('.') || own.has(entry.name)) continue;
    faults.push(
      entry.isDirectory()
        ? `${entry.name}/ is at the top of the gallery: an idea's folder belongs in ${TILES_DIR}/ (${TILES_DIR}/${entry.name}/)${own.has(GAMES_DIR) ? `, a game's in ${GAMES_DIR}/` : ''}, a project's in ${PROJECTS_DIR}/, and nothing else is at the top`
        : `${entry.name} is at the top of the gallery, which holds only ${[...folders, ...GALLERY_OWN].join(', ')} and what starts with a dot: an idea's files belong in ${TILES_DIR}/<name>/`,
    );
  }
  return faults;
}
class UsageError extends Error {}

/**
 * What the starters are told about their covers, as an idea is (a field outside t-detail, a large
 * default size): notes, which stop nothing. Their pages are read as rendered in English.
 */
export function starterNotes() {
  const notes = [];
  for (const name of listStarters()) {
    const starter = loadStarter(name);
    for (const w of coverWarnings(renderStarter(name, 'en', { starter }), starter.manifest.size, 'index.html', 'starter.json')) {
      notes.push(`starters/${name}/${w.file}${w.line === null ? '' : `:${w.line}`}: ${w.message}`);
    }
  }
  return notes;
}

/** At most this many names that look like commands are listed in one idea's notice. */
const COMMANDS_LISTED = 20;
/** A name in backticks that looks like a command: its first word, of letters, digits, `.`, `_`, `-` and `/`. */
const COMMAND_WORD = /^[A-Za-z][A-Za-z0-9._/-]{0,63}$/;

/**
 * The names in backticks of a playbook that look like commands: the first word of every code span
 * and of every line of a fenced block, each once, in order of their first place.
 */
export function playbookCommands(text) {
  const found = [];
  const add = (code) => {
    const word = code.trim().split(/\s+/)[0] ?? '';
    if (COMMAND_WORD.test(word) && !found.includes(word)) found.push(word);
  };
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^ {0,3}`{3,}/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) add(line);
    else for (const match of line.matchAll(/(`+)([^`]+?)\1/g)) add(match[2]);
  }
  return found;
}

/**
 * The notices of a checked folder: one for every idea that brings instructions for the assistant,
 * as GitHub reads them from a check's output. One line each.
 */
export function playbookNotices(result) {
  const notices = [];
  for (const idea of result.ideas) {
    const playbook = idea.verdict?.files.find((f) => f.path === PLAYBOOK_FILE);
    if (!playbook) continue;
    const commands = playbookCommands(playbook.content);
    const named = commands.length === 0
      ? 'It names nothing in backticks that looks like a command.'
      : `Names in backticks that look like commands, to be checked against the console scripts of the project the tile names (this check cannot open a package): ${commands.slice(0, COMMANDS_LISTED).join(', ')}${commands.length > COMMANDS_LISTED ? `, and ${commands.length - COMMANDS_LISTED} more` : ''}.`;
    notices.push(`::notice file=${idea.dir}/${idea.name}/${PLAYBOOK_FILE}::${idea.dir}/${idea.name}/${PLAYBOOK_FILE} (${Buffer.byteLength(playbook.content, 'utf8')} bytes) is followed by the assistant of everyone who takes this tile, with the assistant's reach: read it as instructions. ${named}`);
  }
  return notices;
}

/** source.json: where the copy came from. `repository` an https address or empty, `commit` a commit or empty. */
export function readSource(dir) {
  const file = path.join(dir, SOURCE_JSON);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { source: null, fault: `${SOURCE_JSON} is missing or not JSON: it names the gallery's repository and the commit the copy was made from` };
  }
  const keys = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.keys(raw).sort().join(',') : '';
  if (keys !== 'commit,repository' || typeof raw.repository !== 'string' || typeof raw.commit !== 'string') {
    return { source: null, fault: `${SOURCE_JSON} must be { "repository": "<https address or empty>", "commit": "<commit or empty>" }` };
  }
  if (raw.repository !== '' && !/^https:\/\/[^\s@?#]+$/.test(raw.repository)) return { source: null, fault: `${SOURCE_JSON}: "repository" must be an https address without credentials, or empty` };
  if (raw.commit !== '' && !COMMIT.test(raw.commit)) return { source: null, fault: `${SOURCE_JSON}: "commit" must be a full commit id, or empty` };
  return { source: { repository: raw.repository, commit: raw.commit }, fault: null };
}

export function sourceText(source) {
  return `${JSON.stringify({ repository: source.repository, commit: source.commit }, null, 2)}\n`;
}

/**
 * Checks a gallery's folder. `mode`: `copy` (gallery/shared: index.json current, source.json well
 * formed), `checkout` (the gallery's repository: no index.json), `published` (index.json current).
 */
export function checkFolder(dir, mode) {
  const result = checkGalleryFolder(dir, { product: true });
  const faults = [...topFaults(dir, mode), ...result.faults];
  const indexFile = path.join(dir, INDEX_JSON);
  const hasIndex = fs.existsSync(indexFile);
  if (mode === 'checkout') {
    if (hasIndex) faults.push(`${INDEX_JSON} is in the folder: it is made when the gallery is published, never committed to the gallery's repository`);
  } else if (!hasIndex) {
    faults.push(`${INDEX_JSON} is missing: make it with pnpm gallery:index`);
  } else if (fs.readFileSync(indexFile, 'utf8') !== result.index) {
    faults.push(`${INDEX_JSON} is not current: it must name exactly the ideas and projects of the folder, every file with its hash (pnpm gallery:index)`);
  }
  if (mode === 'copy') {
    const { fault } = readSource(dir);
    if (fault) faults.push(fault);
  }
  return { ...result, faults };
}

/** Copies one idea's or project's folder: its regular files only (checkGalleryFolder refused anything else). */
function copyFolder(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.isFile()) fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
  }
}

/** Removes the ideas and projects of a copy (its tiles/ and projects/) and its index.json; its other files stay. */
function clearIdeas(dir) {
  fs.rmSync(path.join(dir, TILES_DIR), { recursive: true, force: true });
  fs.rmSync(path.join(dir, PROJECTS_DIR), { recursive: true, force: true });
  fs.rmSync(path.join(dir, INDEX_JSON), { force: true });
}

/** Copies the ideas and projects a check passed from one gallery's folder into another, the games into its tiles/. */
function copyAll(checked, from, to) {
  for (const idea of checked.ideas) copyFolder(path.join(from, idea.dir, idea.name), path.join(to, TILES_DIR, idea.name));
  for (const project of checked.projects) copyFolder(path.join(from, PROJECTS_DIR, project.name), path.join(to, PROJECTS_DIR, project.name));
}

/**
 * Checks the ideas and projects of `dir` (a checkout, or the copy) and writes index.json; with
 * `out`, a folder of tiles/, projects/ and index.json, ready to be served. The games of a checkout
 * go into its tiles/, where the index names them: so a folder with games/ gets no index of its own.
 */
export function writeIndex(dir, out = dir) {
  const checked = checkGalleryFolder(dir, { product: true });
  const elsewhere = path.resolve(out) !== path.resolve(dir);
  const result = { ...checked, faults: [...topFaults(dir, elsewhere ? 'publish' : 'copy'), ...checked.faults] };
  if (result.faults.length > 0) return { ...result, written: false };
  if (elsewhere) {
    fs.mkdirSync(out, { recursive: true });
    if (fs.readdirSync(out).some((name) => !name.startsWith('.'))) throw new UsageError(`${out} is not empty: the ideas go into an empty folder`);
    copyAll(result, dir, out);
  }
  fs.writeFileSync(path.join(out, INDEX_JSON), result.index);
  return { ...result, written: true };
}

/** git in a checkout, with nothing of the checkout's own configuration that runs a command. */
function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * Renews the copy from a checkout of the gallery's repository: the checkout must be clean, so
 * that the copy is exactly its commit; its ideas must pass the check; then the copy's ideas are
 * replaced, index.json is made and source.json names the commit. `repository` keeps the copy's own
 * when not given.
 */
export function pull(checkout, { into = SHARED_DIR, repository } = {}) {
  let commit;
  try {
    commit = git(checkout, 'rev-parse', '--verify', 'HEAD^{commit}');
  } catch {
    return { faults: [`${checkout} is not a checkout of a git repository with a commit`], notes: [] };
  }
  if (!COMMIT.test(commit)) return { faults: [`${checkout}: its commit is not a commit id (${commit.slice(0, 80)})`], notes: [] };
  const changed = git(checkout, 'status', '--porcelain', '--ignored', '--untracked-files=all');
  if (changed) return { faults: [`${checkout} has files that are not its commit (git status shows them): the copy must be exactly a commit`], notes: [] };
  const checked = checkFolder(checkout, 'checkout');
  if (checked.faults.length > 0) return checked;
  if (fs.existsSync(into) && !fs.existsSync(path.join(into, SOURCE_JSON)) && fs.readdirSync(into).length > 0) {
    return { faults: [`${into} has no ${SOURCE_JSON}: it is not a copy of the gallery, and nothing in it was changed`], notes: [] };
  }
  const before = fs.existsSync(into) ? readSource(into).source : null;
  const source = { repository: repository ?? before?.repository ?? '', commit };
  if (source.repository !== '' && !/^https:\/\/[^\s@?#]+$/.test(source.repository)) throw new UsageError('--repository must be an https address without credentials');
  fs.mkdirSync(into, { recursive: true });
  clearIdeas(into);
  copyAll(checked, checkout, into);
  fs.writeFileSync(path.join(into, INDEX_JSON), checked.index);
  fs.writeFileSync(path.join(into, SOURCE_JSON), sourceText(source));
  return { ...checked, commit, faults: [] };
}

function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Map();
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--published') flags.set(arg, true);
    else if (arg === '--dir' || arg === '--out' || arg === '--into' || arg === '--repository') {
      if (rest[i + 1] === undefined) throw new UsageError(`${arg} needs a value`);
      flags.set(arg, rest[++i]);
    } else if (arg.startsWith('--')) throw new UsageError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  const report = (result, done) => {
    for (const note of result.notes ?? []) process.stderr.write(`note: ${note}\n`);
    if (result.faults.length > 0) {
      process.stderr.write(`${result.faults.join('\n')}\n`);
      return 1;
    }
    process.stdout.write(`${done}\n`);
    return 0;
  };
  if (command === 'check') {
    if (positional.length > 0) throw new UsageError('check takes no folder of its own: give it with --dir');
    const dir = flags.get('--dir');
    const mode = dir === undefined ? 'copy' : flags.get('--published') ? 'published' : 'checkout';
    const result = checkFolder(dir ?? SHARED_DIR, mode);
    if (dir === undefined) result.notes = [...(result.notes ?? []), ...starterNotes()];
    for (const notice of playbookNotices(result)) process.stdout.write(`${notice}\n`);
    return report(result, `${result.ideas.length} shared ${result.ideas.length === 1 ? 'idea' : 'ideas'} and ${result.projects.length} ${result.projects.length === 1 ? 'project' : 'projects'} in ${path.relative(process.cwd(), dir ?? SHARED_DIR) || '.'}: no faults`);
  }
  if (command === 'index') {
    if (positional.length !== 1) throw new UsageError('index needs the folder of the ideas');
    const result = writeIndex(positional[0], flags.get('--out') ?? positional[0]);
    return report(result, `wrote ${path.join(flags.get('--out') ?? positional[0], INDEX_JSON)} with ${result.ideas.length} ${result.ideas.length === 1 ? 'idea' : 'ideas'} and ${result.projects.length} ${result.projects.length === 1 ? 'project' : 'projects'}`);
  }
  if (command === 'pull') {
    if (positional.length !== 1) throw new UsageError('pull needs the path of a checkout of the gallery\'s repository');
    const result = pull(positional[0], { into: flags.get('--into') ?? SHARED_DIR, repository: flags.get('--repository') });
    return report(result, `the copy in ${flags.get('--into') ?? 'gallery/shared'} is now the gallery at ${result.commit}, ${result.ideas?.length ?? 0} ideas, ${result.projects?.length ?? 0} projects`);
  }
  throw new UsageError('usage: node gallery/shared.mjs check [--dir <folder> [--published]] | index <folder> [--out <folder>] | pull <checkout> [--into <folder>] [--repository <address>]');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
