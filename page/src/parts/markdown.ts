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

import { t } from '../i18n/index.ts';

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; children: Inline[] }
  | { kind: 'link'; href: string; host: string; title: string; children: Inline[]; image: boolean }
  | { kind: 'break' };

type Align = 'left' | 'center' | 'right' | null;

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
  return inlineRange(src, 0, src.length, index(src), depth);
}

/** A piece of text that is read. */
interface Piece {
  src: string;
  end: number;
  runs: Runs;
  depth: number;
  /**
   * No bare address starts before this: a start there would run at least as far as one that was
   * already too long, so it would be too long too. This keeps the search for addresses linear.
   */
  noAddressBefore: number;
}

/** What stands at one place: things, then text, and where it goes on. */
interface Found {
  things?: Inline[];
  text?: string;
  next: number;
}

/** What may begin with a character, by that character; null, or none here: it is text. */
type Reader = (at: number, piece: Piece) => Found | null;

const asText = (text: string): Inline[] => [{ kind: 'text', text }];
const isDeep = ({ depth }: Piece): boolean => depth >= MAX_DEPTH;

/** What stands between two places of a piece, one level further in. */
const within = ({ src, runs, depth }: Piece, from: number, to: number): Inline[] => (depth >= MAX_DEPTH ? asText(src.slice(from, to)) : inlineRange(src, from, to, runs, depth + 1));

const escaped: Reader = (at, { src, end }) => {
  const next = src[at + 1] ?? '';
  if (at + 1 >= end) return null;
  if (next === '\n') return { things: [{ kind: 'break' }], next: at + 2 };
  return PUNCTUATION.test(next) ? { text: next, next: at + 2 } : null;
};

const named: Reader = (at, { src }) => {
  const decoded = entity(src, at);
  return decoded && { text: decoded.text, next: at + decoded.length };
};

const codeSpan: Reader = (at, { src, end, runs }) => {
  const length = runs.lengths.get(at) ?? 1;
  const close = closer(runs, '`', at + length, end, (_, l) => l === length);
  if (close < 0) return { text: src.slice(at, at + length), next: at + length };
  let code = src.slice(at + length, close).replace(/\n/g, ' ');
  if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
  return { things: [{ kind: 'code', text: code }], next: close + length };
};

/** Where the run of markers at `at` finds its end; -1 when they are text. */
function emphasisEnd(at: number, length: number, { src, end, runs }: Piece): number {
  const c = src[at] ?? '';
  const opens = (src[at + length] ?? ' ').trim() !== '' && !(c === '_' && WORD.test(src[at - 1] ?? ' '));
  if (!opens || (c === '~' ? length !== 2 : length > 3)) return -1;
  return closer(runs, c, at + length + 1, end, (close, l) => {
    if (l < length && !(length === 3 && l >= 1)) return false;
    return (src[close - 1] ?? ' ').trim() !== '' && !(c === '_' && WORD.test(src[close + l] ?? ' '));
  });
}

const emphasis: Reader = (at, piece) => {
  const { src, runs } = piece;
  const c = src[at] ?? '';
  const length = runs.lengths.get(at) ?? 1;
  const close = isDeep(piece) ? -1 : emphasisEnd(at, length, piece);
  if (close < 0) return { text: src.slice(at, at + length), next: at + length };
  const closing = runs.lengths.get(close) ?? length;
  const used = Math.min(closing, length);
  const children = within(piece, at + used, close);
  const thing: Inline = c === '~' ? { kind: 'del', children } : used === 3 ? { kind: 'strong', children: [{ kind: 'em', children }] } : { kind: used === 2 ? 'strong' : 'em', children };
  // What is left of a longer closing run is text.
  return { things: [thing], text: c.repeat(closing - used), next: close + closing };
};

const linkOrImage: Reader = (at, piece) => {
  const { src, end, runs } = piece;
  const image = src[at] === '!';
  const open = image ? at + 1 : at;
  const close = isDeep(piece) || src[open] !== '[' ? undefined : runs.brackets.get(open);
  if (close === undefined || close >= end || src[close + 1] !== '(') return null;
  const target = destination(src, close + 2, end);
  if (!target) return null;
  const safe = safeHref(target.url);
  const words = src.slice(open + 1, close);
  // Not an address a link may have: its words only, as text.
  if (!safe) return { things: image ? asText(words) : within(piece, open + 1, close), next: target.end };
  const children = image ? imageLabel(words) : within(piece, open + 1, close);
  return { things: [{ kind: 'link', href: safe.href, host: safe.host, title: target.title, image, children }], next: target.end };
};

/** An address that stands in the text as it is, as a link; null for one a link may not have. */
function plainLink(address: string): Inline[] | null {
  const safe = safeHref(address);
  return safe && [{ kind: 'link', href: safe.href, host: safe.host, title: '', image: false, children: asText(address) }];
}

/** `<https://…>`. Raw HTML is shown as it is. */
const inBrackets: Reader = (at, { src, end }) => {
  const auto = /^<((?:https?|mailto):[^\s<>]{1,2040})>/.exec(src.slice(at, Math.min(end, at + MAX_URL + 2)));
  const link = auto && plainLink(auto[1] ?? '');
  return link && { things: link, next: at + auto[0].length };
};

const bareAddress: Reader = (at, piece) => {
  const { src, end } = piece;
  if (at < piece.noAddressBefore || WORD.test(src[at - 1] ?? ' ')) return null;
  // Not cut at `end`: an address that runs past it is no address here.
  const bare = BARE_URL.exec(src.slice(at, Math.min(src.length, at + URL_WINDOW)))?.[0];
  if (!bare) return null;
  if (bare.length > MAX_URL) piece.noAddressBefore = at + bare.length - MAX_URL;
  const link = bare.length > MAX_URL || at + bare.length > end ? null : plainLink(bare);
  return link && { things: link, next: at + bare.length };
};

const READERS: Readonly<Record<string, Reader>> = {
  '\\': escaped,
  '\n': (at) => ({ things: [{ kind: 'break' }], next: at + 1 }),
  '&': named,
  '`': codeSpan,
  '*': emphasis,
  _: emphasis,
  '~': emphasis,
  '[': linkOrImage,
  '!': linkOrImage,
  '<': inBrackets,
  h: bareAddress,
  m: bareAddress,
};

function inlineRange(src: string, start: number, end: number, runs: Runs, depth: number): Inline[] {
  const piece: Piece = { src, end, runs, depth, noAddressBefore: start };
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ kind: 'text', text });
    text = '';
  };
  for (let i = start; i < end; ) {
    const c = src[i] ?? '';
    const found = READERS[c]?.(i, piece);
    if (!found) {
      text += c;
      i++;
      continue;
    }
    if (found.things) {
      flush();
      out.push(...found.things);
    }
    text += found.text ?? '';
    i = found.next;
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

/** The lines of a text, and the one that is read next. */
class Lines {
  at = 0;
  readonly #all: readonly string[];

  constructor(all: readonly string[]) {
    this.#all = all;
  }

  get over(): boolean {
    return this.at >= this.#all.length;
  }

  /** The line `ahead` of the next one; empty after the last. */
  peek(ahead = 0): string {
    return this.#all[this.at + ahead] ?? '';
  }

  take(): string {
    return this.#all[this.at++] ?? '';
  }

  /** Every line from here on that fits, without the first that does not. */
  takeWhile(fits: () => boolean): string[] {
    const from = this.at;
    while (!this.over && fits()) this.at++;
    return this.#all.slice(from, this.at);
  }
}

/** A kind of block: reads it where one begins, else leaves the lines alone. */
type BlockReader = (lines: Lines, depth: number) => Block | null;

/** What stands in a block; as it is where that is nested too deep. */
const inside = (lines: string[], depth: number): Block[] => (depth < MAX_DEPTH ? parseBlocks(lines, depth + 1) : [{ kind: 'paragraph', children: asText(lines.join('\n')) }]);

const codeBlock: BlockReader = (lines) => {
  const fence = FENCE.exec(lines.peek());
  if (!fence) return null;
  lines.take();
  const marker = fence[1] ?? '```';
  const ends = (line: string) => /^ {0,3}(`{3,}|~{3,})\s*$/.test(line) && line.trim().startsWith(marker);
  const body = lines.takeWhile(() => !ends(lines.peek()));
  const open = lines.over;
  if (!open) lines.take();
  return { kind: 'code', lang: (fence[2] ?? '').replace(/[^\w+#.-]/g, '').slice(0, 24), text: body.join('\n'), open };
};

const heading: BlockReader = (lines) => {
  const found = HEADING.exec(lines.peek());
  if (!found) return null;
  lines.take();
  return { kind: 'heading', level: (found[1] ?? '#').length, children: parseInline(found[2] ?? '') };
};

const rule: BlockReader = (lines) => {
  if (!RULE.test(lines.peek())) return null;
  lines.take();
  return { kind: 'rule' };
};

const quote: BlockReader = (lines, depth) => {
  const quoted = lines.takeWhile(() => QUOTE.test(lines.peek()));
  if (quoted.length === 0) return null;
  return { kind: 'quote', children: inside(quoted.map((line) => QUOTE.exec(line)?.[1] ?? ''), depth) };
};

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** An item of a list, with the lines that belong to it; null where none begins. */
function listItem(lines: Lines, depth: number, ordered: boolean): Extract<Block, { kind: 'list' }>['items'][number] | null {
  const found = (ordered ? ORDERED : BULLET).exec(lines.peek());
  if (!found) return null;
  lines.take();
  const indent = (found[1] ?? '').length;
  const [marker, gap, words] = ordered ? [(found[2] ?? '').length + 1, found[4] ?? ' ', found[5] ?? ''] : [1, found[3] ?? ' ', found[4] ?? ''];
  const contentIndent = indent + marker + Math.max(1, Math.min(gap.length, 4));
  const box = /^\[([ xX])\][ \t]+/.exec(words);
  const body = [box ? words.slice(box[0].length) : words];
  // The item goes on while lines are indented under it, or blank before such a line.
  const isUnder = (line: string) => !blank(line) && indentOf(line) >= Math.min(contentIndent, indent + 2);
  while (!lines.over) {
    const next = lines.peek();
    if (isUnder(next)) body.push(next.slice(Math.min(indentOf(next), contentIndent)));
    else if (blank(next) && isUnder(lines.peek(1))) body.push('');
    // A lazy continuation of the item's paragraph.
    else if (!blank(next) && !startsBlock(next) && !blank(body.at(-1) ?? '')) body.push(next.trim());
    else break;
    lines.take();
  }
  return { task: box ? box[1] !== ' ' : null, children: inside(body, depth) };
}

const list: BlockReader = (lines, depth) => {
  const numbered = BULLET.test(lines.peek()) ? null : ORDERED.exec(lines.peek());
  const ordered = numbered !== null;
  const items = [];
  for (let item = listItem(lines, depth, ordered); item; item = listItem(lines, depth, ordered)) {
    items.push(item);
    // A blank line between items keeps the list going.
    if (!lines.over && blank(lines.peek()) && (ordered ? ORDERED : BULLET).test(lines.peek(1))) lines.take();
  }
  return items.length === 0 ? null : { kind: 'list', ordered, start: numbered ? Number(numbered[2]) : 1, items };
};

/** A table's head is next, and after it the line that divides it from the rows. */
const isDivided = (lines: Lines): boolean => lines.peek().includes('|') && DELIMITER.test(lines.peek(1)) && lines.peek(1).includes('-');

const alignOf = (spec: string): Align => (spec.startsWith(':') && spec.endsWith(':') ? 'center' : spec.endsWith(':') ? 'right' : spec.startsWith(':') ? 'left' : null);

/** A table: a row, then a delimiter row with as many cells. */
const table: BlockReader = (lines) => {
  if (!isDivided(lines)) return null;
  const [head, specs] = [cells(lines.peek()), cells(lines.peek(1))];
  if (specs.length !== head.length) return null;
  lines.take();
  lines.take();
  const rows = lines.takeWhile(() => lines.peek().includes('|')).map((line) => {
    const row = cells(line);
    return head.map((_, k) => parseInline(row[k] ?? ''));
  });
  return { kind: 'table', align: specs.map(alignOf), head: head.map((h) => parseInline(h)), rows };
};

/** A paragraph: until a blank line or the start of another block. */
function paragraph(lines: Lines): Block {
  const first = lines.take().replace(/^ {0,3}/, '');
  const more = lines.takeWhile(() => !blank(lines.peek()) && !startsBlock(lines.peek()) && !isDivided(lines));
  // Trailing spaces were a hard break in Markdown; every line break is one here.
  return { kind: 'paragraph', children: parseInline([first, ...more.map((line) => line.trimStart())].map((line) => line.replace(/[ \t]+$/, '')).join('\n')) };
}

const BLOCKS: readonly BlockReader[] = [codeBlock, heading, rule, quote, list, table];

function parseBlocks(all: string[], depth: number): Block[] {
  const lines = new Lines(all);
  const blocks: Block[] = [];
  while (!lines.over) {
    if (blank(lines.peek())) {
      lines.take();
      continue;
    }
    let block: Block | null = null;
    for (const read of BLOCKS) if ((block = read(lines, depth))) break;
    blocks.push(block ?? paragraph(lines));
  }
  return blocks;
}

/** Markdown text as blocks of plain data. */
export function parseMarkdown(source: string): Block[] {
  const text = source.replace(/\r\n?/g, '\n').replace(/\u0000/g, '�');
  return parseBlocks(text.split('\n'), 0);
}
