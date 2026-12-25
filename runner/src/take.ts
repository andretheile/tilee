// Taking an entry of the library: the trigger `library-take`. The hub sends the entry's files; the
// runner needs no copy of the gallery. The runner takes the trigger as it takes everything from
// outside: it checks every part of it before anything is written, takes only the files an entry may
// hold (never example.json, which is the gallery's preview only: a take writes no data), each
// within its limit, and puts them into `widgets/<name>/` for a name that is free, never over or into
// an existing folder.
//
// The new commit is made from git's objects, as a widget's restore is (restore.ts): HEAD's tree with
// the new folder in it, and for a take that places its tile, board.json with the tile in the first
// free spot. `refresh.*`, `connect.*` and `job.*` become executable (a connect script runs
// only when the person presses Connect, and could not run at all otherwise), nothing else. A script
// that came with an entry then runs like any widget's script: as the script user, or as the user of
// the project it names, with the secrets its widget declares and the user has set, and none until then.
//
// Whatever the hub sent, a widget.json that declares queries or an embed is refused. One that names
// a project is taken only when the trigger names the same project and this runner's own record has
// it as packages at the lock the trigger names (the hub set it up first, on the person's yes); only
// then may it have jobs. The files are exactly index.html, widget.json and the scripts widget.json
// names, at most one refresh.*, one connect.* and one job.*, as the hub counts them.
//
// A take of an idea of the product's gallery may bring the tile's instructions for the assistant: the
// hub sends them only on the person's yes on the page to their SHA-256. The runner writes them as
// `playbooks/<name>.md` in the take's own commit, only when the text has a playbook's form
// (rules/playbook.ts) and its SHA-256 is the one in the trigger. A name is free only when
// `playbooks/<name>.md` is absent too, so that no taken tile ever finds instructions it did not bring.

import { playbookProblems, playbookSha } from '@tilee/rules/playbook';
import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';
import { SNAPSHOT_MAX_FILE_BYTES } from '@tilee/rules/snapshot';
import { scriptKind, takenHash, tileFacts, type TakenFile, type TileFacts } from '@tilee/rules/taken';
import { MEMORY_TILE, memoryManifest, tileKind } from '@tilee/rules/tile-kinds';
import { candidate, entryShapeProblem, manifestSize, TAKE_FILE, TAKE_FILE_MAX_BYTES, TAKE_MAX_FILES, TAKE_MAX_TRIES, TAKE_TOTAL_MAX_BYTES, withTile } from '@tilee/rules/board-rules';
import { say, type Said, type Sentence } from './said.ts';
import { readManifest } from './manifest.ts';
import { groupWritable } from './tooling.ts';

// What a take may bring, and its sizes, are rules the hub applies to a take into a board that
// lives on the hub too: rules/board-rules.ts, the hub's too.
export { TAKE_FILE_MAX_BYTES, TAKE_MAX_FILES, candidate, entryShapeProblem } from '@tilee/rules/board-rules';
const AVOID_MAX = 1000;
/** An entry (le_), a starter (st_) or an idea of a gallery the hub follows (gi_). */
const ENTRY_ID = /^(?:le_[A-Za-z0-9_-]{12}|st_[a-z0-9][a-z0-9-]{0,39}|gi_(?:product|g[0-9a-f]{10})_[a-z0-9][a-z0-9-]{0,39})$/;
const TITLE_MAX = 80;
const ERROR_MAX = 300;

export interface TakeRequest {
  entry: string;
  /** The project of packages the entry goes with, as the hub named it: its name and its lock's sha256. */
  project: { name: string; lockSha256: string } | null;
  version: number | null;
  title: string;
  name: string;
  avoid: ReadonlySet<string>;
  files: Array<{ path: string; content: string }>;
  place: boolean;
  /** The instructions for the assistant the person said yes to, written as playbooks/<name>.md; null for none. */
  playbook: PlaybookText | null;
}

/** A playbook's text and its SHA-256, both checked (playbookOf). */
interface PlaybookText {
  text: string;
  sha256: string;
}

interface TakeResult {
  ok: boolean;
  message: string;
  messageSaid?: Said;
  /** The name the widget got. */
  widget?: string;
  commit?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One line of at most 80 characters, without control characters. */
function cleanTitle(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? [...value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, TITLE_MAX).join('').trim() : '';
  return text || fallback;
}

/** A trigger's `avoid`: the names a new tile may not get, since the hub keeps contents under them; null when it is no such list. */
export function avoidOf(value: unknown): Set<string> | null {
  const names = value ?? [];
  if (!Array.isArray(names) || names.length > AVOID_MAX) return null;
  return new Set(names.filter((n): n is string => typeof n === 'string' && WIDGET_NAME.test(n)));
}

/**
 * The trigger, checked whole. Every fault is a sentence for the builder in English (a malformed
 * trigger is the hub's or a developer's mistake, not the person's), and nothing is written then.
 * `packagesAt` is this runner's own record: the sha256 of the lock of a project of packages by its
 * name, null for any other name.
 */
export function parseTake(trigger: Record<string, unknown>, packagesAt: (name: string) => string | null = () => null): TakeRequest | { error: string } {
  const name = trigger.name;
  if (typeof name !== 'string' || !WIDGET_NAME.test(name)) return { error: 'library-take needs "name" to be a widget name' };
  if (typeof trigger.entry !== 'string' || !ENTRY_ID.test(trigger.entry)) return { error: 'library-take needs "entry" to be an entry id' };
  const version = trigger.version === undefined || trigger.version === null ? null : trigger.version;
  if (version !== null && (typeof version !== 'number' || !Number.isInteger(version) || version < 1)) return { error: 'library-take needs "version" to be a whole number' };
  const avoid = avoidOf(trigger.avoid);
  if (!avoid) return { error: `library-take needs "avoid" to be a list of at most ${AVOID_MAX} names` };
  if (trigger.place !== undefined && typeof trigger.place !== 'boolean') return { error: 'library-take needs "place" to be true or false' };
  const project = projectOf(trigger, 'library-take');
  if (project !== null && 'error' in project) return project;
  const files = takeFilesOf(trigger, 'library-take', project, packagesAt);
  if ('error' in files) return files;
  const playbook = trigger.playbook === undefined || trigger.playbook === null ? null : playbookOf(trigger.playbook, 'library-take');
  if (playbook !== null && 'error' in playbook) return playbook;
  return { entry: trigger.entry, project, version, title: cleanTitle(trigger.title, name), name, avoid, files, place: trigger.place !== false, playbook };
}

/** A trigger's playbook, `{ text, sha256 }`: only a text in a playbook's form whose SHA-256 is the one named. */
function playbookOf(value: unknown, type: string): PlaybookText | { error: string } {
  if (!isObj(value) || typeof value.text !== 'string' || typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) return { error: `${type} needs "playbook" to be { "text", "sha256" }` };
  if (playbookSha(value.text) !== value.sha256) return { error: `${type}: "playbook.sha256" is not the SHA-256 of its text` };
  const problem = playbookProblems(value.text)[0];
  if (problem) return { error: `${type}: the playbook is no playbook (${problem.message})` };
  return { text: value.text, sha256: value.sha256 };
}

/** The trigger's project, `{ name, lockSha256 }` or nothing; null for nothing. */
function projectOf(trigger: Record<string, unknown>, type: string): TakeRequest['project'] | { error: string } {
  if (trigger.project === undefined || trigger.project === null) return null;
  const p = trigger.project;
  if (!isObj(p) || typeof p.name !== 'string' || typeof p.lockSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.lockSha256)) return { error: `${type} needs "project" to be { "name", "lockSha256" } or nothing` };
  return { name: p.name, lockSha256: p.lockSha256 };
}

/**
 * The files of a take or an update, checked whole: only the names a taken widget may have, each
 * once, within the sizes, index.html and widget.json among them, and the shape of an entry, a project
 * only as the trigger names it and this runner's record has it, as packages at that lock.
 */
function takeFilesOf(trigger: Record<string, unknown>, type: string, project: TakeRequest['project'], packagesAt: (name: string) => string | null): TakeRequest['files'] | { error: string } {
  const files = trigger.files;
  if (!Array.isArray(files) || files.length < 1 || files.length > TAKE_MAX_FILES) return { error: `${type} needs "files": 1 to ${TAKE_MAX_FILES} files` };
  const out: Array<{ path: string; content: string }> = [];
  let total = 0;
  for (const [i, file] of files.entries()) {
    if (!isObj(file) || typeof file.path !== 'string' || typeof file.content !== 'string') return { error: `${type}: files[${i}] must be { "path", "content" }` };
    // Only the names a taken widget may have, so no folder, no "..", no absolute path, no example.json.
    if (!TAKE_FILE.test(file.path)) return { error: `${type}: "${file.path.slice(0, 80)}" is not a file a taken widget may have (index.html, widget.json, refresh.*, connect.* or job.*)` };
    if (out.some((f) => f.path === file.path)) return { error: `${type}: ${file.path} is there twice` };
    const size = Buffer.byteLength(file.content);
    if (size > TAKE_FILE_MAX_BYTES) return { error: `${type}: ${file.path} is larger than 256 KB` };
    total += size;
    out.push({ path: file.path, content: file.content });
  }
  if (total > TAKE_TOTAL_MAX_BYTES) return { error: `${type}: the files are larger than 512 KB together` };
  if (!out.some((f) => f.path === 'index.html') || !out.some((f) => f.path === 'widget.json')) return { error: `${type} needs index.html and widget.json` };
  const vouch = (named: string) => project !== null && named === project.name && packagesAt(named) === project.lockSha256;
  const shape = entryShapeProblem(out, vouch);
  if (shape) return { error: `${type}: ${shape}` };
  return out;
}

export interface TreeRecord {
  mode: string;
  type: string;
  oid: string;
  name: string;
}

export async function readTree(git: Git, tree: string): Promise<TreeRecord[]> {
  const out = await git.text(['ls-tree', '-z', '--full-tree', tree]);
  const records: TreeRecord[] = [];
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode = '', type = '', oid = ''] = record.slice(0, tab).split(' ');
    records.push({ mode, type, oid, name: record.slice(tab + 1) });
  }
  return records;
}

async function mktree(git: Git, records: readonly TreeRecord[]): Promise<string> {
  const input = records.map((r) => `${r.mode} ${r.type} ${r.oid}\t${r.name}\0`).join('');
  return (await git.text(['mktree', '-z'], input)).trim();
}

const result = (ok: boolean, sentence: Sentence, extra: Partial<TakeResult> = {}): TakeResult => ({ ok, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}), ...extra });

/** The records of a commit's tree: its root, its widgets/, and the folder of one tile there. */
interface TileTree {
  root: readonly TreeRecord[];
  widgets: readonly TreeRecord[];
  folder: readonly TreeRecord[];
}

const isTaken = (record: TreeRecord): boolean => record.type === 'blob' && TAKE_FILE.test(record.name);

/** The tile `name` at the commit `head`, with those of its files a take writes; null where there is none. */
export async function tileAt(git: Git, head: string, name: string): Promise<{ tree: TileTree; files: TakenFile[] } | null> {
  const root = await readTree(git, (await git.text(['rev-parse', `${head}^{tree}`])).trim());
  const widgetsEntry = root.find((r) => r.name === 'widgets' && r.type === 'tree');
  const widgets = widgetsEntry ? await readTree(git, widgetsEntry.oid) : [];
  const folderEntry = widgets.find((r) => r.name === name && r.type === 'tree');
  if (!folderEntry) return null;
  const folder = await readTree(git, folderEntry.oid);
  const taken = folder.filter(isTaken);
  const blobs = await git.readBlobs(taken.map((r) => r.oid));
  return { tree: { root, widgets, folder }, files: taken.map((r) => ({ path: r.name, content: blobs.get(r.oid)?.toString('utf8') ?? '' })) };
}

/**
 * The root's records with `files` as the files of the tile `name` that a take writes, its scripts
 * (refresh.*, connect.*, job.*) executable; every other file of its folder stays.
 */
export async function withTileFiles(git: Git, tree: TileTree, name: string, files: TakeRequest['files']): Promise<TreeRecord[]> {
  const records = tree.folder.filter((r) => !isTaken(r));
  for (const file of files) {
    const oid = (await git.text(['hash-object', '-w', '--stdin'], file.content)).trim();
    records.push({ mode: scriptKind(file.path) === null ? '100644' : '100755', type: 'blob', oid, name: file.path });
  }
  const folder: TreeRecord = { mode: '040000', type: 'tree', oid: await mktree(git, records), name };
  const widgets: TreeRecord = { mode: '040000', type: 'tree', oid: await mktree(git, [...tree.widgets.filter((r) => r.name !== name), folder]), name: 'widgets' };
  return [...tree.root.filter((r) => r.name !== 'widgets'), widgets];
}

/** Why git or the file system stopped a write, in its own words. */
export const takeFailure = (error: unknown): string => ((error as { stderr?: string }).stderr || (error as Error).message || String(error)).trim().slice(0, ERROR_MAX);

/** The size in widget.json, when it has one the board can use. */
function sizeOf(files: TakeRequest['files']): { w: number; h: number } | null {
  return manifestSize(files.find((f) => f.path === 'widget.json')?.content);
}

/**
 * Writes the entry into the repository as one commit "Add widgets/<name>/ from the library", by
 * the folder it went to and never by its title, which another account wrote and the agent reads in
 * git log. The caller holds the git lock. A failure moves no ref; the
 * objects written before it are harmless.
 */
export async function takeEntry(git: Git, take: TakeRequest, message?: (name: string) => string): Promise<TakeResult> {
  const head = await git.head();
  if (!head) return result(false, say('take.no_commits'));
  try {
    const headTree = (await git.text(['rev-parse', `${head}^{tree}`])).trim();
    const root = await readTree(git, headTree);
    const widgetsEntry = root.find((r) => r.name === 'widgets' && r.type === 'tree');
    const widgets = widgetsEntry ? await readTree(git, widgetsEntry.oid) : [];
    const playbooksEntry = root.find((r) => r.name === 'playbooks' && r.type === 'tree');
    const playbooks = playbooksEntry ? await readTree(git, playbooksEntry.oid) : [];
    const inHead = new Set([...widgets.map((r) => r.name), ...playbooks.map((r) => r.name.replace(/\.md$/, ''))]);

    // A free name: not one the hub keeps data or history for, not in HEAD, nothing in the folder, and
    // no playbook of that name either.
    const names: string[] = [];
    for (let n = 1; n <= TAKE_MAX_TRIES; n++) {
      const name = candidate(take.name, n);
      if (name && !names.includes(name)) names.push(name);
    }
    const open = names.filter((name) => !take.avoid.has(name) && !inHead.has(name));
    const stats = open.length ? await git.files.batch(open.flatMap((name) => [{ op: 'stat' as const, path: `widgets/${name}` }, { op: 'stat' as const, path: `playbooks/${name}.md` }])) : [];
    const missing = (i: number) => stats[i]?.ok === true && stats[i]?.type === 'missing';
    const name = open.find((_, i) => missing(2 * i) && missing(2 * i + 1));
    if (!name) return result(false, say('take.no_name', { name: take.name }));

    let rootRecords = await withTileFiles(git, { root, widgets, folder: [] }, name, take.files);
    if (take.playbook) rootRecords = await withPlaybook(git, rootRecords, playbooks, name, take.playbook.text);
    const placed = take.place ? await placeTile(git, root, rootRecords, name, sizeOf(take.files)) : { records: rootRecords, unplaced: false, later: false };
    // said-ignore: commit messages
    const words = message ? message(name) : take.playbook ? `Add widgets/${name}/ and playbooks/${name}.md from the library` : `Add widgets/${name}/ from the library`;
    const commit = await commitTree(git, head, placed.records, words, 'library');
    let unplaced = placed.unplaced;
    if (placed.later && !(await placeLater(git, name, sizeOf(take.files)))) unplaced = true;
    if (unplaced) return result(true, say('take.unplaced', { title: take.title }), { widget: name, commit });
    return { ok: true, message: '', widget: name, commit };
  } catch (error) {
    return result(false, say('take.failed', { error: takeFailure(error) }));
  }
}

/**
 * The trigger `memory-tile`: the person's press that puts the tile of what their assistant knows onto the
 * board. Nothing of it comes from outside but the names to keep off (`avoid`, as a take's): the runner
 * writes the widget.json itself (rules/tile-kinds.ts), and nothing else, where a take writes its files. A
 * board has one: while a folder holds one, on the board or off it, nothing is written.
 */
export async function takeMemoryTile(git: Git, trigger: Record<string, unknown>): Promise<TakeResult> {
  const avoid = avoidOf(trigger.avoid);
  if (!avoid) return { ok: false, message: `memory-tile needs "avoid" to be a list of at most ${AVOID_MAX} names` };
  const folders = (await git.files.list('widgets').catch(() => [])).filter((f) => f.type === 'dir' && WIDGET_NAME.test(f.name));
  for (const { name } of folders) {
    const manifest = await readManifest(`widgets/${name}/widget.json`, git.files);
    if (typeof manifest === 'object' && tileKind(manifest) === 'memory') return result(false, say('take.memory_there', { name }));
  }
  const take: TakeRequest = {
    entry: '',
    project: null,
    version: null,
    title: 'Memory',
    name: MEMORY_TILE,
    avoid,
    files: [{ path: 'widget.json', content: memoryManifest() }],
    place: true,
    playbook: null,
  };
  return takeEntry(git, take, (name) => `Add widgets/${name}/, what the assistant knows`); // said-ignore: a commit message
}

/**
 * The root's records with `playbooks/<name>.md` as `text`, or without it for null; `playbooks` is the
 * folder's records in HEAD. Every other playbook stays as it is.
 */
async function withPlaybook(git: Git, root: readonly TreeRecord[], playbooks: readonly TreeRecord[], name: string, text: string | null): Promise<TreeRecord[]> {
  const rest = playbooks.filter((r) => r.name !== `${name}.md`);
  const records = text === null ? rest : [...rest, { mode: '100644', type: 'blob', oid: (await git.text(['hash-object', '-w', '--stdin'], text)).trim(), name: `${name}.md` }];
  const others = root.filter((r) => r.name !== 'playbooks');
  return records.length ? [...others, { mode: '040000', type: 'tree', oid: await mktree(git, records), name: 'playbooks' }] : others;
}

/**
 * The tile of a new widget (a take, and a source's first publish of a widget or a site): in the
 * same commit while board.json has no change of its own in the folder, in the
 * first free spot; otherwise `later`, into the folder's board.json after the commit, for the next
 * commit to take. `root` is HEAD's tree, `records` the new commit's root so far.
 */
export async function placeTile(git: Git, root: readonly TreeRecord[], records: TreeRecord[], name: string, size: { w: number; h: number } | null): Promise<{ records: TreeRecord[]; unplaced: boolean; later: boolean }> {
  const boardEntry = root.find((r) => r.name === 'board.json' && r.type === 'blob');
  const committed = boardEntry ? (await git.readBlobs([boardEntry.oid])).get(boardEntry.oid) : undefined;
  const working = await git.files.read('board.json').catch(() => ({ type: 'other' as const }));
  const clean = committed !== undefined && working.type === 'file' && working.data.equals(committed);
  if (clean && boardEntry) {
    const board = withTile(committed.toString('utf8'), name, size);
    if (board === null) return { records, unplaced: true, later: false };
    if (board === 'pinned') return { records, unplaced: false, later: false };
    const blob = (await git.text(['hash-object', '-w', '--stdin'], board)).trim();
    return { records: records.filter((r) => r.name !== 'board.json').concat({ ...boardEntry, oid: blob }), unplaced: false, later: false };
  }
  return working.type === 'file' ? { records, unplaced: false, later: true } : { records, unplaced: true, later: false };
}

/** board.json as it is now in the folder, its other changes kept, with the tile; false when it could not be placed. */
export async function placeLater(git: Git, name: string, size: { w: number; h: number } | null): Promise<boolean> {
  const now = await git.files.read('board.json').catch(() => ({ type: 'other' as const }));
  const board = now.type === 'file' ? withTile(now.data.toString('utf8'), name, size) : null;
  if (board === null || now.type !== 'file') return false;
  if (board !== 'pinned') await git.files.write('board.json', board, groupWritable(now.mode & 0o777));
  return true;
}

/**
 * A commit of `records` on `head`, put into the index and the folder as a restore is: a two-tree
 * read-tree refuses to overwrite anything that changed meanwhile, and HEAD moves only if it still
 * points where it did. Returns the new commit.
 */
export async function commitTree(git: Git, head: string, records: readonly TreeRecord[], message: string, reflog: string): Promise<string> {
  const tree = await mktree(git, records);
  const identity = await git.identityArgs();
  const commit = (await git.text([...identity, 'commit-tree', tree, '-p', head, '-m', message])).trim();
  await git.run(['update-index', '-q', '--refresh']);
  await git.text(['read-tree', '-m', '-u', head, commit]);
  await git.text(['update-ref', '-m', `${reflog}: ${message}`, 'HEAD', commit, head]);
  return commit;
}

// ---------------------------------------------------------------- updating a taken tile
//
// A taken tile's widget.json keeps `from` with the hash of the files as they were taken (the hub
// writes it, rules/taken.ts says how it is made). Before an update the hub asks for the tile's facts
// as it is now (`library-update-check`); on the person's yes (`library-update`) the runner replaces
// the tile's taken files (index.html, widget.json, refresh.*, connect.*, job.*) with the new ones in
// one commit and nothing else: every other file of the folder stays, and so do the tile's name, its
// place on the board, its data, secrets, shares and chat, which are not in the folder. It writes only
// while the record names the same source and the taken files are still the ones the person saw.
// An update of an idea of the product's gallery may write or take out the tile's playbook in the same
// commit (the hub sends it only on the person's yes, or takes it out on their no): only while
// `playbooks/<widget>.md` is still the file the dialog showed (`playbookBase`), as for the tile's files.

export interface UpdateRequest {
  widget: string;
  entry: string;
  version: number;
  /** The taken files' hash the dialog showed. */
  base: string;
  project: TakeRequest['project'];
  files: TakeRequest['files'];
  /** The playbook: written, taken out (null), or left as it is (undefined); `playbookBase` the SHA-256 of the file shown, null for none. */
  playbook?: PlaybookText | null;
  playbookBase?: string | null;
}

export interface CheckResult {
  ok: boolean;
  message: string;
  messageSaid?: Said;
  tile?: TileFacts;
}

/** The check's trigger, checked whole: the widget and the source its record must name. */
export function parseUpdateCheck(trigger: Record<string, unknown>): { widget: string; entry: string } | { error: string } {
  if (typeof trigger.widget !== 'string' || !WIDGET_NAME.test(trigger.widget)) return { error: 'library-update-check needs "widget" to be a widget name' };
  if (typeof trigger.entry !== 'string' || !ENTRY_ID.test(trigger.entry)) return { error: 'library-update-check needs "entry" to be an entry id' };
  return { widget: trigger.widget, entry: trigger.entry };
}

/** The update's trigger, checked whole as a take's is; nothing is written for a fault. */
export function parseUpdate(trigger: Record<string, unknown>, packagesAt: (name: string) => string | null = () => null): UpdateRequest | { error: string } {
  const head = parseUpdateCheck({ ...trigger });
  if ('error' in head) return { error: head.error.replace('library-update-check', 'library-update') };
  const version = trigger.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { error: 'library-update needs "version" to be a whole number' };
  if (typeof trigger.base !== 'string' || !/^[0-9a-f]{64}$/.test(trigger.base)) return { error: 'library-update needs "base" to be the hash of the tile\'s taken files' };
  const project = projectOf(trigger, 'library-update');
  if (project !== null && 'error' in project) return project;
  const files = takeFilesOf(trigger, 'library-update', project, packagesAt);
  if ('error' in files) return files;
  const out: UpdateRequest = { widget: head.widget, entry: head.entry, version, base: trigger.base, project, files };
  if (trigger.playbook === undefined) return out;
  const base = trigger.playbookBase;
  if (base !== null && (typeof base !== 'string' || !/^[0-9a-f]{64}$/.test(base))) return { error: 'library-update with "playbook" needs "playbookBase": the SHA-256 of the playbook shown, or null' };
  const playbook = trigger.playbook === null ? null : playbookOf(trigger.playbook, 'library-update');
  if (playbook !== null && 'error' in playbook) return playbook;
  return { ...out, playbook, playbookBase: base };
}

/** The source a widget.json's record names, with its hash; null when it has no record. */
function recordIn(widgetJson: string | undefined): { entry: string; hash: string } | null {
  try {
    const from = (JSON.parse(widgetJson ?? '') as { from?: unknown }).from;
    if (!isObj(from) || typeof from.entry !== 'string' || typeof from.hash !== 'string' || !/^[0-9a-f]{64}$/.test(from.hash)) return null;
    return { entry: from.entry, hash: from.hash };
  } catch {
    return null;
  }
}

/** The files of `widgets/<widget>/` in the working folder that a take writes; null where there is no such folder. */
export async function tileFilesNow(git: Git, widget: string): Promise<TakenFile[] | null> {
  const folder = `widgets/${widget}`;
  const entries = await git.files.list(folder).catch(() => null);
  if (!entries) return null;
  const files: TakenFile[] = [];
  for (const entry of entries) {
    if (entry.type !== 'file' || !TAKE_FILE.test(entry.name)) continue;
    const data = await git.files.readFile(`${folder}/${entry.name}`, SNAPSHOT_MAX_FILE_BYTES);
    if (data) files.push({ path: entry.name, content: data.toString('utf8') });
  }
  return files;
}

/** The facts of `widgets/<widget>/` in the working folder, when its record names `entry`. Reads, never writes. */
export async function checkTile(git: Git, check: { widget: string; entry: string }): Promise<CheckResult> {
  const files = await tileFilesNow(git, check.widget);
  if (!files) return result(false, say('update.no_tile', { name: check.widget }));
  const record = recordIn(files.find((f) => f.path === 'widget.json')?.content);
  if (!record || record.entry !== check.entry) return result(false, say('update.no_source', { name: check.widget }));
  return { ok: true, message: '', tile: tileFacts(files) };
}

/**
 * Writes the update as one commit "Update widgets/<name>/ from the library to version <n>". Uncommitted
 * work is saved first, as a restore saves it; then the tile's taken files at HEAD must still be those
 * the dialog showed (`base`), and its record must name the same source. The caller holds the git lock.
 */
export async function updateEntry(git: Git, update: UpdateRequest): Promise<TakeResult> {
  if (!(await git.head())) return result(false, say('take.no_commits'));
  try {
    await git.commitAll(UPDATE_SAVE_MESSAGE);
    const head = (await git.head())!;
    const tile = await tileAt(git, head, update.widget);
    if (!tile) return result(false, say('update.no_tile', { name: update.widget }));
    const { tree, files: now } = tile;
    const record = recordIn(now.find((f) => f.path === 'widget.json')?.content);
    if (!record || record.entry !== update.entry) return result(false, say('update.no_source', { name: update.widget }));
    if (takenHash(now) !== update.base) return result(false, say('update.changed', { name: update.widget }));
    // The playbook it writes or takes out must still be the file the dialog showed.
    const playbooksEntry = tree.root.find((r) => r.name === 'playbooks' && r.type === 'tree');
    const playbooks = playbooksEntry ? await readTree(git, playbooksEntry.oid) : [];
    if (update.playbook !== undefined) {
      const there = playbooks.find((r) => r.name === `${update.widget}.md`);
      const text = there ? (await git.readBlobs([there.oid])).get(there.oid)?.toString('utf8') : undefined;
      const sha = there ? (there.type === 'blob' && text !== undefined ? playbookSha(text) : 'other') : null;
      if (sha !== update.playbookBase) return result(false, say('update.playbook_changed', { name: update.widget }));
    }

    let rootRecords = await withTileFiles(git, tree, update.widget, update.files);
    if (update.playbook !== undefined) rootRecords = await withPlaybook(git, rootRecords, playbooks, update.widget, update.playbook?.text ?? null);
    const message = `Update widgets/${update.widget}/ from the library to version ${update.version}`; // said-ignore: a commit message
    const commit = await commitTree(git, head, rootRecords, message, 'library');
    return { ok: true, message: '', widget: update.widget, commit };
  } catch (error) {
    return result(false, say('update.failed', { error: takeFailure(error) }));
  }
}

export const UPDATE_SAVE_MESSAGE = 'Save changes before update'; // said-ignore: a commit message
