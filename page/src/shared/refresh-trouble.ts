// A tile whose refresh script fails run after run: what it probably takes to help it, and when the
// page offers to have it repaired. The cause is a guess from the script's own words, which every
// script writes as it likes, so it decides only the sentence and the first button of the notice
// (page/notices/refresh.tsx); having it repaired is offered beside every cause. The page works it out when it
// shows the notices, and nothing is kept of it.

import type { Said } from '../rules/said.ts';

/**
 * `key`: the service refuses the key or the sign-in, or it is missing. `service`: no network, the
 * service is disturbed or was asked too often, so that waiting helps. `update`: the tile was taken
 * and its source has a newer version. `script`: everything else, an address that is gone and an answer
 * the script stumbles over among it.
 */
type RefreshCause = 'key' | 'service' | 'update' | 'script';

/** A status an HTTP service answered with, where the words before it say that it is one: "answered 503", "statusCode: 401", "HTTP/1.1 429". */
const HTTP_STATUS = /(?:\bHTTP\/\d(?:\.\d)?\s+|(?:status|code|http|error|answered|responded|returned|failed|got)[^\d\n]{0,24})([45]\d\d)(?!\d|\.\d|:\d)/i;
const KEY_WORDS =
  /\bunauthori[sz]ed\b|\bforbidden\b|\binvalid[ _-](?:api[ _-]?)?(?:key|token|credentials?)\b|(?:\b|_)(?:key|token|sign-in|login|credentials?)\b[^\n]{0,40}\b(?:expired|invalid|refused|rejected|revoked|missing|not set)\b|\bno longer accepts the sign-in\b/i;
const SERVICE_WORDS =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|UND_ERR_\w+)\b|\bfetch failed\b|\bnetwork (?:error|is unreachable)\b|\bname resolution\b|\btime(?:d[ -]?|[ -]?)out\b|TimeoutError|\btoo many requests\b|\brate limit|\bservice unavailable\b|\bbad gateway\b|\btemporarily unavailable\b/i;

/** Sorts a failure by the script's own words. `key` is only for a tile that has one: a declared secret or a connect script. */
export function refreshCause(message: string, tile: { hasKey: boolean; newer: boolean }): RefreshCause {
  const status = Number(HTTP_STATUS.exec(message)?.[1] ?? 0);
  const refused = status ? status === 401 || status === 403 : KEY_WORDS.test(message);
  if (refused && tile.hasKey) return 'key';
  if (status ? status >= 500 || status === 429 || status === 408 : SERVICE_WORDS.test(message)) return 'service';
  return tile.newer ? 'update' : 'script';
}

/** Whether the workspace's runner says that a refresh failed for want of an internet connection: then it is no fault of the tile's or its service's. */
export const lacksInternet = (said: { messageSaid?: Said | null } | undefined): boolean => said?.messageSaid?.code === 'refresh.no_internet';

const EVERY_PATTERN = /^([1-9][0-9]*)([mhd])$/;
const EVERY_UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** A refresh's `every` (a number and m, h or d) in milliseconds. */
export function refreshEveryMs(every: string): number {
  const match = EVERY_PATTERN.exec(every)!;
  return Number(match[1]) * EVERY_UNIT_MS[match[2] as keyof typeof EVERY_UNIT_MS];
}

/** A tile that runs less often than this is offered its repair a failure earlier: a third one would be a day or more away. */
const SELDOM_MS = 6 * 3_600_000;

/** A script that failed at its last run and those before it: how many in a row, and when the first of them started. */
interface RefreshFailing {
  times: number;
  since: string;
}

/** Whether a tile's script failed often enough in a row for its repair to be offered; never without a count. */
export function repairOffered(failing: RefreshFailing | undefined, every: string): boolean {
  return failing !== undefined && failing.times >= (refreshEveryMs(every) > SELDOM_MS ? 2 : 3);
}

/** The most of a script's words a notice quotes. */
const WORDS_MAX = 160;

/**
 * Letters a terminal or a reader would act on, and those nobody sees: control and format characters
 * (the tags of U+E0000 among them), line and paragraph separators, private-use, unassigned and lone
 * surrogate code points, variation selectors, every default-ignorable code point (the Hangul fillers,
 * the combining grapheme joiner, the Khmer inherent vowels among them) and U+2800, the blank braille
 * pattern.
 */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\p{Variation_Selector}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** Quotation marks of every kind, and those of them that are single ones. */
const QUOTATION_MARKS = /\p{Quotation_Mark}/gu;
const SINGLE_QUOTES = new Set(["'", '\u2018', '\u2019', '\u201a', '\u201b', '\u2039', '\u203a', '\uff07']);

/** A script's words as one line: every such letter a space, runs of spaces one, and every quotation mark a plain one. */
function plainLine(words: string): string {
  return words
    .replace(UNSHOWN, ' ')
    .replace(QUOTATION_MARKS, (mark) => (SINGLE_QUOTES.has(mark) ? "'" : '"'))
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * The line of a script's error output that says what went wrong, for a person: its last line that
 * names an error, else its last one, without the places in the code that Node and Python print around
 * it. One line of shown letters; null when nothing is left.
 */
export function failureWords(message: string): string | null {
  const lines = message.split(/\r?\n/).filter((line) => line.trim() !== '' && !/^\s*(?:at |\^|File ")|^Node\.js v\d|^\s*[{}\])]+[,;]?\s*$/.test(line));
  const line = lines.findLast((l) => /(?:Error|Exception)\b/.test(l)) ?? lines.at(-1);
  const letters = [...plainLine(line ?? '')];
  if (letters.length === 0) return null;
  return letters.length > WORDS_MAX ? `${letters.slice(0, WORDS_MAX - 1).join('')}…` : letters.join('');
}
