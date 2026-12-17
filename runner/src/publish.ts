// What a source publishes from outside, taken into the repository: the
// trigger `publish`. The hub has checked it (a widget as an entry of the library, a site by the rules
// of a site's upload); the runner trusts none of it and checks it again as it takes everything from
// outside, then takes it as a take of the library makes its commit (take.ts): from git's objects,
// one commit, into the index and the folder by a two-tree read-tree that refuses to overwrite
// anything that changed meanwhile, and HEAD moved only if it still points where it did.
//
// Only its own: the folder `widgets/<name>/` or `sites/<name>/` is replaced only when HEAD's
// widget.json or site.json there says `"from": { "source": <this source> }`, or when nothing is there
// at all, in HEAD or in the folder. Anything else is `not_yours`, and nothing is written. The mark is
// in the repository, where a person's builder could write it (making a widget of its own the
// source's, which the person had named for it) or lose it (the next publish is then refused, and
// the person decides): `bin/board check` says of a published widget and site that it belongs to its
// source, and that a change made in the workspace is overwritten by its next publish.

import { CONTROL_OR_BIDI } from '@tilee/rules/text';
import { WIDGET_NAME } from './limits.ts';
import type { Git } from './git.ts';
import { entryShapeProblem, candidate, commitTree, placeLater, placeTile, readTree, type TreeRecord } from './take.ts';

/** The version word, as the hub has it (shared/types.ts, PUBLISH_VERSION_PATTERN). */
const PUBLISH_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+:@/-]{0,79}$/;
/** A file of a widget is at most 1 MB. */
const PUBLISH_FILE_MAX_BYTES = 1024 * 1024;
/** What the runner reads of a publish at most: a widget's two files as JSON, a site's 16 MB and its line. */
export const PUBLISH_WIDGET_MAX_BYTES = 6 * 1024 * 1024;
export const PUBLISH_SITE_MAX_BYTES = 16 * 1024 * 1024 + 256 * 1024 + 1;

export interface PublishTrigger {
  id: string;
  kind: 'widget' | 'site';
  name: string;
  source: string;
  version: string;
  place: boolean;
}

/** How a publish went, as the runner tells the hub (POST /api/workspace/publish/:id/done). */
export type PublishResult = { ok: true; commit: string; widget?: string } | { ok: false; code: 'not_yours' | 'workspace_changes' | 'too_many_sites' | 'invalid' | 'failed' | 'ended'; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The trigger, checked whole; a sentence in English for a malformed one (the hub's or a developer's mistake). */
export function parsePublishTrigger(trigger: Record<string, unknown>): PublishTrigger | { error: string } {
  if (typeof trigger.id !== 'string' || !/^pb_[A-Za-z0-9_-]{16}$/.test(trigger.id)) return { error: 'publish needs "id" to be a publish id' };
  if (trigger.kind !== 'widget' && trigger.kind !== 'site') return { error: 'publish needs "kind": "widget" or "site"' };
  if (typeof trigger.name !== 'string' || !WIDGET_NAME.test(trigger.name)) return { error: 'publish needs "name" to be a widget or site name' };
  if (typeof trigger.source !== 'string' || !WIDGET_NAME.test(trigger.source)) return { error: 'publish needs "source" to be a source name' };
  if (typeof trigger.version !== 'string' || !PUBLISH_VERSION.test(trigger.version)) return { error: 'publish needs "version" to be a word' };
  if (typeof trigger.place !== 'boolean') return { error: 'publish needs "place" to be true or false' };
  return { id: trigger.id, kind: trigger.kind, name: trigger.name, source: trigger.source, version: trigger.version, place: trigger.place };
}

/** Whether `from` of a manifest says this source and this version, exactly as the hub writes it. */
function markedBy(manifest: Record<string, unknown>, source: string, version: string | null): boolean {
  const from = manifest.from;
  if (!isObj(from) || Object.keys(from).some((k) => k !== 'source' && k !== 'version')) return false;
  return from.source === source && typeof from.version === 'string' && (version === null || from.version === version);
}

/** A manifest's text says this source published it, whatever its version. */
export function publishedBy(text: string | null, source: string): boolean {
  if (text === null) return false;
  try {
    const manifest = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
    return isObj(manifest) && markedBy(manifest, source, null);
  } catch {
    return false;
  }
}

/**
 * A widget as the hub sends it (`{ "files": [{ "path", "content" }] }`): exactly index.html and
 * widget.json, each at most 1 MB, widget.json a manifest with this source's `from` and nothing that
 * runs (no refresh or connect script, no job, no query, no embed, no site).
 */
export function parsePublishedWidget(body: Buffer, publish: PublishTrigger): { files: { path: string; content: string }[]; size: { w: number; h: number } | null } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(body.toString('utf8'));
  } catch {
    return { error: 'the published widget is not JSON' };
  }
  if (!isObj(raw) || !Array.isArray(raw.files) || raw.files.length !== 2) return { error: 'a published widget is index.html and widget.json' };
  const files: { path: string; content: string }[] = [];
  for (const file of raw.files) {
    if (!isObj(file) || (file.path !== 'index.html' && file.path !== 'widget.json') || typeof file.content !== 'string') return { error: 'a published widget is index.html and widget.json' };
    if (files.some((f) => f.path === file.path)) return { error: `${file.path} is there twice` };
    if (Buffer.byteLength(file.content) > PUBLISH_FILE_MAX_BYTES) return { error: `${file.path} is larger than 1 MB` };
    files.push({ path: file.path, content: file.content });
  }
  const shape = entryShapeProblem(files);
  if (shape) return { error: shape };
  const manifest = JSON.parse(files.find((f) => f.path === 'widget.json')!.content) as Record<string, unknown>;
  if (manifest.refresh !== undefined || manifest.connect !== undefined) return { error: 'a published widget has no script' };
  if (!markedBy(manifest, publish.source, publish.version)) return { error: 'widget.json does not say that this source published it' };
  // Its known fields and nothing else, as the hub checks them; and written as checked.
  const known = publishedWidgetManifest(manifest);
  if ('error' in known) return known;
  const size = known.manifest.size as { w: number; h: number };
  const text = `${JSON.stringify({ ...known.manifest, from: { source: publish.source, version: publish.version } }, null, 2)}\n`;
  const out = files.map((f) => (f.path === 'widget.json' ? { path: f.path, content: text } : f)).sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files: out, size };
}

/** One line of at most `max` characters without control characters or what turns text around, or null. */
function plainText(value: unknown, max: number, empty = false): string | null {
  if (typeof value !== 'string') return null;
  if (CONTROL_OR_BIDI.test(value)) return null;
  const text = value.trim();
  if ((!empty && !text) || text.length > max) return null;
  return text;
}

/**
 * A published widget's manifest has `version` 1, `title`, `description`, `size`,
 * `dataVersion`, `people` (true or left out), `en` and `de` (its title and description in each
 * language, each left out where its own stands) and `from`, each as the hub checks it, and nothing
 * else; given back without `from`.
 */
function publishedWidgetManifest(manifest: Record<string, unknown>): { manifest: Record<string, unknown> } | { error: string } {
  const unknown = Object.keys(manifest).find((k) => !['version', 'title', 'description', 'size', 'dataVersion', 'people', 'en', 'de', 'from'].includes(k));
  if (unknown !== undefined) return { error: `widget.json has "${unknown.replace(/[^A-Za-z0-9_$-]+/g, ' ').slice(0, 40)}", which a published widget does not have` };
  const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  if (manifest.version !== undefined && manifest.version !== 1) return { error: 'widget.json: version must be 1' };
  const title = plainText(manifest.title, 80);
  if (title === null) return { error: 'widget.json: title must be one line of 1 to 80 characters' };
  const out: Record<string, unknown> = { version: 1, title };
  if (manifest.description !== undefined) {
    const description = plainText(manifest.description, 500, true);
    if (description === null) return { error: 'widget.json: description must be one line of at most 500 characters' };
    out.description = description;
  }
  const size = manifest.size === undefined ? { w: 4, h: 3 } : manifest.size;
  if (!isObj(size) || !int(size.w, 1, 12) || !int(size.h, 1, 48) || Object.keys(size).some((k) => k !== 'w' && k !== 'h')) return { error: 'widget.json: size must be { "w": 1 to 12, "h": 1 to 48 }' };
  out.size = { w: size.w, h: size.h };
  const dataVersion = manifest.dataVersion === undefined ? 1 : manifest.dataVersion;
  if (!int(dataVersion, 1, 1_000_000)) return { error: 'widget.json: dataVersion must be a whole number from 1 to 1000000' };
  out.dataVersion = dataVersion;
  // The word that the tile is made to know its people; never a switch.
  if (manifest.people !== undefined && manifest.people !== true) return { error: 'widget.json: people must be true or left out' };
  if (manifest.people === true) out.people = true;
  for (const lang of ['en', 'de'] as const) {
    const words = manifest[lang];
    if (words === undefined) continue;
    const fault = { error: `widget.json: ${lang} must be { "title", "description" }, one line of 1 to 80 characters and one of at most 500` };
    if (!isObj(words) || Object.keys(words).some((k) => k !== 'title' && k !== 'description')) return fault;
    const kept: Record<string, string> = {};
    if (words.title !== undefined) {
      const title = plainText(words.title, 80);
      if (title === null) return fault;
      kept.title = title;
    }
    if (words.description !== undefined) {
      const description = plainText(words.description, 500);
      if (description === null) return fault;
      kept.description = description;
    }
    out[lang] = kept;
  }
  return { manifest: out };
}

/** A published site holds no Markdown file, at any depth, whatever the case of its ending. */
const isMarkdown = (path: string): boolean => /\.md$/i.test(path);

/**
 * A site as the hub sends it: a site's upload form, the line `{ "version", "site", "files" }`
 * and the files' bytes. Its site.json says this source and this version.
 */
export function parsePublishedSite(body: Buffer, publish: PublishTrigger): { manifestText: string; title: string; files: { path: string; bytes: Buffer }[] } | { error: string } {
  const end = body.subarray(0, 256 * 1024 + 1).indexOf(10);
  if (end < 0) return { error: 'the published site has no first line' };
  let header: unknown;
  try {
    header = JSON.parse(body.subarray(0, end).toString('utf8'));
  } catch {
    return { error: 'the first line of the published site is not JSON' };
  }
  if (!isObj(header) || header.version !== publish.version || typeof header.site !== 'string' || !Array.isArray(header.files)) return { error: 'the published site is not what the trigger named' };
  let manifest: unknown;
  try {
    manifest = JSON.parse(header.site);
  } catch {
    return { error: 'site.json is not JSON' };
  }
  if (!isObj(manifest) || !markedBy(manifest, publish.source, publish.version)) return { error: 'site.json does not say that this source published it' };
  // The known fields of site.json and nothing else, written as checked, never the text that came.
  const unknown = Object.keys(manifest).find((k) => !['version', 'title', 'description', 'entry', 'from'].includes(k));
  if (unknown !== undefined) return { error: `site.json has "${unknown.replace(/[^A-Za-z0-9_$-]+/g, ' ').slice(0, 40)}", which a published site.json does not have` };
  if (manifest.version !== undefined && manifest.version !== 1) return { error: 'site.json: version must be 1' };
  const siteTitle = plainText(manifest.title, 80);
  if (siteTitle === null) return { error: 'site.json: title must be one line of 1 to 80 characters' };
  const known: Record<string, unknown> = { version: 1, title: siteTitle };
  if (manifest.description !== undefined) {
    const description = plainText(manifest.description, 500, true);
    if (description === null) return { error: 'site.json: description must be one line of at most 500 characters' };
    known.description = description;
  }
  known.entry = manifest.entry === undefined ? 'index.html' : manifest.entry;
  if (typeof known.entry !== 'string') return { error: 'site.json: entry must be the path of a page of the site' };
  known.from = { source: publish.source, version: publish.version };
  const files: { path: string; bytes: Buffer }[] = [];
  let at = end + 1;
  for (const entry of header.files) {
    if (!isObj(entry) || typeof entry.path !== 'string' || !Number.isSafeInteger(entry.size) || (entry.size as number) < 0) return { error: 'the published site names a file without its size' };
    const size = entry.size as number;
    if (isMarkdown(entry.path)) return { error: `${entry.path.slice(0, 80)}: a published site holds no Markdown file, which coding agents take for their instructions` };
    if (at + size > body.length) return { error: 'the published site ends before its last file' };
    files.push({ path: entry.path, bytes: body.subarray(at, at + size) });
    at += size;
  }
  if (at !== body.length) return { error: 'the published site has more bytes than its files' };
  return { manifestText: `${JSON.stringify(known, null, 2)}\n`, title: siteTitle, files };
}

const failed = (error: unknown): PublishResult => {
  const text = ((error as { stderr?: string }).stderr || (error as Error).message || String(error)).trim();
  // A change in the folder that the read-tree would overwrite: the builder's work, not committed yet.
  if (/not uptodate|would be overwritten/i.test(text)) return { ok: false, code: 'workspace_changes', message: 'the folder has changes that are not committed yet; nothing was written' };
  return { ok: false, code: 'failed', message: text.slice(0, 300) };
};

/**
 * Writes a published widget into `widgets/<name>/` whole, as one commit "Publish <name> from
 * <source> (<version>)", and places its tile when it is new and the source may place. The caller
 * holds the git lock and is the repository's writer.
 */
/**
 * Whether the folder has anything in the working folder that HEAD does not have as it is: a change,
 * a file not committed (a publish never goes past one, the first or a later one).
 */
export async function folderChanged(git: Git, folder: string): Promise<boolean> {
  const status = await git.text(['status', '--porcelain', '--untracked-files=all', '--ignored=no', '--', `${folder}/`]);
  return status.trim() !== '';
}

export async function publishWidget(git: Git, publish: PublishTrigger, widget: { files: { path: string; content: string }[]; size: { w: number; h: number } | null }, beforeCommit: () => Promise<boolean> = async () => true): Promise<PublishResult> {
  const head = await git.head();
  if (!head) return { ok: false, code: 'failed', message: 'the repository has no commit yet' };
  try {
    const root = await readTree(git, (await git.text(['rev-parse', `${head}^{tree}`])).trim());
    const widgetsEntry = root.find((r) => r.name === 'widgets' && r.type === 'tree');
    const widgets = widgetsEntry ? await readTree(git, widgetsEntry.oid) : [];
    const existing = widgets.find((r) => r.name === publish.name);
    if (existing) {
      // Only a widget this source published, as HEAD's widget.json says.
      const inside = existing.type === 'tree' ? await readTree(git, existing.oid) : [];
      const manifest = inside.find((r) => r.name === 'widget.json' && r.type === 'blob');
      const text = manifest ? ((await git.readBlobs([manifest.oid])).get(manifest.oid)?.toString('utf8') ?? null) : null;
      if (!publishedBy(text, publish.source)) return { ok: false, code: 'not_yours', message: `widgets/${publish.name}/ holds a widget this source did not publish` };
      if (await folderChanged(git, `widgets/${publish.name}`)) return { ok: false, code: 'workspace_changes', message: 'the folder has changes that are not committed yet; nothing was written' };
    } else {
      // A first publish: nothing at all may be in the folder (a widget the builder is making now).
      const [stat] = await git.files.batch([{ op: 'stat', path: `widgets/${publish.name}` }]);
      if (!(stat?.ok === true && stat.type === 'missing')) return { ok: false, code: 'not_yours', message: `widgets/${publish.name} holds something that is not committed and that this source did not publish` };
    }
    const records: TreeRecord[] = [];
    for (const file of widget.files) records.push({ mode: '100644', type: 'blob', oid: (await git.text(['hash-object', '-w', '--stdin'], file.content)).trim(), name: file.path });
    const folder = (await git.text(['mktree', '-z'], records.map((r) => `${r.mode} ${r.type} ${r.oid}\t${r.name}\0`).join(''))).trim();
    if (existing?.type === 'tree' && existing.oid === folder) return { ok: true, commit: head, widget: publish.name };
    const widgetsTree = (await git.text(['mktree', '-z'], [...widgets.filter((r) => r.name !== publish.name), { mode: '040000', type: 'tree', oid: folder, name: publish.name }].map((r) => `${r.mode} ${r.type} ${r.oid}\t${r.name}\0`).join(''))).trim();
    const rootRecords = root.filter((r) => r.name !== 'widgets').concat({ mode: '040000', type: 'tree', oid: widgetsTree, name: 'widgets' });
    const placed = !existing && publish.place ? await placeTile(git, root, rootRecords, publish.name, widget.size) : { records: rootRecords, unplaced: false, later: false };
    const message = `Publish ${publish.name} from ${publish.source} (${publish.version})`; // said-ignore: a commit message
    // Right before the commit the hub is asked whether the publish still stands.
    if (!(await beforeCommit())) return { ok: false, code: 'ended', message: 'its source was ended; nothing was written' };
    const commit = await commitTree(git, head, placed.records, message, 'publish');
    if (placed.later) await placeLater(git, publish.name, widget.size);
    return { ok: true, commit, widget: publish.name };
  } catch (error) {
    return failed(error);
  }
}

/** The name of a site's tile on its first publish: the site's own, else the first free one after it. */
export async function siteTileName(git: Git, root: readonly TreeRecord[], site: string): Promise<string | null> {
  const widgetsEntry = root.find((r) => r.name === 'widgets' && r.type === 'tree');
  const widgets = widgetsEntry ? await readTree(git, widgetsEntry.oid) : [];
  const names: string[] = [];
  for (let n = 1; n <= 50; n++) {
    const name = candidate(site, n);
    if (name && !names.includes(name) && !widgets.some((r) => r.name === name)) names.push(name);
  }
  const stats = names.length ? await git.files.batch(names.map((name) => ({ op: 'stat' as const, path: `widgets/${name}` }))) : [];
  return names.find((_, i) => stats[i]?.ok === true && stats[i]?.type === 'missing') ?? null;
}
