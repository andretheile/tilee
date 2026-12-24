// What the hub refuses in a widget that a source publishes: it is
// checked as an entry of the library is, without what concerns an owner's
// data: a document by the rules of a widget's page and a manifest, and nothing else; no script, no job, no query,
// no embed, no secret. The pieces are the library's own: the hub's check of a manifest
// (validate.ts, validateManifest, every problem counting, a warning too, as for an offer) and the scan
// of a copy's text for an email address and for what looks like a key or a token (library-check.ts,
// scanCopy), here with the sizes of a widget's files and no owner's data.
//
// This runs in a worker: the body is up to 3 MB of JSON chosen by whoever holds
// a token. It takes any bytes, never throws on them, and does work that grows with their size.
// tools/publish/check.mjs is the same check for the other side, one file without dependencies; a test
// (hub/test/publish-check.test.ts) holds the two to the same answers.

import { CONTROL_OR_BIDI } from '@tilee/rules/text';
import fs from 'node:fs';
import { lineAt, scanCopy } from './library-check.ts';
import { MAX_DATA_BYTES } from './http.ts';
import { PUBLISH_VERSION_PATTERN, type LibraryFile, type Problem, type WidgetManifest } from './shared/types.ts';
import { PUBLISH_FILE_MAX_BYTES } from '@tilee/rules/passed-files';
import { SITE_MANIFEST_MAX_BYTES, SITE_MAX_FILES } from '@tilee/rules/sites';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { checkSiteFiles } from './site-rules.ts';
import { isPlainObject, validateManifest } from './validate.ts';

/** The body of a widget's publish: two files and the data, escaped as JSON, with room for the escaping. */
export const PUBLISH_WIDGET_BODY_MAX_BYTES = 8 * 1024 * 1024;
/** What a published widget is: its page and its manifest. */
const PUBLISHED_FILES = ['index.html', 'widget.json'] as const;

/** Why a published widget is refused (one fault each; the same names as the library's where they mean the same). */
type PublishFault =
  | 'not_allowed'
  | 'missing'
  | 'invalid_json'
  | 'widget_json'
  | 'embed'
  | 'site'
  | 'memory'
  | 'script_tile'
  | 'jobs'
  | 'queries'
  | 'script'
  | 'from'
  | 'project'
  | 'control_characters'
  | 'email'
  | 'looks_like_key';

export interface PublishProblem {
  file: string;
  /** 1 and up; null for the whole file. */
  line: number | null;
  reason: PublishFault;
  message: string;
}

interface PublishedWidget {
  /** index.html as sent, and widget.json with `from` set by the hub. */
  files: LibraryFile[];
  /** The widget's new data as JSON text, when the body carried `data` (null included); else null. */
  data: string | null;
  version: string;
}

type WidgetBodyCheck =
  | { ok: true; widget: PublishedWidget }
  | { ok: false; status: 400 | 413 | 422; code: string; message: string; problems?: PublishProblem[] };

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
/** The fields of a manifest a published widget never has, each a fault of its own. */
const NEVER_PUBLISHED = ['refresh', 'connect', 'intake', 'jobs', 'queries', 'embed', 'site', 'from', 'project'];
const MAX_PROBLEMS = 100;
const BODY_FIELDS = ['files', 'data', 'version'];

const SENTENCES: Record<Exclude<PublishFault, 'widget_json' | 'invalid_json' | 'email' | 'looks_like_key'>, string> = {
  not_allowed: 'Only index.html and widget.json are published: a widget published from outside has no scripts and no other files.',
  missing: 'This file is missing: a published widget is index.html and widget.json.',
  embed: 'An embed cannot be published: a published widget is a page of its own.',
  site: 'A site is published at /api/publish/sites/<name>, never as a widget.',
  memory: 'A tile of what the assistant knows cannot be published: a published widget is a page of its own.',
  script_tile: "A tile of a person's own script cannot be published: a published widget is a page of its own.",
  jobs: 'A published widget has no jobs: they would run in the workspace.',
  queries: "A published widget has no queries: they would read the workspace's database.",
  script: 'A published widget has no script that refreshes it, connects it or reads files: nothing of it runs in the workspace, and it gets no secret.',
  from: 'Leave "from" out: the hub writes it, with the source and its version.',
  project: 'A published widget names no project: nothing of a workspace\'s project is published.',
  control_characters: 'The title or the description has a control character or one that changes the direction of text.',
};

const fault = (file: string, line: number | null, reason: PublishFault, message?: string): PublishProblem => ({
  file,
  line,
  reason,
  message: message ?? SENTENCES[reason as keyof typeof SENTENCES],
});

/** A file's name as a fault names it: at most 200 characters, without control characters. */
const shownName = (name: string): string => name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) || '?';

/** The faults of widget.json: the hub's own check of a manifest, and what a published widget may not name beside it. */
export function manifestFaults(text: string): PublishProblem[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = (error as Error).message.slice(0, 200);
    const position = /position (\d+)/.exec(message);
    const lineMatch = /line (\d+)/.exec(message);
    const line = lineMatch ? Number(lineMatch[1]) : position ? lineAt(text, Number(position[1])) : null;
    return [fault('widget.json', line, 'invalid_json', `widget.json is not valid JSON: ${message}`)];
  }
  const out: PublishProblem[] = [];
  const found: Problem[] = [];
  // What a published widget may not have at all is a fault of its own (below), and the hub's check
  // looks at the rest: how such a field is written does not matter when it may not be there.
  const rest = isPlainObject(raw) ? Object.fromEntries(Object.entries(raw).filter(([key]) => !NEVER_PUBLISHED.includes(key) && !(key === 'kind' && !hasOwnPage(raw)))) : raw;
  validateManifest(rest, 'widget.json', found);
  // Every problem counts, a warning too (an unknown field), as for an entry of the library.
  for (const p of found) out.push(fault('widget.json', null, 'widget_json', `widget.json is not accepted as it is: ${p.message}`));
  if (!isPlainObject(raw)) return out;
  if (raw.kind === 'site' || raw.site !== undefined) out.push(fault('widget.json', null, 'site'));
  else if (raw.kind === 'embed' || raw.embed !== undefined) out.push(fault('widget.json', null, 'embed'));
  else if (raw.kind === 'memory') out.push(fault('widget.json', null, 'memory'));
  else if (raw.kind === 'script') out.push(fault('widget.json', null, 'script_tile'));
  if (raw.jobs !== undefined) out.push(fault('widget.json', null, 'jobs'));
  if (raw.queries !== undefined) out.push(fault('widget.json', null, 'queries'));
  if (raw.refresh !== undefined || raw.connect !== undefined || raw.intake !== undefined) out.push(fault('widget.json', null, 'script'));
  if (raw.from !== undefined) out.push(fault('widget.json', null, 'from'));
  if (raw.project !== undefined) out.push(fault('widget.json', null, 'project'));
  // The title and description, in each language too.
  const texts = [raw, raw.en, raw.de].flatMap((o) => (isPlainObject(o) ? [o.title, o.description] : []));
  if (texts.some((text) => typeof text === 'string' && CONTROL_OR_BIDI.test(text))) out.push(fault('widget.json', null, 'control_characters'));
  return out;
}

/** The faults in the text of the two files: an email address, and what looks like a key or a token. */
function textFaults(files: readonly LibraryFile[]): PublishProblem[] {
  const limit = files.reduce((sum, f) => sum + bytes(f.content), 0);
  return scanCopy(files, null, limit)
    .filter((p) => p.reason === 'email' || p.reason === 'looks_like_key')
    .map((p) => ({ file: p.file, line: p.line, reason: p.reason as PublishFault, message: p.message }));
}

/**
 * Reads and checks the body of `PUT /api/publish/widgets/:name`: `{ "files": { "index.html",
 * "widget.json" }, "data"?, "version" }`. `source` is the source's name, which goes into the
 * manifest's `from` with the version.
 */
export function checkPublishedWidget(body: Uint8Array, source: string): WidgetBodyCheck {
  const bad = (code: string, message: string): WidgetBodyCheck => ({ ok: false, status: 400, code, message });
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return bad('invalid_body', 'the body must be JSON in UTF-8');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return bad('invalid_json', 'the body must be JSON: { "files": { "index.html", "widget.json" }, "data", "version" }');
  }
  if (!isPlainObject(raw)) return bad('invalid_body', 'the body must be { "files": { "index.html", "widget.json" }, "data", "version" }');
  const extra = Object.keys(raw).find((key) => !BODY_FIELDS.includes(key));
  if (extra !== undefined) return bad('invalid_body', `the body has "${shownName(extra).slice(0, 40)}", which a publish does not have: only "files", "data" and "version"`);
  if (typeof raw.version !== 'string' || !PUBLISH_VERSION_PATTERN.test(raw.version)) {
    return bad('invalid_version', 'version is required: your own word for this state, such as a commit, at most 80 letters, digits and . _ + : @ / -, starting with a letter or a digit');
  }
  if (!isPlainObject(raw.files)) return bad('invalid_body', 'files must be an object: { "index.html": "<the page>", "widget.json": "<the manifest>" }');
  const files = raw.files;
  for (const [name, content] of Object.entries(files)) {
    if (typeof content !== 'string') return bad('invalid_body', `files["${shownName(name).slice(0, 40)}"] must be the file's text`);
    if (bytes(content) > PUBLISH_FILE_MAX_BYTES) return { ok: false, status: 413, code: 'file_too_large', message: `${shownName(name).slice(0, 40)} is larger than 1 MB` };
  }
  let data: string | null = null;
  if (Object.hasOwn(raw, 'data')) {
    data = JSON.stringify(raw.data);
    if (bytes(data) > MAX_DATA_BYTES) return { ok: false, status: 413, code: 'data_too_large', message: 'data may have at most 1 MB of JSON' };
  }

  const problems: PublishProblem[] = [];
  for (const name of Object.keys(files)) {
    if (!(PUBLISHED_FILES as readonly string[]).includes(name)) problems.push(fault(shownName(name), null, 'not_allowed'));
  }
  for (const name of PUBLISHED_FILES) if (typeof files[name] !== 'string') problems.push(fault(name, null, 'missing'));
  const page = typeof files['index.html'] === 'string' ? (files['index.html'] as string) : null;
  const manifestText = typeof files['widget.json'] === 'string' ? (files['widget.json'] as string) : null;
  if (manifestText !== null) problems.push(...manifestFaults(manifestText));
  const given: LibraryFile[] = [];
  if (page !== null) given.push({ path: 'index.html', content: page });
  if (manifestText !== null) given.push({ path: 'widget.json', content: manifestText });
  problems.push(...textFaults(given));
  if (problems.length > 0 || page === null || manifestText === null) {
    const shown = problems.slice(0, MAX_PROBLEMS);
    return { ok: false, status: 422, code: 'not_publishable', message: `the widget cannot be published as it is: ${shown.length} problem${shown.length === 1 ? '' : 's'}`, problems: shown };
  }
  // widget.json as the workspace keeps it: built anew from the known fields as the hub's
  // check read them, with the hub's `from`; never the text that came.
  const checked = validateManifest(JSON.parse(manifestText), 'widget.json', []);
  if (!checked) return { ok: false, status: 422, code: 'not_publishable', message: 'the widget cannot be published as it is', problems: [fault('widget.json', null, 'widget_json', 'widget.json is not accepted as it is')] };
  const marked = `${JSON.stringify(publishedManifest(checked, source, raw.version), null, 2)}\n`;
  return { ok: true, widget: { files: [{ path: 'index.html', content: page }, { path: 'widget.json', content: marked }], data, version: raw.version } };
}

/** A published widget's manifest as the workspace keeps it: its known fields, checked, and `from`. */
function publishedManifest(manifest: WidgetManifest, source: string, version: string): Record<string, unknown> {
  const out: Record<string, unknown> = { version: 1, title: manifest.title };
  if (manifest.description !== undefined) out.description = manifest.description;
  out.size = { w: manifest.size.w, h: manifest.size.h };
  out.dataVersion = manifest.dataVersion;
  // The manifest's word that the tile is made to know its people travels;
  // the owner's switch never does (it is kept with the share, never in a file).
  if (manifest.people === true) out.people = true;
  // Its title and description in each language; what a set-up says has no place in a published widget.
  for (const lang of ['en', 'de'] as const) {
    const words = manifest[lang];
    if (words?.title === undefined && words?.description === undefined) continue;
    out[lang] = { ...(words.title !== undefined ? { title: words.title } : {}), ...(words.description !== undefined ? { description: words.description } : {}) };
  }
  out.from = { source, version };
  return out;
}

/** What the worker answers for a widget's body on disk: the files are written beside it. */
export type WidgetFileCheck =
  | { ok: true; version: string; data: boolean; size: number }
  | { ok: false; status: 400 | 413 | 422; code: string; message: string; problems?: PublishProblem[] };

/**
 * A widget's body as it arrived on disk (`body`), read and checked in a worker, and what the
 * workspace fetches written by it too (`whole`: the two files; `data`: the data, apart), so that the
 * main loop holds neither the body nor its files.
 */
export function checkPublishedWidgetFile(task: { body: string; source: string; whole: string; data: string }): WidgetFileCheck {
  const checked = checkPublishedWidget(fs.readFileSync(task.body), task.source);
  if (!checked.ok) return checked;
  const whole = JSON.stringify({ files: checked.widget.files });
  fs.writeFileSync(task.whole, whole, { flag: 'wx', mode: 0o600 });
  if (checked.widget.data !== null) fs.writeFileSync(task.data, checked.widget.data, { flag: 'wx', mode: 0o600 });
  return { ok: true, version: checked.widget.version, data: checked.widget.data !== null, size: Buffer.byteLength(whole) };
}

/** The known fields of a published site.json; anything else is a refusal. */
const SITE_FIELDS = ['version', 'title', 'description', 'entry'];

/**
 * A published site holds no Markdown file, at any depth and in any case of its ending:
 * coding agents take such a file (CLAUDE.md, AGENTS.md, GEMINI.md, …) for their instructions.
 */
const isMarkdown = (path: string): boolean => /\.md$/i.test(path);

export type SiteHeaderCheck = { ok: true; total: number; files: number; header: string; version: string } | { ok: false; status: 400 | 413; code: string; message: string };

/**
 * The first line of a site's publish: a site's upload form with `version` as the
 * source's word: `{ "version": "<word>", "site": "<the text of site.json>", "files": [{ "path", "size" }] }`.
 * Checked as a site (checkSiteFiles), with no Markdown file and no field of
 * site.json but the known ones; and given back as the workspace fetches it, with site.json
 * built anew from its checked fields and the hub's `from`.
 */
export function checkSiteHeader(line: Uint8Array, source: string): SiteHeaderCheck {
  const bad = (message: string) => ({ ok: false as const, status: 400 as const, code: 'invalid_body', message });
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
  } catch {
    return bad('the body starts with one line of JSON: { "version", "site", "files": [{ "path", "size" }] }, then the files\' bytes in that order');
  }
  if (!isPlainObject(raw)) return bad('the first line must be { "version", "site", "files": [{ "path", "size" }] }');
  const extra = Object.keys(raw).find((key) => !['version', 'site', 'files'].includes(key));
  if (extra !== undefined) return bad(`the first line has "${shownName(extra).slice(0, 40)}", which a publish does not have: only "version", "site" and "files"`);
  if (typeof raw.version !== 'string' || !PUBLISH_VERSION_PATTERN.test(raw.version)) {
    return { ok: false, status: 400, code: 'invalid_version', message: 'version is required: your own word for this state, such as a commit, at most 80 letters, digits and . _ + : @ / -, starting with a letter or a digit' };
  }
  if (typeof raw.site !== 'string') return bad('site must be the text of site.json');
  if (bytes(raw.site) > SITE_MANIFEST_MAX_BYTES) return { ok: false, status: 413, code: 'invalid_site', message: 'site.json has at most 16 KB' };
  if (!Array.isArray(raw.files)) return bad('files must be a list of { "path", "size" }');
  if (raw.files.length > SITE_MAX_FILES) return { ok: false, status: 413, code: 'too_many_files', message: `a site has at most ${SITE_MAX_FILES} files` };
  const entries: { path: string; size: number }[] = [];
  for (const [index, file] of raw.files.entries()) {
    if (!isPlainObject(file) || typeof file.path !== 'string' || typeof file.size !== 'number' || Object.keys(file).some((k) => k !== 'path' && k !== 'size')) return bad(`files[${index}] must be { "path", "size" }`);
    entries.push({ path: file.path, size: file.size });
  }
  const markdown = entries.find((e) => isMarkdown(e.path));
  if (markdown) {
    return { ok: false, status: 400, code: 'invalid_kind', message: `${JSON.stringify(shownName(markdown.path))}: a published site holds no Markdown file (.md), whatever its name, because coding agents take such files for their instructions; publish its text as .txt or .html, or leave it out` };
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(raw.site.charCodeAt(0) === 0xfeff ? raw.site.slice(1) : raw.site);
  } catch {
    manifest = null;
  }
  if (isPlainObject(manifest)) {
    if (manifest.from !== undefined) return { ok: false, status: 400, code: 'invalid_site', message: 'site.json: leave "from" out; the hub writes it, with the source and its version' };
    const unknown = Object.keys(manifest).find((key) => !SITE_FIELDS.includes(key));
    if (unknown !== undefined) return { ok: false, status: 400, code: 'invalid_site', message: `site.json: "${shownName(unknown).slice(0, 40)}" is not a field of a published site.json, which has "version", "title", "description" and "entry" and nothing else` };
  }
  const checked = checkSiteFiles(entries, raw.site);
  if (!checked.ok) return checked;
  // site.json as the workspace keeps it: built anew from the fields as checked.
  const known: Record<string, unknown> = { version: 1, title: checked.manifest.title };
  if (checked.manifest.description !== undefined) known.description = checked.manifest.description;
  known.entry = checked.manifest.entry;
  known.from = { source, version: raw.version };
  const marked = `${JSON.stringify(known, null, 2)}\n`;
  const total = entries.reduce((sum, f) => sum + f.size, 0);
  // The line the workspace fetches: the same form, with the hub's site.json.
  const header = JSON.stringify({ version: raw.version, site: marked, files: entries });
  return { ok: true, total, files: entries.length, header, version: raw.version };
}
