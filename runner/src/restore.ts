// Restoring the board. History is never rewritten: uncommitted work is saved in a commit
// first, then one new commit gets exactly the files of the chosen commit, so that afterwards
// `git diff <sha> HEAD` is empty. Widget data lives in the hub and is not touched.
//
// Restoring one widget is the same with one folder: the new commit is HEAD with
// `widgets/<name>/` replaced by that folder as it was in the chosen version, and nothing else, made
// from git's objects alone (the folder's tree is put in as it is, file modes included). A widget
// whose folder is not in HEAD (a removed widget) also gets its tile in the first free spot of
// board.json, in the same commit.

import { withTile } from '@tilee/rules/board-rules';
import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';
import { say, type Said } from './said.ts';
import { foldersAt, manifestAt, versionsOf } from './widget-history.ts';

interface RestoreResult {
  ok: boolean;
  message: string;
  /** The code of `message` where it is a sentence for the person. */
  messageSaid?: Said;
  commit?: string;
}

/** A result with the runner's sentence and its code. */
function said(ok: boolean, sentence: { text: string; said: Said | null }, commit?: string): RestoreResult {
  return { ok, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}), ...(commit ? { commit } : {}) };
}

export const SAVE_MESSAGE = 'Save changes before restore'; // said-ignore: a commit message

/** "2026-11-25 14:03 UTC" from an ISO time with offset, in the commit's own time zone. */
export function formatCommitTime(isoWithOffset: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(isoWithOffset.trim());
  if (!m) return isoWithOffset.trim();
  const zone = m[3] === 'Z' || m[3] === '+00:00' || m[3] === '-00:00' ? 'UTC' : `UTC${m[3]}`;
  return `${m[1]} ${m[2]} ${zone}`;
}

export async function restore(git: Git, requested: string): Promise<RestoreResult> {
  const target = await git.resolveCommit(requested);
  if (!target) return said(false, say('restore.no_commit', { sha: requested }));

  // 1. Save uncommitted work, including new and deleted files.
  await git.commitAll(SAVE_MESSAGE);

  const head = await git.head();
  if (!head) return said(false, say('restore.no_commits'));

  const [targetTree, headTree] = (await git.text(['rev-parse', `${target}^{tree}`, `${head}^{tree}`])).trim().split('\n');
  const short = (await git.text(['rev-parse', '--short=7', target])).trim();
  if (targetTree === headTree) {
    return said(true, say('restore.matches', { sha: short }), head);
  }

  // 2. One new commit whose tree is the chosen commit's tree, on top of HEAD.
  const when = formatCommitTime((await git.text(['show', '-s', '--format=%aI', target])).trim());
  const message = `Restore the board from ${when} (${short})`; // said-ignore: the commit message
  const identity = await git.identityArgs();
  const commit = (await git.text([...identity, 'commit-tree', targetTree ?? '', '-p', head, '-m', message])).trim();

  // 3. Bring index and working folder from HEAD to the new tree. A two-tree read-tree refuses to
  //    overwrite a change made since step 1, so nothing an agent writes meanwhile is lost; then
  //    move HEAD (its branch) only if it still points where it did.
  await git.run(['update-index', '-q', '--refresh']); // stale stat data would read as "not uptodate"
  await git.text(['read-tree', '-m', '-u', head, commit]);
  await git.text(['update-ref', '-m', `restore: ${message}`, 'HEAD', commit, head]);
  return { ok: true, message, commit };
}

/** One entry of `git ls-tree -z` (or of `mktree -z` input): mode, type, object and name. */
interface TreeRecord {
  mode: string;
  type: string;
  oid: string;
  name: string;
}

async function readTree(git: Git, tree: string): Promise<TreeRecord[]> {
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

/** A tree made of `records`, with `name` set to `entry` (or taken out with null). */
async function treeWith(git: Git, records: readonly TreeRecord[], name: string, entry: Omit<TreeRecord, 'name'> | null): Promise<string> {
  const kept = records.filter((r) => r.name !== name);
  if (entry) kept.push({ ...entry, name });
  const input = kept.map((r) => `${r.mode} ${r.type} ${r.oid}\t${r.name}\0`).join('');
  return (await git.text(['mktree', '-z'], input)).trim();
}

/** The object at `<rev>:<path>`, or null. Only paths the runner made (`widgets/<name>`, `board.json`). */
async function objectAt(git: Git, rev: string, file: string): Promise<string | null> {
  const result = await git.run(['rev-parse', '-q', '--verify', '--end-of-options', `${rev}:${file}`]);
  return result.code === 0 ? result.stdout.toString('utf8').trim() || null : null;
}

// Where a removed widget's tile goes: the first free spot, as a take places one, by the rules the
// hub applies too (board-rules.ts); never a second tile of a widget that is a
// tile or a sub-tile already.
export { withTile } from '@tilee/rules/board-rules';

/**
 * Restores widget `name` to the version of commit `requested`: saves
 * uncommitted work first, then makes one commit in which `widgets/<name>/` equals that folder in
 * that version and nothing else changed; for a removed widget also its tile. `requested` must be
 * one of the widget's commits. A commit that removed the folder stands for the last version before
 * it: "Bring back" restores a removed widget from the last commit that still had it.
 */
export async function restoreWidget(git: Git, name: string, requested: string): Promise<RestoreResult> {
  // Every refusal is a sentence for the person, with its code.
  if (!WIDGET_NAME.test(name)) return said(false, say('restore.widget.not_a_name', { name: name.slice(0, 60) }));
  const target = await git.resolveCommit(requested);
  if (!target) return said(false, say('restore.no_commit', { sha: requested.slice(0, 64) }));
  const before = await git.head();
  if (!before) return said(false, say('restore.no_commits'));

  // The version: looked up before anything is saved, so that a save commit cannot push it out.
  const versions = await versionsOf(git, before, name);
  const at = versions.findIndex((v) => v.sha === target);
  const short = target.slice(0, 7);
  if (at < 0) return said(false, say('restore.widget.not_changed', { sha: short, name }));
  const version = versions.slice(at).find((v) => !v.gone);
  if (!version) return said(false, say('restore.widget.no_version', { name, sha: short }));
  const folder = await objectAt(git, version.sha, `widgets/${version.path}`);
  if (!folder || (await git.text(['cat-file', '-t', folder])).trim() !== 'tree') {
    return said(false, say('restore.widget.not_a_folder', { path: version.path, sha: version.sha.slice(0, 7) }));
  }
  const restored = await manifestAt(git, version.sha, version.path);

  // 1. Save uncommitted work, including new and deleted files.
  await git.commitAll(SAVE_MESSAGE);
  const head = (await git.head()) ?? before;

  // 2. HEAD's tree with that folder put in; for a widget that is not there, also its tile.
  const removed = !(await foldersAt(git, head)).includes(name);
  const current = removed ? null : await manifestAt(git, head, name);
  const headTree = (await git.text(['rev-parse', `${head}^{tree}`])).trim();
  const root = await readTree(git, headTree);
  const widgetsEntry = root.find((r) => r.name === 'widgets' && r.type === 'tree');
  const widgets = widgetsEntry ? await readTree(git, widgetsEntry.oid) : [];
  const widgetsTree = await treeWith(git, widgets, name, { mode: '040000', type: 'tree', oid: folder });
  let rootRecords = root;
  let unplaced = false;
  if (removed) {
    const boardEntry = root.find((r) => r.name === 'board.json' && r.type === 'blob');
    const text = boardEntry ? (await git.readBlobs([boardEntry.oid])).get(boardEntry.oid)?.toString('utf8') : undefined;
    const board = text === undefined ? null : withTile(text, name, restored?.size ?? null);
    if (board === null || !boardEntry) unplaced = true;
    else if (board !== 'pinned') {
      const blob = (await git.text(['hash-object', '-w', '--stdin'], board)).trim();
      rootRecords = root.filter((r) => r.name !== 'board.json').concat({ ...boardEntry, oid: blob });
    }
  }
  const tree = await treeWith(git, rootRecords, 'widgets', { mode: '040000', type: 'tree', oid: widgetsTree });
  const title = current?.title ?? restored?.title ?? name;
  if (tree === headTree) {
    return said(true, say('restore.widget.matches', { title, sha: version.sha.slice(0, 7) }), head);
  }

  // 3. One new commit on top of HEAD, brought into index and working folder as a whole restore is: a
  //    two-tree read-tree refuses to overwrite a change made since step 1, and HEAD moves only if
  //    it still points where it did.
  const when = formatCommitTime((await git.text(['show', '-s', '--format=%aI', version.sha])).trim());
  const message = `Restore ${title} from ${when} (${version.sha.slice(0, 7)})`; // said-ignore: the commit message
  const identity = await git.identityArgs();
  const commit = (await git.text([...identity, 'commit-tree', tree, '-p', head, '-m', message])).trim();
  await git.run(['update-index', '-q', '--refresh']);
  await git.text(['read-tree', '-m', '-u', head, commit]);
  await git.text(['update-ref', '-m', `restore: ${message}`, 'HEAD', commit, head]);
  // The answer is the commit's message, as git has it (as the board's restore answers); a tile that
  // could not be placed is said to the person, with the message's words in it.
  if (unplaced) return said(true, say('restore.widget.unplaced', { title, when, sha: version.sha.slice(0, 7) }), commit);
  return { ok: true, message, commit };
}
