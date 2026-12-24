#!/usr/bin/env node
// The gallery's one renderer: it makes what a take of a starter writes (its page, which holds both
// languages, its widget.json and its scripts), the page as the hub serves it in a language, and the
// starter's example for the gallery's preview, as the hub does it (crates/gallery/src/starters), for the
// tests. Node, no dependencies. It also runs from the command line:
//
//   node gallery/render.mjs <name> <en|de>                  the page as it is served in that language
//   node gallery/render.mjs <name> --page                   the page a taker gets, with its strings block
//   node gallery/render.mjs <name> --widget-json            the widget.json a taker gets
//   node gallery/render.mjs <name> <en|de> --example [--today YYYY-MM-DD]
//                                                           the example, its dates made real
//   node gallery/render.mjs --list                          the starters, one per line
//   node gallery/render.mjs --check                         renders everything; exits 1 on a fault
//
// How a starter is kept: starter.json, index.html written once for both languages,
// strings.json, example.en.json, example.de.json and maybe a refresh script (refresh.<ext>) and a
// connect script (connect.<ext>), the names a shared tile's scripts have. In index.html, {{t.<key>}} stands for that key's string, escaped for HTML,
// and /*STRINGS*/{} (once, in a script) for all strings of the language as an object. A take
// writes index.html with strings.json as its strings block (`<script type="application/json"
// data-board-strings>`), and the hub fills the places in the viewer's language each time it serves
// the page (renderTolerant); numbers and dates follow `board.locale`. The scripts are taken as they
// are and say their words in BOARD_LANGUAGE, the account's language, which the runner gives them.
// Rendering replaces the places and nothing else; everything that could leave a place unreplaced is
// an error that names the place.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LANGUAGES = Object.freeze(['en', 'de']);
export const GALLERY_DIR = path.dirname(fileURLToPath(import.meta.url));
export const STARTERS_DIR = path.join(GALLERY_DIR, 'starters');
export const IDEAS_FILE = path.join(GALLERY_DIR, 'ideas.json');
/** The hub's default display name, its APP_NAME. */
export const DEFAULT_APP_NAME = 'Tilee';

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY = /^[a-z][a-zA-Z0-9]*$/;
const OPEN = '{{t.';
const MARK = '/*STRINGS*/';
const MARK_WITH_OBJECT = '/*STRINGS*/{}';
const EVERY = /^[1-9][0-9]*[mhd]$/;
// A script's command: the file beside the page, named for what it does.
const COMMAND = { refresh: /^\.\/(refresh\.[a-z0-9]{1,8})$/, connect: /^\.\/(connect\.[a-z0-9]{1,8})$/ };
const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const STEP_ID = /^[a-z][a-z0-9-]{0,23}$/;
const MAX_STEPS = 6;
const MAX_STEP_TITLE = 80;
// Limits of the hub's check of a widget.json (crates/rules/src/manifest) and of the gallery.
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 500;
const MAX_TAKES = 160;
const MAX_COLUMNS = 12;
const MAX_ROWS = 48;
const IDEA_LIMITS = { title: 60, text: 120, ask: 300, needs: 120 };

/** Every fault this module reports. `code` says which kind; `file` names the file when one is at fault. */
export class GalleryError extends Error {
  constructor(message, { code = 'invalid', file } = {}) {
    super(message);
    this.name = 'GalleryError';
    this.code = code;
    if (file) this.file = file;
  }
}

const fail = (code, message, file) => {
  throw new GalleryError(message, { code, file });
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkLanguage(lang) {
  if (!LANGUAGES.includes(lang)) fail('invalid_language', `the language must be ${LANGUAGES.join(' or ')}, not ${JSON.stringify(lang)}`);
}

// ---------------------------------------------------------------- the page

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** A string written for HTML, in text and in an attribute alike. */
export const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/** JSON that is safe inside an inline script element (as the hub writes the SDK's config). */
export function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Checks strings.json: an object per language, the same keys in both, every key a small letter
 * followed by letters and digits, and every value a string that contains no place of its own.
 */
export function checkStrings(strings, file = 'strings.json') {
  if (!isObject(strings)) fail('invalid_strings', `${file} must be an object with "en" and "de"`, file);
  for (const lang of Object.keys(strings)) {
    if (!LANGUAGES.includes(lang)) fail('invalid_strings', `${file} has a language "${lang}"; only ${LANGUAGES.join(' and ')} are kept`, file);
  }
  for (const lang of LANGUAGES) {
    if (!isObject(strings[lang])) fail('invalid_strings', `${file} has no object for "${lang}"`, file);
    for (const [key, value] of Object.entries(strings[lang])) {
      if (!KEY.test(key)) fail('invalid_key', `${file}: "${key}" (${lang}) is not a key: keys match ${KEY}`, file);
      if (typeof value !== 'string') fail('invalid_strings', `${file}: "${key}" (${lang}) must be a string`, file);
      if (value.includes(OPEN) || value.includes(MARK)) fail('invalid_strings', `${file}: "${key}" (${lang}) contains "${OPEN}" or "${MARK}", which rendering would leave in the page`, file);
    }
  }
  const [a, b] = LANGUAGES;
  for (const [one, other] of [[a, b], [b, a]]) {
    for (const key of Object.keys(strings[one])) {
      if (!(key in strings[other])) fail('missing_string', `${file}: "${key}" has a string in ${one} but none in ${other}`, file);
    }
  }
}

/** Where scripts and styles are, as [start, end) offsets of their content. */
function rawRanges(html) {
  const ranges = [];
  const open = /<(script|style)\b/gi;
  let match;
  while ((match = open.exec(html))) {
    const start = html.indexOf('>', open.lastIndex) + 1;
    if (start === 0) break;
    const close = new RegExp(`</${match[1]}`, 'i');
    const rest = html.slice(start).search(close);
    const end = rest === -1 ? html.length : start + rest;
    ranges.push({ start, end, kind: match[1].toLowerCase() });
    open.lastIndex = end;
  }
  return ranges;
}

/** How many of `sorted`, which ascend, are before `offset`. */
function countBefore(sorted, offset) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The line each offset of a text is on, for many offsets of one text. */
function linesOf(text) {
  const ends = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) ends.push(i);
  return (offset) => countBefore(ends, offset) + 1;
}

/** The one of `ranges`, in their order and apart, that an offset is in; undefined for none. */
function rangeAt(ranges) {
  const starts = ranges.map((range) => range.start);
  return (offset) => {
    const range = ranges[countBefore(starts, offset + 1) - 1];
    return range && offset < range.end ? range : undefined;
  };
}

/**
 * The places of a page: every {{t.<key>}} with its key, and the one /*STRINGS*\/{}. Throws on a
 * place that rendering could not replace: a key of the wrong form, a placeholder inside a script
 * or a style (there, use the strings object), an unclosed one, a second strings object. Given a
 * list `faults`, it puts each such fault there instead (`{ code, offset, line, message }`) and
 * leaves the place out.
 */
export function placesOf(html, file = 'index.html', faults = null) {
  const inRaw = rangeAt(rawRanges(html));
  const lineOf = linesOf(html);
  // With `faults`, a place that cannot be filled is told there and left as it is, instead of thrown.
  const fault = (code, offset, message) => {
    if (!faults) fail(code, `${file}:${lineOf(offset)}: ${message}`, file);
    faults.push({ code, offset, line: lineOf(offset), message });
  };
  const keys = [];
  const marks = [];
  let end = 0;
  for (let i = html.indexOf(OPEN); i !== -1; i = html.indexOf(OPEN, i + 1)) {
    if (end !== -1 && end <= i) end = html.indexOf('}}', i);
    const nextOpen = html.indexOf('{{', i + 2);
    if (end === -1 || (nextOpen !== -1 && nextOpen < end)) {
      fault('unreplaced', i, `"${html.slice(i, i + 30)}…" is not closed with }}`);
      continue;
    }
    const key = html.slice(i + OPEN.length, end);
    if (!KEY.test(key)) {
      fault('invalid_key', i, `{{t.${key}}} is not a key: keys match ${KEY}`);
      continue;
    }
    const raw = inRaw(i);
    if (raw) {
      fault('placeholder_in_script', i, `{{t.${key}}} is inside a <${raw.kind}>; there, use the strings object (/*STRINGS*/{})`);
      continue;
    }
    keys.push({ key, offset: i, length: end + 2 - i });
  }
  for (let i = html.indexOf(MARK); i !== -1; i = html.indexOf(MARK, i + 1)) {
    if (!html.startsWith(MARK_WITH_OBJECT, i)) {
      fault('unreplaced', i, `${MARK} must be followed directly by {}`);
      continue;
    }
    const raw = inRaw(i);
    if (!raw || raw.kind !== 'script') {
      fault('unreplaced', i, `${MARK_WITH_OBJECT} must be inside a <script>`);
      continue;
    }
    marks.push({ offset: i, length: MARK_WITH_OBJECT.length });
  }
  if (marks.length > 1) {
    fault('strings_twice', marks[1].offset, `${MARK_WITH_OBJECT} may stand once in a page; it is there ${marks.length} times`);
    marks.length = 1;
  }
  return { keys, mark: marks[0] ?? null };
}

/**
 * The page for one language: every {{t.<key>}} becomes the escaped string, /*STRINGS*\/{} becomes
 * the language's strings as an object, and nothing else changes. Pure: takes text, gives text.
 */
export function renderPage(html, strings, lang, { file = 'index.html', stringsFile = 'strings.json' } = {}) {
  checkLanguage(lang);
  if (typeof html !== 'string') fail('invalid_page', `${file} must be text`, file);
  checkStrings(strings, stringsFile);
  const { keys, mark } = placesOf(html, file);
  for (const { key, offset } of keys) {
    if (!(key in strings[lang])) fail('unknown_key', `${file}:${linesOf(html)(offset)}: {{t.${key}}} has no string in ${stringsFile}`, file);
  }
  const places = [...keys.map((k) => ({ ...k, text: escapeHtml(strings[lang][k.key]) }))];
  if (mark) places.push({ ...mark, text: scriptJson(strings[lang]) });
  places.sort((x, y) => x.offset - y.offset);
  let out = '';
  let at = 0;
  for (const place of places) {
    out += html.slice(at, place.offset) + place.text;
    at = place.offset + place.length;
  }
  return out + html.slice(at);
}

// ---------------------------------------------------------------- a page that holds both languages

/** A page's strings block: `<script type="application/json" data-board-strings>{"en":{…},"de":{…}}</script>`. */
const STRINGS_TAG = /^<script\b[^>]*\sdata-board-strings(?:[\s=/][^>]*)?>$/i;

/** Every strings block of a page, as { start, end, text }: the text is what is inside. */
function stringsBlocks(html) {
  const blocks = [];
  const open = /<script\b/gi;
  const close = /<\/script\s*>/gi;
  for (let tag = open.exec(html); tag; tag = open.exec(html)) {
    const inside = html.indexOf('>', open.lastIndex) + 1;
    if (inside === 0) break;
    open.lastIndex = inside;
    if (!STRINGS_TAG.test(html.slice(tag.index, inside))) continue;
    close.lastIndex = inside;
    const closing = close.exec(html);
    if (!closing) break;
    blocks.push({ start: tag.index, end: close.lastIndex, text: html.slice(inside, closing.index) });
    open.lastIndex = close.lastIndex;
  }
  return blocks;
}

/** How many characters the strings put into a page may have together. */
const FILLED_MAX = 4_000_000;

/**
 * A page that holds both languages, for one of them, as the hub serves it: its strings block goes, and
 * its places are filled from it in `lang` as renderPage fills them, but nothing throws: a place that
 * cannot be filled (a key with no string in `lang`, or a fault renderPage would refuse) stays as it
 * is and is told in `problems`, each `{ code, line, message }` (the message starts with its line).
 * A page without a block is given back as it is. Pure: takes text, gives text.
 */
export function renderTolerant(html, lang) {
  checkLanguage(lang);
  const blocks = stringsBlocks(html);
  if (blocks.length === 0) return { html, problems: [] };
  const problems = [];
  const lineOf = linesOf(html);
  const tell = (code, offset, message) => problems.push({ code, line: lineOf(offset), message: `line ${lineOf(offset)}: ${message}` });
  if (blocks.length > 1) tell('strings_twice', blocks[1].start, 'a page holds one strings block (data-board-strings); only the first is read');
  let strings = null;
  try {
    const parsed = JSON.parse(blocks[0].text);
    checkStrings(parsed, 'the strings block');
    strings = parsed;
  } catch (error) {
    if (error instanceof GalleryError) tell(error.code, blocks[0].start, error.message);
    else tell('invalid_strings', blocks[0].start, `the strings block (data-board-strings) is not valid JSON: ${error.message}`);
    // What can be used of it still is: each string of the language under a key.
    let parsed = null;
    try {
      parsed = JSON.parse(blocks[0].text);
    } catch {
      // Nothing of it.
    }
    const own = isObject(parsed) && isObject(parsed[lang]) ? parsed[lang] : {};
    strings = { [lang]: Object.fromEntries(Object.entries(own).filter(([key, value]) => KEY.test(key) && typeof value === 'string' && !value.includes(OPEN) && !value.includes(MARK))) };
  }
  const inBlock = rangeAt(blocks);
  const faults = [];
  const { keys, mark } = placesOf(html, 'index.html', faults);
  for (const { code, offset, message } of faults) if (!inBlock(offset)) tell(code, offset, message);
  const edits = blocks.map((b) => ({ offset: b.start, length: b.end - b.start, text: '' }));
  const words = new Map(Object.entries(strings[lang]).map(([key, value]) => [key, escapeHtml(value)]));
  let room = FILLED_MAX;
  for (const { key, offset, length } of keys) {
    if (inBlock(offset)) continue;
    const text = words.get(key);
    if (text === undefined) {
      tell('unknown_key', offset, `{{t.${key}}} has no string in ${lang} in the strings block; it is shown as it is`);
      continue;
    }
    room -= text.length;
    if (room < 0) {
      tell('too_large', offset, `the strings of a page may be ${FILLED_MAX} characters long together, each counted at every place it stands; from here on they are not put in`);
      break;
    }
    edits.push({ offset, length, text });
  }
  if (mark && !inBlock(mark.offset)) edits.push({ ...mark, text: scriptJson(strings[lang]) });
  edits.sort((x, y) => x.offset - y.offset);
  let out = '';
  let at = 0;
  for (const edit of edits) {
    out += html.slice(at, edit.offset) + edit.text;
    at = edit.offset + edit.length;
  }
  return { html: out + html.slice(at), problems };
}

// ---------------------------------------------------------------- a starter's files

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    fail('missing_file', `${what} is missing (${file})`, file);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    fail('invalid_json', `${what} is not valid JSON: ${error.message}`, file);
  }
}

const isInteger = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** Checks starter.json strictly: an unknown field is a fault. */
export function checkStarterJson(raw, file = 'starter.json') {
  const bad = (message) => fail('invalid_starter', `${file}: ${message}`, file);
  if (!isObject(raw)) bad('must be an object');
  const known = new Set(['version', 'size', 'dataVersion', 'takes', 'tags', 'refresh', 'connect', 'setup', 'people', ...LANGUAGES]);
  for (const key of Object.keys(raw)) if (!known.has(key)) bad(`has an unknown field "${key}"`);
  if (!isInteger(raw.version, 1, 1_000_000)) bad('"version" must be a whole number from 1');
  if (!isObject(raw.size) || !isInteger(raw.size.w, 1, MAX_COLUMNS) || !isInteger(raw.size.h, 1, MAX_ROWS) || Object.keys(raw.size).length !== 2) {
    bad(`"size" must be { "w": 1 to ${MAX_COLUMNS}, "h": 1 to ${MAX_ROWS} }`);
  }
  if (!isInteger(raw.dataVersion, 1, 1_000_000)) bad('"dataVersion" must be a whole number from 1');
  if (!Array.isArray(raw.tags) || raw.tags.length < 1 || raw.tags.length > 12 || !raw.tags.every((t) => typeof t === 'string' && /^[a-z0-9][a-z0-9-]{0,29}$/.test(t))) {
    bad('"tags" must be 1 to 12 words of lowercase letters, digits and hyphens');
  }
  // What the assistant can put into the tile from a file or a picture: a line for the assistant, in English only.
  if (raw.takes !== undefined && (typeof raw.takes !== 'string' || !raw.takes.trim() || [...raw.takes].length > MAX_TAKES || /[\u0000-\u001f\u007f]/.test(raw.takes))) bad(`"takes" must be one line of 1 to ${MAX_TAKES} characters, or left out`);
  // The word that the starter is made to know its people; it switches nothing on.
  if (raw.people !== undefined && raw.people !== true) bad('"people" must be true or left out');
  const secretsOk = (list) => list === undefined || (Array.isArray(list) && list.length >= 1 && list.length <= 10 && list.every((n) => typeof n === 'string' && SECRET_NAME.test(n)) && new Set(list).size === list.length);
  if (raw.refresh !== undefined) {
    const r = raw.refresh;
    const keys = isObject(r) ? Object.keys(r).sort().join(',') : '';
    if (!isObject(r) || typeof r.command !== 'string' || !COMMAND.refresh.test(r.command) || typeof r.every !== 'string' || !EVERY.test(r.every) || !secretsOk(r.secrets) || !['command,every', 'command,every,secrets'].includes(keys)) {
      bad('"refresh" must be { "command": "./refresh.<ext>", "every": "<number>m|h|d", "secrets"?: ["NAME"] }');
    }
  }
  // A connect script, which takes its secrets as the refresh does.
  if (raw.connect !== undefined) {
    const c = raw.connect;
    const keys = isObject(c) ? Object.keys(c).sort().join(',') : '';
    if (!isObject(c) || typeof c.command !== 'string' || !COMMAND.connect.test(c.command) || !secretsOk(c.secrets) || !['command', 'command,secrets'].includes(keys)) {
      bad('"connect" must be { "command": "./connect.<ext>", "secrets"?: ["NAME"] }');
    }
  }
  // The set-up steps, their titles in each language's "steps": what the hub's check of a widget.json takes.
  const stepIds = [];
  if (raw.setup !== undefined) {
    if (!Array.isArray(raw.setup) || raw.setup.length < 1 || raw.setup.length > MAX_STEPS) bad(`"setup" must be 1 to ${MAX_STEPS} steps`);
    const declared = new Set([...(raw.refresh?.secrets ?? []), ...(raw.connect?.secrets ?? [])]);
    for (const step of raw.setup) {
      if (!isObject(step) || Object.keys(step).sort().join(',') !== 'does,id' || typeof step.id !== 'string' || !STEP_ID.test(step.id) || stepIds.includes(step.id)) bad('each step of "setup" is { "id", "does" }, its id once');
      const does = step.does;
      // A project's settings: an idea of a shared gallery that names a project has them (the hub's check); a starter names none.
      if (does === 'settings') bad(`setup step "${step.id}" does "settings", the settings of the project a tile names, and a starter names no project`);
      const fine = (does === 'connect' && raw.connect !== undefined) || (typeof does === 'string' && does.startsWith('secret:') && declared.has(does.slice(7)));
      if (!fine) bad(`setup step "${step.id}" must do "connect" (with a connect script) or "secret:<NAME>" (a declared secret)`);
      stepIds.push(step.id);
    }
  }
  for (const lang of LANGUAGES) {
    const text = raw[lang];
    const fields = new Set(['title', 'description', ...(raw.connect ? ['connect'] : []), ...(raw.setup ? ['steps'] : [])]);
    if (!isObject(text) || Object.keys(text).some((k) => !fields.has(k)) || fields.size !== Object.keys(text).length) bad(`"${lang}" must be { ${[...fields].map((f) => `"${f}"`).join(', ')} }`);
    if (typeof text.title !== 'string' || !text.title.trim() || text.title.length > MAX_TITLE) bad(`"${lang}".title must be 1 to ${MAX_TITLE} characters`);
    if (typeof text.description !== 'string' || !text.description.trim() || text.description.length > MAX_DESCRIPTION) bad(`"${lang}".description must be 1 to ${MAX_DESCRIPTION} characters`);
    if (raw.connect && (typeof text.connect !== 'string' || !text.connect.trim() || text.connect.length > MAX_STEP_TITLE)) bad(`"${lang}".connect, the connect button's title, must be 1 to ${MAX_STEP_TITLE} characters`);
    if (raw.setup) {
      const steps = text.steps;
      if (!isObject(steps) || Object.keys(steps).sort().join(',') !== [...stepIds].sort().join(',')) bad(`"${lang}".steps must give a title to each step of "setup" and nothing else`);
      for (const id of stepIds) if (typeof steps[id] !== 'string' || !steps[id].trim() || steps[id].length > MAX_STEP_TITLE) bad(`"${lang}".steps.${id} must be 1 to ${MAX_STEP_TITLE} characters`);
    }
  }
  return raw;
}

/** The starters, by name: every folder of `dir` that has a starter.json. */
export function listStarters({ dir = STARTERS_DIR } = {}) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && NAME.test(e.name) && fs.existsSync(path.join(dir, e.name, 'starter.json')))
    .map((e) => e.name)
    .sort();
}

/**
 * Reads and checks one starter's files. Returns `{ name, dir, manifest, strings, html, examples:
 * { en, de }, scripts: [{ file, text }] }` (the refresh's, then the connect's); the examples are as written, with their date
 * tokens (see resolveDates).
 */
export function loadStarter(name, { dir = STARTERS_DIR } = {}) {
  if (typeof name !== 'string' || !NAME.test(name)) fail('unknown_starter', `"${name}" is not a starter's name`);
  const folder = path.join(dir, name);
  if (!fs.existsSync(path.join(folder, 'starter.json'))) fail('unknown_starter', `there is no starter "${name}" (${folder})`);
  const rel = (file) => path.join(name, file);
  const manifest = checkStarterJson(readJson(path.join(folder, 'starter.json'), rel('starter.json')), rel('starter.json'));
  const strings = readJson(path.join(folder, 'strings.json'), rel('strings.json'));
  checkStrings(strings, rel('strings.json'));
  let html;
  try {
    html = fs.readFileSync(path.join(folder, 'index.html'), 'utf8');
  } catch {
    fail('missing_file', `${rel('index.html')} is missing`, rel('index.html'));
  }
  const examples = {};
  for (const lang of LANGUAGES) {
    const file = `example.${lang}.json`;
    examples[lang] = readJson(path.join(folder, file), rel(file));
    checkTokens(examples[lang], rel(file));
  }
  const scripts = [];
  for (const kind of ['refresh', 'connect']) {
    if (!manifest[kind]) continue;
    const file = COMMAND[kind].exec(manifest[kind].command)[1];
    let text;
    try {
      text = fs.readFileSync(path.join(folder, file), 'utf8');
    } catch {
      fail('missing_file', `${rel('starter.json')} names ${manifest[kind].command}, which is missing`, rel(file));
    }
    scripts.push({ file, text });
  }
  return { name, dir: folder, manifest, strings, html, examples, scripts };
}

/**
 * The page a take writes: the starter's index.html with its strings as the page's strings block,
 * before `</body>`, so that the page holds both languages and the hub fills it in the viewer's.
 */
export function starterPage(name, options = {}) {
  const starter = options.starter ?? loadStarter(name, options);
  const block = `<script type="application/json" data-board-strings>\n${blockJson(starter.strings)}\n</script>\n`;
  const html = starter.html;
  const at = html.lastIndexOf('</body>');
  return at === -1 ? `${html}${html.endsWith('\n') ? '' : '\n'}${block}` : html.slice(0, at) + block + html.slice(at);
}

/** Strings as a strings block holds them: one key a line, safe inside a script element (as scriptJson). */
function blockJson(strings) {
  return JSON.stringify(strings, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * A starter's page in one language, as the hub serves the page a take wrote (renderTolerant of
 * starterPage); a place it could not fill is an error that names it.
 */
export function renderStarter(name, lang, options = {}) {
  checkLanguage(lang);
  const starter = options.starter ?? loadStarter(name, options);
  const { html, problems } = renderTolerant(starterPage(name, { ...options, starter }), lang);
  if (problems.length) fail(problems[0].code, `${starter.name}/index.html: ${problems.map((p) => p.message).join('; ')}`, `${starter.name}/index.html`);
  return html;
}

/**
 * The widget.json of a taker's copy, the same for every taker: the manifest's fields with the
 * words of both languages in `en` and `de` (title, description, and the connect button's and the
 * set-up steps' titles where the starter has them), and the English ones where a widget.json has
 * them on their own (`title`, `description`, the connect's and each step's `title`), which are read
 * where no language is at hand. `version` is 1, as in every widget.json; the starter's own version
 * goes into `from`.
 */
export function starterWidgetJson(name, { appName = DEFAULT_APP_NAME, ...options } = {}) {
  const { manifest } = options.starter ?? loadStarter(name, options);
  const [first] = LANGUAGES;
  const out = {
    version: 1,
    title: manifest[first].title,
    description: manifest[first].description,
    ...(manifest.takes ? { takes: manifest.takes } : {}),
    size: { ...manifest.size },
    dataVersion: manifest.dataVersion,
  };
  if (manifest.refresh) out.refresh = { ...manifest.refresh, ...(manifest.refresh.secrets ? { secrets: [...manifest.refresh.secrets] } : {}) };
  if (manifest.connect) out.connect = { command: manifest.connect.command, title: manifest[first].connect, ...(manifest.connect.secrets ? { secrets: [...manifest.connect.secrets] } : {}) };
  if (manifest.setup) out.setup = manifest.setup.map((step) => ({ id: step.id, title: manifest[first].steps[step.id], does: step.does }));
  if (manifest.people === true) out.people = true;
  for (const lang of LANGUAGES) {
    const text = manifest[lang];
    out[lang] = {
      title: text.title,
      description: text.description,
      ...(manifest.connect ? { connect: text.connect } : {}),
      ...(manifest.setup ? { steps: Object.fromEntries(manifest.setup.map((step) => [step.id, text.steps[step.id]])) } : {}),
    };
  }
  out.from = { entry: `st_${name}`, version: manifest.version, by: appName };
  return out;
}

/** The example of a language, for the gallery's preview, its date tokens made real for `today`. */
export function starterExample(name, lang, options = {}) {
  checkLanguage(lang);
  const { examples } = options.starter ?? loadStarter(name, options);
  return resolveDates(examples[lang], options);
}

/**
 * Everything a take writes, the same for every taker: the page with both languages, widget.json
 * and the scripts as they are; never data (its example is for the gallery's preview only). `files`
 * are `{ path, content, executable }`; the runner writes them as they are.
 */
export function takeStarter(name, options = {}) {
  const starter = options.starter ?? loadStarter(name, options);
  const opts = { ...options, starter };
  const files = [
    { path: 'index.html', content: starterPage(name, opts), executable: false },
    { path: 'widget.json', content: `${JSON.stringify(starterWidgetJson(name, opts), null, 2)}\n`, executable: false },
  ];
  for (const script of starter.scripts) files.push({ path: script.file, content: script.text, executable: true });
  return { files };
}

// ---------------------------------------------------------------- dates in an example

// An example's dates are written relative to the day it is shown, so that a starter looks lived
// in on any day: a whole string value "@today", "@today+3d", "@week-1w", "@month+1m+4d",
// "@today-85y+6d" becomes a date "YYYY-MM-DD", and "@hour", "@hour+5h" a time on the full hour
// (ISO 8601, UTC). Anchors: today; week (this week's Monday); month (its first day); year (1
// January). Offsets apply left to right: d days, w weeks, m months, y years; a month or year that
// lands on a day the month does not have (31 February) takes the month's last day. Nothing else
// in an example changes, keys never do.
const DATE_TOKEN = /^@(today|week|month|year)((?:[+-]\d{1,5}[dwmy])*)$/;
const HOUR_TOKEN = /^@hour((?:[+-]\d{1,5}h)*)$/;
const ANY_TOKEN = /^@(today|week|month|year|hour)\b/;
const DAY_MS = 86_400_000;

const pad = (n, width = 2) => String(n).padStart(width, '0');
const isoDate = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A date "YYYY-MM-DD" moved by whole days, weeks, months or years. */
export function shiftDate(date, n, unit) {
  let [y, m, d] = date.split('-').map(Number);
  if (unit === 'd' || unit === 'w') {
    const t = Date.UTC(y, m - 1, d) + n * (unit === 'w' ? 7 : 1) * DAY_MS;
    const x = new Date(t);
    return isoDate(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate());
  }
  const months = unit === 'y' ? n * 12 : n;
  const index = y * 12 + (m - 1) + months;
  y = Math.floor(index / 12);
  m = index - y * 12 + 1;
  return isoDate(y, m, Math.min(d, daysInMonth(y, m)));
}

/** Today's date in a time zone, "YYYY-MM-DD". */
export function dateIn(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function checkTokens(value, file) {
  const walk = (v, at) => {
    if (typeof v === 'string') {
      if (ANY_TOKEN.test(v) && !DATE_TOKEN.test(v) && !HOUR_TOKEN.test(v)) fail('invalid_example', `${file}: ${at} is "${v}", which looks like a date token and is not one`, file);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
  };
  walk(value, '$');
}

/**
 * The value with every date token made real (see above). `today` is "YYYY-MM-DD"; without it,
 * today in `timeZone` (default UTC) at `now` (default: this moment). Returns a new value.
 */
export function resolveDates(value, { today, now = new Date(), timeZone = 'UTC' } = {}) {
  const base = today ?? dateIn(timeZone, now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base)) fail('invalid_example', `today must be "YYYY-MM-DD", not ${JSON.stringify(base)}`);
  const hour = Math.floor(now.getTime() / 3_600_000) * 3_600_000;
  const anchors = {
    today: base,
    week: shiftDate(base, -((new Date(`${base}T00:00:00Z`).getUTCDay() + 6) % 7), 'd'),
    month: `${base.slice(0, 8)}01`,
    year: `${base.slice(0, 5)}01-01`,
  };
  const offsets = (text) => [...text.matchAll(/([+-]\d+)([dwmyh])/g)].map((m) => [Number(m[1]), m[2]]);
  const walk = (v) => {
    if (typeof v === 'string') {
      let m = DATE_TOKEN.exec(v);
      if (m) return offsets(m[2]).reduce((date, [n, unit]) => shiftDate(date, n, unit), anchors[m[1]]);
      m = HOUR_TOKEN.exec(v);
      if (m) return new Date(offsets(m[1]).reduce((t, [n]) => t + n * 3_600_000, hour)).toISOString().replace('.000Z', 'Z');
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

// ---------------------------------------------------------------- ideas

/**
 * Reads and checks gallery/ideas.json: `[{ id, en: { title, text, ask, needs },
 * de: { … } }]`, with title, text and ask of at most 60, 120 and 300 characters, needs null or at
 * most 120. With `lang`, the ideas in that language: `[{ id, title, text, ask, needs }]`.
 */
export function loadIdeas({ file = IDEAS_FILE, lang } = {}) {
  const ideas = readJson(file, 'ideas.json');
  checkIdeas(ideas, file);
  if (lang === undefined) return ideas;
  checkLanguage(lang);
  return ideas.map((idea) => ({ id: idea.id, ...idea[lang] }));
}

export function checkIdeas(ideas, file = 'ideas.json') {
  const bad = (message) => fail('invalid_ideas', `${file}: ${message}`, file);
  if (!Array.isArray(ideas)) bad('must be a list');
  const seen = new Set();
  ideas.forEach((idea, i) => {
    const at = `idea ${i + 1}${idea && typeof idea.id === 'string' ? ` ("${idea.id}")` : ''}`;
    if (!isObject(idea)) bad(`${at} must be an object`);
    if (Object.keys(idea).some((k) => k !== 'id' && !LANGUAGES.includes(k))) bad(`${at} has a field other than id, ${LANGUAGES.join(', ')}`);
    if (typeof idea.id !== 'string' || !NAME.test(idea.id)) bad(`${at}: "id" must match ${NAME}`);
    if (seen.has(idea.id)) bad(`${at}: the id is there twice`);
    seen.add(idea.id);
    for (const lang of LANGUAGES) {
      const text = idea[lang];
      if (!isObject(text)) bad(`${at} has no "${lang}"`);
      const fields = Object.keys(text).sort().join(',');
      if (fields !== 'ask,needs,text,title') bad(`${at}.${lang} must have exactly title, text, ask and needs`);
      for (const field of ['title', 'text', 'ask']) {
        const v = text[field];
        if (typeof v !== 'string' || !v.trim() || v.length > IDEA_LIMITS[field]) bad(`${at}.${lang}.${field} must be 1 to ${IDEA_LIMITS[field]} characters`);
      }
      const needs = text.needs;
      if (needs !== null && (typeof needs !== 'string' || !needs.trim() || needs.length > IDEA_LIMITS.needs)) bad(`${at}.${lang}.needs must be null or 1 to ${IDEA_LIMITS.needs} characters`);
    }
    if ((idea.en.needs === null) !== (idea.de.needs === null)) bad(`${at}: "needs" must be set in both languages or in neither`);
  });
  return ideas;
}

// ---------------------------------------------------------------- check everything

/** Renders every starter in both languages and reads the ideas; returns the faults as text. */
export function checkAll({ dir = STARTERS_DIR, ideasFile = IDEAS_FILE } = {}) {
  const faults = [];
  const names = listStarters({ dir });
  for (const name of names) {
    try {
      const starter = loadStarter(name, { dir });
      for (const lang of LANGUAGES) {
        renderStarter(name, lang, { starter });
        starterExample(name, lang, { starter });
      }
      starterWidgetJson(name, { starter });
    } catch (error) {
      faults.push(`${name}: ${error.message}`);
    }
  }
  try {
    loadIdeas({ file: ideasFile });
  } catch (error) {
    faults.push(error.message);
  }
  return { starters: names, faults };
}

// ---------------------------------------------------------------- command line

function main(argv) {
  const out = (text) => {
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
    return 0;
  };
  const usage = 'usage: node gallery/render.mjs <name> <en|de> [--example [--today YYYY-MM-DD]] | <name> --page | <name> --widget-json [--app-name <name>] | --list | --check';
  if (argv.includes('--list')) return out(listStarters().join('\n'));
  if (argv.includes('--check')) {
    const { starters, faults } = checkAll();
    if (faults.length) {
      process.stderr.write(`${faults.join('\n')}\n`);
      return 1;
    }
    return out(`${starters.length} starters, both languages, and the ideas: no faults`);
  }
  const positional = [];
  const values = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--today' || argv[i] === '--app-name') values[argv[i]] = argv[++i];
    else if (!argv[i].startsWith('--')) positional.push(argv[i]);
  }
  const [name, lang] = positional;
  const today = values['--today'];
  const appName = values['--app-name'] ?? DEFAULT_APP_NAME;
  if (name && positional.length === 1 && argv.includes('--widget-json')) return out(JSON.stringify(starterWidgetJson(name, { appName }), null, 2));
  if (name && positional.length === 1 && argv.includes('--page')) return out(starterPage(name));
  if (!name || !lang || positional.length > 2) {
    process.stderr.write(`${usage}\n`);
    return 2;
  }
  if (argv.includes('--example')) return out(JSON.stringify(starterExample(name, lang, { today }), null, 2));
  return out(renderStarter(name, lang));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2)) ?? 0;
  } catch (error) {
    if (!(error instanceof GalleryError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
