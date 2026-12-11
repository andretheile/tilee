// A small Markdown parser for the chat's answers. An answer is
// untrusted text, so this only ever produces plain data: blocks and inline pieces whose text the
// renderer (markdown-render.ts) puts into React elements as text. Nothing is ever turned into HTML;
// raw HTML stays text. A link keeps its address only for http, https and mailto. An image becomes a
// link with its description, and is never loaded.
//
// It covers what agents write: headings, paragraphs, emphasis, strikethrough, inline code, fenced
// code, block quotes, lists (nested, ordered, task lists), tables, rules, links and bare addresses.
// It is linear in the length of the text: closing markers and brackets are found through indexes
// made once per paragraph, and nesting is capped, so a hostile answer cannot make it slow.

import { t } from './i18n/index.ts';

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; children: Inline[] }
  | { kind: 'link'; href: string; host: string; title: string; children: Inline[]; image: boolean }
  | { kind: 'break' };

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { kind: 'paragraph'; children: Inline[] }
  | { kind: 'heading'; level: number; children: Inline[] }
  | { kind: 'code'; lang: string; text: string; open: boolean }
  | { kind: 'quote'; children: Block[] }
  | { kind: 'list'; ordered: boolean; start: number; items: { task: boolean | null; children: Block[] }[] }
  | { kind: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { kind: 'rule' };

const MAX_DEPTH = 12;
/** How many closers an opener looks at before it counts as plain text. */
const MAX_TRIES = 16;
const MAX_URL = 2048;

/** The address of a link, when it may be one: http, https or mailto, and nothing else. */
export function safeHref(raw: string): { href: string; host: string } | null {
  const value = raw.trim();
  if (!value || value.length > MAX_URL || /[\u0000-\u001f\s]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === 'mailto:') return { href: url.href, host: '' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || !url.hostname) return null;
  return { href: url.href, host: url.hostname };
}

// --- entities ----------------------------------------------------------------------------------

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', rarr: '→', larr: '←' };

/** An entity at `i`, decoded to text, and its length; null when it is none. */
function entity(src: string, i: number): { text: string; length: number } | null {
  const match = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));/.exec(src.slice(i, i + 12));
  if (!match) return null;
  if (match[3] !== undefined) {
    const text = NAMED[match[3]];
    return text === undefined ? null : { text, length: match[0].length };
  }
  const code = match[1] !== undefined ? Number(match[1]) : parseInt(match[2] ?? '', 16);
  const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return { text: valid ? String.fromCodePoint(code) : '�', length: match[0].length };
}

// --- inline ------------------------------------------------------------------------------------

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
/**
 * A bare address, looked for in a window of URL_WINDOW characters only: an address is at most
 * MAX_URL long. Without the window, every "http" in one long run without spaces would scan to the
 * end of the run, and 880 KB of addresses would take 24 seconds in the page.
 */
const BARE_URL = /^(?:https?:\/\/|mailto:)[^\s<>"'`]*[^\s<>"'`.,:;!?)\]]/;
const URL_WINDOW = 2 * MAX_URL + 2;

interface Runs {
  /** Positions of each run of a marker character, with its length, in order. */
  starts: Map<string, number[]>;
  lengths: Map<number, number>;
  /** For each "[": its matching "]". */
  brackets: Map<number, number>;
}

/** Indexes over one piece of text, made once: marker runs and matching brackets. */
function index(src: string): Runs {
  const starts = new Map<string, number[]>();
  const lengths = new Map<number, number>();
  const brackets = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i] ?? '';
    if (c === '\\') {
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

/** The first run of `c` after `from` that satisfies `fits`, looking at a few at most. */
function closer(runs: Runs, c: string, from: number, end: number, fits: (at: number, length: number) => boolean): number {
  const list = runs.starts.get(c) ?? [];
  // Binary search for the first run at or after `from`.
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((list[mid] ?? 0) < from) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo, tries = 0; k < list.length && tries < MAX_TRIES; k++, tries++) {
    const at = list[k] ?? 0;
    if (at >= end) break;
    if (fits(at, runs.lengths.get(at) ?? 0)) return at;
  }
  return -1;
}

function parseInline(src: string, depth = 0): Inline[] {
  const runs = index(src);
  return inlineRange(src, 0, src.length, runs, depth);
}

function inlineRange(src: string, start: number, end: number, runs: Runs, depth: number): Inline[] {
  const out: Inline[] = [];
  let text = '';
  /**
   * No bare address starts before this: a start there would run at least as far as one that was
   * already too long, so it would be too long too. This keeps the search for addresses linear.
   */
  let noAddressBefore = start;
  const flush = () => {
    if (text) out.push({ kind: 'text', text });
    text = '';
  };
  const nested = (from: number, to: number) => (depth >= MAX_DEPTH ? [{ kind: 'text', text: src.slice(from, to) } as Inline] : inlineRange(src, from, to, runs, depth + 1));
  let i = start;
  while (i < end) {
    const c = src[i] ?? '';
    const next = src[i + 1] ?? '';

    if (c === '\\' && i + 1 < end) {
      if (next === '\n') {
        flush();
        out.push({ kind: 'break' });
        i += 2;
        continue;
      }
      if (PUNCTUATION.test(next)) {
        text += next;
        i += 2;
        continue;
      }
    }

    if (c === '\n') {
      flush();
      out.push({ kind: 'break' });
      // Trailing spaces of the line before were for a hard break; the break is there already.
      text = '';
      i++;
      continue;
    }

    if (c === '&') {
      const decoded = entity(src, i);
      if (decoded) {
        text += decoded.text;
        i += decoded.length;
        continue;
      }
    }

    if (c === '`') {
      const length = runs.lengths.get(i) ?? 1;
      const close = closer(runs, '`', i + length, end, (_, l) => l === length);
      if (close >= 0) {
        flush();
        let code = src.slice(i + length, close).replace(/\n/g, ' ');
        if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        out.push({ kind: 'code', text: code });
        i = close + length;
        continue;
      }
      text += src.slice(i, i + length);
      i += length;
      continue;
    }

    if (c === '*' || c === '_' || c === '~') {
      const length = runs.lengths.get(i) ?? 1;
      const before = src[i - 1] ?? ' ';
      const after = src[i + length] ?? ' ';
      const opens = after.trim() !== '' && !(c === '_' && WORD.test(before));
      const usable = c === '~' ? length === 2 : length <= 3;
      if (opens && usable && depth < MAX_DEPTH) {
        const close = closer(runs, c, i + length + 1, end, (at, l) => {
          if (l < length && !(length === 3 && l >= 1)) return false;
          const prev = src[at - 1] ?? ' ';
          const following = src[at + l] ?? ' ';
          return prev.trim() !== '' && !(c === '_' && WORD.test(following));
        });
        if (close >= 0) {
          const closeLength = Math.min(runs.lengths.get(close) ?? length, length);
          flush();
          const inner = nested(i + closeLength, close);
          if (c === '~') out.push({ kind: 'del', children: inner });
          else if (closeLength === 3) out.push({ kind: 'strong', children: [{ kind: 'em', children: inner }] });
          else out.push({ kind: closeLength === 2 ? 'strong' : 'em', children: inner });
          i = close + closeLength;
          // What is left of a longer closing run is text.
          const rest = (runs.lengths.get(close) ?? closeLength) - closeLength;
          if (rest > 0) {
            text += c.repeat(rest);
            i += rest;
          }
          continue;
        }
      }
      text += src.slice(i, i + length);
      i += length;
      continue;
    }

    if ((c === '[' || (c === '!' && next === '[')) && depth < MAX_DEPTH) {
      const image = c === '!';
      const open = image ? i + 1 : i;
      const close = runs.brackets.get(open);
      if (close !== undefined && close < end && src[close + 1] === '(') {
        const target = destination(src, close + 2, end);
        if (target) {
          flush();
          const label = image ? [{ kind: 'text', text: src.slice(open + 1, close) } as Inline] : nested(open + 1, close);
          const safe = safeHref(target.url);
          if (safe) {
            out.push({ kind: 'link', href: safe.href, host: safe.host, title: target.title, image, children: image ? imageLabel(src.slice(open + 1, close)) : label });
          } else {
            // Not an address a link may have: its words only, as text.
            out.push(...(image ? [{ kind: 'text', text: src.slice(open + 1, close) } as Inline] : label));
          }
          i = target.end;
          continue;
        }
      }
    }

    if (c === '<') {
      const auto = /^<((?:https?|mailto):[^\s<>]{1,2040})>/.exec(src.slice(i, Math.min(end, i + MAX_URL + 2)));
      const safe = auto ? safeHref(auto[1] ?? '') : null;
      if (auto && safe) {
        flush();
        out.push({ kind: 'link', href: safe.href, host: safe.host, title: '', image: false, children: [{ kind: 'text', text: auto[1] ?? '' }] });
        i += auto[0].length;
        continue;
      }
      // Raw HTML is shown as it is.
      text += c;
      i++;
      continue;
    }

    if ((c === 'h' || c === 'm') && i >= noAddressBefore && !WORD.test(src[i - 1] ?? ' ')) {
      // Not cut at `end`: an address that runs past it is no address here.
      const bare = BARE_URL.exec(src.slice(i, Math.min(src.length, i + URL_WINDOW)));
      if (bare && bare[0].length > MAX_URL) noAddressBefore = i + bare[0].length - MAX_URL;
      else if (bare && i + bare[0].length <= end) {
        const safe = safeHref(bare[0]);
        if (safe) {
          flush();
          out.push({ kind: 'link', href: safe.href, host: safe.host, title: '', image: false, children: [{ kind: 'text', text: bare[0] }] });
          i += bare[0].length;
          continue;
        }
      }
    }

    text += c;
    i++;
  }
  flush();
  return out;
}

function imageLabel(alt: string): Inline[] {
  return [{ kind: 'text', text: alt.trim() ? t('Image: {alt}', { alt: alt.trim() }) : t('Image') }];
}

/** `(url "title")` from `from`, just after the "(": the address, its title, and where it ends. */
function destination(src: string, from: number, end: number): { url: string; title: string; end: number } | null {
  let i = from;
  while (src[i] === ' ') i++;
  let url = '';
  if (src[i] === '<') {
    const close = src.indexOf('>', i);
    if (close < 0 || close >= end || close - i > MAX_URL) return null;
    url = src.slice(i + 1, close);
    i = close + 1;
  } else {
    let depth = 0;
    const startUrl = i;
    while (i < end && i - startUrl <= MAX_URL) {
      const ch = src[i] ?? '';
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        if (depth === 0) break;
        depth--;
      } else if (ch === ' ' || ch === '\n') break;
      i++;
    }
    url = src.slice(startUrl, i);
  }
  while (src[i] === ' ') i++;
  let title = '';
  const quote = src[i];
  if (quote === '"' || quote === "'") {
    const close = src.indexOf(quote, i + 1);
    if (close < 0 || close >= end || close - i > 500) return null;
    title = src.slice(i + 1, close);
    i = close + 1;
    while (src[i] === ' ') i++;
  }
  if (src[i] !== ')') return null;
  return { url, title, end: i + 1 };
}

// --- blocks ------------------------------------------------------------------------------------

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const BULLET = /^( {0,3})([-*+])([ \t]+|$)(.*)$/;
const ORDERED = /^( {0,3})(\d{1,9})([.)])([ \t]+|$)(.*)$/;
const DELIMITER = /^ {0,3}\|?(?:[ \t]*:?-+:?[ \t]*\|)*[ \t]*:?-+:?[ \t]*\|?[ \t]*$/;

const blank = (line: string) => line.trim() === '';

/** Splits a table row into its cells, without the outer pipes; "\|" stays in a cell. */
function cells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const out: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (c === '|') {
      out.push(cell.trim());
      cell = '';
    } else cell += c;
  }
  out.push(cell.trim());
  return out;
}

/** Whether a line starts a block other than a paragraph, so a paragraph ends before it. */
function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || BULLET.test(line) || ORDERED.test(line);
}

function parseBlocks(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (blank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      const body: string[] = [];
      i++;
      let open = true;
      while (i < lines.length) {
        const current = lines[i] ?? '';
        if (current.trim().startsWith(marker[0]!.repeat(marker.length)) && /^ {0,3}(`{3,}|~{3,})\s*$/.test(current) && current.trim()[0] === marker[0]) {
          open = false;
          i++;
          break;
        }
        body.push(current);
        i++;
      }
      blocks.push({ kind: 'code', lang: (fence[2] ?? '').replace(/[^\w+#.-]/g, '').slice(0, 24), text: body.join('\n'), open });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: (heading[1] ?? '#').length, children: parseInline(heading[2] ?? '') });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? '')) {
        inner.push(QUOTE.exec(lines[i] ?? '')?.[1] ?? '');
        i++;
      }
      blocks.push({ kind: 'quote', children: depth < MAX_DEPTH ? parseBlocks(inner, depth + 1) : [{ kind: 'paragraph', children: [{ kind: 'text', text: inner.join('\n') }] }] });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const list: Extract<Block, { kind: 'list' }> = { kind: 'list', ordered: isOrdered, start: ordered ? Number(ordered[2]) : 1, items: [] };
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const item = isOrdered ? ORDERED.exec(current) : BULLET.exec(current);
        if (!item) break;
        const indent = (item[1] ?? '').length;
        const markerWidth = isOrdered ? (item[2] ?? '').length + 1 : 1;
        const gap = isOrdered ? (item[4] ?? ' ') : (item[3] ?? ' ');
        const contentIndent = indent + markerWidth + Math.max(1, Math.min(gap.length, 4));
        let first = (isOrdered ? item[5] : item[4]) ?? '';
        let task: boolean | null = null;
        const box = /^\[([ xX])\][ \t]+/.exec(first);
        if (box) {
          task = box[1] !== ' ';
          first = first.slice(box[0].length);
        }
        const body = [first];
        i++;
        // The item goes on while lines are indented under it, or blank before such a line.
        while (i < lines.length) {
          const next = lines[i] ?? '';
          const spaces = next.length - next.trimStart().length;
          if (!blank(next) && spaces >= Math.min(contentIndent, indent + 2)) {
            body.push(next.slice(Math.min(spaces, contentIndent)));
            i++;
          } else if (blank(next) && i + 1 < lines.length && !blank(lines[i + 1] ?? '') && (lines[i + 1] ?? '').length - (lines[i + 1] ?? '').trimStart().length >= Math.min(contentIndent, indent + 2)) {
            body.push('');
            i++;
          } else if (!blank(next) && !startsBlock(next) && body.length > 0 && !blank(body.at(-1) ?? '')) {
            // A lazy continuation of the item's paragraph.
            body.push(next.trim());
            i++;
          } else break;
        }
        list.items.push({ task, children: depth < MAX_DEPTH ? parseBlocks(body, depth + 1) : [{ kind: 'paragraph', children: [{ kind: 'text', text: body.join('\n') }] }] });
        // A blank line between items keeps the list going.
        if (blank(lines[i] ?? 'x') && (isOrdered ? ORDERED : BULLET).test(lines[i + 1] ?? '')) i++;
      }
      blocks.push(list);
      continue;
    }

    // A table: a row, then a delimiter row with as many cells.
    const delimiter = lines[i + 1] ?? '';
    if (line.includes('|') && DELIMITER.test(delimiter) && delimiter.includes('-')) {
      const head = cells(line);
      const spec = cells(delimiter);
      if (spec.length === head.length) {
        const align: Align[] = spec.map((s) => (s.startsWith(':') && s.endsWith(':') ? 'center' : s.endsWith(':') ? 'right' : s.startsWith(':') ? 'left' : null));
        i += 2;
        const rows: Inline[][][] = [];
        while (i < lines.length && !blank(lines[i] ?? '') && (lines[i] ?? '').includes('|')) {
          const row = cells(lines[i] ?? '');
          rows.push(head.map((_, k) => parseInline(row[k] ?? '')));
          i++;
        }
        blocks.push({ kind: 'table', align, head: head.map((h) => parseInline(h)), rows });
        continue;
      }
    }

    // A paragraph: until a blank line or the start of another block.
    const text: string[] = [line.replace(/^ {0,3}/, '')];
    i++;
    while (i < lines.length) {
      const next = lines[i] ?? '';
      if (blank(next) || startsBlock(next)) break;
      if (next.includes('|') && DELIMITER.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) break;
      text.push(next.trimStart());
      i++;
    }
    // Trailing spaces were a hard break in Markdown; every line break is one here.
    blocks.push({ kind: 'paragraph', children: parseInline(text.map((t) => t.replace(/[ \t]+$/, '')).join('\n')) });
  }
  return blocks;
}

/** Markdown text as blocks of plain data. */
export function parseMarkdown(source: string): Block[] {
  const text = source.replace(/\r\n?/g, '\n').replace(/\u0000/g, '�');
  return parseBlocks(text.split('\n'), 0);
}
