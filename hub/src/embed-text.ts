// The text of a widget that the hub turns into vectors: its title and
// description from widget.json and its index.html, prepared so that what the widget is about comes
// first and what says nothing about it is left out. Plain functions without a DOM or a dependency:
// they run on text an agent wrote, of up to 1 MB, and must never throw or take long on it.
//
// The order of the prepared text: the title, the description, the words a person sees on the tile
// (the page's text, its labels and placeholders, and the sentences its script shows), then the
// code of its scripts with comments. Left out: styles, the markup itself, scripts loaded from a CDN,
// a library copied into the page, inline data (long lists of values, `data:` addresses, long encoded
// strings) and SVG drawing commands. A text longer than one part is split at line ends into at most
// MAX_PARTS parts; what does not fit into them is cut. Measured, one part, the start of a widget's
// code included, matched wrong widgets least.
//
// Every step reads its text once, so that the time grows with the page and not with its square:
// readPage reads the page from its start to its end, and isDataLine a line of a script.

import { createHash } from 'node:crypto';

/**
 * The version of this preparation. It is part of every vector's `model`, so
 * that a change of the preparation makes the hub embed every widget again: change it with every
 * change here that changes a prepared text. `p2`: the page read once.
 */
export const PREPARATION_VERSION = 'p2';

/**
 * How many parts of a widget get a vector of their own, up to PARTS_ALLOWED; measured, every
 * part after the first found a few more widgets and matched more wrong ones (4 parts: 2 more of 78
 * found, 5 more wrong of 118), so the hub keeps one: the description, what a person sees, and the
 * start of the code. More parts are a change of this number and of PREPARATION_VERSION.
 */
export const MAX_PARTS = 1;
/**
 * Characters per part: about 800 tokens of this model's tokenizer (code takes about 3 characters a
 * token, prose 4, the positions of a chess widget 1.7), well inside the 2,048 the service takes
 * (embed/backends.py, MAX_TOKENS), and short enough that a search waits behind one for about a
 * second at most (1.1 s on two processors of the test machine, the server's AMD EPYC-Milan).
 */
export const PART_CHARS = 2400;
/** The most parts a widget may have. */
export const PARTS_ALLOWED = 4;

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 2000;
/** What is read of a page at most; a widget's index.html may have 1 MB. */
const HTML_MAX = 1024 * 1024;

export interface PreparedWidget {
  /** The title from widget.json, or the widget's name. */
  title: string;
  /** The parts to embed, at least one, at most MAX_PARTS. Each carries the title (documentText). */
  parts: string[];
  /** SHA-256 of the whole prepared text and the preparation's version, lower-case hex. */
  hash: string;
}

interface PrepareOptions {
  /** How many parts (default MAX_PARTS). */
  maxParts?: number;
}

/**
 * The prepared text of one widget. `manifest` is the parsed widget.json (anything: only its string
 * `title` and `description` are read), `html` its index.html, or null for an embed.
 */
export function prepareWidget(name: string, manifest: unknown, html: string | null, options: PrepareOptions = {}): PreparedWidget {
  const m = manifest && typeof manifest === 'object' ? (manifest as Record<string, unknown>) : {};
  const title = oneLine(typeof m.title === 'string' ? m.title : '', TITLE_MAX) || name;
  const description = oneLine(typeof m.description === 'string' ? m.description : '', DESCRIPTION_MAX);
  const page = html === null ? { visible: [], code: [] } : readPage(html.slice(0, HTML_MAX));
  const lines: string[] = [];
  if (description) lines.push(description);
  if (page.visible.length > 0) lines.push(page.visible.join(' · '));
  lines.push(...page.code);
  const body = lines.join('\n');
  const parts = splitParts(body, PART_CHARS, options.maxParts ?? MAX_PARTS);
  const hash = createHash('sha256').update(`${PREPARATION_VERSION}\n${title}\n${parts.join('\n\u0000\n')}`).digest('hex');
  return { title, parts, hash };
}

/**
 * The text the service gets for one part of a widget: the model's own form for a document with a
 * title (the model card's `title: {title} | text: {content}`). The service adds
 * nothing to a document's text, so the title is the widget's own.
 */
export function documentText(title: string, part: string): string {
  return `title: ${title.replace(/\|/g, '/')} | text: ${part}`;
}

/** Whitespace folded to single spaces, control characters taken out, cut to `max` characters. */
function oneLine(text: string, max: number): string {
  return cut(text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim(), max);
}

/** At most `max` characters, never half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** Splits at line ends into parts of at most `size` characters; a longer line is cut. */
function splitParts(body: string, size: number, maxParts: number): string[] {
  const parts: string[] = [];
  let current = '';
  for (const raw of body.split('\n')) {
    const line = cut(raw, size);
    if (!line) continue;
    if (current && current.length + 1 + line.length > size) {
      parts.push(current);
      if (parts.length === maxParts) return parts;
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current || parts.length === 0) parts.push(current);
  return parts.slice(0, maxParts);
}

// --- reading a page -----------------------------------------------------------------------------

interface Page {
  /** Text a person sees: the page's own text, labels, placeholders, the sentences its scripts show. */
  visible: string[];
  /** The scripts' code, line by line, cleaned. */
  code: string[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', ndash: '–', mdash: '—', hellip: '…', times: '×', euro: '€', deg: '°', uuml: 'ü', ouml: 'ö', auml: 'ä', Uuml: 'Ü', Ouml: 'Ö', Auml: 'Ä', szlig: 'ß' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[name] ?? whole;
  });
}

/** At most this many characters of what a person sees. */
const VISIBLE_MAX = 1200;

/** Attributes whose values a person reads. */
const READABLE_ATTRIBUTES = /\b(?:placeholder|aria-label|title|alt|label)\s*=\s*("([^"]*)"|'([^']*)')/gi;

/**
 * Reads a page once, from its start to its end, and takes each piece
 * where it begins: a comment (`<!--` to `-->`), an inline script (`<script…>` to `</script>`, its code
 * kept), a style (`<style…>` to `</style>`), a drawing tag of SVG (`<path…>`, `<polygon…>`,
 * `<polyline…>`), any other tag (a `<` to the first `>` after it, whose readable attributes are
 * kept), and the text between them. A script, a style or a tag needs a `>` after its `<`; a `<` with
 * none after it is text, and so is everything after it but a comment. A piece that is not closed runs
 * to the end. Every search goes forward from where the last one ended, so no part of the page is read
 * twice, and the time grows with the page.
 */
function readPage(html: string): Page {
  const visible: string[] = [];
  const code: string[] = [];
  const seen = new Set<string>();
  const see = (text: string) => {
    const clean = oneLine(decodeEntities(text), 300);
    // Something to read: two letters at least, and not seen before.
    if (!/\p{L}.*\p{L}/u.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    visible.push(clean);
  };
  // What a person sees, in this order: the sentences of the scripts, the labels of the tags, the text.
  const sentences: string[] = [];
  const labels: string[] = [];
  const text: string[] = [];
  const closeScript = /<\/script\s*>/gi;
  const closeStyle = /<\/style\s*>/gi;
  const n = html.length;
  // No script, style or tag begins after the last `>`: there it is text, and comments.
  const lastGt = html.lastIndexOf('>');

  /** The end of a script's or a style's body: after its closing tag, or the end of the page; and where the body ends. */
  const bodyEnd = (close: RegExp, from: number): { body: number; after: number } => {
    close.lastIndex = from;
    const found = close.exec(html);
    return found ? { body: found.index, after: found.index + found[0].length } : { body: n, after: n };
  };

  let at = 0;
  while (at < n) {
    const lt = html.indexOf('<', at);
    if (lt === -1) {
      text.push(html.slice(at));
      break;
    }
    text.push(html.slice(at, lt));
    if (html.startsWith('<!--', lt)) {
      // A comment says nothing a person reads (a script's own comments are code).
      const end = html.indexOf('-->', lt + 4);
      text.push(' ');
      at = end === -1 ? n : end + 3;
      continue;
    }
    if (lt > lastGt) {
      // No `>` after it: from here on everything is text, but for a comment.
      const comment = html.indexOf('<!--', lt);
      text.push(html.slice(lt, comment === -1 ? n : comment));
      at = comment === -1 ? n : comment;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    if (opens(html, lt, 'script')) {
      // An inline script is code; one loaded from elsewhere, and data in a script tag, say nothing.
      const attributes = html.slice(lt + 7, gt);
      const end = bodyEnd(closeScript, gt + 1);
      if (!/\bsrc\s*=/i.test(attributes) && !/\btype\s*=\s*["']?(?:application\/(?:ld\+)?json|importmap|text\/template)/i.test(attributes)) {
        const lines = scriptLines(html.slice(gt + 1, end.body));
        code.push(...lines);
        // The sentences it shows, from the cleaned lines: not from inline data.
        sentences.push(...scriptStrings(lines.join('\n')));
      }
      text.push(' ');
      at = end.after;
      continue;
    }
    if (opens(html, lt, 'style')) {
      text.push(' ');
      at = bodyEnd(closeStyle, gt + 1).after;
      continue;
    }
    if (opens(html, lt, 'path') || opens(html, lt, 'polygon') || opens(html, lt, 'polyline')) {
      // SVG drawing: numbers, nothing to read.
      text.push(' ');
      at = gt + 1;
      continue;
    }
    // Any other tag. Its labels are read from its first `<` followed by a letter on (`<b` in `< a <b title="…">`).
    const tag = html.slice(lt, gt + 1);
    let from = isLetter(tag.charCodeAt(1)) ? 0 : -1;
    for (let i = tag.indexOf('<', 1); from === -1 && i !== -1; i = tag.indexOf('<', i + 1)) if (isLetter(tag.charCodeAt(i + 1))) from = i;
    if (from !== -1) for (const match of tag.slice(from).matchAll(READABLE_ATTRIBUTES)) labels.push(match[2] ?? match[3] ?? '');
    text.push('\n');
    at = gt + 1;
  }
  for (const sentence of sentences) see(sentence);
  for (const label of labels) see(label);
  for (const piece of text.join('').split(/\n+/)) see(piece);
  // What a person sees comes first, but a page that shows a long list must not push the code out.
  let kept = 0;
  const shown = visible.filter((text) => (kept += text.length + 3) <= VISIBLE_MAX);
  return { visible: shown, code };
}

/** An ASCII letter, in either case. */
function isLetter(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

/** Whether `html` has `<name` at `at`, the name in any case of ASCII and then no letter, digit or `_` (a regular expression's `<name\b`, flag `i`). */
function opens(html: string, at: number, name: string): boolean {
  const end = at + 1 + name.length;
  if (end > html.length) return false;
  for (let i = 0; i < name.length; i++) {
    const c = html.charCodeAt(at + 1 + i);
    if ((isLetter(c) ? c | 0x20 : c) !== name.charCodeAt(i)) return false;
  }
  return end === html.length || !isWordChar(html.charCodeAt(end));
}

/** A regular expression's `\w`: an ASCII letter, a digit or `_`. */
function isWordChar(c: number): boolean {
  return isLetter(c) || (c >= 0x30 && c <= 0x39) || c === 0x5f;
}

/** How many lines of a run of data lines are kept: enough to say what they are. */
const DATA_KEEP = 3;
const DATA_RUN = 8;
const LINE_MAX = 240;

/**
 * The lines of an inline script, cleaned: a library copied in is left out (lines that long are not
 * written by hand), and so are `data:` addresses and other encoded strings, and all but the first
 * lines of a long run of literals.
 */
function scriptLines(body: string): string[] {
  const out: string[] = [];
  let run: string[] = [];
  // A run of DATA_RUN literal lines or more is inline data: its first lines say what it is.
  const flush = () => {
    out.push(...(run.length >= DATA_RUN ? [...run.slice(0, DATA_KEEP), '…'] : run));
    run = [];
  };
  for (const original of body.split(/\r?\n/)) {
    // A minified library: a line of more than a thousand characters, or of hundreds with almost
    // no spaces. Nobody writes such a line by hand.
    if (original.length > 1000 || (original.length > 500 && spacesIn(original) < original.length / 20)) continue;
    let line = original
      .replace(/data:[a-z]+\/[a-z0-9.+-]+(?:;[a-z0-9=.-]+)*,[^"'`)\s]*/gi, 'data:')
      .replace(/[A-Za-z0-9+/=_-]{80,}/g, '…')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line) continue;
    if (line.length > LINE_MAX) line = `${cut(line, LINE_MAX)}…`;
    if (isDataLine(line)) {
      run.push(line);
      continue;
    }
    flush();
    out.push(line);
  }
  flush();
  return out;
}

// --- a line of literals ------------------------------------------------------------------------
//
// A line that is mostly a literal: a string, a number, a list or an object of them. Version `p1`
// tested it with a regular expression,
//
//   /^[\s[\]{}(),:]*(?:(?:[A-Za-z_$][\w$]*\s*:\s*)?(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`$]*`|-?\d[\d.e+-]*|true|false|null)[\s,]*[\]})]*[\s,;]*)+$/
//
// whose time doubled with every further digit or `key: 1 ` of a line that in the end is not one (30
// digits and a letter: half a minute). isDataLine says the same of every line, reading it once: it
// follows every way the expression could go at the same time, as a set of the places in it that the
// line so far can have reached (each a bit), and adds one character at a time.

const LEAD = 1 << 0; // [\s[\]{}(),:]* before the first literal
const ITEM = 1 << 1; // where a literal, with its key, begins
const KEY = 1 << 2; // [A-Za-z_$][\w$]* of a key
const KEY_SPACE = 1 << 3; // \s* before the key's ':'
const KEY_COLON = 1 << 4; // \s* after it
const VALUE = 1 << 5; // where the literal itself begins
const SINGLE = 1 << 6; // inside '…'
const SINGLE_ESCAPE = 1 << 7; // after a \ there
const DOUBLE = 1 << 8; // inside "…"
const DOUBLE_ESCAPE = 1 << 9;
const BACKTICK = 1 << 10; // inside `…`, which has no ${
const MINUS = 1 << 11; // the - of a number
const NUMBER = 1 << 12; // -?\d[\d.e+-]*, which may end at any of its characters
const WORD = 1 << 13; // WORD << k, k from 0 to 9: inside true, false and null
const VALUE_END = 1 << 23; // after the literal
const SEP_1 = 1 << 24; // [\s,]*
const SEP_2 = 1 << 25; // [\]})]*
const SEP_3 = 1 << 26; // [\s,;]*, after which another literal begins, or the line ends
/** The letters of true, false and null after their first, each with the bit of WORD it is read in. */
const WORDS: readonly (readonly [number, number])[] = [
  [0, 0x72], [1, 0x75], [2, 0x65], // t r u e: WORD+0 after t, +1 after r, +2 after u
  [3, 0x61], [4, 0x6c], [5, 0x73], [6, 0x65], // f a l s e
  [7, 0x75], [8, 0x6c], [9, 0x6c], // n u l l
];
/** The last letter of each word, after which the literal is complete. */
const WORD_LAST = (WORD << 2) | (WORD << 6) | (WORD << 9);
const WORDS_ALL = ((WORD << 10) - 1) & ~(WORD - 1);

/** A regular expression's `\s`. */
function isSpace(c: number): boolean {
  return (
    c === 0x20 || (c >= 0x09 && c <= 0x0d) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
  );
}

/** What `.` does not match: the line terminators. */
function isLineEnd(c: number): boolean {
  return c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;
}

function isDigit(c: number): boolean {
  return c >= 0x30 && c <= 0x39;
}

/** The places reached without reading a character more. */
function closure(set: number): number {
  if (set & LEAD) set |= ITEM;
  if (set & KEY) set |= KEY_SPACE;
  if (set & NUMBER) set |= VALUE_END;
  if (set & VALUE_END) set |= SEP_1;
  if (set & SEP_1) set |= SEP_2;
  if (set & SEP_2) set |= SEP_3;
  if (set & SEP_3) set |= ITEM;
  if (set & (ITEM | KEY_COLON)) set |= VALUE;
  return set;
}

/** The places reached by reading the character `c` from those in `set`. */
function advance(set: number, c: number): number {
  let next = 0;
  const space = isSpace(c);
  if (set & LEAD && (space || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x28 || c === 0x29 || c === 0x2c || c === 0x3a)) next |= LEAD;
  if (set & ITEM && (isLetter(c) || c === 0x5f || c === 0x24)) next |= KEY;
  if (set & KEY && (isWordChar(c) || c === 0x24)) next |= KEY;
  if (set & KEY_SPACE) next |= space ? KEY_SPACE : c === 0x3a ? KEY_COLON : 0;
  if (set & KEY_COLON && space) next |= KEY_COLON;
  if (set & VALUE) {
    if (c === 0x27) next |= SINGLE;
    else if (c === 0x22) next |= DOUBLE;
    else if (c === 0x60) next |= BACKTICK;
    else if (c === 0x2d) next |= MINUS;
    else if (isDigit(c)) next |= NUMBER;
    else if (c === 0x74) next |= WORD << 0;
    else if (c === 0x66) next |= WORD << 3;
    else if (c === 0x6e) next |= WORD << 7;
  }
  if (set & SINGLE) next |= c === 0x27 ? VALUE_END : c === 0x5c ? SINGLE_ESCAPE : SINGLE;
  if (set & SINGLE_ESCAPE && !isLineEnd(c)) next |= SINGLE;
  if (set & DOUBLE) next |= c === 0x22 ? VALUE_END : c === 0x5c ? DOUBLE_ESCAPE : DOUBLE;
  if (set & DOUBLE_ESCAPE && !isLineEnd(c)) next |= DOUBLE;
  if (set & BACKTICK) next |= c === 0x60 ? VALUE_END : c === 0x24 ? 0 : BACKTICK;
  if (set & MINUS && isDigit(c)) next |= NUMBER;
  if (set & NUMBER && (isDigit(c) || c === 0x2e || c === 0x65 || c === 0x2b || c === 0x2d)) next |= NUMBER;
  if (set & WORDS_ALL) {
    for (const [k, letter] of WORDS) {
      const bit = WORD << k;
      if (set & bit && c === letter) next |= bit & WORD_LAST ? VALUE_END : WORD << (k + 1);
    }
  }
  if (set & SEP_1 && (space || c === 0x2c)) next |= SEP_1;
  if (set & SEP_2 && (c === 0x5d || c === 0x7d || c === 0x29)) next |= SEP_2;
  if (set & SEP_3 && (space || c === 0x2c || c === 0x3b)) next |= SEP_3;
  return closure(next);
}

/** Whether a line is a literal, or a list or an object of literals (what version p1's expression above matched). */
export function isDataLine(line: string): boolean {
  let set = closure(LEAD);
  for (let i = 0; i < line.length && set !== 0; i++) {
    const c = line.charCodeAt(i);
    // Inside a string and nowhere else, only its end and a backslash (or `${`) change anything.
    if ((set === SINGLE && c !== 0x27 && c !== 0x5c) || (set === DOUBLE && c !== 0x22 && c !== 0x5c) || (set === BACKTICK && c !== 0x60 && c !== 0x24)) continue;
    set = advance(set, c);
  }
  return (set & SEP_3) !== 0;
}

function spacesIn(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 32) n++;
  return n;
}

/**
 * The sentences a script shows: string literals with at least two words of letters, such as
 * 'Nothing to do' or `Last changed by ${name}`, without what is inside `${…}`.
 */
function scriptStrings(body: string): string[] {
  const out: string[] = [];
  for (const match of body.matchAll(/'((?:[^'\\\n]|\\.){3,200})'|"((?:[^"\\\n]|\\.){3,200})"|`([^`]{3,200})`/g)) {
    const text = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\$\{[^}]*\}/g, ' ').replace(/\\n/g, ' ').replace(/\\(.)/g, '$1');
    // Words of letters, two at least with a space between, and nothing that looks like code or markup.
    if (!/\p{L}{2,}[\s,.:!?…–-]*\s[\s,.:!?…–-]*\p{L}{2,}/u.test(text)) continue;
    if (/[<>{}=;]|=>|\(\)|^\s*[.#][\w-]+|\b(?:var|const|function|return)\b/.test(text)) continue;
    out.push(text);
  }
  return out;
}
