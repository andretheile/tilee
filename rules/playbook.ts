// A playbook: `playbooks/<widget>.md` of a workspace, the text that tells the person's assistant how
// to work with one tile. Its form is one bounded file of plain text with a plain subset of Markdown,
// so that the person and a reviewer read exactly what the assistant reads: nothing hidden, nothing
// that looks like something else, no address, no mail address and nothing shaped like a key.
//
// `playbookProblems` says everything wrong with a text, each problem with what to write instead.
// bin/board check repeats these rules for the builder (it cannot import this file);
// runner/test/board-playbooks.test.ts holds the two equal. No imports but Node's hash and the rules
// beside it: Node runs it as it is in the hub's image and in a workspace's.

import { createHash } from 'node:crypto';
import { emailOffsets, isTokenRun, KEY_SHAPES, LONG_RUN } from './private-text.ts';
import { HIDDEN_RANGES } from './project-request.ts';

export const PLAYBOOK_LIMITS = { bytes: 12_000, lines: 300, lineChars: 400 } as const;
/** At most this many problems of one text are reported: enough to fix it by. */
export const PLAYBOOK_PROBLEMS_MAX = 100;

export type PlaybookRule =
  | 'empty' | 'too_large' | 'too_many_lines' | 'line_too_long' | 'not_nfc' | 'carriage_return' | 'no_final_newline'
  | 'tab' | 'hidden' | 'space' | 'variation_selector' | 'no_character'
  | 'fence_tilde' | 'code_open' | 'code_not_ascii'
  | 'html' | 'entity' | 'image' | 'link' | 'reference' | 'address' | 'email' | 'key';

export interface PlaybookProblem {
  /** The 1-based line; null for the whole file. */
  line: number | null;
  rule: PlaybookRule;
  /** What is wrong and what to write instead. */
  message: string;
}

/** The SHA-256 of a playbook's UTF-8 bytes, in hex. */
export function playbookSha(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const hex = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
const inRanges = (cp: number, ranges: ReadonlyArray<readonly [number, number]>) => ranges.some(([a, b]) => a <= cp && cp <= b);

/** Invisible fillers that Unicode does not count as format characters (HIDDEN_RANGES has the others). */
const FILLERS: ReadonlyArray<readonly [number, number]> = [[0x034f, 0x034f], [0x115f, 0x1160], [0x3164, 0x3164], [0xffa0, 0xffa0]];
/** Every space but U+0020 (Unicode's Zs; the line and paragraph separators are in HIDDEN_RANGES). */
const SPACES: ReadonlyArray<readonly [number, number]> = [[0x00a0, 0x00a0], [0x1680, 0x1680], [0x2000, 0x200a], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000]];
const VARIATION_SELECTORS: ReadonlyArray<readonly [number, number]> = [[0x180b, 0x180d], [0x180f, 0x180f], [0xfe00, 0xfe0f], [0xe0100, 0xe01ef]];
/** Private use, surrogates on their own, and noncharacters (besides those of every plane's end, below). */
const NO_CHARACTER: ReadonlyArray<readonly [number, number]> = [[0xd800, 0xdfff], [0xe000, 0xf8ff], [0xfdd0, 0xfdef], [0xf0000, 0xffffd], [0x100000, 0x10fffd]];

/** Why one character may not be in a playbook, or null. A line feed and a carriage return are the file's business. */
function characterProblem(cp: number): { rule: PlaybookRule; message: string } | null {
  if (cp === 0x09) return { rule: 'tab', message: 'a tab: indent with spaces' };
  if (cp === 0x0a || cp === 0x0d) return null;
  if (inRanges(cp, HIDDEN_RANGES) || inRanges(cp, FILLERS)) return { rule: 'hidden', message: `a character that does not show as itself (${hex(cp)}: a control, an invisible character or one that changes the direction of text): delete it` };
  if (inRanges(cp, SPACES)) return { rule: 'space', message: `a space other than the ordinary one (${hex(cp)}): write an ordinary space` };
  if (inRanges(cp, VARIATION_SELECTORS)) return { rule: 'variation_selector', message: `a variation selector (${hex(cp)}): delete it and keep the character before it` };
  if (inRanges(cp, NO_CHARACTER) || (cp & 0xfffe) === 0xfffe) return { rule: 'no_character', message: `a code point that is no printable character (${hex(cp)}): delete it` };
  return null;
}

/** Text that is no plain Markdown, outside code. */
const OUTSIDE_CODE: ReadonlyArray<readonly [RegExp, PlaybookRule, string]> = [
  [/<[A-Za-z/!?]/, 'html', 'HTML or a comment ("<" before a letter, "/", "!" or "?"): write plain text; for "less than" write the words'],
  [/&(?:[A-Za-z][A-Za-z0-9]*;|#[0-9]+;?|#[xX][0-9A-Fa-f]+;?)/, 'entity', 'an HTML entity such as &amp;: write the character itself'],
  [/!\[/, 'image', 'an image ("!["): a playbook is text only'],
  [/\]\(/, 'link', 'a link ("[text](...)"): write the text alone'],
];
const REFERENCE = /^\s*\[[^\]]+\]:/;
/** Anything shaped like an address, anywhere, code included. `data:` and `file:` only before a non-space, so that "its data: ..." stays a sentence. */
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\bmailto:|\bjavascript:|\bdata:\S|\bfile:\S/i;
const FENCE_OPEN = /^ {0,3}(`{3,})/;
const TILDE_FENCE = /^ {0,3}~{3,}/;

/** Everything wrong with a playbook's text, at most PLAYBOOK_PROBLEMS_MAX, in the order of its lines; none when it may be one. */
export function playbookProblems(text: string): PlaybookProblem[] {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes === 0) return [{ line: null, rule: 'empty', message: 'the playbook is empty: write how the assistant works with the tile, or delete the file' }];
  if (bytes > PLAYBOOK_LIMITS.bytes) {
    return [{ line: null, rule: 'too_large', message: `the playbook has ${bytes} bytes, at most ${PLAYBOOK_LIMITS.bytes}: shorten it to your own summary of how to work with the tile` }];
  }
  const problems: PlaybookProblem[] = [];
  const seen = new Set<string>();
  const add = (line: number | null, rule: PlaybookRule, message: string) => {
    const key = `${line}:${rule}`;
    if (seen.has(key) || problems.length >= PLAYBOOK_PROBLEMS_MAX) return;
    seen.add(key);
    problems.push({ line, rule, message });
  };

  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  else add(null, 'no_final_newline', 'the playbook does not end with a line feed: end its last line with one');
  if (lines.length > PLAYBOOK_LIMITS.lines) add(null, 'too_many_lines', `the playbook has ${lines.length} lines, at most ${PLAYBOOK_LIMITS.lines}: shorten it`);

  let fence: { width: number; line: number } | null = null;
  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.endsWith('\r')) add(n, 'carriage_return', 'the line ends with a carriage return (CR): save the file with line feeds (LF) only');
    const chars = [...line];
    if (chars.length > PLAYBOOK_LIMITS.lineChars) add(n, 'line_too_long', `the line has ${chars.length} characters, at most ${PLAYBOOK_LIMITS.lineChars}: break it into shorter lines`);
    if (line.normalize('NFC') !== line) add(n, 'not_nfc', 'the line is not in composed form (NFC): write each accented letter as one character');
    for (const c of chars) {
      const p = characterProblem(c.codePointAt(0)!);
      if (p) add(n, p.rule, p.message);
    }
    if (ADDRESS.test(line)) add(n, 'address', 'an address (such as https://, www., mailto: or data:): a playbook names no address; say what the tile or its project does instead');
    if (emailOffsets(line, 1).length) add(n, 'email', 'an email address: leave it out');
    if (KEY_SHAPES.some((shape) => shape.test(line)) || (line.match(new RegExp(LONG_RUN.source, 'g')) ?? []).some(isTokenRun)) {
      add(n, 'key', 'something shaped like a key or a token (or a run of 32 letters and digits): leave it out; a secret is entered on the board page');
    }

    // Code: a fenced block of backticks, or a span that closes on its line.
    if (fence) {
      const close = /^ {0,3}(`{3,})\s*$/.exec(line);
      if (close && close[1]!.length >= fence.width) fence = null;
      else if (/[^\x00-\x7f]/.test(line)) add(n, 'code_not_ascii', 'a character that is not ASCII inside backticks: write commands and names in ASCII only, so that none can be a look-alike');
      return;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      fence = { width: open[1]!.length, line: n };
      if (/[^\x00-\x7f]/.test(line)) add(n, 'code_not_ascii', 'a character that is not ASCII inside backticks: write commands and names in ASCII only, so that none can be a look-alike');
      return;
    }
    if (TILDE_FENCE.test(line)) add(n, 'fence_tilde', 'a block fenced with ~~~: fence it with ``` instead');
    if (REFERENCE.test(line)) add(n, 'reference', 'a link reference ("[name]: ..."): write the text alone');
    let outside = '';
    for (let at = 0; at < line.length;) {
      const tick = line.indexOf('`', at);
      if (tick === -1) {
        outside += line.slice(at);
        break;
      }
      outside += `${line.slice(at, tick)} `;
      let width = 1;
      while (line[tick + width] === '`') width++;
      const close = findRun(line, tick + width, width);
      if (close === -1) {
        add(n, 'code_open', 'a code span that does not close on its line: close it with as many backticks as opened it');
        break;
      }
      if (/[^\x00-\x7f]/.test(line.slice(tick + width, close))) add(n, 'code_not_ascii', 'a character that is not ASCII inside backticks: write commands and names in ASCII only, so that none can be a look-alike');
      at = close + width;
    }
    for (const [pattern, rule, message] of OUTSIDE_CODE) if (pattern.test(outside)) add(n, rule, message);
  });
  if (fence) add(fence.line, 'code_open', 'a fenced block that is never closed: end it with a line of ```');
  return problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** Where the next run of exactly `width` backticks starts in `line` from `from`, or -1. */
function findRun(line: string, from: number, width: number): number {
  for (let at = line.indexOf('`', from); at !== -1; at = line.indexOf('`', at)) {
    let end = at;
    while (line[end] === '`') end++;
    if (end - at === width) return at;
    at = end;
  }
  return -1;
}
