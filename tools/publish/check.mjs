#!/usr/bin/env node
// Checks a widget folder or a site folder as Tilee's hub will when a source publishes it
// (docs/publishing.md says what both must be). One file, Node 18 or later,
// no dependencies: copy it into a project's repository and run it in its build, so that the build
// fails before it publishes something the hub refuses.
//
//   node check.mjs widget <folder>     index.html and widget.json, and nothing else
//   node check.mjs site <folder>       a site's files with its site.json
//   --json                             the result as one line of JSON: { "ok", "kind", "problems" }
//
// Exit code 0: the hub takes it; 1: it refuses it, for the reasons printed; 2: the command was wrong.
//
// It is the hub's own check written again (crates/check/src/published.rs with the library's scan of
// crates/check/src/copy.rs, and crates/rules/src/site.rs), and hub/test/publish-check.test.ts holds the
// two to the same answers on a set of good and bad folders. A reason is the hub's name for it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILE_MAX_BYTES = 1024 * 1024;
export const DATA_MAX_BYTES = 1024 * 1024;
export const SITE_MAX_BYTES = 16 * 1024 * 1024;
export const SITE_MAX_FILES = 500;
export const SITE_PATH_MAX = 200;
export const SITE_DEPTH_MAX = 10;
export const SITE_MANIFEST_MAX_BYTES = 16 * 1024;
export const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:@/-]{0,79}$/;
export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PROBLEMS_KEPT = 100;
const GRID_COLUMNS = 12;
const MAX_ROWS = 48;

const bytes = (text) => Buffer.byteLength(text, 'utf8');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** C0 and C1 controls, DEL, the line and paragraph separators and every character that changes the direction of text. */
const CONTROL_OR_BIDI = (() => {
  const ranges = [[0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200e, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069]];
  const unit = (c) => '\\u' + c.toString(16).padStart(4, '0');
  return new RegExp('[' + ranges.map(([a, b]) => (a === b ? unit(a) : `${unit(a)}-${unit(b)}`)).join('') + ']');
})();

// --- a widget ---------------------------------------------------------------------------

const SENTENCES = {
  not_allowed: 'Only index.html and widget.json are published: a widget published from outside has no scripts and no other files.',
  missing: 'This file is missing: a published widget is index.html and widget.json.',
  embed: 'An embed cannot be published: a published widget is a page of its own.',
  site: 'A site is published at /api/publish/sites/<name>, never as a widget.',
  script_tile: "A tile of a person's own script cannot be published: it has no page of its own.",
  memory: 'The tile that shows what the assistant knows cannot be published: it has no page of its own.',
  jobs: 'A published widget has no jobs: they would run in the workspace.',
  project: 'A published widget names no project: nothing of a workspace\'s project is published.',
  queries: "A published widget has no queries: they would read the workspace's database.",
  script: 'A published widget has no refresh or connect script: nothing of it runs in the workspace, and it gets no secret.',
  from: 'Leave "from" out: the hub writes it, with the source and its version.',
  control_characters: 'The title or the description has a control character or one that changes the direction of text.',
  too_large: 'This file is larger than 1 MB.',
  email: 'An email address is in this line.',
  looks_like_key: 'Something in this line looks like a key or a token.',
};
const NEVER_PUBLISHED = ['refresh', 'connect', 'jobs', 'queries', 'embed', 'site', 'from', 'project'];
const MANIFEST_FIELDS = ['version', 'title', 'description', 'size', 'dataVersion', 'refresh', 'kind', 'embed', 'site', 'connect', 'queries', 'jobs', 'from', 'people', 'en', 'de'];
/** The fields of `en` and `de`, the tile's words in each language, with their most characters (steps: each step's title). */
const WORDS_FIELDS = { title: 80, description: 500, connect: 80, steps: 80 };

const fault = (file, line, reason, message = SENTENCES[reason]) => ({ file, line, reason, message });

/** The hub's check of a manifest (validate.ts, validateManifest) for the fields a published widget may have. */
function manifestProblems(raw) {
  if (!isObj(raw)) return ['must be a JSON object'];
  const out = [];
  const integer = (value, min, max) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  if (raw.version !== undefined && raw.version !== 1) out.push('version must be 1');
  if (typeof raw.title !== 'string') out.push('title is required');
  else if (!raw.title.trim()) out.push('title must not be empty');
  else if (raw.title.trim().length > 80) out.push('title must be at most 80 characters');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 500)) out.push('description must be a string of at most 500 characters');
  if (raw.size !== undefined && (!isObj(raw.size) || !integer(raw.size.w, 1, GRID_COLUMNS) || !integer(raw.size.h, 1, MAX_ROWS))) out.push(`size must be { "w": 1 to ${GRID_COLUMNS}, "h": 1 to ${MAX_ROWS} }`);
  if (raw.dataVersion !== undefined && !integer(raw.dataVersion, 1, 1_000_000)) out.push('dataVersion must be a whole number from 1 to 1000000');
  if (raw.kind !== undefined && !['widget', 'embed', 'site', 'memory', 'script'].includes(raw.kind)) out.push('kind must be "widget", "embed", "site", "memory" or "script"');
  // Only the word that the tile is made to know its people; its owner switches it on, never a file.
  if (raw.people !== undefined && raw.people !== true) {
    out.push('"people" is true (the tile is made to know the people it is shared with; its owner switches that on in the share dialog) or left out; it is ignored');
  }
  // The tile's words in each language: each field as the hub reads it, or a problem.
  for (const lang of ['en', 'de']) {
    const words = raw[lang];
    if (words === undefined) continue;
    if (!isObj(words)) {
      out.push(`${lang} must be { "title", "description", "connect", "steps" }; it is ignored`);
      continue;
    }
    for (const key of Object.keys(words)) if (!(key in WORDS_FIELDS)) out.push(`${lang}.${key.slice(0, 80)} is not a known field and is ignored`);
    const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.trim().length <= max;
    for (const key of ['title', 'description', 'connect']) {
      if (words[key] !== undefined && !text(words[key], WORDS_FIELDS[key])) out.push(`${lang}.${key} must be a text of 1 to ${WORDS_FIELDS[key]} characters; it is ignored`);
    }
    const steps = words.steps;
    if (steps !== undefined && !(isObj(steps) && Object.entries(steps).every(([id, title]) => /^[a-z][a-z0-9-]{0,23}$/.test(id) && text(title, WORDS_FIELDS.steps)))) {
      out.push(`${lang}.steps must give each step of "setup" a title of 1 to ${WORDS_FIELDS.steps} characters, by its id; it is ignored`);
    }
  }
  // Unknown fields are refused too (the hub warns of them, and a widget published is checked as an entry of the library, where a warning counts).
  if (out.length === 0) for (const key of Object.keys(raw)) if (!MANIFEST_FIELDS.includes(key) && !key.startsWith('$')) out.push(`${key.slice(0, 80)} is not a known field and is ignored`);
  return out;
}

/** The faults of widget.json's text. */
export function manifestFaults(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = String(error.message).slice(0, 200);
    const lineMatch = /line (\d+)/.exec(message);
    const position = /position (\d+)/.exec(message);
    const line = lineMatch ? Number(lineMatch[1]) : position ? lineFinder(text)(Number(position[1])) : null;
    return [fault('widget.json', line, 'invalid_json', `widget.json is not valid JSON: ${message}`)];
  }
  const out = [];
  const rest = isObj(raw) ? Object.fromEntries(Object.entries(raw).filter(([key]) => !NEVER_PUBLISHED.includes(key) && !(key === 'kind' && ['embed', 'site', 'memory', 'script'].includes(raw.kind)))) : raw;
  for (const problem of manifestProblems(rest)) out.push(fault('widget.json', null, 'widget_json', `widget.json is not accepted as it is: ${problem}`));
  if (!isObj(raw)) return out;
  if (raw.kind === 'site' || raw.site !== undefined) out.push(fault('widget.json', null, 'site'));
  else if (raw.kind === 'embed' || raw.embed !== undefined) out.push(fault('widget.json', null, 'embed'));
  else if (raw.kind === 'memory') out.push(fault('widget.json', null, 'memory'));
  else if (raw.kind === 'script') out.push(fault('widget.json', null, 'script_tile'));
  if (raw.jobs !== undefined) out.push(fault('widget.json', null, 'jobs'));
  if (raw.queries !== undefined) out.push(fault('widget.json', null, 'queries'));
  if (raw.refresh !== undefined || raw.connect !== undefined) out.push(fault('widget.json', null, 'script'));
  if (raw.from !== undefined) out.push(fault('widget.json', null, 'from'));
  if (raw.project !== undefined) out.push(fault('widget.json', null, 'project'));
  // The title and description, in each language too.
  const texts = [raw, raw.en, raw.de].flatMap((o) => (isObj(o) ? [o.title, o.description] : []));
  if (texts.some((text) => typeof text === 'string' && CONTROL_OR_BIDI.test(text))) out.push(fault('widget.json', null, 'control_characters'));
  return out;
}

/** A widget's files as they would be sent: `{ "index.html": text, "widget.json": text, … }`. */
export function checkWidgetFiles(files) {
  const problems = [];
  for (const [name, content] of Object.entries(files)) {
    if (name !== 'index.html' && name !== 'widget.json') problems.push(fault(name, null, 'not_allowed'));
    else if (bytes(content) > FILE_MAX_BYTES) problems.push(fault(name, null, 'too_large'));
  }
  for (const name of ['index.html', 'widget.json']) if (!Object.hasOwn(files, name)) problems.push(fault(name, null, 'missing'));
  const usable = (name) => typeof files[name] === 'string' && bytes(files[name]) <= FILE_MAX_BYTES;
  if (usable('widget.json')) problems.push(...manifestFaults(files['widget.json']));
  const given = ['index.html', 'widget.json'].filter(usable).map((name) => ({ path: name, content: files[name] }));
  problems.push(...textFaults(given));
  return { ok: problems.length === 0, kind: 'widget', problems: problems.slice(0, PROBLEMS_KEPT) };
}

/** A widget folder: its regular files (a folder or a link in it is a file it may not have). */
export function checkWidget(folder) {
  const files = {};
  for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!entry.isFile()) {
      files[entry.name + (entry.isDirectory() ? '/' : '')] = '';
      continue;
    }
    // As it is sent: its text, read as UTF-8.
    files[entry.name] = fs.readFileSync(path.join(folder, entry.name), 'utf8');
  }
  return checkWidgetFiles(files);
}

// --- what is looked for in the text: an address, a key (the library's scan) ---

function lineFinder(text) {
  const ends = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) ends.push(i);
  return (index) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] < index) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

function linesWith(text, pattern, accept = () => true, lineOf = lineFinder(text)) {
  const lines = new Set();
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let match;
  let count = 0;
  while ((match = re.exec(text)) && count < 10_000) {
    count++;
    if (match[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    if (accept(match)) lines.add(lineOf(match.index));
    if (lines.size >= PROBLEMS_KEPT) break;
  }
  return [...lines];
}

/** The entities of HTML that a person might write instead of a character (library-check.ts). */
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.', hyphen: '-', dash: '-', lowbar: '_', num: '#',
  excl: '!', colon: ':', semi: ';', comma: ',', sol: '/', bsol: '\\', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lcub: '{', rcub: '}', plus: '+',
  equals: '=', percnt: '%', dollar: '$', ast: '*', grave: '`', verbar: '|', tilde: '~', hat: '^', middot: '·', ndash: '–', mdash: '—', hellip: '…',
  szlig: 'ß', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ccedil: 'ç',
  euro: '€', deg: '°', times: '×', shy: '',
};

const NUMERIC_REFERENCE = /&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/y;
const CSS_ESCAPE = /\\([0-9a-fA-F]{2,6})(?:\r\n|[ \t\n\r\f])?/y;
const SIMPLE_ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: String.fromCharCode(0) };
const FULL_WIDTH_AT = 0xff20;

function entityAt(text, at) {
  NUMERIC_REFERENCE.lastIndex = at;
  const numeric = NUMERIC_REFERENCE.exec(text);
  if (numeric) {
    const cp = numeric[1] !== undefined ? Number.parseInt(numeric[1], 16) : Number.parseInt(numeric[2], 10);
    if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) return { text: String.fromCodePoint(cp), length: numeric[0].length };
  }
  const named = /^&([A-Za-z]{2,8});/.exec(text.slice(at, at + 11));
  return named && Object.hasOwn(ENTITIES, named[1]) ? { text: ENTITIES[named[1]], length: named[0].length } : null;
}

/** The text with its entities and escapes resolved, and where each of its characters came from; null origin when nothing was. */
function decode(source) {
  if (!/[&\\]/.test(source) && !source.includes(String.fromCharCode(FULL_WIDTH_AT))) return { text: source, origin: null };
  const chars = [];
  const origin = [];
  const push = (text, from) => {
    for (let k = 0; k < text.length; k++) {
      chars.push(text.charCodeAt(k));
      origin.push(from);
    }
  };
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 0x26) {
      const entity = entityAt(source, i);
      if (entity) {
        push(entity.text, i);
        i += entity.length;
        continue;
      }
    } else if (c === 0x5c && i + 1 < n) {
      const next = source[i + 1];
      let m;
      if (next === 'u' && (m = /^\\u([0-9a-fA-F]{4})/.exec(source.slice(i, i + 6)))) {
        push(String.fromCharCode(Number.parseInt(m[1], 16)), i);
        i += 6;
        continue;
      }
      if (next === 'u' && (m = /^\\u\{([0-9a-fA-F]{1,6})\}/.exec(source.slice(i, i + 10)))) {
        const cp = Number.parseInt(m[1], 16);
        if (cp <= 0x10ffff) {
          push(String.fromCodePoint(cp), i);
          i += m[0].length;
          continue;
        }
      }
      if (next === 'x' && (m = /^\\x([0-9a-fA-F]{2})/.exec(source.slice(i, i + 4)))) {
        push(String.fromCharCode(Number.parseInt(m[1], 16)), i);
        i += 4;
        continue;
      }
      CSS_ESCAPE.lastIndex = i;
      if ((m = CSS_ESCAPE.exec(source))) {
        const cp = Number.parseInt(m[1], 16);
        if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          push(String.fromCodePoint(cp), i);
          i += m[0].length;
          continue;
        }
      }
      push(Object.hasOwn(SIMPLE_ESCAPES, next) ? SIMPLE_ESCAPES[next] : next, i);
      i += 2;
      continue;
    } else if (c === FULL_WIDTH_AT) {
      push('@', i);
      i++;
      continue;
    }
    chars.push(c);
    origin.push(i);
    i++;
  }
  let text = fromUnits(chars);
  let from = origin;
  if (text.includes('&')) {
    // The entities once more in what that made, each keeping the place it came from.
    const again = [];
    const againFrom = [];
    let k = 0;
    while (k < chars.length) {
      if (chars[k] === 0x26) {
        const entity = entityAt(text, k);
        if (entity) {
          for (let j = 0; j < entity.text.length; j++) {
            again.push(entity.text.charCodeAt(j));
            againFrom.push(from[k]);
          }
          k += entity.length;
          continue;
        }
      }
      again.push(chars[k]);
      againFrom.push(from[k]);
      k++;
    }
    text = fromUnits(again);
    from = againFrom;
  }
  return { text, origin: from };
}

function fromUnits(units) {
  let out = '';
  for (let k = 0; k < units.length; k += 8192) out += String.fromCharCode(...units.slice(k, k + 8192));
  return out;
}

const LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const DOMAIN_CHAR = /[A-Za-z0-9.-]/;
const DOMAIN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;

function emailOffsets(text) {
  const found = [];
  for (let at = text.indexOf('@'); at !== -1 && found.length < PROBLEMS_KEPT; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > 0 && at - start < 64 && LOCAL_CHAR.test(text[start - 1])) start--;
    if (start === at) continue;
    let end = at + 1;
    while (end < text.length && end - at <= 253 && DOMAIN_CHAR.test(text[end])) end++;
    let domain = text.slice(at + 1, end);
    while (domain.endsWith('.') || domain.endsWith('-')) domain = domain.slice(0, -1);
    const after = text[at + 1 + domain.length] ?? '';
    if (!DOMAIN.test(domain) || after === '/') continue;
    found.push(start);
  }
  return found;
}

const KEY_SHAPES = [
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
];
const LONG_RUN = /[A-Za-z0-9_\-+=]{32,}/;
const DATA_PICTURE = /data:(?:image|font)\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*;base64,[A-Za-z0-9+/=]*/gi;
const SCRIPT_TAG = /<script\b[^>\n]*>/gi;
const INTEGRITY = /\bintegrity\s*=\s*(?:"[^"\n>]*"|'[^'\n>]*')/gi;

function keyLines(text, isPage, lineOf) {
  const blank = (whole) => whole.replace(/[^\n]/g, ' ');
  let masked = text.replace(DATA_PICTURE, blank);
  if (isPage) masked = masked.replace(SCRIPT_TAG, (tag) => tag.replace(INTEGRITY, blank));
  const lines = new Set();
  for (const shape of KEY_SHAPES) for (const line of linesWith(masked, shape, undefined, lineOf)) lines.add(line);
  for (const line of linesWith(masked, LONG_RUN, (match) => /\d/.test(match[0]) && /[a-z]/i.test(match[0]), lineOf)) lines.add(line);
  return [...lines].sort((a, b) => a - b);
}

/** An email address or something like a key or a token in the files' text, as written and as resolved. */
export function textFaults(files) {
  const problems = [];
  for (const file of files) {
    const lineOf = lineFinder(file.content);
    const d = decode(file.content);
    const texts = d.origin ? [{ text: file.content, lineOf }, { text: d.text, lineOf: (at) => lineOf(at < d.origin.length ? d.origin[at] : file.content.length) }] : [{ text: d.text, lineOf }];
    for (const t of texts) {
      for (const at of emailOffsets(t.text)) problems.push(fault(file.path, t.lineOf(at), 'email'));
      for (const line of keyLines(t.text, file.path === 'index.html', t.lineOf)) problems.push(fault(file.path, line, 'looks_like_key'));
    }
  }
  const seen = new Set();
  return problems.filter((p) => {
    const key = `${p.file}\u0000${p.line}\u0000${p.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// --- a site --------------------------------------------------------

export const SITE_KINDS = ['html', 'htm', 'js', 'mjs', 'css', 'json', 'map', 'txt', 'csv', 'md', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico', 'woff', 'woff2', 'webmanifest'];
const SEGMENT = /^[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]{0,99}$/;

/** `dot`, `path` or `kind` for a path that cannot be a file of a site, else null (site-rules.ts). */
export function sitePathProblem(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > SITE_PATH_MAX) return 'path';
  const parts = rel.split('/');
  if (parts.length > SITE_DEPTH_MAX + 1) return 'path';
  for (const part of parts) {
    if (part.startsWith('.')) return 'dot';
    if (!SEGMENT.test(part)) return 'path';
  }
  if (rel === 'site.json') return 'path';
  const leaf = parts[parts.length - 1];
  const dot = leaf.lastIndexOf('.');
  return dot > 0 && SITE_KINDS.includes(leaf.slice(dot + 1).toLowerCase()) ? null : 'kind';
}

/** site.json's text: what is wrong with it, or null; `from` is the hub's to write. */
function siteManifestProblem(text) {
  let raw;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    return `site.json is not valid JSON: ${error.message}`;
  }
  if (!isObj(raw)) return 'site.json must be a JSON object { "version": 1, "title", "description", "entry" }';
  if (raw.version !== undefined && raw.version !== 1) return 'site.json: version must be 1';
  if (typeof raw.title !== 'string' || !raw.title.trim()) return 'site.json: title is required, a short name of the site';
  if (raw.title.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ').length > 80) return 'site.json: title must be at most 80 characters';
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 500)) return 'site.json: description must be a text of at most 500 characters';
  const entry = raw.entry === undefined ? 'index.html' : raw.entry;
  if (typeof entry !== 'string' || sitePathProblem(entry) !== null || !/\.html?$/i.test(entry)) return 'site.json: entry must be the path of a page of the site, such as "index.html"';
  if (raw.from !== undefined) return 'site.json: leave "from" out; the hub writes it, with the source and its version';
  // A published site.json has its known fields and nothing else.
  const unknown = Object.keys(raw).find((key) => !['version', 'title', 'description', 'entry'].includes(key));
  if (unknown !== undefined) return `site.json: "${unknown.slice(0, 40)}" is not a field of a published site.json, which has "version", "title", "description" and "entry" and nothing else`;
  return null;
}

/** A published site holds no Markdown file, at any depth, whatever the case of its ending. */
export const isMarkdown = (rel) => /\.md$/i.test(rel);

/**
 * A site as it would be sent: its files' paths and sizes, and the text of site.json (null when there
 * is none). The reasons are the hub's codes: invalid_path, invalid_kind, file_too_large,
 * too_many_files, site_too_large, invalid_site.
 */
export function checkSiteEntries(entries, manifestText) {
  const problems = [];
  const one = (file, reason, message) => ({ ok: false, kind: 'site', problems: [...problems, fault(file, null, reason, message)] });
  if (manifestText !== null && bytes(manifestText) > SITE_MANIFEST_MAX_BYTES) return one('site.json', 'invalid_site', 'site.json has at most 16 KB');
  if (entries.length > SITE_MAX_FILES) return one('.', 'too_many_files', `a site has at most ${SITE_MAX_FILES} files; this one has ${entries.length}`);
  const markdown = entries.find((e) => isMarkdown(e.path));
  if (markdown) return one(markdown.path, 'invalid_kind', 'a published site holds no Markdown file (.md), whatever its name, because coding agents take such files for their instructions; publish its text as .txt or .html, or leave it out');
  const seen = new Set();
  let total = 0;
  for (const entry of entries) {
    const problem = sitePathProblem(entry.path);
    if (problem === 'dot') return one(entry.path, 'invalid_path', 'its name, or a folder on its way, starts with a dot, and a site has no such file');
    if (problem === 'kind') return one(entry.path, 'invalid_kind', `a site has only ${SITE_KINDS.join(', ')} files`);
    if (problem === 'path') return one(entry.path, 'invalid_path', `a path of a site has letters, digits and . _ - ~ @ + in at most ${SITE_DEPTH_MAX} folders, ${SITE_PATH_MAX} characters`);
    if (seen.has(entry.path)) return one(entry.path, 'invalid_path', 'it is there twice');
    seen.add(entry.path);
    if (entry.size > FILE_MAX_BYTES) return one(entry.path, 'file_too_large', 'a file of a site has at most 1 MB');
    total += entry.size;
  }
  if (total > SITE_MAX_BYTES) return one('.', 'site_too_large', `the site has ${total} bytes; a site has at most 16 MB`);
  if (manifestText === null) return one('site.json', 'invalid_site', 'a site needs a site.json beside its files: { "version": 1, "title", "entry": "index.html" }');
  const manifest = siteManifestProblem(manifestText);
  if (manifest) return one('site.json', 'invalid_site', manifest);
  const raw = JSON.parse(manifestText.charCodeAt(0) === 0xfeff ? manifestText.slice(1) : manifestText);
  const entry = raw.entry === undefined ? 'index.html' : raw.entry;
  if (!seen.has(entry)) return one('site.json', 'invalid_site', `site.json names "${entry}" as its entry, which is not a file of the site`);
  return { ok: true, kind: 'site', problems: [] };
}

/** A site folder, walked as the runner walks one: no link followed (a link is refused), at most 10 folders deep. */
export function checkSite(folder) {
  const entries = [];
  let manifestText = null;
  const walk = (dir, rel, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw Object.assign(new Error('link'), { at });
      if (entry.isDirectory()) {
        // A file too deep is refused by its path, as the hub refuses it.
        walk(path.join(dir, entry.name), at, depth + 1);
        continue;
      }
      if (!entry.isFile()) throw Object.assign(new Error('other'), { at });
      const size = fs.statSync(path.join(dir, entry.name)).size;
      if (at === 'site.json') manifestText = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      else entries.push({ path: at, size });
    }
  };
  try {
    walk(folder, '', 0);
  } catch (error) {
    if (error.at) return { ok: false, kind: 'site', problems: [fault(error.at, null, 'link', error.message === 'link' ? 'it is a symbolic link, and a site has none (a link could lead out of the folder)' : 'it is not a regular file')] };
    throw error;
  }
  return checkSiteEntries(entries, manifestText);
}

// --- the command --------------------------------------------------------------------------------

function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const [kind, folder] = args;
  if ((kind !== 'widget' && kind !== 'site') || !folder || args.length !== 2) {
    process.stderr.write('usage: node check.mjs widget <folder> | site <folder> [--json]\n');
    return 2;
  }
  let stat;
  try {
    stat = fs.statSync(folder);
  } catch {
    stat = null;
  }
  if (!stat?.isDirectory()) {
    process.stderr.write(`${folder} is not a folder\n`);
    return 2;
  }
  const result = kind === 'widget' ? checkWidget(folder) : checkSite(folder);
  if (json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else if (result.ok) process.stdout.write(`${kind} ${folder}: the hub takes it.\n`);
  else {
    for (const p of result.problems) process.stdout.write(`${p.file}${p.line ? `:${p.line}` : ''}  ${p.message} (${p.reason})\n`);
    process.stdout.write(`${kind} ${folder}: the hub refuses it, for ${result.problems.length} reason${result.problems.length === 1 ? '' : 's'}.\n`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
