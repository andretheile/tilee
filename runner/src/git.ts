// Git through child processes. The repo is the user's own, inside their own container.
//
// An agent can write everything in the repository, .git/config and .git/info included, and the
// home folder with git's global files. So no call of the runner may let those files decide what git
// runs: every call goes through `run`, which gives git a fixed set of
// settings at command-line scope (read after every config file and its includes, so they win), an
// environment without the caller's git variables, and per-command options for the diff family.
//
//   hooks                        core.hooksPath=/dev/null
//   file-system monitor          core.fsmonitor=false
//   filter drivers               filter.<name>.clean, smudge, process emptied and required=false, for
//                                every <name> that any config file defines (read just before the call),
//                                also of repositories that the index holds as submodules
//   external diff, textconv      diff.external and diff.<name>.command, textconv emptied; --no-ext-diff
//                                and --no-textconv on every diff, log and show
//   merge drivers                merge.<name>.driver emptied (the runner never merges content anyway)
//   pager, editor                --no-pager, GIT_PAGER and core.pager empty; GIT_EDITOR, core.editor
//                                and sequence.editor ":" (git's own "no editor")
//   signing                      commit.gpgSign, tag.gpgSign, log.showSignature false; gpg programs
//                                emptied
//   credentials, ssh, network    no transport at all (GIT_ALLOW_PROTOCOL empty, protocol.allow=never),
//                                credential.helper, core.askPass, core.sshCommand emptied, no lazy fetch
//   templates                    GIT_TEMPLATE_DIR empty: `git init` copies nothing from ~/.gitconfig's
//                                init.templateDir
//   files outside the repo       no system config; core.excludesFile and core.attributesFile /dev/null;
//                                no system attributes
//   hiding a change              GIT_DIR and GIT_WORK_TREE fixed (core.worktree cannot point elsewhere),
//                                no untracked cache, sparse checkout, ignoreStat, replace objects;
//                                submodules are never entered (--ignore-submodules=dirty, no recursion)
//   background work              no automatic gc or maintenance after a commit
//
// What no option switches off: `include.path` and `includeIf` in a config file are always followed.
// An included file can do no more than the repository's own config, because everything above is set
// at command-line scope after it, and the driver names in it are found because the lookup follows
// includes too. That lookup is a separate git call, so a process that keeps rewriting the config can
// in principle add a new driver name between it and the call itself.
//
// In a workspace container git runs only as `work`, through work's exec service (the
// spawner given to the constructor); the runner itself never runs git. The repository belongs to
// work, and every call names it as a safe directory, so that git never refuses it because another
// user owns it. .git is open to the group repo only (init.ts makes
// it so); what git makes inside it is group-writable through the umask of 002.
// Git 2.47 and 2.50 run hooks only from core.hooksPath; a git with hooks in config files
// (hook.<name>.command) needs those reset here too.

import path from 'node:path';
import { IMAGE_GIT, plainSpawn, type Spawner } from './exec.ts';
import { IMAGE_HELPER, RepoFiles } from './repo-files.ts';

class GitError extends Error {
  readonly code: number | null;
  readonly stderr: string;
  constructor(command: string, code: number | null, stderr: string) {
    const detail = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300);
    super(`git ${command} failed${code === null ? '' : ` (exit ${code})`}${detail ? `: ${detail}` : ''}`);
    this.code = code;
    this.stderr = stderr;
  }
}

interface GitResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

export interface Commit {
  sha: string;
  message: string;
  at: string;
  author: string;
}

interface TreeEntry {
  mode: string;
  type: string;
  oid: string;
  size: number;
  path: string;
}

/** Identity used for the runner's own commits when git has none configured. */
export const FALLBACK_IDENTITY = { name: 'Board workspace', email: 'workspace@board.invalid' };

/** Settings of every call, at command-line scope (see the table at the top). */
const SAFE_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['diff.external', ''],
  ['core.pager', ''],
  ['core.editor', ':'],
  ['sequence.editor', ':'],
  ['commit.gpgSign', 'false'],
  ['tag.gpgSign', 'false'],
  ['log.showSignature', 'false'],
  ['gpg.program', ''],
  ['gpg.openpgp.program', ''],
  ['gpg.x509.program', ''],
  ['gpg.ssh.program', ''],
  ['gpg.ssh.defaultKeyCommand', ''],
  ['protocol.allow', 'never'],
  ['credential.helper', ''],
  ['core.askPass', ''],
  ['core.sshCommand', ''],
  ['core.excludesFile', '/dev/null'],
  ['core.attributesFile', '/dev/null'],
  ['core.untrackedCache', 'false'],
  ['core.sparseCheckout', 'false'],
  ['index.sparse', 'false'],
  ['core.ignoreStat', 'false'],
  ['submodule.recurse', 'false'],
  ['diff.ignoreSubmodules', 'dirty'],
  ['status.submoduleSummary', 'false'],
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
  ['core.quotePath', 'false'],
];

/** Environment of every call. Every other GIT_* variable of the runner's environment is dropped. */
const SAFE_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0', // a status or diff never competes with an agent that is committing
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_PAGER: '',
  GIT_EDITOR: ':',
  GIT_SEQUENCE_EDITOR: ':',
  GIT_ASKPASS: '',
  GIT_ALLOW_PROTOCOL: '',
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_TEMPLATE_DIR: '',
};
/** The runner's own git variables that pass: identity and dates, and a test's private global config. */
const KEPT_ENV = new Set(['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE', 'GIT_CONFIG_GLOBAL']);
/** Other programs git would start from the environment. */
const DROPPED_ENV = new Set(['PAGER', 'EDITOR', 'VISUAL', 'SSH_ASKPASS', 'LESSOPEN', 'LESSCLOSE']);
/** What one call may add (`extraEnv`): a temporary index, and literal pathspecs. */
const CALL_ENV = new Set(['GIT_INDEX_FILE', 'GIT_LITERAL_PATHSPECS']);

/** Options that go right after these subcommands. */
const DIFF_OPTIONS = ['--no-ext-diff', '--no-textconv'];
const COMMAND_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  diff: [...DIFF_OPTIONS, '--ignore-submodules=dirty'],
  'diff-index': [...DIFF_OPTIONS, '--ignore-submodules=dirty'],
  'diff-files': [...DIFF_OPTIONS, '--ignore-submodules=dirty'],
  'diff-tree': DIFF_OPTIONS, // two trees: a submodule is a commit id there, and its change must show
  log: [...DIFF_OPTIONS, '--no-show-signature'],
  show: [...DIFF_OPTIONS, '--no-show-signature'],
  status: ['--ignore-submodules=dirty'],
};
/**
 * Subcommands that never read a file of the working folder, so no driver can apply. Anything that
 * writes an index is not one of them (write-tree, read-tree, update-index): git then reads every
 * entry that may have changed within the same second, through its clean filter.
 */
const NO_CONTENT = new Set(['rev-parse', 'ls-tree', 'config', 'update-ref', 'commit-tree', 'init']);
/** The only settings a caller may give with -c: an identity for a commit (identityArgs). */
const CALLER_CONFIG = /^user\.(name|email)=/;

/** The driver settings that run a program, per section; each is emptied for every name found. */
const DRIVER_KEYS: Readonly<Record<string, ReadonlyArray<readonly [string, string]>>> = {
  filter: [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']],
  diff: [['command', ''], ['textconv', '']],
  merge: [['driver', '']],
};
const DRIVER_LOOKUP = ['config', '--null', '--get-regexp', '^(filter|diff|merge)\\.'];
/** How deep repositories nested in the index are searched for driver names; deeper ones are refused. */
const MAX_NESTED = 3;

/** The driver names that the config files (and their includes) define, from `git config --null --get-regexp` output. */
export function driverNames(output: string): Array<readonly [string, string]> {
  const found = new Map<string, readonly [string, string]>();
  for (const record of output.split('\0')) {
    const key = record.split('\n', 1)[0] ?? '';
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    if (first < 0 || last <= first) continue; // no subsection: diff.external and the like
    const section = key.slice(0, first);
    const name = key.slice(first + 1, last);
    if (DRIVER_KEYS[section]) found.set(`${section}\0${name}`, [section, name]);
  }
  return [...found.values()];
}

/**
 * How git is started when the constructor is given nothing: plainly as `git`, or (a container test)
 * as work, by the image's full path, which is the only git the work service starts for the runner.
 */
let defaultSpawner: Spawner = plainSpawn;
let defaultBinary = 'git';
export function setDefaultGitSpawner(spawner: Spawner, binary = defaultBinary): void {
  defaultSpawner = spawner;
  defaultBinary = binary;
}

export class Git {
  readonly dir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly spawner: Spawner;
  /** The program: `git` from the search path, or in a container the image's git by its full path. */
  private readonly binary: string;
  private readonly safeDirectory: string;
  /** Calls going now, and an exclusive section (exclusive) that new calls wait for. */
  private active = 0;
  private gate: Promise<void> | null = null;
  private drained: Array<() => void> = [];
  private repoFiles: RepoFiles | null = null;

  /**
   * The repo's files, changed and read through the repo's helper as work (the
   * same user and service as git, and under the same lock), never with the runner's own rights.
   */
  get files(): RepoFiles {
    const inImage = this.binary === IMAGE_GIT;
    this.repoFiles ??= new RepoFiles({ root: this.dir, spawner: inImage ? this.spawner : undefined, command: inImage ? IMAGE_HELPER : undefined, wrap: (fn) => this.track(fn) });
    return this.repoFiles;
  }

  constructor(dir: string, env: NodeJS.ProcessEnv = process.env, spawner?: Spawner, binary?: string) {
    this.dir = dir;
    this.spawner = spawner ?? defaultSpawner;
    this.binary = binary ?? (spawner ? 'git' : defaultBinary);
    this.safeDirectory = path.resolve(dir);
    const base: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
      if ((key.startsWith('GIT_') && !KEPT_ENV.has(key)) || DROPPED_ENV.has(key)) continue;
      base[key] = value;
    }
    const worktree = path.resolve(dir);
    this.env = { ...base, ...SAFE_ENV, GIT_DIR: path.join(worktree, '.git'), GIT_WORK_TREE: worktree };
  }

  /** `extraEnv` adds to git's environment for this call only: GIT_INDEX_FILE or GIT_LITERAL_PATHSPECS. */
  async run(args: readonly string[], input?: string | Buffer, extraEnv?: NodeJS.ProcessEnv): Promise<GitResult> {
    let at = 0;
    while (args[at] === '-c') {
      if (!CALLER_CONFIG.test(args[at + 1] ?? '')) throw new Error(`the runner gives git no setting but an identity (got -c ${args[at + 1] ?? ''})`);
      at += 2;
    }
    const command = args[at] ?? '';
    for (const key of Object.keys(extraEnv ?? {})) {
      if (!CALL_ENV.has(key)) throw new Error(`git calls take no ${key} of their own`);
    }
    const config: Array<readonly [string, string]> = [...SAFE_CONFIG];
    if (!NO_CONTENT.has(command)) {
      for (const [section, name] of await this.drivers(extraEnv?.GIT_INDEX_FILE)) {
        for (const [variable, value] of DRIVER_KEYS[section] ?? []) config.push([`${section}.${name}.${variable}`, value]);
      }
    }
    const argv = ['--no-pager', ...args.slice(0, at), command, ...(COMMAND_OPTIONS[command] ?? []), ...args.slice(at + 1)];
    return this.spawn(argv, input, { ...this.withConfig(config), ...extraEnv });
  }

  /**
   * Every driver name that the config files define, of this repository and of every repository
   * that its index holds as a submodule: `git add` runs `git status` inside those, which reads their
   * own config, and the settings of the call reach that git too.
   */
  private async drivers(index: string | undefined): Promise<Array<readonly [string, string]>> {
    const found = new Map<string, readonly [string, string]>();
    const visit = async (gitDir: string, worktree: string, indexFile: string | undefined, depth: number): Promise<void> => {
      const env = { ...this.withConfig(SAFE_CONFIG, { GIT_DIR: gitDir, GIT_WORK_TREE: worktree }), ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) };
      const lookup = await this.spawn(DRIVER_LOOKUP, undefined, env);
      if (lookup.code !== 0 && lookup.code !== 1) throw new GitError('config', lookup.code, lookup.stderr); // 1: none defined
      for (const entry of driverNames(lookup.stdout.toString('utf8'))) found.set(entry.join('\0'), entry);
      const staged = await this.spawn(['ls-files', '--stage', '-z'], undefined, env);
      if (staged.code !== 0) return; // not a repository yet: nothing nested
      for (const record of staged.stdout.toString('utf8').split('\0')) {
        if (!record.startsWith('160000 ')) continue;
        const nested = path.join(worktree, record.slice(record.indexOf('\t') + 1));
        // Asked through the helper: a link on the way counts as not there.
        const there = await this.files.stat(path.join(nested, '.git')).then((st) => st.type !== 'missing', () => true);
        if (!there) continue; // not checked out: git does not enter it
        if (depth >= MAX_NESTED) throw new Error(`a repository nested more than ${MAX_NESTED} deep (${path.relative(this.dir, nested)}): the runner does not run git here`);
        await visit(path.join(nested, '.git'), nested, undefined, depth + 1);
      }
    };
    await visit(this.env.GIT_DIR ?? '', this.env.GIT_WORK_TREE ?? '', index, 0);
    return [...found.values()];
  }

  /** This instance's environment with `config` as GIT_CONFIG_COUNT pairs, which keep any name intact. */
  private withConfig(config: ReadonlyArray<readonly [string, string]>, place: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const all = [...config, ['safe.directory', place.GIT_WORK_TREE ?? this.safeDirectory] as const];
    const env: NodeJS.ProcessEnv = { ...this.env, ...place, GIT_CONFIG_COUNT: String(all.length) };
    all.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    });
    return env;
  }

  /**
   * Runs `fn` while no git call of this instance is going and none starts: ending every process of
   * work must not cut off a git call of the runner's own.
   */
  async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    while (this.gate) await this.gate;
    let release!: () => void;
    this.gate = new Promise((resolve) => {
      release = resolve;
    });
    try {
      if (this.active > 0) await new Promise<void>((resolve) => this.drained.push(resolve));
      return await fn();
    } finally {
      this.gate = null;
      release();
    }
  }

  private spawn(argv: readonly string[], input: string | Buffer | undefined, env: NodeJS.ProcessEnv): Promise<GitResult> {
    return this.track(() => this.spawnNow(argv, input, env));
  }

  /** Runs `fn` as one of this instance's calls: it waits for an exclusive section, and one waits for it. */
  async track<T>(fn: () => Promise<T>): Promise<T> {
    while (this.gate) await this.gate;
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      if (this.active === 0) for (const resolve of this.drained.splice(0)) resolve();
    }
  }

  private spawnNow(argv: readonly string[], input: string | Buffer | undefined, env: NodeJS.ProcessEnv): Promise<GitResult> {
    return new Promise((resolve, reject) => {
      const child = this.spawner(this.binary, argv, { cwd: this.dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let err = '';
      child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        err = (err + chunk).slice(-8192);
      });
      child.on('error', reject);
      child.on('close', (code: number | null) => resolve({ code, stdout: Buffer.concat(out), stderr: err }));
      child.stdin?.on('error', () => {}); // git may exit before reading all input
      child.stdin?.end(input);
    });
  }

  /** Runs git and returns stdout as text; throws GitError on a non-zero exit. */
  async text(args: readonly string[], input?: string | Buffer, extraEnv?: NodeJS.ProcessEnv): Promise<string> {
    const result = await this.run(args, input, extraEnv);
    if (result.code !== 0) throw new GitError(args.find((a, i) => a !== '-c' && args[i - 1] !== '-c') ?? '', result.code, result.stderr);
    return result.stdout.toString('utf8');
  }

  /** The commit HEAD points to, or null when there is none (no repo, or no commit yet). */
  async head(): Promise<string | null> {
    const result = await this.run(['rev-parse', '-q', '--verify', 'HEAD^{commit}']);
    if (result.code !== 0) return null;
    return result.stdout.toString('utf8').trim() || null;
  }

  /** Resolves a user-supplied commit id. Only hex ids are accepted, so it can never be read as an option. */
  async resolveCommit(id: string): Promise<string | null> {
    if (!/^[0-9a-f]{4,64}$/i.test(id)) return null;
    const result = await this.run(['rev-parse', '-q', '--verify', '--end-of-options', `${id}^{commit}`]);
    if (result.code !== 0) return null;
    return result.stdout.toString('utf8').trim() || null;
  }

  async lsTree(commit: string): Promise<TreeEntry[]> {
    const out = await this.text(['ls-tree', '-r', '-z', '-l', '--full-tree', commit]);
    const entries: TreeEntry[] = [];
    for (const record of out.split('\0')) {
      if (!record) continue;
      const tab = record.indexOf('\t');
      if (tab < 0) continue;
      const [mode = '', type = '', oid = '', size = ''] = record.slice(0, tab).trim().split(/\s+/);
      entries.push({ mode, type, oid, size: size === '-' ? 0 : Number(size), path: record.slice(tab + 1) });
    }
    return entries;
  }

  /** Reads blobs in one `git cat-file --batch` call. Missing objects are left out of the map. */
  async readBlobs(oids: readonly string[]): Promise<Map<string, Buffer>> {
    const blobs = new Map<string, Buffer>();
    const wanted = [...new Set(oids)];
    if (wanted.length === 0) return blobs;
    const result = await this.run(['cat-file', '--batch'], `${wanted.join('\n')}\n`);
    if (result.code !== 0) throw new GitError('cat-file', result.code, result.stderr);
    const out = result.stdout;
    let pos = 0;
    while (pos < out.length) {
      const eol = out.indexOf(0x0a, pos);
      if (eol < 0) break;
      const header = out.subarray(pos, eol).toString('utf8').split(' ');
      pos = eol + 1;
      if (header[1] === 'missing' || header.length < 3) continue;
      const size = Number(header[2]);
      blobs.set(header[0] ?? '', out.subarray(pos, pos + size));
      pos += size + 1; // content, then a newline
    }
    return blobs;
  }

  /** Newest first, starting at `from` (a commit id read before, so that head and list agree). */
  async history(limit: number, from: string): Promise<Commit[]> {
    const out = await this.text(['log', `-n${limit}`, '--format=%H%x1f%s%x1f%aI%x1f%an%x1e', from, '--']);
    const commits: Commit[] = [];
    for (const record of out.split('\x1e')) {
      const fields = record.replace(/^\n/, '').split('\x1f');
      if (fields.length < 4) continue;
      const [sha = '', message = '', at = '', author = ''] = fields;
      const date = new Date(at);
      commits.push({ sha, message, at: Number.isNaN(date.getTime()) ? at : date.toISOString(), author });
    }
    return commits;
  }

  /**
   * The paths that `from..to` changed and that are still there at `to` (added, changed or renamed
   * to; not deleted), relative to the repository.
   */
  async changedPaths(from: string, to: string): Promise<string[]> {
    const out = await this.text(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', from, to, '--']);
    return out.split('\0').filter(Boolean);
  }

  /** `-c` arguments that supply an identity for a commit when git has none configured. */
  async identityArgs(): Promise<string[]> {
    const args: string[] = [];
    const configured = async (key: string) => (await this.run(['config', '--get', key])).stdout.toString().trim() !== '';
    if (!this.env.GIT_COMMITTER_NAME && !this.env.GIT_AUTHOR_NAME && !(await configured('user.name'))) {
      args.push('-c', `user.name=${FALLBACK_IDENTITY.name}`);
    }
    if (!this.env.GIT_COMMITTER_EMAIL && !this.env.GIT_AUTHOR_EMAIL && !this.env.EMAIL && !(await configured('user.email'))) {
      args.push('-c', `user.email=${FALLBACK_IDENTITY.email}`);
    }
    return args;
  }

  /** A path inside the repository's git folder, such as `info/exclude` or `index`, as an absolute path. */
  async gitPath(name: string): Promise<string> {
    const rel = (await this.text(['rev-parse', '--git-path', name])).trim();
    return path.resolve(this.dir, rel);
  }

  /** True when the working folder has changes against HEAD, untracked files included. */
  async isDirty(): Promise<boolean> {
    const out = await this.text(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    return out.length > 0;
  }

  /** Commits everything in the working folder, new and deleted files included; false when there was nothing. */
  async commitAll(message: string): Promise<boolean> {
    if (!(await this.isDirty())) return false;
    const identity = await this.identityArgs();
    await this.text(['add', '--all']);
    if ((await this.run(['diff', '--cached', '--quiet'])).code !== 1) return false;
    await this.text([...identity, 'commit', '--quiet', '-m', message]);
    return true;
  }
}
