// The Markdown of a channel's text (an assistant's answer, a routine's result, a `bin/board tell`)
// read into the plain text a person reads and, for Telegram, its message entities. Telegram gets the
// text and the entities and never a parse mode, so a text can never break a message or be read as
// something it did not mean: what Telegram formats is only what this reader found.
//
// It reads what the board's chat reads, as far as Telegram can show it: a heading is a bold line, a
// list item a line with "• " (or its number, as written), **bold**, *italic* / _italic_, `code`,
// fenced code (`pre` with its language), ~~struck~~, "> quote" and [text](address). A link becomes a
// `text_link` only for an http or https address of at most MAX_URL characters, sent as written;
// any other link stays as written. Tables, rules and everything else stay as written.
//
// Nothing of a text is lost: only the marks of a construct that was read are taken out, and a mark
// that is not closed (a text cut at the channel's limit, or one that was never Markdown) stays as it
// is. A text in which nothing is read comes out unchanged, character for character, line ends too.
// Inline constructs do not cross a line end. Offsets and lengths are in UTF-16 code units, as
// Telegram counts them; the text never grows, so a text within Telegram's 4,096 stays within it.
//
// It is not the board's parser (shell/src/markdown.ts) because that one builds a tree for React: it
// joins a paragraph's lines, drops blank lines and trailing spaces, decodes HTML entities and keeps
// no positions in the source, so it cannot say what of a text was a mark and what was text.

/** An entity as Telegram's `sendMessage` takes it. */
export interface TextEntity {
  type: 'bold' | 'italic' | 'code' | 'pre' | 'strikethrough' | 'blockquote' | 'text_link';
  offset: number;
  length: number;
  url?: string;
  language?: string;
}

export interface ReadText {
  text: string;
  entities: TextEntity[];
}

/** Telegram takes at most 100 entities in a message. */
export const MAX_ENTITIES = 100;
/** The longest address a link is made of. */
export const MAX_URL = 2048;
/** How deep emphasis may be nested in emphasis; deeper marks stay as written. */
const MAX_DEPTH = 6;
/** How many runs of a marker an opener looks at for its closer before it stays as written. */
const MAX_TRIES = 16;

/** The characters a backslash takes the meaning of a mark from. */
const ESCAPABLE = new Set(['*', '_', '`', '~', '[', ']', '#', '>']);
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;

const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const FENCE_END = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const LANGUAGE = /^[A-Za-z0-9_+#.-]{1,32}$/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const BULLET = /^([ \t]*)[-*+]([ \t]+.*)$/;

/** A line of the source: its text and its own line end ("\n", "\r\n", "\r", or "" for the last). */
interface Line {
  text: string;
  end: string;
}

/** Read past MAX_ENTITIES: the block in which it happened, and all after it, stay as written. */
class Full extends Error {}

class Out {
  text = '';
  entities: TextEntity[] = [];
  readonly maxEntities: number;
  /** By mail: a link is its text and its address in brackets, and no entity is kept. */
  readonly linksInline: boolean;

  constructor(maxEntities: number, linksInline: boolean) {
    this.maxEntities = maxEntities;
    this.linksInline = linksInline;
  }

  /** An entity from `start` to the end of the text so far; none when that is empty. */
  mark(type: TextEntity['type'], start: number, extra: { url?: string; language?: string } = {}, end = this.text.length): void {
    if (end <= start) return;
    if (this.entities.length >= this.maxEntities) throw new Full();
    this.entities.push({ type, offset: start, length: end - start, ...extra });
  }
}

/** Whether an address may be a `text_link`: http or https, a host, no login in it, nothing that is not part of an address. */
export function linkAddress(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_URL || !/^https?:\/\//i.test(raw) || /[\u0000- \u007f]/.test(raw)) return false;
  try {
    const url = new URL(raw);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

function splitLines(source: string): Line[] {
  const lines: Line[] = [];
  const pattern = /\r\n|\r|\n/g;
  let from = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    lines.push({ text: source.slice(from, match.index), end: match[0] });
    from = match.index + match[0].length;
  }
  lines.push({ text: source.slice(from), end: '' });
  return lines;
}

const raw = (lines: readonly Line[]) => lines.map((line) => line.text + line.end).join('');

// --- inline ------------------------------------------------------------------------------------

interface Runs {
  /** Positions of each run of a marker character, in order, and each run's length. */
  starts: Map<string, number[]>;
  lengths: Map<number, number>;
  /** For each "[" that is not escaped: its matching "]". */
  brackets: Map<number, number>;
}

function index(src: string): Runs {
  const starts = new Map<string, number[]>();
  const lengths = new Map<number, number>();
  const brackets = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\' && ESCAPABLE.has(src[i + 1] ?? '')) {
      i++;
      continue;
    }
    if (c === '`' || c === '*' || c === '_' || c === '~') {
      let j = i;
      while (src[j] === c) j++;
      let list = starts.get(c);
      if (!list) starts.set(c, (list = []));
      list.push(i);
      lengths.set(i, j - i);
      i = j - 1;
    } else if (c === '[') open.push(i);
    else if (c === ']') {
      const start = open.pop();
      if (start !== undefined) brackets.set(start, i);
    }
  }
  return { starts, lengths, brackets };
}

/** The first run of `c` in [from, end) that `fits`, among the next MAX_TRIES runs; -1 when none. */
function closer(runs: Runs, c: string, from: number, end: number, fits: (at: number, length: number) => boolean): number {
  const list = runs.starts.get(c) ?? [];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo, tries = 0; k < list.length && tries < MAX_TRIES; k++, tries++) {
    const at = list[k]!;
    if (at >= end) break;
    if (fits(at, runs.lengths.get(at)!)) return at;
  }
  return -1;
}

/** `(address)` just after a "]" at `from`: the address as written and the end; null when there is none. */
function destination(src: string, from: number, end: number): { url: string; end: number } | null {
  if (src[from] !== '(') return null;
  let depth = 0;
  let i = from + 1;
  for (; i < end && i - from <= MAX_URL + 1; i++) {
    const c = src[i]!;
    if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) break;
      depth--;
    } else if (SPACE.test(c)) return null;
  }
  if (src[i] !== ')' || i >= end) return null;
  return { url: src.slice(from + 1, i), end: i + 1 };
}

function inline(src: string, start: number, end: number, runs: Runs, out: Out, depth: number, inLink: boolean): void {
  let i = start;
  while (i < end) {
    const c = src[i]!;
    const next = src[i + 1] ?? '';

    if (c === '\\' && i + 1 < end && ESCAPABLE.has(next)) {
      out.text += next;
      i += 2;
      continue;
    }

    if (c === '`') {
      const length = runs.lengths.get(i) ?? 1;
      const close = inLink ? -1 : closer(runs, '`', i + length, end, (_, l) => l === length);
      if (close > i + length && src.slice(i + length, close).trim() !== '') {
        const from = out.text.length;
        out.text += src.slice(i + length, close);
        out.mark('code', from);
        i = close + length;
        continue;
      }
      out.text += src.slice(i, i + length);
      i += length;
      continue;
    }

    if (c === '*' || c === '_' || c === '~') {
      const length = runs.lengths.get(i) ?? 1;
      const before = src[i - 1] ?? ' ';
      const after = src[i + length] ?? ' ';
      const opens = !SPACE.test(after) && !(c === '_' && WORD.test(before));
      const usable = c === '~' ? length === 2 : length <= 3;
      if (opens && usable && depth < MAX_DEPTH) {
        const close = closer(runs, c, i + length + 1, end, (at, l) => l === length && !SPACE.test(src[at - 1] ?? ' ') && !(c === '_' && WORD.test(src[at + l] ?? ' ')));
        if (close >= 0) {
          const from = out.text.length;
          inline(src, i + length, close, runs, out, depth + 1, inLink);
          if (c === '~') out.mark('strikethrough', from);
          else {
            if (length >= 2) out.mark('bold', from);
            if (length !== 2) out.mark('italic', from);
          }
          i = close + length;
          continue;
        }
      }
      out.text += src.slice(i, i + length);
      i += length;
      continue;
    }

    if (c === '!' && next === '[') {
      // An image is never shown: it stays as written.
      const close = runs.brackets.get(i + 1);
      const target = close !== undefined && close < end ? destination(src, close + 1, end) : null;
      const stop = target ? target.end : i + 1;
      out.text += src.slice(i, stop);
      i = stop;
      continue;
    }

    if (c === '[') {
      const close = runs.brackets.get(i);
      const target = close !== undefined && close < end && close > i + 1 ? destination(src, close + 1, end) : null;
      if (target && close !== undefined) {
        if (!inLink && depth < MAX_DEPTH && linkAddress(target.url)) {
          const from = out.text.length;
          inline(src, i + 1, close, runs, out, depth + 1, true);
          if (out.linksInline) {
            if (out.text.slice(from) !== target.url) out.text += ` (${target.url})`;
          } else out.mark('text_link', from, { url: target.url });
        } else out.text += src.slice(i, target.end);
        i = target.end;
        continue;
      }
    }

    out.text += c;
    i++;
  }
}

function inlineLine(text: string, out: Out): void {
  inline(text, 0, text.length, index(text), out, 0, false);
}

// --- blocks ------------------------------------------------------------------------------------

/**
 * The lines from `i` on, as far as one block goes, read into `out`; the index after them. What a
 * block writes always ends with the line end of its last line.
 */
function block(lines: readonly Line[], i: number, out: Out, inQuote: boolean): number {
  const line = lines[i]!;

  const fence = FENCE.exec(line.text);
  if (fence) {
    const marker = fence[1]!;
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const end = FENCE_END.exec(lines[j]!.text);
      if (end && end[1]![0] === marker[0] && end[1]!.length >= marker.length) {
        close = j;
        break;
      }
    }
    // Not closed (the text was cut, or it never was a fence): it and all after it stay as written.
    if (close < 0) {
      out.text += raw(lines.slice(i));
      return lines.length;
    }
    const body = lines.slice(i + 1, close);
    if (body.every((l) => l.text.trim() === '')) {
      out.text += raw(lines.slice(i, close + 1));
      return close + 1;
    }
    const from = out.text.length;
    out.text += body.map((l, k) => l.text + (k < body.length - 1 ? l.end : '')).join('');
    const language = fence[2] ?? '';
    out.mark('pre', from, LANGUAGE.test(language) ? { language } : {});
    out.text += lines[close]!.end;
    return close + 1;
  }

  if (!inQuote && QUOTE.test(line.text)) {
    const inner: Line[] = [];
    let j = i;
    for (; j < lines.length; j++) {
      const match = QUOTE.exec(lines[j]!.text);
      if (!match) break;
      inner.push({ text: match[1]!, end: lines[j]!.end });
    }
    const from = out.text.length;
    const entities = out.entities.length;
    for (let k = 0; k < inner.length; ) k = block(inner, k, out, true);
    const end = out.text.length - inner.at(-1)!.end.length;
    if (out.text.slice(from, end).trim() === '') {
      out.text = out.text.slice(0, from) + raw(lines.slice(i, j));
      out.entities.length = entities;
    } else out.mark('blockquote', from, {}, end);
    return j;
  }

  const heading = HEADING.exec(line.text);
  if (heading && heading[1]!.trim() !== '') {
    const from = out.text.length;
    inlineLine(heading[1]!, out);
    out.mark('bold', from);
    out.text += line.end;
    return i + 1;
  }

  if (RULE.test(line.text)) {
    out.text += line.text + line.end;
    return i + 1;
  }

  const bullet = BULLET.exec(line.text);
  if (bullet) {
    out.text += `${bullet[1]!}•`;
    inlineLine(bullet[2]!, out);
    out.text += line.end;
    return i + 1;
  }

  inlineLine(line.text, out);
  out.text += line.end;
  return i + 1;
}

/**
 * A channel's Markdown as the text a person reads and Telegram's entities for it. At most
 * MAX_ENTITIES: the block in which the limit is reached, and all after it, stay as written.
 */
export function readMarkdown(source: string): ReadText {
  return read(source, new Out(MAX_ENTITIES, false));
}

/**
 * A channel's Markdown as plain text to read, for a mail or one of the hub's own replies: as for
 * Telegram, with every line end "\n", and a link with its address in brackets after its text.
 */
export function markdownAsPlainText(source: string): string {
  return read(lineFeeds(source), new Out(Number.POSITIVE_INFINITY, true)).text;
}

/** Every line end ("\r\n", a lone "\r") as "\n", as Telegram has them: a text without "\r" is unchanged. */
export function lineFeeds(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

function read(source: string, out: Out): ReadText {
  const lines = splitLines(source);
  for (let i = 0; i < lines.length; ) {
    const text = out.text.length;
    const entities = out.entities.length;
    try {
      i = block(lines, i, out, false);
    } catch (error) {
      if (!(error instanceof Full)) throw error;
      out.text = out.text.slice(0, text) + raw(lines.slice(i));
      out.entities.length = entities;
      break;
    }
  }
  // In order of where they start; of two over the same text, the outer first (it was made last).
  const entities = out.entities.map((entity, made) => ({ entity, made })).sort((a, b) => a.entity.offset - b.entity.offset || b.entity.length - a.entity.length || b.made - a.made);
  return { text: out.text, entities: out.linksInline ? [] : entities.map(({ entity }) => entity) };
}
