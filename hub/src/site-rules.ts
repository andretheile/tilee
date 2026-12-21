// How the hub checks a site's upload: its `site.json` and its files as a whole. What a site's name,
// path, kind and bounds are is rules/sites.ts, which the runner applies too.

import { SITE_DEPTH_MAX, SITE_FILE_MAX_BYTES, SITE_MANIFEST, SITE_MAX_BYTES, SITE_MAX_FILES, SITE_PATH_MAX, SITE_TYPES, siteFolderClash, sitePathProblem } from '@tilee/rules/sites';
import { publishedFromOf, type PublishedFrom } from './shared/types.ts';

/** What `site.json` says, normalised. */
export interface SiteManifest {
  version: 1;
  title: string;
  description?: string;
  /** The page the site's own address opens: a file of the site ending in .html or .htm. */
  entry: string;
  /** A site a source published: the source and its word. */
  from?: PublishedFrom;
}

interface SiteManifestCheck {
  manifest: SiteManifest | null;
  /** Each with its level; an error keeps the site from being uploaded. */
  problems: { level: 'error' | 'warning'; message: string }[];
}

const KNOWN_FIELDS = ['version', 'title', 'description', 'entry', 'from'];

/** `site.json`: `{ "version": 1, "title", "description", "entry": "index.html" }`. */
function checkSiteManifest(text: string): SiteManifestCheck {
  const problems: SiteManifestCheck['problems'] = [];
  const error = (message: string): SiteManifestCheck => ({ manifest: null, problems: [...problems, { level: 'error', message }] });
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (failure) {
    return error(`is not valid JSON: ${(failure as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return error('must be a JSON object { "version": 1, "title", "description", "entry" }');
  const value = raw as Record<string, unknown>;
  const unknown = Object.keys(value).filter((key) => !KNOWN_FIELDS.includes(key));
  for (const key of unknown.slice(0, 10)) problems.push({ level: 'warning', message: `${key.slice(0, 80)} is not a known field and is ignored` });
  if (value.version !== undefined && value.version !== 1) return error(`version must be 1, found ${JSON.stringify(value.version)?.slice(0, 40)}`);
  if (typeof value.title !== 'string' || !value.title.trim()) return error('title is required: a short name of the site');
  const title = value.title.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ');
  if (title.length > 80) return error('title must be at most 80 characters');
  if (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 500)) {
    return error('description must be a text of at most 500 characters');
  }
  const entry = value.entry === undefined ? 'index.html' : value.entry;
  if (typeof entry !== 'string' || sitePathProblem(entry) !== null || !/\.html?$/i.test(entry)) {
    return error('entry must be the path of a page of the site, such as "index.html"');
  }
  const manifest: SiteManifest = { version: 1, title, entry };
  if (typeof value.description === 'string' && value.description.trim()) manifest.description = value.description.trim();
  // Written by a publish; a malformed one marks nothing.
  if (value.from !== undefined) {
    const from = publishedFromOf(value.from);
    if (from) manifest.from = from;
    else problems.push({ level: 'warning', message: 'from must be { "source": "<name>", "version": "<word>" }, as a publish writes it; it is ignored' });
  }
  return { manifest, problems };
}

/** One file of a site as it is uploaded. */
interface SiteFileEntry {
  path: string;
  size: number;
}

type SiteFilesCheck =
  | { ok: true; manifest: SiteManifest; warnings: string[] }
  | { ok: false; status: 400 | 413; code: string; message: string };

/**
 * A whole site checked: every path allowed, each once and none inside another, within the limits, with a `site.json`
 * that says what the site is and names one of its pages as its entry. `manifestText` is the text
 * of `site.json`, null when there is none.
 */
export function checkSiteFiles(files: readonly SiteFileEntry[], manifestText: string | null): SiteFilesCheck {
  if (files.length > SITE_MAX_FILES) return { ok: false, status: 413, code: 'too_many_files', message: `a site has at most ${SITE_MAX_FILES} files; this one has ${files.length}` };
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const problem = sitePathProblem(file.path);
    const shown = JSON.stringify(String(file.path).slice(0, 200));
    if (problem === 'dot') return { ok: false, status: 400, code: 'invalid_path', message: `${shown} starts with a dot, and a site has no such file` };
    if (problem === 'kind') return { ok: false, status: 400, code: 'invalid_kind', message: `${shown} is of a kind a site may not have (${Object.keys(SITE_TYPES).join(', ')})` };
    if (problem === 'path') return { ok: false, status: 400, code: 'invalid_path', message: `${shown} is not a path of a site: letters, digits and . _ - ~ @ + in at most ${SITE_DEPTH_MAX} folders, ${SITE_PATH_MAX} characters` };
    if (seen.has(file.path)) return { ok: false, status: 400, code: 'invalid_path', message: `${shown} is there twice` };
    seen.add(file.path);
    if (!Number.isSafeInteger(file.size) || file.size < 0) return { ok: false, status: 400, code: 'invalid_body', message: `${shown} has no size` };
    if (file.size > SITE_FILE_MAX_BYTES) return { ok: false, status: 413, code: 'file_too_large', message: `${shown} has ${file.size} bytes; a file of a site has at most 1 MB` };
    total += file.size;
  }
  const clash = siteFolderClash(files.map((f) => f.path));
  if (clash) {
    const inside = JSON.stringify(clash.inside);
    if (clash.file === SITE_MANIFEST) return { ok: false, status: 400, code: 'invalid_path', message: `${inside} lies in a folder ${SITE_MANIFEST}, which is the site's manifest beside its files` };
    return { ok: false, status: 400, code: 'invalid_path', message: `${inside} lies in a folder ${JSON.stringify(clash.file)}, which is a file of the site too; a name is a file or a folder, not both` };
  }
  if (total > SITE_MAX_BYTES) return { ok: false, status: 413, code: 'site_too_large', message: `the site has ${total} bytes; a site has at most 16 MB` };
  if (manifestText === null) return { ok: false, status: 400, code: 'invalid_site', message: `a site needs a ${SITE_MANIFEST} beside its files` };
  const check = checkSiteManifest(manifestText);
  if (!check.manifest) return { ok: false, status: 400, code: 'invalid_site', message: `${SITE_MANIFEST} ${check.problems.find((p) => p.level === 'error')?.message ?? 'is not valid'}` };
  if (!seen.has(check.manifest.entry)) return { ok: false, status: 400, code: 'invalid_site', message: `${SITE_MANIFEST} names "${check.manifest.entry}" as its entry, which is not a file of the site` };
  return { ok: true, manifest: check.manifest, warnings: check.problems.map((p) => p.message) };
}
