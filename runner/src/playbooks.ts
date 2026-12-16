// Switching a tile's playbook off and on: the trigger `playbook-set`, which the hub sends on the
// person's word from the page and nothing else does.
//
// Off removes `playbooks/<widget>.md` in one commit; the hub keeps the text the person read, so that
// switching it on again needs nothing of the workspace. On writes exactly the text the hub kept, and
// only when it has the form of a playbook (rules/playbook.ts) and the SHA-256 the trigger names, into
// a tile's place: `widgets/<widget>/` must be there, and so must no other text of that name.
//
// The commit is made from git's objects, as a take's is (take.ts): HEAD's tree with the one file in or
// out, so that nothing else the folder holds goes into it.

import { playbookProblems, playbookSha } from '@tilee/rules/playbook';
import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';
import { say, type Said, type Sentence } from './said.ts';
import { commitTree, readTree, type TreeRecord } from './take.ts';

export type PlaybookSet = { widget: string; on: false } | { widget: string; on: true; text: string; sha256: string };

export interface PlaybookSetResult {
  ok: boolean;
  message: string;
  messageSaid?: Said;
  /** The new commit, or null when the workspace was already so. */
  commit?: string | null;
}

const SHA256 = /^[0-9a-f]{64}$/;
const ERROR_MAX = 300;

/** The trigger, checked whole; a fault is a sentence for a developer (the hub makes every trigger). */
export function parsePlaybookSet(trigger: Record<string, unknown>): PlaybookSet | { error: string } {
  const widget = trigger.widget;
  if (typeof widget !== 'string' || !WIDGET_NAME.test(widget)) return { error: 'playbook-set needs "widget" to be a widget name' };
  if (trigger.on === false) return { widget, on: false };
  if (trigger.on !== true) return { error: 'playbook-set needs "on" to be true or false' };
  if (typeof trigger.text !== 'string' || typeof trigger.sha256 !== 'string' || !SHA256.test(trigger.sha256)) return { error: 'playbook-set with "on": true needs "text" and its "sha256"' };
  if (playbookSha(trigger.text) !== trigger.sha256) return { error: 'playbook-set: "sha256" is not the SHA-256 of "text"' };
  const problem = playbookProblems(trigger.text)[0];
  if (problem) return { error: `playbook-set: the text is no playbook (${problem.message})` };
  return { widget, on: true, text: trigger.text, sha256: trigger.sha256 };
}

const result = (ok: boolean, sentence: Sentence, extra: Partial<PlaybookSetResult> = {}): PlaybookSetResult => ({ ok, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}), ...extra });

/** Carries out a switch, as one commit or none. The caller holds the git lock. */
export async function setPlaybook(git: Git, set: PlaybookSet): Promise<PlaybookSetResult> {
  const file = `playbooks/${set.widget}.md`;
  const head = await git.head();
  if (!head) return result(false, say('take.no_commits'));
  try {
    const root = await readTree(git, (await git.text(['rev-parse', `${head}^{tree}`])).trim());
    const folder = root.find((r) => r.name === 'playbooks' && r.type === 'tree');
    const entries = folder ? await readTree(git, folder.oid) : [];
    const inHead = entries.find((r) => r.name === `${set.widget}.md`);
    // What the folder holds at that name: a file's text, or something else (a link, a folder).
    const there = (await git.files.stat(file).catch(() => ({ type: 'missing' as const }))).type !== 'missing';
    const text = there ? ((await git.files.readFile(file))?.toString('utf8') ?? null) : null;

    if (!set.on) {
      // Off is always safe: whatever is in the folder at that name goes, committed or not.
      if (there) await git.files.remove(file, { recursive: true });
      if (!inHead) return { ok: true, message: '', commit: null };
      const rest = entries.filter((r) => r !== inHead);
      const commit = await commitTree(git, head, withPlaybooks(root, rest.length ? await mktree(git, rest) : null), `Switch off the assistant's instructions for widgets/${set.widget}/`, 'playbook'); // said-ignore: a commit message
      return { ok: true, message: '', commit };
    }

    // On: into a tile's place, and only where no other text of that name is.
    const tile = await git.files.stat(`widgets/${set.widget}`).catch(() => ({ type: 'missing' as const }));
    if (tile.type !== 'dir') return result(false, say('playbook.no_tile', { name: set.widget }));
    const same = text === set.text;
    if (there && !same) return result(false, say('playbook.changed', { name: set.widget }));
    const blob = (await git.text(['hash-object', '-w', '--stdin'], set.text)).trim();
    if (inHead?.oid === blob && same) return { ok: true, message: '', commit: null };
    if (inHead && inHead.oid !== blob) return result(false, say('playbook.changed', { name: set.widget }));
    // The same text, not committed: it goes into the commit, written again from the object.
    if (there) await git.files.remove(file);
    const records = [...entries.filter((r) => r !== inHead), { mode: '100644', type: 'blob', oid: blob, name: `${set.widget}.md` }];
    const commit = await commitTree(git, head, withPlaybooks(root, await mktree(git, records)), `Switch on the assistant's instructions for widgets/${set.widget}/`, 'playbook'); // said-ignore: a commit message
    return { ok: true, message: '', commit };
  } catch (error) {
    const text = ((error as { stderr?: string }).stderr || (error as Error).message || String(error)).trim().slice(0, ERROR_MAX);
    return result(false, say('playbook.failed', { error: text }));
  }
}

/** The root's records with `playbooks/` as `tree`, or without it for null. */
function withPlaybooks(root: readonly TreeRecord[], tree: string | null): TreeRecord[] {
  const rest = root.filter((r) => r.name !== 'playbooks');
  return tree ? [...rest, { mode: '040000', type: 'tree', oid: tree, name: 'playbooks' }] : rest;
}

async function mktree(git: Git, records: readonly TreeRecord[]): Promise<string> {
  const input = records.map((r) => `${r.mode} ${r.type} ${r.oid}\t${r.name}\0`).join('');
  return (await git.text(['mktree', '-z'], input)).trim();
}
