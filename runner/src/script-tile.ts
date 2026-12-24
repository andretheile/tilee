// The tiles of a person's own scripts (rules/tile-script.ts): the trigger `script-write` puts a new one
// on the board or changes one, and `script-read` gives the page what is in one, so that the person can
// change it there. Both come from the person's page alone. The script itself is in the workspace's
// repository and nowhere else: the hub passes it on and keeps nothing of it. Running it is the
// scheduler's, as any tile's refresh.

import { readTileScript, scriptFiles, scriptOf, type TileScript } from '@tilee/rules/tile-script';
import { takenHash, type TakenFile } from '@tilee/rules/taken';
import { WIDGET_NAME_PATTERN as WIDGET_NAME } from '@tilee/rules/board-rules';
import type { Git } from './git.ts';
import { plain, say, type Sentence } from './said.ts';
import type { TriggerResult } from './trigger-kinds.ts';
import { avoidOf, commitTree, takeEntry, takeFailure, tileAt, tileFilesNow, UPDATE_SAVE_MESSAGE, withTileFiles } from './take.ts';

/** `widget` and `base` name the tile to change and the files the person saw in it; without them it is a new one. */
type ScriptWrite = { script: TileScript; avoid: Set<string> } & ({ widget: null } | { widget: string; base: string });

const refused = (sentence: Sentence) => ({ ok: false, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) });

/** The folder's name for a title: its letters and digits, as far as a tile's name can have them. */
function nameOf(title: string): string {
  const name = title.normalize('NFKD').toLowerCase().replace(/ß/g, 'ss').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '');
  return WIDGET_NAME.test(name) ? name : 'script';
}

/** The trigger, checked whole; what is wrong with it is a sentence for a developer, since the hub checked the same. */
export function parseScriptWrite(trigger: Record<string, unknown>): ScriptWrite | { error: string } {
  const read = readTileScript(trigger.script);
  if ('fault' in read) return { error: `script-write: "script" is none (${read.fault})` };
  const avoid = avoidOf(trigger.avoid);
  if (!avoid) return { error: 'script-write needs "avoid" to be a list of names' };
  if (trigger.widget === undefined) return { script: read.script, avoid, widget: null };
  if (typeof trigger.widget !== 'string' || !WIDGET_NAME.test(trigger.widget)) return { error: 'script-write needs "widget" to be a widget name' };
  if (typeof trigger.base !== 'string' || !/^[0-9a-f]{64}$/.test(trigger.base)) return { error: 'script-write needs "base" to be the hash of the files shown' };
  return { script: read.script, avoid, widget: trigger.widget, base: trigger.base };
}

/** What the person can change of the script of `widget`, as it is in the working folder. Reads, never writes. */
export async function readScriptTile(git: Git, widget: unknown): Promise<TriggerResult> {
  if (typeof widget !== 'string' || !WIDGET_NAME.test(widget)) return refused(plain('script-read needs "widget" to be a widget name'));
  const files = await tileFilesNow(git, widget);
  if (!files) return refused(say('script.no_tile', { name: widget }));
  const script = scriptIn(files);
  return script ? { ok: true, message: '', script: { script, base: takenHash(files) } } : refused(say('script.other_form', { name: widget }));
}

const scriptIn = (files: readonly TakenFile[]): TileScript | null => scriptOf(new Map(files.map((f) => [f.path, f.content])));

/**
 * Writes the script as one commit: a new tile in the first free spot, as a take, or the new files of
 * the tile that is there, only while they are the ones the person saw. The caller holds the git lock.
 */
export async function writeScriptTile(git: Git, write: ScriptWrite): Promise<TriggerResult & { commit?: string }> {
  if (write.widget === null) {
    const take = { entry: '', project: null, version: null, title: write.script.title, name: nameOf(write.script.title), avoid: write.avoid, files: scriptFiles(write.script), place: true, playbook: null };
    return takeEntry(git, take, (name) => `Add widgets/${name}/, a script`); // said-ignore: a commit message
  }
  const { widget } = write;
  try {
    await git.commitAll(UPDATE_SAVE_MESSAGE);
    const head = await git.head();
    const tile = head === null ? null : await tileAt(git, head, widget);
    if (head === null || !tile) return refused(say('script.no_tile', { name: widget }));
    if (takenHash(tile.files) !== write.base) return refused(say('script.changed'));
    if (!scriptIn(tile.files)) return refused(say('script.other_form', { name: widget }));
    const manifest = JSON.parse(tile.files.find((f) => f.path === 'widget.json')!.content) as Record<string, unknown>;
    const records = await withTileFiles(git, tile.tree, widget, scriptFiles(write.script, manifest));
    const commit = await commitTree(git, head, records, `Change the script widgets/${widget}/`, 'script'); // said-ignore: a commit message
    return { ok: true, message: '', widget, commit };
  } catch (error) {
    return refused(say('script.failed', { error: takeFailure(error) }));
  }
}
