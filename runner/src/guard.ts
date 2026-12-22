// The check after an assistant run. Before the run the runner records the
// working folder as a git tree; afterwards it compares, restores every tracked file the run changed
// or deleted, and moves every new file it created to .board/stray-<run id>/: a refresh script or
// the user in a shell may have made one meanwhile, and nothing is deleted. Ignored paths (.board/)
// are never part of either tree. The assistant's notes (memory/) are none of this check's business: they
// stay as they are and are not named, also in a repository that holds some from before they were
// ignored. The repository's own index, HEAD and files are not touched while recording.
//
// Every file of the repo this touches is read and written through the repo's
// helper as work (repo-files.ts), which follows no link at any part of a path; the folder for the
// new files is made new by that helper, only work can write it, and no path of the run leads there.
//
// What counts as ignored is what was ignored when the run began. A run cannot hide a new file by
// changing the rules: .git/info/exclude and .git/info/attributes are put back first, an exclude file
// outside the repository is never read (git.ts), a changed .gitignore is put back like any tracked
// file, and a new .gitignore that ignores itself is found without the ignore rules and moved away.

import { randomBytes } from 'node:crypto';
import type { Git } from './git.ts';
import type { ReadResult } from './repo-files.ts';

/** The commit that takes back what an assistant run committed by itself. */
export const UNDO_MESSAGE = 'Undo changes an assistant run made';
/** At most this many paths travel in an `end` event (the hub keeps 50, each at most 300 characters). */
export const REVERTED_MAX = 50;

const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };

/** Files in the git folder that decide what the check sees; a run's change to them is put back. */
const RULE_FILES = ['info/exclude', 'info/attributes'] as const;

/** A path as a gitignore pattern that matches exactly it, from the top of the repository. */
function literalPattern(rel: string): string | null {
  if (/[\n\r]/.test(rel) || / $/.test(rel)) return null; // not expressible; the caller's own filter still applies
  return `/${rel.replace(/[\\*?[\]!#]/g, (c) => `\\${c}`)}`;
}

/**
 * The working folder as a git tree: tracked files as they are now, plus untracked files that are
 * not ignored. Built in a temporary index that starts from the paths of the real one but without
 * their stat data, so every file is read: a copy of the index with its cached stat data could take
 * a file changed within the same second, at the same size, for unchanged.
 */
async function worktreeTree(git: Git): Promise<string> {
  const index = await git.gitPath('index');
  const tmp = `${index}.board-check-${randomBytes(8).toString('hex')}`;
  try {
    const env = { GIT_INDEX_FILE: tmp };
    // The paths git tracks now, staged ones included, read without taking the index's lock.
    const records = (await git.text(['ls-files', '--stage', '-z'])).split('\0').filter((r) => /^\d+ [0-9a-f]+ 0\t/.test(r));
    if (records.length) await git.text(['update-index', '-z', '--index-info'], `${records.join('\0')}\0`, env);
    await git.text(['add', '--all'], undefined, env);
    return (await git.text(['write-tree'], undefined, env)).trim();
  } finally {
    await git.files.remove(tmp).catch(() => {});
  }
}

interface Change {
  /** git's letter: A added, D deleted, M modified, T type changed. */
  status: string;
  path: string;
}

async function changesBetween(git: Git, before: string, after: string): Promise<Change[]> {
  if (before === after) return [];
  const out = await git.text(['diff-tree', '-r', '-z', '--no-renames', '--name-status', before, after]);
  const parts = out.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] ?? '';
    const file = parts[i + 1] ?? '';
    if (status && file) changes.push({ status: status[0] ?? 'M', path: file });
  }
  return changes;
}

/** Where the new files of an assistant run go, relative to the workspace: a folder made new for the run. */
export const STRAY_PARENT = '.board';
export const strayName = (run: string) => `stray-${run}`;

/**
 * Puts the changed paths back as they are in `before`: new ones are moved into a new folder
 * .board/stray-<run>/ (keeping their own relative path), the rest rewritten. Returns that folder,
 * or null when nothing new was there.
 */
async function putBack(git: Git, before: string, changes: readonly Change[], run: string, earlier: string | null = null): Promise<{ folder: string | null; moved: string[] }> {
  // New paths first: a file that became a folder (or the other way round) is cleared before its
  // old form comes back.
  const added = changes.filter((c) => c.status === 'A').map((c) => c.path);
  let folder: string | null = earlier;
  let moved: string[] = [];
  if (added.length) ({ folder, moved } = await git.files.stray(added, STRAY_PARENT, strayName(run), earlier));
  const rewrite = changes.filter((c) => c.status !== 'A').map((c) => c.path);
  if (rewrite.length) await git.text(['restore', `--source=${before}`, '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], `${rewrite.join('\0')}\0`, LITERAL);
  return { folder: moved.length ? folder : earlier, moved };
}

export interface CheckOutcome {
  /** Every path that was put back. */
  reverted: string[];
  /** The commit that took back what the run committed itself, if it did. */
  undo: string | null;
  /** Where the run's new files went (.board/stray-<run>[-n]), if any was moved there. */
  stray: string | null;
  /** The new files that were moved there (a part of `reverted`). */
  moved: string[];
}

type RuleState = ReadResult | { type: 'unreadable' };

/** The rule files as they are, read as work in one start of the helper, following no link. */
async function readStates(git: Git, files: readonly string[]): Promise<RuleState[]> {
  const results = await git.files.batch(files.map((file) => ({ op: 'read', path: git.files.rel(file) }))).catch(() => []);
  return files.map((_, i): RuleState => {
    const r = results[i];
    if (!r?.ok) return { type: 'unreadable' };
    if (r.type === 'file') return { type: 'file', data: Buffer.from(String(r.data ?? ''), 'base64'), mode: Number(r.mode), uid: Number(r.uid), size: Number(r.size) };
    if (r.type === 'link') return { type: 'link', target: String(r.target ?? '') };
    return { type: r.type === 'missing' ? 'missing' : 'other' };
  });
}

function sameState(a: RuleState, b: RuleState): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'file' && b.type === 'file') return a.data.equals(b.data);
  if (a.type === 'link' && b.type === 'link') return a.target === b.target;
  return true;
}

/**
 * What an assistant run must leave as it found it. `begin` records the state; `finish` compares and
 * puts back. Both must run while no builder run or restore changes the repository.
 */
export class AssistantCheck {
  private readonly git: Git;
  private readonly run: string;
  /** The working folder before the run, as a tree; a page edit during the run is taken into it (adopt). */
  private before: string;
  private readonly head: string | null;
  private readonly rules: Array<{ file: string; state: RuleState }>;
  /** What was ignored when the run began (folders end in "/"): never removed, whatever the run did to the ignore files. */
  private readonly ignored: string[];

  private constructor(git: Git, run: string, before: string, head: string | null, rules: Array<{ file: string; state: RuleState }>, ignored: string[]) {
    this.git = git;
    this.run = run;
    this.before = before;
    this.head = head;
    this.rules = rules;
    this.ignored = ignored;
  }

  static async begin(git: Git, run: string): Promise<AssistantCheck> {
    const head = await git.head();
    // Read as work, following no link: a link is recorded as a link, never read through.
    const files = await Promise.all(RULE_FILES.map((name) => git.gitPath(name)));
    const states = await readStates(git, files);
    const rules = files.map((file, i) => ({ file, state: states[i]! }));
    const ignored = (await git.text(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])).split('\0').filter(Boolean);
    return new AssistantCheck(git, run, await worktreeTree(git), head, rules, ignored);
  }

  /**
   * The user changed `rel` from the page during the run: its content in the folder now
   * becomes part of the state before the run, so that the check neither puts it back nor names it.
   * A later change by the run is still put back, to the user's version. Call it inside the git lock.
   */
  async adopt(rel: string): Promise<void> {
    const { git } = this;
    const index = await git.gitPath('index');
    const tmp = `${index}.board-adopt-${randomBytes(8).toString('hex')}`;
    try {
      const env = { GIT_INDEX_FILE: tmp };
      await git.text(['read-tree', this.before], undefined, env);
      await git.text(['add', '--all', '--', rel], undefined, { ...env, ...LITERAL });
      this.before = (await git.text(['write-tree'], undefined, env)).trim();
    } finally {
      await git.files.remove(tmp).catch(() => {});
    }
  }

  /** A new path that was ignored before the run (the run changed .gitignore): it existed, or is the notes'. */
  private wasIgnored(rel: string): boolean {
    return this.ignored.some((entry) => (entry.endsWith('/') ? rel.startsWith(entry) : rel === entry));
  }

  /**
   * New .gitignore files, found without any ignore rule (one that ignores itself is in neither tree,
   * yet hides every new file beside it). Folders that were ignored at the start are not searched.
   */
  private async newIgnoreFiles(): Promise<string[]> {
    const { git } = this;
    // The patterns in a file of a random name in .git, written as work through no link (git's
    // standard input is a socket in a container, which git cannot open as a file).
    const patterns = `${await git.gitPath('index')}.board-ignored-${randomBytes(8).toString('hex')}`;
    try {
      const lines = ['/memory/', `/${STRAY_PARENT}/stray-*/`, ...this.ignored.map(literalPattern).filter((p): p is string => p !== null)];
      await git.files.write(patterns, `${lines.join('\n')}\n`, 0o660);
      const found = (await git.text(['ls-files', '-z', '--others', `--exclude-from=${patterns}`, '--', ':(glob)**/.gitignore'])).split('\0').filter(Boolean);
      const fresh = found.filter((p) => !this.wasIgnored(p) && !p.startsWith('memory/') && !p.startsWith(`${STRAY_PARENT}/stray-`));
      if (fresh.length === 0) return [];
      const known = new Set((await git.text(['ls-tree', '-r', '-z', '--name-only', this.before, '--', ...fresh], undefined, LITERAL)).split('\0'));
      return fresh.filter((p) => !known.has(p));
    } finally {
      await git.files.remove(patterns).catch(() => {});
    }
  }

  async finish(): Promise<CheckOutcome> {
    const { git } = this;
    // The rule files in .git/info decide what counts; a run that edits one to hide a file gets it
    // back, as it was: a file with its content, a link as a link (never written through), nothing.
    const nowStates = await readStates(git, this.rules.map((r) => r.file));
    for (const [i, { file, state }] of this.rules.entries()) {
      if (state.type === 'unreadable' || state.type === 'dir' || state.type === 'other') continue;
      const now = nowStates[i]!;
      if (sameState(now, state)) continue;
      await git.files.remove(file, { recursive: true });
      if (state.type === 'file') await git.files.write(file, state.data, state.mode);
      else if (state.type === 'link') await git.files.symlink(file, state.target);
    }
    // Putting back .gitignore can make files visible that it hid, so compare again until nothing
    // is left (a few rounds at most).
    const reverted = new Set<string>();
    let stray: string | null = null;
    const moved = new Set<string>();
    for (let round = 0; round < 3; round++) {
      const changes = (await changesBetween(git, this.before, await worktreeTree(git))).filter(
        (c) => !c.path.startsWith('memory/') && !(c.status === 'A' && (this.wasIgnored(c.path) || c.path.startsWith(`${STRAY_PARENT}/stray-`))),
      );
      for (const hidden of await this.newIgnoreFiles()) {
        if (!changes.some((c) => c.path === hidden)) changes.push({ status: 'A', path: hidden });
      }
      if (changes.length === 0) break;
      const back = await putBack(git, this.before, changes, this.run, stray);
      stray = back.folder;
      for (const p of back.moved) moved.add(p);
      for (const c of changes) reverted.add(c.path);
    }
    const paths = [...reverted].sort();
    let undo: string | null = null;
    const head = await git.head();
    if (head !== this.head && paths.length > 0) undo = await this.commitUndo(paths);
    return { reverted: paths, undo, stray: moved.size ? stray : null, moved: [...moved].sort() };
  }

  /** The run committed by itself: one more commit puts those paths back in the history too. */
  private async commitUndo(paths: string[]): Promise<string | null> {
    const { git } = this;
    const differing = (await git.text(['diff', '--name-only', '-z', 'HEAD', '--', ...paths], undefined, LITERAL)).split('\0').filter(Boolean);
    if (differing.length === 0) return null;
    await git.text(['add', '--all', '--', ...differing], undefined, LITERAL);
    await git.text([...(await git.identityArgs()), 'commit', '--quiet', '-m', UNDO_MESSAGE, '--', ...differing], undefined, LITERAL);
    return git.head();
  }
}
