// A widget's own history. Git stays one repository per workspace; a widget's
// history is the commits that changed anything in `widgets/<name>/`, newest first.
//
// Everything comes from one walk of the history under `widgets/` (git log with the changed paths,
// renames found), read once per new HEAD:
//
// - a commit "changed" a widget when it added, changed, deleted or moved a file in its folder;
// - a commit "removed" a widget when its folder is gone after it, and it was not a rename;
// - a rename of a folder (`widgets/a/` gone and `widgets/b/` new in one commit, with files git
//   pairs as moved from one to the other) is followed: b's history goes on with a's older commits,
//   and a is not a removed widget. A restore of a version from before the rename puts that folder's
//   files back under b's name.
//
// Names come from people and agents: only folders whose name is a widget name count,
// and every path that reaches git is `widgets/<name>` with such a name.

import type { Commit, Git } from './git.ts';
import { MAX_HISTORY, MAX_WIDGETS, WIDGET_NAME } from './limits.ts';

/** At most this many commits per widget. */
export const MAX_WIDGET_COMMITS = 50;
/** A widget's commit message as reported: its subject line, at most this long. */
const MESSAGE_MAX = 500;
const AUTHOR_MAX = 200;
const TITLE_MAX = 200;

/** One version of a widget, as the hub keeps it: the commit, and the data version its widget.json names. */
export interface WidgetCommit {
  sha: string;
  message: string;
  at: string;
  author: string;
  dataVersion: number | null;
}

export interface RemovedWidget {
  /** The commit that removed it. */
  removed: string;
  /** The title it last had. */
  title: string;
}

interface WidgetHistoryReport {
  widgets: Record<string, WidgetCommit[]>;
  removedWidgets: Record<string, RemovedWidget>;
  /** For each commit of the walk: the widgets whose folder it changed, sorted. */
  changed: Map<string, string[]>;
}

/** One entry of a widget's history, before it is reported. */
interface WidgetVersion {
  sha: string;
  message: string;
  at: string;
  author: string;
  /** The folder's name in that commit: another than the widget's own before a rename. */
  path: string;
  /** The commit removed the folder: there is no version of the widget in it. */
  gone: boolean;
}

interface Walked {
  sha: string;
  message: string;
  at: string;
  author: string;
  /** Widget folders whose files it changed. */
  touched: Set<string>;
  /** Folders it deleted or moved files out of: they may be gone after it. */
  emptied: Set<string>;
  /** Files git pairs as moved from one folder into another: target, then source, then how many. */
  moves: Map<string, Map<string, number>>;
}

interface Walk {
  commits: Walked[];
  /** Walk positions (newest first) of the commits that changed each folder. */
  byFolder: Map<string, number[]>;
  /** `<sha>\0<folder>`: the folder is gone after that commit. */
  gone: Set<string>;
  /** `<sha>\0<target>` → source: the target folder is the source folder, renamed in that commit. */
  renamed: Map<string, string>;
  /** `<sha>\0<source>`: the folder was renamed in that commit, not removed. */
  renamedAway: Set<string>;
}

/** The folder of a path under widgets/, when its name is a widget name. */
function folderOf(file: string): string | null {
  const parts = file.split('/');
  if (parts.length < 3 || parts[0] !== 'widgets') return null;
  const name = parts[1] ?? '';
  return WIDGET_NAME.test(name) ? name : null;
}

const LOG_OPTIONS = ['-z', '--format=%x01%H%x1f%P%x1f%aI%x1f%an%x1f%s', '--name-status', '-M', '--root', '--no-follow', '--no-color', '--no-relative'];

/** `git log` output in LOG_OPTIONS' form: the commits, newest first, each with its parents. */
function parseLog(out: string): Array<Walked & { parents: string[] }> {
  const commits: Array<Walked & { parents: string[] }> = [];
  let current: (Walked & { parents: string[] }) | null = null;
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = (tokens[i] ?? '').replace(/^\n/, '');
    if (token.startsWith('\x01')) {
      const [sha = '', parents = '', at = '', author = '', ...subject] = token.slice(1).split('\x1f');
      const date = new Date(at);
      current = {
        sha,
        parents: parents.split(' ').filter(Boolean),
        at: Number.isNaN(date.getTime()) ? at : date.toISOString(),
        author: author.slice(0, AUTHOR_MAX),
        message: subject.join('\x1f').slice(0, MESSAGE_MAX),
        touched: new Set(),
        emptied: new Set(),
        moves: new Map(),
      };
      commits.push(current);
      continue;
    }
    if (!token || !current) continue;
    const status = token[0] ?? '';
    if (status === 'R' || status === 'C') {
      const source = folderOf(tokens[++i] ?? '');
      const target = folderOf(tokens[++i] ?? '');
      if (target) current.touched.add(target);
      if (status === 'C') continue; // a copy leaves its source as it was
      if (source) {
        current.touched.add(source);
        current.emptied.add(source);
      }
      if (source && target && source !== target) {
        const sources = current.moves.get(target) ?? new Map<string, number>();
        sources.set(source, (sources.get(source) ?? 0) + 1);
        current.moves.set(target, sources);
      }
      continue;
    }
    const folder = folderOf(tokens[++i] ?? '');
    if (!folder) continue;
    current.touched.add(folder);
    if (status === 'D') current.emptied.add(folder);
  }
  return commits;
}

/**
 * The commits under widgets/, newest first, each with what it did to which folder. One git call:
 * `--full-history` keeps every commit that changed a folder, also on a branch that was merged; a
 * merge itself lists no files. Options that a config file could change are given explicitly.
 */
async function readWalk(git: Git, head: string): Promise<Walked[]> {
  const out = await git.text(['log', ...LOG_OPTIONS, '--full-history', head, '--', 'widgets/']);
  return parseLog(out).filter((c) => c.touched.size > 0);
}

/** At most this many new commits are added to the last walk; more, and the history is walked again. */
const EXTEND_MAX = 1000;

/**
 * The walk of `head`, from the walk of `previous` and the commits since: only when they are a line
 * of ordinary commits on top of `previous` (an agent's commits, a restore). Anything else (a merge,
 * a reset, an amend) gives null, and the whole history is walked again.
 */
async function extendWalk(git: Git, known: readonly Walked[], previous: string, head: string): Promise<Walked[] | null> {
  const result = await git.run(['log', ...LOG_OPTIONS, `-n${EXTEND_MAX + 1}`, `${previous}..${head}`]);
  if (result.code !== 0) return null;
  const added = parseLog(result.stdout.toString('utf8'));
  if (added.length === 0 || added.length > EXTEND_MAX || added[0]?.sha !== head) return null;
  for (let i = 0; i < added.length; i++) {
    const parents = added[i]!.parents;
    if (parents.length !== 1 || parents[0] !== (added[i + 1]?.sha ?? previous)) return null;
  }
  return [...added.filter((c) => c.touched.size > 0), ...known];
}

/** In-order answers of `git cat-file --batch-check` or `--batch`: null for an object that is not there. */
async function catFile(git: Git, mode: '--batch' | '--batch-check', names: readonly string[]): Promise<Array<{ type: string; content: Buffer | null } | null>> {
  if (names.length === 0) return [];
  const result = await git.run(['cat-file', mode], `${names.join('\n')}\n`);
  if (result.code !== 0) throw new Error(`git cat-file failed (exit ${result.code}): ${result.stderr.trim().slice(0, 300)}`);
  const out = result.stdout;
  const answers: Array<{ type: string; content: Buffer | null } | null> = [];
  let pos = 0;
  while (answers.length < names.length && pos < out.length) {
    const eol = out.indexOf(0x0a, pos);
    if (eol < 0) break;
    const header = out.subarray(pos, eol).toString('utf8').split(' ');
    pos = eol + 1;
    const size = Number(header[2]);
    if (header.length !== 3 || !Number.isInteger(size)) {
      answers.push(null); // "<name> missing", "<name> ambiguous"
      continue;
    }
    if (mode === '--batch') {
      answers.push({ type: header[1] ?? '', content: out.subarray(pos, pos + size) });
      pos += size + 1;
    } else {
      answers.push({ type: header[1] ?? '', content: null });
    }
  }
  while (answers.length < names.length) answers.push(null);
  return answers;
}

/** What a widget.json of one version says: its title and data version; null when it is not there or not JSON. */
interface ManifestFacts {
  title: string | null;
  dataVersion: number | null;
  size: { w: number; h: number } | null;
}

function manifestFacts(content: Buffer | null): ManifestFacts | null {
  if (!content) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(content.toString('utf8'));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  const title = typeof m.title === 'string' && m.title.trim() ? m.title.trim().slice(0, TITLE_MAX) : null;
  // As the hub reads a manifest: a missing dataVersion is 1.
  const dataVersion = m.dataVersion === undefined ? 1 : Number.isInteger(m.dataVersion) && (m.dataVersion as number) >= 1 ? (m.dataVersion as number) : null;
  const s = m.size as Record<string, unknown> | undefined;
  const size = s && typeof s === 'object' && Number.isInteger(s.w) && Number.isInteger(s.h) ? { w: s.w as number, h: s.h as number } : null;
  return { title, dataVersion, size };
}

/**
 * Remembers what git said about commits, which never changes: whether a folder is there in a
 * commit, and what a version's widget.json says. One cache per repository, of bounded size.
 */
class Facts {
  private readonly trees = new Map<string, boolean>();
  private readonly manifests = new Map<string, ManifestFacts | null>();

  /** Whether each `<rev>:widgets/<folder>` is a folder. */
  async folders(git: Git, names: readonly string[]): Promise<Map<string, boolean>> {
    const unknown = [...new Set(names)].filter((n) => !this.trees.has(n));
    const answers = await catFile(git, '--batch-check', unknown);
    unknown.forEach((n, i) => this.trees.set(n, answers[i]?.type === 'tree'));
    trim(this.trees);
    return new Map(names.map((n) => [n, this.trees.get(n) ?? false]));
  }

  /** What each `<rev>:widgets/<folder>/widget.json` says. */
  async manifestsOf(git: Git, names: readonly string[]): Promise<Map<string, ManifestFacts | null>> {
    const unknown = [...new Set(names)].filter((n) => !this.manifests.has(n));
    const answers = await catFile(git, '--batch', unknown);
    unknown.forEach((n, i) => this.manifests.set(n, answers[i]?.type === 'blob' ? manifestFacts(answers[i]?.content ?? null) : null));
    trim(this.manifests);
    return new Map(names.map((n) => [n, this.manifests.get(n) ?? null]));
  }
}

const CACHE_MAX = 50_000;
function trim(map: Map<string, unknown>): void {
  if (map.size <= CACHE_MAX) return;
  for (const key of [...map.keys()].slice(0, map.size - CACHE_MAX)) map.delete(key);
}

const facts = new WeakMap<Git, Facts>();
function factsOf(git: Git): Facts {
  let f = facts.get(git);
  if (!f) {
    f = new Facts();
    facts.set(git, f);
  }
  return f;
}

/** The last walk, by HEAD: the next HEAD on top of it walks only the commits since. */
const walks = new WeakMap<Git, { head: string; walk: Promise<Walk> }>();

async function walkOf(git: Git, head: string): Promise<Walk> {
  const cached = walks.get(git);
  if (cached?.head === head) return cached.walk;
  const walk = (async () => {
    const before = cached ? await cached.walk.catch(() => null) : null;
    const commits = (before && cached ? await extendWalk(git, before.commits, cached.head, head) : null) ?? (await readWalk(git, head));
    return buildWalk(git, commits);
  })();
  walks.set(git, { head, walk });
  walk.catch(() => {
    if (walks.get(git)?.walk === walk) walks.delete(git);
  });
  return walk;
}

async function buildWalk(git: Git, commits: Walked[]): Promise<Walk> {
  const byFolder = new Map<string, number[]>();
  commits.forEach((c, index) => {
    for (const folder of c.touched) {
      const list = byFolder.get(folder) ?? [];
      list.push(index);
      byFolder.set(folder, list);
    }
  });
  // Which folders are gone after a commit that took files out of them, and which targets of a move
  // were not there before it: one question to git for all of them.
  const asked: string[] = [];
  for (const c of commits) {
    for (const folder of c.emptied) asked.push(`${c.sha}:widgets/${folder}`);
    for (const target of c.moves.keys()) asked.push(`${c.sha}^:widgets/${target}`);
  }
  const there = await factsOf(git).folders(git, asked);
  const gone = new Set<string>();
  const renamed = new Map<string, string>();
  const renamedAway = new Set<string>();
  for (const c of commits) {
    for (const folder of c.emptied) if (!there.get(`${c.sha}:widgets/${folder}`)) gone.add(`${c.sha}\0${folder}`);
    for (const [target, sources] of c.moves) {
      if (there.get(`${c.sha}^:widgets/${target}`)) continue; // it was there before: files moved into a widget, no rename
      // The source that gave it most of its files, among those that are gone after this commit.
      let best: string | null = null;
      let most = 0;
      for (const [source, count] of sources) {
        if (gone.has(`${c.sha}\0${source}`) && !renamedAway.has(`${c.sha}\0${source}`) && count > most) {
          best = source;
          most = count;
        }
      }
      if (!best) continue;
      renamed.set(`${c.sha}\0${target}`, best);
      renamedAway.add(`${c.sha}\0${best}`);
    }
  }
  return { commits, byFolder, gone, renamed, renamedAway };
}

/** A widget's versions in a walk, newest first, following renames of its folder back. */
function versionsIn(walk: Walk, name: string, limit: number): WidgetVersion[] {
  const out: WidgetVersion[] = [];
  let folder = name;
  let from = 0;
  for (;;) {
    let next: { folder: string; from: number } | null = null;
    for (const index of walk.byFolder.get(folder) ?? []) {
      if (index < from) continue;
      const c = walk.commits[index]!;
      out.push({ sha: c.sha, message: c.message, at: c.at, author: c.author, path: folder, gone: walk.gone.has(`${c.sha}\0${folder}`) });
      if (out.length >= limit) return out;
      const source = walk.renamed.get(`${c.sha}\0${folder}`);
      if (source) {
        next = { folder: source, from: index + 1 };
        break;
      }
    }
    // Strictly older commits each time: a chain of renames ends.
    if (!next) return out;
    folder = next.folder;
    from = next.from;
  }
}

/** The widget folders of a commit, sorted: names that are widget names only. */
export async function foldersAt(git: Git, commit: string): Promise<string[]> {
  const result = await git.run(['ls-tree', '-z', '--full-tree', commit, '--', 'widgets/']);
  if (result.code !== 0) return [];
  const names: string[] = [];
  for (const record of result.stdout.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [, type] = record.slice(0, tab).split(' ');
    const folder = folderOf(`${record.slice(tab + 1)}/x`);
    if (type === 'tree' && folder) names.push(folder);
  }
  return names.sort();
}

/**
 * The widgets' own history for HEAD `head`: the versions of every widget of the latest commit (the
 * first 200 by name, as the snapshot keeps them) and of every widget that one of `commits` removed,
 * at most `perWidget` each, with the data version of each; and which widgets each commit changed.
 */
export async function widgetHistory(git: Git, head: string, commits: readonly Commit[], perWidget = MAX_WIDGET_COMMITS): Promise<WidgetHistoryReport> {
  const walk = await walkOf(git, head);
  const current = (await foldersAt(git, head)).slice(0, MAX_WIDGETS);
  const onBoard = new Set(current);
  const reported = new Set(commits.slice(0, MAX_HISTORY).map((c) => c.sha));

  // Removed: a folder not in the latest commit whose newest commit took it away, without a rename,
  // and is among the commits reported. The newest removals first, at most 200.
  const removed: Array<{ name: string; sha: string; index: number }> = [];
  for (const [folder, indexes] of walk.byFolder) {
    if (onBoard.has(folder)) continue;
    const index = indexes[0]!;
    const c = walk.commits[index]!;
    const key = `${c.sha}\0${folder}`;
    if (!reported.has(c.sha) || !walk.gone.has(key) || walk.renamedAway.has(key)) continue;
    removed.push({ name: folder, sha: c.sha, index });
  }
  removed.sort((a, b) => a.index - b.index || (a.name < b.name ? -1 : 1));
  removed.splice(MAX_WIDGETS);

  const lists = new Map<string, WidgetVersion[]>();
  for (const name of [...current, ...removed.map((r) => r.name)]) lists.set(name, versionsIn(walk, name, perWidget));

  // Each version's widget.json, and the title a removed widget last had: one question to git.
  const wanted: string[] = [];
  for (const versions of lists.values()) for (const v of versions) if (!v.gone) wanted.push(`${v.sha}:widgets/${v.path}/widget.json`);
  for (const r of removed) wanted.push(`${r.sha}^:widgets/${r.name}/widget.json`);
  const manifests = await factsOf(git).manifestsOf(git, wanted);

  const widgets: Record<string, WidgetCommit[]> = {};
  for (const [name, versions] of lists) {
    widgets[name] = versions.map((v) => ({
      sha: v.sha,
      message: v.message,
      at: v.at,
      author: v.author,
      dataVersion: v.gone ? null : (manifests.get(`${v.sha}:widgets/${v.path}/widget.json`)?.dataVersion ?? null),
    }));
  }
  const removedWidgets: Record<string, RemovedWidget> = {};
  for (const r of removed) removedWidgets[r.name] = { removed: r.sha, title: manifests.get(`${r.sha}^:widgets/${r.name}/widget.json`)?.title ?? r.name };

  const changed = new Map<string, string[]>();
  for (const c of walk.commits) changed.set(c.sha, [...c.touched].sort().slice(0, MAX_WIDGETS));
  return { widgets, removedWidgets, changed };
}

/** Every version of one widget from `head`, newest first, with no limit: what a restore looks up. */
export async function versionsOf(git: Git, head: string, name: string): Promise<WidgetVersion[]> {
  if (!WIDGET_NAME.test(name)) return [];
  return versionsIn(await walkOf(git, head), name, Number.POSITIVE_INFINITY);
}

/** What the widget.json of `<rev>:widgets/<folder>` says, or null. */
export async function manifestAt(git: Git, rev: string, folder: string): Promise<ManifestFacts | null> {
  if (!WIDGET_NAME.test(folder)) return null;
  const name = `${rev}:widgets/${folder}/widget.json`;
  return (await factsOf(git).manifestsOf(git, [name])).get(name) ?? null;
}

/** What `PUT /api/workspace/history` carries. */
export interface HistoryBody {
  head: string;
  commits: Array<Commit & { widgets?: string[] }>;
  widgets?: Record<string, WidgetCommit[]>;
  removedWidgets?: Record<string, RemovedWidget>;
}

/** The hub takes at most 8 MB; the runner stays below that with room for JSON's own escaping. */
export const MAX_HISTORY_BODY_BYTES = 7 * 1024 * 1024;

/**
 * The history upload: the board's commits, each with the widgets it changed, and the
 * widgets' own histories. Should the body grow beyond MAX_HISTORY_BODY_BYTES, each widget keeps
 * fewer of its newest commits (25, 12, ...) until it fits.
 */
export async function historyBody(git: Git, head: string, commits: readonly Commit[]): Promise<HistoryBody> {
  const report = await widgetHistory(git, head, commits);
  const withWidgets = commits.map((c) => ({ ...c, widgets: report.changed.get(c.sha) ?? [] }));
  for (let per = MAX_WIDGET_COMMITS; ; per = Math.floor(per / 2)) {
    const widgets: Record<string, WidgetCommit[]> = {};
    for (const [name, list] of Object.entries(report.widgets)) widgets[name] = list.slice(0, Math.max(per, 1));
    const body: HistoryBody = { head, commits: withWidgets, widgets, removedWidgets: report.removedWidgets };
    if (per <= 1 || Buffer.byteLength(JSON.stringify(body)) <= MAX_HISTORY_BODY_BYTES) return body;
  }
}
