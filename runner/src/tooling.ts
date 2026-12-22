// Keeping an existing workspace's tooling current. The template's tooling files (the helper CLI and
// the agents' manuals) live in the user's repository, so a new image does not reach a workspace
// that was created earlier. On every start the runner brings each one up to date when it differs
// from the image's version and nobody changed it since it was written; a file someone changed is
// left alone and named in the log. Widgets, board.json and theme.json are never touched: the
// template has no widgets (a new board starts empty), and a workspace's own widget changes only when
// its user asks their builder.
//
// "Nobody changed it" means its content is the version the runner wrote (recorded in
// .board/tooling.json). Updated files are committed as one commit of their own, so the history
// says what happened and no builder commit carries them under the user's words.
//
// The files of the repo are read and written through the repo's helper as work (git.files), never
// with the runner's own rights, and through no link.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Git } from './git.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

/**
 * The template files that are tooling, not the user's board: the helper CLI, the manuals, the
 * worked examples that AGENTS.md and the manuals point to, which are no widgets,
 * and the builder's topic files in manual/, which AGENTS.md points to as well.
 */
export const TOOLING_FILES = [
  'bin/board', 'AGENTS.md', 'ASSISTANT.md', 'CLAUDE.md',
  'examples/connect/widget.json', 'examples/connect/connect.mjs', 'examples/connect/refresh.mjs',
  // The reference tiles AGENTS.md points to: an interactive one, and one a refresh script fills with a chart.
  'examples/todo/widget.json', 'examples/todo/index.html',
  'examples/weather/widget.json', 'examples/weather/index.html', 'examples/weather/refresh.mjs',
  'manual/storage.md', 'manual/jobs.md', 'manual/python.md',
  // Searching the library, reading an entry, the offer cards, preparing an offer.
  'manual/library.md',
  // A site of the account.
  'manual/sites.md',
  // A tile whose refresh script runs at a connector at home.
  'manual/home.md',
  // A routine that its widget's refresh script or job starts.
  'manual/routines.md',
  // Widgets and sites a source publishes from outside.
  'manual/sources.md',
  // Main tiles and their sub-tiles in board.json.
  'manual/layout.md',
  // The look (theme.json's fields, the colour plates).
  'manual/look.md',
  // A tile at rest and opened: its cover, its detail, its sizes and its line.
  'manual/cover.md',
  // A tile on a phone: its frames there, charts drawn for their box, a finger, fields at 16 px.
  'manual/phone.md',
  // Projects that exist as repositories (its pointer is in bin/board's `project`).
  'manual/projects.md',
  // A tile around a project's package from PyPI: its manual and its scaffold.
  'manual/package-tiles.md',
  // A tile from a spreadsheet the user attached.
  'manual/spreadsheets.md',
  // A tile's playbook: how the assistant works with it.
  'manual/playbooks.md',
  // Repairing a tile whose refresh script fails run after run.
  'manual/repair.md',
  // A tile that reads its file by itself: a made-up duty roster, and its changed second version.
  'examples/duty-roster/widget.json', 'examples/duty-roster/index.html', 'examples/duty-roster/intake.py',
  'examples/duty-roster/roster-2027-01.xlsx', 'examples/duty-roster/roster-2027-01-new.xlsx',
  'examples/package-tile/widget.json', 'examples/package-tile/index.html', 'examples/package-tile/refresh.py',
  'examples/package-tile/connect.py', 'examples/package-tile/job.py',
] as const;
export const TOOLING_COMMIT = 'Update the board tooling';
const RECORD = path.join('.board', 'tooling.json');

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * A file's mode with the group allowed to write it (and to enter it, for a folder, which also
 * passes its group on to what is made in it): in a workspace container the repo is shared by the
 * group repo. Harmless where there is one user.
 */
export function groupWritable(mode: number, folder = false): number {
  return mode | 0o060 | (folder ? 0o2010 : mode & 0o100 ? 0o010 : 0);
}

interface Record_ {
  version: 1;
  files: Record<string, string>;
}

interface ToolingResult {
  /** Files written: created or brought up to date. */
  written: string[];
  /** Files that differ from the image's version and were left alone. */
  kept: string[];
  /** The "Update the board tooling" commit, or null. */
  commit: string | null;
}

export async function updateTooling(opts: { dir: string; templateDir: string; git: Git; log: Logger }): Promise<ToolingResult> {
  const { templateDir, git, log } = opts;
  const written: string[] = [];
  const kept: string[] = [];
  const wanted = new Map<string, { data: Buffer; mode: number }>();
  for (const rel of TOOLING_FILES) {
    try {
      wanted.set(rel, { data: await fs.readFile(path.join(templateDir, rel)), mode: groupWritable((await fs.stat(path.join(templateDir, rel))).mode & 0o777) });
    } catch {
      // not part of this template
    }
  }
  // The record and every tooling file in one start of the helper; the writes in one more.
  const rels = [...wanted.keys()];
  const [recordResult, ...found] = await git.files.batch([{ op: 'read', path: RECORD }, ...rels.map((rel) => ({ op: 'read', path: rel }))]);
  let record: Record_ = { version: 1, files: {} };
  try {
    const parsed = recordResult?.ok && recordResult.type === 'file' ? (JSON.parse(Buffer.from(String(recordResult.data), 'base64').toString('utf8')) as Record_) : null;
    if (parsed && parsed.version === 1 && parsed.files && typeof parsed.files === 'object') record = parsed;
  } catch {
    // Missing or unreadable: a file that is not the image's version counts as changed.
  }
  const writes: Array<{ op: string; path: string; data: string; mode: number }> = [];
  rels.forEach((rel, i) => {
    const want = wanted.get(rel)!;
    const r = found[i];
    if (!r?.ok || (r.type !== 'file' && r.type !== 'missing')) {
      kept.push(rel);
      log.warn('tooling.kept', { path: rel, reason: !r?.ok ? `not readable (${r?.message ?? 'no answer'})` : r.type === 'link' ? 'a symbolic link' : 'not a regular file' });
      return;
    }
    const current = r.type === 'file' ? Buffer.from(String(r.data ?? ''), 'base64') : null;
    const wantedHash = sha256(want.data);
    const currentHash = current ? sha256(current) : null;
    if (currentHash === wantedHash) {
      record.files[rel] = wantedHash;
      if ((Number(r.mode) & 0o111) !== (want.mode & 0o111)) writes.push({ op: 'write', path: rel, data: want.data.toString('base64'), mode: want.mode });
      return;
    }
    const unchanged = currentHash === null || currentHash === record.files[rel];
    if (!unchanged) {
      kept.push(rel);
      log.warn('tooling.kept', {
        path: rel,
        reason: 'changed since it was written; delete it and restart the workspace to get the current version',
      });
      return;
    }
    writes.push({ op: 'write', path: rel, data: want.data.toString('base64'), mode: want.mode });
    record.files[rel] = wantedHash;
    written.push(rel);
    log.info(currentHash === null ? 'tooling.created' : 'tooling.updated', { path: rel });
  });
  writes.push({ op: 'write', path: RECORD, data: Buffer.from(`${JSON.stringify(record, null, 2)}\n`).toString('base64'), mode: 0o664 });
  const results = await git.files.batch(writes);
  results.forEach((r, i) => {
    if (!r.ok) throw new Error(`${writes[i]!.path} could not be written (${r.message ?? r.code})`);
  });

  let commit: string | null = null;
  if (written.length > 0) {
    try {
      // Only these paths: whatever else is uncommitted in the folder stays as it is.
      await git.text(['add', '--', ...written], undefined, { GIT_LITERAL_PATHSPECS: '1' });
      const staged = (await git.run(['diff', '--cached', '--quiet', '--', ...written], undefined, { GIT_LITERAL_PATHSPECS: '1' })).code === 1;
      if (staged) {
        await git.text([...(await git.identityArgs()), 'commit', '--quiet', '-m', TOOLING_COMMIT, '--', ...written], undefined, { GIT_LITERAL_PATHSPECS: '1' });
        commit = await git.head();
        log.info('tooling.committed', { commit: commit?.slice(0, 7), files: written.join(',') });
      }
    } catch (error) {
      log.warn('tooling.commit-failed', { error: errorText(error), files: written.join(','), left: 'uncommitted' });
    }
  }
  return { written, kept, commit };
}

/** `memory/`, the assistant's notes, is never committed: the runner lists it in .git/info/exclude. */
const MEMORY_EXCLUDE = '/memory/';
/**
 * The folder of a "Check" in the repo (`board-check-<id>`, check.ts), whose name
 * starts with no dot, is never committed either, and the check after an assistant run leaves it alone.
 */
const CHECK_EXCLUDE = '/board-check-*/';

/**
 * Adds `pattern` to .git/info/exclude, after its `note`, unless it is there. False when the file
 * cannot be written: a link or anything else is not written through.
 */
async function exclude(git: Git, log: Logger, pattern: string, note: string, what: string): Promise<boolean> {
  const file = await git.gitPath('info/exclude');
  const found = await git.files.read(file).catch(() => ({ type: 'other' as const }));
  if (found.type !== 'file' && found.type !== 'missing') {
    log.warn(`git.exclude-${what}-skipped`, { file: path.relative(git.dir, file), reason: found.type === 'link' ? 'a symbolic link' : 'not a regular file' });
    return false;
  }
  const current = found.type === 'file' ? found.data.toString('utf8') : '';
  if (current.split(/\r?\n/).some((line) => line.trim() === pattern)) return true;
  await git.files.write(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${note}${pattern}\n`, found.type === 'file' ? found.mode : 0o664, 0o2770);
  log.info(`git.exclude-${what}`, { file: path.relative(git.dir, file) });
  return true;
}

export async function excludeMemory(git: Git, log: Logger): Promise<void> {
  await exclude(git, log, MEMORY_EXCLUDE, '# The assistant\'s notes: never committed, never uploaded.\n', 'memory');
}

/** Git ignores the check's folder in the repo; throws when that cannot be made sure. */
export async function excludeCheckFolders(git: Git, log: Logger): Promise<void> {
  const done = await exclude(git, log, CHECK_EXCLUDE, '# The folder of a "Check" while it runs: never committed.\n', 'checks');
  if (!done) throw new Error('.git/info/exclude cannot be written, so the check\'s folder would not be kept out of git');
}
