// Types shared by the hub and the shell.

import type { ThemeTokens } from './theme.ts';
import type { WidgetSetupStep } from './setup.ts';
import type { DataChanges } from '@tilee/rules/data-changes';
import type { FitCannot, FitDays, FitGap, FitRule } from '@tilee/rules/fits';
import { intakeTakes, type Intake, type IntakeFailure, type Unsure } from '@tilee/rules/intake';
import { canBeSeen, itemChangeOf, type ItemChange } from '@tilee/rules/item-change';
import type { JobAsk } from '@tilee/rules/job-ask';
import type { RefreshWindow } from '@tilee/rules/refresh-window';
import type { DeclaredSetting, SettingWords } from '@tilee/rules/project-settings';
import { PROJECT_NAME_PATTERN, projectNameReserved } from '@tilee/rules/project-request';
import type { NOTE_LIMITS, NotePageShown, NotesOutline, PageKind, ShownFact, ShownHead } from '@tilee/rules/note-types';

export type { RefreshWindow } from '@tilee/rules/refresh-window';
export type { ChangedThings, DataChanges, ListChanges } from '@tilee/rules/data-changes';
export { FIT_LIST_MAX, FIT_WEEK, type FitEach, type FitEntries, type FitRule, type FitWeekday } from '@tilee/rules/fits';

import type { TileKind } from '@tilee/rules/tile-kinds';
export { hasOwnPage, tileKind, tileReach, type TileKind, type TileReach } from '@tilee/rules/tile-kinds';

export type { CheckedNote, NoteChange, NoteCheck as NoteQuestion, NoteChecks, NoteEntry, NoteFactShown, NoteLeft, NoteLinkShown, NotePageShown, NoteRefusal, NotesOutline, PageKind, ShownHead } from '@tilee/rules/note-types';
export { farIn } from '@tilee/rules/note-types';
export { stampOf, thingIn, tileIn, type Thing, type TileAddress } from '@tilee/rules/note-tiles';

// The board's model has its home in rules/board-rules.ts, which the runner applies too.
import {
  allPinnedWidgets,
  BOARD_MAX_WIDGETS,
  GRID_COLUMNS,
  GROUP_TITLE_MAX,
  isFolder,
  overlaps,
  PHONE_MAX,
  WIDGET_NAME_PATTERN,
  WIDGET_REF_PATTERN,
  type PinnedEntry,
  type PinnedFolder,
  type PinnedTile,
} from '@tilee/rules/board-rules';
export { allPinnedWidgets, BOARD_MAX_WIDGETS, GRID_COLUMNS, GROUP_TITLE_MAX, isFolder, overlaps, PHONE_MAX, WIDGET_NAME_PATTERN, WIDGET_REF_PATTERN };
export type { PinnedEntry, PinnedFolder, PinnedTile };

/**
 * Display name of the product, while APP_NAME sets none. The only place it is defined: the hub's
 * settings (config.ts) and the pages without a session, until they learn the setting, use it.
 */
export const DEFAULT_APP_NAME = 'Tilee';

export function parseWidgetRef(value: string): { owner: string; name: string } | null {
  const match = WIDGET_REF_PATTERN.exec(value);
  return match ? { owner: match[1] ?? '', name: match[2] ?? '' } : null;
}

export function widgetRef(owner: string, name: string): string {
  return `@${owner}/${name}`;
}

/**
 * The operator's texts: the privacy notice, the imprint and the
 * terms of use. Each is a file the operator names, read at start and shown as written at its addresses,
 * and served by the hub at `GET /api/<text>`. A further text is one more entry here and in the lists
 * that follow from it (hub/src/operator-texts.ts, shell/src/components/Foot.tsx and Notices.tsx).
 */
export const OPERATOR_TEXTS = ['imprint', 'privacy', 'terms'] as const;
export type OperatorText = (typeof OPERATOR_TEXTS)[number];

/**
 * Each text's addresses: its own, and its German twin where it has one. All are reserved handles,
 * so that the hub serves them as the shell's.
 */
export const OPERATOR_TEXT_ADDRESSES: Readonly<Record<OperatorText, readonly string[]>> = {
  imprint: ['imprint', 'impressum'],
  privacy: ['privacy'],
  terms: ['terms', 'nutzungsbedingungen'],
};

/** The imprint's two addresses, `/imprint` and its German twin. */
export const IMPRINT_ADDRESSES: readonly string[] = OPERATOR_TEXT_ADDRESSES.imprint;
/** The terms' two addresses, `/terms` and its German twin. */
export const TERMS_ADDRESSES: readonly string[] = OPERATOR_TEXT_ADDRESSES.terms;

/**
 * Handles that would collide with a path of the shell, refused at sign-up,
 * and every handle shorter than 3 characters. An account that already has such a handle keeps it;
 * it cannot switch its page on, because `/<handle>` belongs to the shell.
 */
export const RESERVED_HANDLES: readonly string[] = [
  'api', 'p', 's', 'w', 'a', 'assets', 'invite', 'reset', 'shared', 'lists', 'widget', 'settings', 'library', 'explore',
  'admin', 'login', 'logout', 'about', 'help', 'static', 'favicon.ico', 'robots.txt', 'local',
  // The first visit's page, and the page for a forgotten password.
  'welcome', 'forgot',
  // The privacy notice.
  'privacy',
  // Names of the system's own containers and
  // services, so that no account's name can be mistaken for one of them.
  'hub', 'embed', 'provisioner', 'workspace', 'board', 'traefik',
  // The gallery's page.
  'gallery',
  // Open registration page.
  'signup',
  // The help's German address (`help` is above).
  'hilfe',
  // The imprint's two addresses.
  ...IMPRINT_ADDRESSES,
  // The terms' two addresses.
  ...TERMS_ADDRESSES,
];

export function isReservedHandle(handle: string): boolean {
  return handle.length < 3 || RESERVED_HANDLES.includes(handle);
}

/**
 * Names that pass for the
 * server, its operator or the product, which no new account may take, by any way (an open sign-up, an
 * invitation, a page account). An account that already has one keeps it. Who may have such a name is
 * the hub's decision alone: the provisioner keeps no copy, and makes a workspace for whatever account
 * the hub names.
 */
export const SERVER_HANDLES: readonly string[] = [
  'administrator', 'root', 'support', 'security', 'abuse', 'info', 'postmaster', 'hostmaster', 'webmaster',
  'tilee', 'www', 'app', 'status', 'team', 'staff', 'official', 'register', 'join', 'mail',
  'noreply', 'no-reply', 'contact', 'legal', 'imprint', 'impressum', 'terms', 'system', 'operator', 'moderator',
  // The paths of apps with access (/oauth/authorize, /api/mcp), so that no page reads as one of them.
  'oauth', 'mcp',
];

export function isServerHandle(handle: string): boolean {
  return SERVER_HANDLES.includes(handle);
}

/** An allowed embed host: `host` or `host:port`, lowercase, as a policy's host-source names it. */
export const EMBED_HOST_PATTERN = /^(?=[^:]{1,253}(?::\d{1,5})?$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/;
export const EMBED_HOSTS_MAX = 20;

/** The host of an embed's https address as an allowed host names it: with the port only when it is not 443. Null for anything else. */
export function embedHost(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.host.toLowerCase();
  return EMBED_HOST_PATTERN.test(host) ? host : null;
}

export const GRID_ROW_HEIGHT = 88;
export const NOW_MAX_ENTRIES = 4;
export const NOW_REASON_MAX = 80;

type ProblemLevel = 'error' | 'warning';

export interface Problem {
  level: ProblemLevel;
  /** Path relative to the workspace root, e.g. `widgets/todo/widget.json`. */
  file: string;
  message: string;
  /** The code of `message`, when it has one. */
  messageSaid?: Said;
}

/**
 * Who put an entry into the Now zone: the user in the page, the assistant in
 * a chat run, the builder (a builder run), a routine, or a script (a refresh script or another
 * request with the workspace token while no builder run is going).
 */
export type NowBy = 'user' | 'assistant' | 'builder' | 'routine' | 'script';
export const NOW_BY: readonly NowBy[] = ['user', 'assistant', 'builder', 'routine', 'script'];

/**
 * An entry of the Now zone in the shape of `board.now` in `GET /api/board`. The
 * entries are data, and the hub adds `by`; in board.json the field is
 * ignored.
 */
export interface NowEntry {
  widget: string;
  reason?: string;
  until?: string;
  by?: NowBy;
}

/** One entry of `GET /api/now`. */
export interface NowItem {
  widget: string;
  /** Empty when there is none. */
  reason: string;
  until: string;
  by: NowBy;
  /** When the entry was set. */
  at: string;
}

/** The answer to `PUT /api/now` and `DELETE /api/now/:widget`; `GET /api/now` adds the lines (NowRead). */
export interface NowResponse {
  entries: NowItem[];
}

/**
 * A tile's own lines in Now (`board.setNow` in the tile base): what is current, in a short line
 * with a time window. At most NOW_LINES_MAX per tile, each of at most NOW_LINE_TEXT_MAX characters
 * of plain text, and neither end more than NOW_LINE_AHEAD_DAYS days ahead. A tile's next call
 * replaces its lines.
 */
export const NOW_LINES_MAX = 3;
export const NOW_LINE_TEXT_MAX = 80;
export const NOW_LINE_AHEAD_DAYS = 30;
const NOW_LINE_AHEAD_MS = NOW_LINE_AHEAD_DAYS * 86_400_000;

/**
 * One line as a tile says it: `from` left out is "from now on". `due` is the day the line's matter is
 * due, for a line that has one: a day and no time, as the person's calendar has it, so that the page
 * tells by the person's own clock whether it is today or past (dueRank). It orders Today and shows nowhere.
 * `done` is the one small change to the tile's own data that finishes the line's matter
 * (rules/item-change.ts): with it, the line gets a tick in Today, and goes once the data says it is made.
 */
export interface NowLineInput {
  text: string;
  from?: string;
  until: string;
  due?: string;
  done?: ItemChange;
}

/** What the hub fills in for a line's `done`: the day of whoever presses. */
export const NOW_LINE_WORDS = ['$today'] as const;

/** A line's `done` checked and in one form; or why it is refused. */
export function lineDoneOf(value: unknown): { change: ItemChange } | { error: string } {
  const checked = itemChangeOf(value, NOW_LINE_WORDS);
  if ('error' in checked || canBeSeen(checked.change)) return checked;
  return { error: 'needs a value besides "$today", so that the board can tell when it is done' };
}

/**
 * A line of a tile on the person's board, their own or one someone shares with them (`@owner/name`),
 * in `GET /api/board` as `nowLines`. What the tile's page says (board.setNow) is kept for the person
 * alone: a shared tile's owner never sees it. What its script or job says (bin/board now say) is the
 * tile's: its owner and everyone it is shared with see it. A text both say shows once, as the page's.
 */
export interface NowLine extends NowLineInput {
  widget: string;
  /** The person dismissed it; it stays away until the tile says a line with another text. */
  dismissed?: true;
  /** Said by the tile's script or job, not by its page. */
  script?: true;
  /**
   * For a line with `done`: `open`, the person may finish it from Today; `made`, the tile's data says it
   * is done, and it is not shown. Left out where there is nothing to press: the tile is only to look at,
   * or the thing is not in its data (any more).
   */
  tick?: 'open' | 'made';
  /** The person put it off: it is not shown before this time. */
  later?: string;
  /** It can be put off until this time, the person's next midnight: something of it is left to show then. */
  tomorrow?: string;
  /** Said by the hub for a rule of the person's (fits.ts), whose id this is, at the tile the rule is about. */
  rule?: string;
  /** With `rule`: when it last had something new to tell, which may lie ahead; what the phone goes by. */
  news?: string;
}

/** The answer to `POST /api/now-lines/done`. */
export interface NowDoneResponse {
  /** What `POST /api/now-lines/undo` takes, for some minutes; null when somebody else had just done it. */
  undo: string | null;
}

/** Rules a person watches at a time, and proposals that wait for their yes. */
export const FIT_RULES_MAX = 20;
export const FIT_PROPOSALS_MAX = 5;

/** A tile a rule reads, as it was called when the rule was last checked; `owner` is the name of who shares it. */
export interface FitTile {
  tile: string;
  title: string;
  owner?: string;
}

/**
 * What a rule's last check found. `can: false`: it could not be checked, and nothing is known: `why`, the
 * `tile` it is about, the `name` of the list or field ('' where it is about the tile itself), and `since`
 * when. `tile`, it is not on the board (any more), or no longer shared; `version`, the tile's data has
 * another form (`dataVersion`) than when the person allowed the rule.
 */
export type FitResult =
  | { can: true; looked: number; count: number; gaps: Omit<FitGap, 'key'>[]; unread: number; days?: FitDays; alone?: true }
  | { can: false; why: FitCannot | 'tile' | 'version'; tile: string; name: string; since: string };

/** A rule of the person's (fits.ts), in `GET /api/rules`: watched, or an assistant's proposal that waits for "Watch this". */
export interface FitRuleInfo {
  id: string;
  rule: FitRule;
  watched: boolean;
  /** A watched rule can be switched off, and is not checked then. */
  on: boolean;
  tiles: FitTile[];
  /** Null while it is switched off. */
  result: FitResult | null;
  /** The run that proposed it, for the card under its answer. */
  proposedRun: string | null;
  /** The person's rule this one takes the place of once they watch it. */
  replaces: string | null;
}

export interface FitRulesResponse {
  rules: FitRuleInfo[];
}

/** `GET /api/now`: the placed entries, and the lines of the tiles on the board as the person sees them in Today. */
export interface NowRead extends NowResponse {
  /** The assistant's note at the top, or null. */
  note: NowNote | null;
  /** A shared tile's line carries its owner's name. */
  lines: Array<NowLine & { owner?: string }>;
}

/**
 * Characters a line may not hold: control characters, and those that turn the direction of the
 * text or break it into lines, with which a line could seem to stand under another name.
 */
const NOW_LINE_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
/** A day as `due` says it, one the calendar has. */
export function isDueDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}
/** Where a line stands in Today by its `due`, on the day `today` (YYYY-MM-DD): overdue 0, due today 1, anything else 2. */
export function dueRank(due: string | undefined, today: string): 0 | 1 | 2 {
  return due === undefined || due > today ? 2 : due === today ? 1 : 0;
}
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * A tile's lines checked and in one form (trimmed text, times as `toISOString`), with the lines
 * whose time is over left out; or why they are refused, for the tile's author, in English. `now`
 * is the clock the 30 days count from; `graceMs` allows for a browser's clock that runs ahead.
 * The page and the hub both check with this.
 */
export function nowLinesOf(value: unknown, now: number, graceMs = 0): { lines: NowLineInput[] } | { error: string } {
  if (!Array.isArray(value)) return { error: 'lines are a list of { text, from, until }; an empty list clears them' };
  if (value.length > NOW_LINES_MAX) return { error: `a tile says at most ${NOW_LINES_MAX} lines` };
  const latest = now + NOW_LINE_AHEAD_MS + graceMs;
  const lines: NowLineInput[] = [];
  for (const [index, line] of value.entries()) {
    const which = `line ${index + 1}`;
    if (typeof line !== 'object' || line === null || Array.isArray(line)) return { error: `${which} is not { text, from, until }` };
    const { text, from, until, due, done } = line as Record<string, unknown>;
    if (typeof text !== 'string' || text.trim() === '') return { error: `${which}: text is required` };
    const trimmed = text.trim();
    if (Array.from(trimmed).length > NOW_LINE_TEXT_MAX) return { error: `${which}: text may have at most ${NOW_LINE_TEXT_MAX} characters` };
    if (NOW_LINE_FORBIDDEN.test(trimmed)) return { error: `${which}: text is one line of plain text, without control characters or direction marks` };
    const time = (raw: unknown): number | null => (typeof raw === 'string' && ISO_TIME.test(raw) && Number.isFinite(Date.parse(raw)) ? Date.parse(raw) : null);
    const end = time(until);
    if (end === null) return { error: `${which}: until is required, a date and time such as 2026-12-24T00:00:00Z` };
    const start = from === undefined ? null : time(from);
    if (from !== undefined && start === null) return { error: `${which}: from must be a date and time such as 2026-12-23T00:00:00Z, or left out for "from now on"` };
    if (start !== null && start >= end) return { error: `${which}: from must be before until` };
    if (end > latest) return { error: `${which}: until may be at most ${NOW_LINE_AHEAD_DAYS} days ahead; the tile says the line again when it is shown later` };
    if (due !== undefined && !isDueDay(due)) return { error: `${which}: due must be a day such as 2026-12-24, or left out` };
    const finish = done === undefined ? null : lineDoneOf(done);
    if (finish && 'error' in finish) return { error: `${which}: done ${finish.error}` };
    if (end <= now) continue;
    lines.push({
      text: trimmed,
      ...(start === null ? {} : { from: new Date(start).toISOString() }),
      until: new Date(end).toISOString(),
      ...(due === undefined ? {} : { due }),
      ...(finish === null ? {} : { done: finish.change }),
    });
  }
  return { lines };
}

/**
 * The assistant's own note at the top of Today: one line of plain text that belongs to no tile, at
 * most NOW_NOTE_MAX characters (a sentence across a few tiles, in German too, in two lines of a
 * phone), with an end at most NOW_LINE_AHEAD_DAYS days ahead. One at a time: a new one replaces it.
 * Only a run of the assistant (a chat's or a routine's) writes it; the person removes it.
 */
export const NOW_NOTE_MAX = 120;
export const NOW_NOTE_BY = ['assistant', 'routine'] as const;

export interface NowNote {
  text: string;
  until: string;
  by: (typeof NOW_NOTE_BY)[number];
  /** When it was written. */
  at: string;
}

/** A note as the assistant writes it, checked and in one form; or why it is refused, in English. */
export function nowNoteOf(value: unknown, now: number): { text: string; until: string } | { error: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: 'the note is { text, until }' };
  const { text, until } = value as Record<string, unknown>;
  if (typeof text !== 'string' || text.trim() === '') return { error: 'text is required' };
  const trimmed = text.trim();
  if (Array.from(trimmed).length > NOW_NOTE_MAX) return { error: `text may have at most ${NOW_NOTE_MAX} characters` };
  if (NOW_LINE_FORBIDDEN.test(trimmed)) return { error: 'text is one line of plain text, without control characters or direction marks' };
  const end = typeof until === 'string' && ISO_TIME.test(until) && Number.isFinite(Date.parse(until)) ? Date.parse(until) : null;
  if (end === null) return { error: 'until is required, a date and time such as 2026-12-24T18:00:00Z' };
  if (end <= now) return { error: 'until has passed already' };
  if (end > now + NOW_LINE_AHEAD_MS) return { error: `until may be at most ${NOW_LINE_AHEAD_DAYS} days ahead` };
  return { text: trimmed, until: new Date(end).toISOString() };
}

/**
 * The order of entries in one column on a narrow screen (the board's, or a folder's own): those with
 * `phone` by it, then the rest from the top, row by row, as the grid has them. A board nobody ordered
 * on a phone has no `phone` at all and keeps the grid's order; a tile pinned since, without one, comes
 * at the end. Two with the same number stand in the grid's order.
 */
export function phoneOrder<T extends { x: number; y: number; phone?: number }>(entries: readonly T[]): T[] {
  const byPlace = (a: T, b: T) => a.y - b.y || a.x - b.x;
  const numbered = entries.filter((e) => e.phone !== undefined).sort((a, b) => a.phone! - b.phone! || byPlace(a, b));
  return [...numbered, ...entries.filter((e) => e.phone === undefined).sort(byPlace)];
}

/**
 * The board's entries in the day's order (`BoardResponse.arranged`): those its keys name, in its
 * order, then the entries it does not name (pinned since it was sent) in the person's own order
 * (phoneOrder). A key of no entry is passed over. Folders are one entry each; their tiles stay as
 * they are. Only for showing: the entries themselves are not changed.
 */
export function dayOrder<T extends PinnedEntry>(entries: readonly T[], order: readonly string[]): T[] {
  const own = phoneOrder(entries);
  const byKey = new Map<string, T>();
  for (const entry of own) if (!byKey.has(entryKey(entry))) byKey.set(entryKey(entry), entry);
  const first: T[] = [];
  for (const key of order) {
    const entry = byKey.get(key);
    if (entry && !first.includes(entry)) first.push(entry);
  }
  return [...first, ...own.filter((entry) => !first.includes(entry))];
}

/**
 * Where the entries of a wide grid are drawn while the board stands in the day's order: laid out anew
 * from the top left in that order (dayOrder), each at its own size in the highest place its width fits,
 * the leftmost at a tie (compactLayout's rule for what it puts below). Folders are one entry each. Only
 * for drawing: the result is in the entries' own order with the places drawn, the entries are not
 * changed, and an entry drawn where it is at its size is the same object. A collapsed tile (`collapsed`
 * says which) is packed one row high and comes back with `h` 1, so that no room stays free for its
 * page; stackedPlaces then draws it at its bar's height and pulls up what stands below it. `taken` is
 * a rectangle at the top that something else has (a look's `dayColumns`).
 */
export function dayPlaces<T extends PinnedEntry>(entries: readonly T[], order: readonly string[], collapsed: (entry: T) => boolean, taken: { x: number; y: number; w: number; h: number } | null = null): T[] {
  const { highest, put } = stackFromTop();
  if (taken) put(taken.x, taken.w, taken.h, taken.y);
  const drawn = new Map<T, { x: number; y: number; h: number }>();
  for (const entry of dayOrder(entries, order)) {
    const w = Math.min(Math.max(entry.w, 1), GRID_COLUMNS);
    const h = collapsed(entry) ? 1 : Math.max(entry.h, 1);
    const at = highest(w);
    put(at.x, w, h, at.y);
    drawn.set(entry, { ...at, h });
  }
  return entries.map((entry) => {
    const at = drawn.get(entry)!;
    if (at.x === entry.x && at.y === entry.y && at.h === Math.max(entry.h, 1)) return entry;
    return { ...entry, x: at.x, y: at.y, ...(at.h !== Math.max(entry.h, 1) ? { h: at.h } : {}) };
  });
}

/** `phone` of an entry as it is written: kept when it has one. */
function phoneOf(entry: { phone?: number }): { phone?: number } {
  return entry.phone !== undefined ? { phone: entry.phone } : {};
}

/** `collapsed` of a tile as it is written: kept when it has one. */
export function collapsedOf(tile: { collapsed?: boolean }): { collapsed?: boolean } {
  return tile.collapsed !== undefined ? { collapsed: tile.collapsed } : {};
}

/**
 * A length on the wide grid in its own measures, which the page turns into pixels: so many rows
 * (`--row`), gaps between rows (`--board-gap`) and bars (`--bar-row`, a collapsed tile's height).
 */
export interface GridLength {
  rows: number;
  gaps: number;
  bars: number;
}

/** Where an entry of the wide grid is drawn while tiles are collapsed: its top is the largest of the lengths in `top`. */
export interface StackedPlace {
  top: GridLength[];
  height: GridLength;
}

/**
 * Where the entries of a wide grid are drawn while some tiles are collapsed (`collapsed` says which):
 * every entry's top is where the entries above it end. A collapsed tile is as high as its bar, every
 * other entry as high as its rows. An entry with nothing above it in a column asks there for the
 * place its own row begins; below the entry right above it in a column (the lowest of those above
 * that cover it) it asks for that entry's end, one gap, and a full row and gap for each row the person
 * left between the two; its top is the lowest of what its columns ask. So a bar is followed one gap
 * below by what stood under it, also beside an open tile; nothing overlaps, nothing is drawn lower
 * than its own row, a gap a person left stays, and with nothing collapsed every entry is where its
 * rows are. Columns and widths are the entries' own. The lowest of what the columns ask depends on
 * what a row, a gap and a bar measure, so `top` holds every length that can be the lowest (none that
 * is never larger than another in every measure); the page draws the largest. In the layout's order.
 * Only for drawing: the entries are not changed. With `gaps` 'closed' (the day's order, which dayPlaces
 * packed: no row there was left free by a person) an empty row asks for nothing, so every entry
 * follows one gap below what ends lowest above it in its columns, or stands at the top.
 */
export function stackedPlaces<T extends { x: number; y: number; w: number; h: number }>(layout: readonly T[], collapsed: (entry: T) => boolean, gaps: 'kept' | 'closed' = 'kept'): StackedPlace[] {
  const fromTop = layout.map((entry, index) => ({ entry, index })).sort((a, b) => a.entry.y - b.entry.y || a.entry.x - b.entry.x);
  const result = new Array<StackedPlace>(layout.length);
  /** The entries drawn so far, with where they end. */
  const done: { entry: T; bottom: GridLength[] }[] = [];
  for (const { entry, index } of fromTop) {
    const asked: GridLength[] = [];
    for (let column = entry.x; column < entry.x + entry.w; column++) {
      let right: (typeof done)[number] | null = null;
      for (const other of done) {
        const was = other.entry;
        if (column < was.x || column >= was.x + was.w || was.y + was.h > entry.y) continue;
        if (!right || was.y + was.h > right.entry.y + right.entry.h) right = other;
      }
      if (!right) {
        asked.push(gaps === 'kept' ? { rows: entry.y, gaps: entry.y, bars: 0 } : { rows: 0, gaps: 0, bars: 0 });
        continue;
      }
      const between = gaps === 'kept' ? entry.y - (right.entry.y + right.entry.h) : 0;
      for (const end of right.bottom) asked.push({ rows: end.rows + between, gaps: end.gaps + 1 + between, bars: end.bars });
    }
    const top = largest(asked.length > 0 ? asked : [{ rows: entry.y, gaps: entry.y, bars: 0 }]);
    const h = Math.max(entry.h, 1);
    const height = collapsed(entry) ? { rows: 0, gaps: 0, bars: 1 } : { rows: h, gaps: h - 1, bars: 0 };
    result[index] = { top, height };
    done.push({ entry, bottom: top.map((at) => ({ rows: at.rows + height.rows, gaps: at.gaps + height.gaps, bars: at.bars + height.bars })) });
  }
  return result;
}

/** The lengths of `lengths` that can be the largest: once each, without one that another equals or exceeds in every measure. */
function largest(lengths: readonly GridLength[]): GridLength[] {
  const covers = (a: GridLength, b: GridLength) => a.rows >= b.rows && a.gaps >= b.gaps && a.bars >= b.bars;
  const kept: GridLength[] = [];
  for (const length of lengths) {
    if (kept.some((other) => covers(other, length))) continue;
    for (let i = kept.length - 1; i >= 0; i--) if (covers(length, kept[i]!)) kept.splice(i, 1);
    kept.push(length);
  }
  return kept;
}

/** What names an entry among the board's entries: a tile's widget, or `folder:<key>`. */
export function entryKey(entry: PinnedEntry): string {
  return isFolder(entry) ? `folder:${entry.folder}` : entry.widget;
}

/** Whether `widget` is on the board, on its own or in a folder. */
export function hasPinnedWidget(pinned: readonly PinnedEntry[], widget: string): boolean {
  return pinned.some((entry) => (isFolder(entry) ? entry.subTiles.some((sub) => sub.widget === widget) : entry.widget === widget));
}

/** The folder `widget` is in; null for a tile on its own or one not on the board. */
export function folderOf(pinned: readonly PinnedEntry[], widget: string): PinnedFolder | null {
  for (const entry of pinned) if (isFolder(entry) && entry.subTiles.some((sub) => sub.widget === widget)) return entry;
  return null;
}

/** The folder of key `key`; null when the board has none. */
export function folderByKey(pinned: readonly PinnedEntry[], key: string): PinnedFolder | null {
  for (const entry of pinned) if (isFolder(entry) && entry.folder === key) return entry;
  return null;
}

/** A folder's name: its `groupTitle`, else its cover tile's title, else its key. */
export function folderName(folder: PinnedFolder, titleOf: (widget: string) => string | undefined): string {
  return folder.groupTitle?.trim() || (folder.cover !== undefined ? titleOf(folder.cover) : undefined) || folder.folder;
}

/**
 * A folder's tiles in the order a person reads them: its cover tile first, then the rest by row, then
 * column, of its own grid.
 */
export function folderTiles(folder: PinnedFolder): PinnedTile[] {
  const byPlace = (a: PinnedTile, b: PinnedTile) => a.y - b.y || a.x - b.x;
  const sorted = [...folder.subTiles].sort(byPlace);
  const cover = sorted.find((t) => t.widget === folder.cover);
  return cover ? [cover, ...sorted.filter((t) => t !== cover)] : sorted;
}

/** An entry as it is written: a tile's five fields, its `phone` and `collapsed`; a folder's key, name, cover, place, `phone` and tiles. */
export function normalizePinnedEntry(entry: PinnedEntry): PinnedEntry {
  if (!isFolder(entry)) return { widget: entry.widget, x: entry.x, y: entry.y, w: entry.w, h: entry.h, ...phoneOf(entry), ...collapsedOf(entry) };
  const title = entry.groupTitle?.trim();
  const subTiles = entry.subTiles.map((sub) => ({ widget: sub.widget, x: sub.x, y: sub.y, w: sub.w, h: sub.h, ...phoneOf(sub), ...collapsedOf(sub) }));
  const cover = entry.cover !== undefined && subTiles.some((t) => t.widget === entry.cover) ? entry.cover : undefined;
  return {
    folder: entry.folder,
    ...(title ? { groupTitle: title } : {}),
    ...(cover !== undefined ? { cover } : {}),
    x: entry.x,
    y: entry.y,
    w: entry.w,
    h: entry.h,
    ...phoneOf(entry),
    subTiles,
  };
}

/**
 * How many tiles a `pinned` list holds, every folder's tiles included, valid or not: what is counted
 * before any tile is looked at. The caller has refused a list of more than BOARD_MAX_WIDGETS entries
 * already, so this takes at most that many steps, whatever the lists of tiles hold.
 */
export function countTiles(pinned: readonly unknown[]): number {
  let count = pinned.length;
  for (const entry of pinned) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    // A folder is no tile of its own: its tiles count in its place.
    const subs = (entry as { subTiles?: unknown }).subTiles;
    if (Array.isArray(subs)) count += subs.length - ('folder' in entry ? 1 : 0);
  }
  return count;
}

/**
 * The page's order when it has none of its own: the board's entries from the top, row by row, a
 * folder's tiles in a row where the folder stands, its cover tile first (folderTiles). The page has
 * no folders: there a tile of a folder is a tile of its own, at its own size, put where its folder is
 * (moved left as far as it must to fit). Five fields each; the order of the result is the order to lay
 * out in (compactLayout with `sorted`), never to be sorted again.
 */
export function boardOrderForPage(pinned: readonly PinnedEntry[]): PinnedTile[] {
  const byPlace = <T extends { x: number; y: number }>(a: T, b: T) => a.y - b.y || a.x - b.x;
  const out: PinnedTile[] = [];
  for (const entry of [...pinned].sort(byPlace)) {
    if (!isFolder(entry)) {
      out.push({ widget: entry.widget, x: entry.x, y: entry.y, w: entry.w, h: entry.h });
      continue;
    }
    for (const sub of folderTiles(entry)) {
      const w = Math.min(Math.max(sub.w, 1), GRID_COLUMNS);
      out.push({ widget: sub.widget, x: Math.min(entry.x, GRID_COLUMNS - w), y: entry.y, w, h: sub.h });
    }
  }
  return out;
}

/**
 * Tiles put into the grid from the top, one after another, each as far up as it goes: the height of
 * each of the 12 columns is all it needs, because each tile is put below what was placed in its
 * columns before it, so that no two ever overlap, whatever the input. Valid input never overlaps, so
 * where a tile is put is where moving it up one row at a time would stop. The tile's columns are
 * kept inside the grid and it is at least 1 by 1.
 */
function stackFromTop() {
  const heights = new Array<number>(GRID_COLUMNS).fill(0);
  const top = (x: number, w: number): number => {
    let y = 0;
    for (let column = x; column < x + w; column++) y = Math.max(y, heights[column] ?? 0);
    return y;
  };
  const put = (x: number, w: number, h: number, y: number): void => {
    for (let column = x; column < x + w; column++) heights[column] = y + h;
  };
  /** The highest place a tile `w` columns wide fits on top of what is there, the leftmost at a tie. */
  const highest = (w: number): { x: number; y: number } => {
    let best = { x: 0, y: Number.POSITIVE_INFINITY };
    for (let x = 0; x + w <= GRID_COLUMNS; x++) {
      const y = top(x, w);
      if (y < best.y) best = { x, y };
    }
    return best;
  };
  /** Where the tile goes, with its columns and height as the grid takes them, and it is put there. */
  const moveUp = (entry: { x: number; w: number; h: number }): { x: number; y: number; w: number; h: number } => {
    const x = Math.min(Math.max(entry.x, 0), GRID_COLUMNS - 1);
    const w = Math.min(Math.max(entry.w, 1), GRID_COLUMNS - x);
    const h = Math.max(entry.h, 1);
    const y = top(x, w);
    put(x, w, h, y);
    return { x, y, w, h };
  };
  return { highest, put, moveUp };
}

/**
 * The layout with every tile moved up as far as it goes without overlapping another: from the top
 * (row, then column), each tile goes up until it meets the grid's top or a tile above it. Only `y`
 * changes: each entry keeps its columns, its size and every other field (a folder's tiles and name),
 * and the list keeps its order. An entry that does not move is the same object.
 */
export function closeGaps<T extends { x: number; y: number; w: number; h: number }>(layout: readonly T[]): T[] {
  const stack = stackFromTop();
  const result = [...layout];
  const fromTop = layout.map((entry, index) => ({ entry, index })).sort((a, b) => a.entry.y - b.entry.y || a.entry.x - b.entry.x);
  for (const { entry, index } of fromTop) {
    const { y } = stack.moveUp(entry);
    if (y !== entry.y) result[index] = { ...entry, y };
  }
  return result;
}

/**
 * The owner's order with only the tiles in `keep`, moved up: each tile, from the top, goes as far
 * up as it can without overlapping the ones above it (stackFromTop). Visible widgets that the order
 * leaves out follow below it, at their own size, each in the lowest place on top of what is there,
 * leftmost first. With `sorted` the order is taken as it is given (boardOrderForPage's); without, it
 * is sorted by row, then column, first. Five fields each.
 */
export function compactLayout(
  order: readonly PinnedTile[],
  keep: ReadonlySet<string>,
  extra: readonly { widget: string; w: number; h: number }[] = [],
  sorted = false,
): PinnedTile[] {
  const { highest, put, moveUp } = stackFromTop();
  const place = (widget: string, x: number, w: number, h: number, y: number): PinnedTile => {
    put(x, w, h, y);
    return { widget, x, y, w, h };
  };
  const placed: PinnedTile[] = [];
  const kept = order.filter((e) => keep.has(e.widget));
  if (!sorted) kept.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const entry of kept) placed.push({ widget: entry.widget, ...moveUp(entry) });
  for (const item of extra) {
    const w = Math.min(Math.max(item.w, 1), GRID_COLUMNS);
    const { x, y } = highest(w);
    placed.push(place(item.widget, x, w, Math.max(item.h, 1), y));
  }
  return placed;
}

/** The title of a board that names none; the page shows it in the reader's language. */
export const DEFAULT_BOARD_TITLE = 'My board';

export interface BoardFile {
  version: 1;
  title: string;
  now: NowEntry[];
  pinned: PinnedEntry[];
  /**
   * The page's own arrangement, when the owner gave it one: the owner's own
   * widgets only. It never decides who sees a widget; the audiences do.
   */
  page?: { pinned: PinnedTile[] };
}

type ThemeMode = 'auto' | 'light' | 'dark';
export type ThemeFont = 'atelier' | 'system' | 'serif' | 'mono' | 'rounded';
export type ThemeDensity = 'comfortable' | 'compact';
export type ThemeToday = 'headline' | 'card';
export type ThemeChat = 'bar' | 'float';
/** What the free places of a look with a pattern show in the place of the one from the board's name; `none`: plain tiles. */
export const THEME_PATTERNS = ['arches', 'leaves', 'diamonds', 'checks', 'none'] as const;
export type ThemePattern = (typeof THEME_PATTERNS)[number];

/** Style presets, in the order the Look settings offer them, every one of them. */
export const THEME_STYLES = ['day', 'glaze', 'leaf', 'lines', 'terminal', 'calm', 'atelier', 'clean', 'paper', 'contrast', 'soft', 'neon'] as const;
export type ThemeStyle = (typeof THEME_STYLES)[number];
/**
 * Ready-made variants of a look: its colours, accent, corners, font and shadow in another way, each of
 * them a fixed preset (theme.ts, STYLE_VARIANTS says which look has which). The six of `day` have the
 * names of the styles from before it, whose presets they are.
 */
export const THEME_VARIANTS = ['calm', 'atelier', 'clean', 'paper', 'soft', 'neon', 'mint', 'butter', 'sky', 'stone', 'green', 'amber', 'blue'] as const;
export type ThemeVariant = (typeof THEME_VARIANTS)[number];
/** Colour plates: a fixed list of palettes for light and dark, never free colours. */
export const THEME_PALETTES = ['travertine', 'alabaster', 'linen', 'sage', 'slate', 'clay'] as const;
export type ThemePalette = (typeof THEME_PALETTES)[number];
export const THEME_FONTS: readonly ThemeFont[] = ['atelier', 'system', 'serif', 'mono', 'rounded'];
export const THEME_FONT_SIZES = ['small', 'medium', 'large', 'xlarge'] as const;
export type ThemeFontSize = (typeof THEME_FONT_SIZES)[number];
/** Background gradients, drawn with CSS only. */
export const GRADIENT_PRESETS = ['travertine', 'terracotta', 'moss', 'mist', 'ember', 'meadow', 'dusk', 'aurora'] as const;
export type GradientPreset = (typeof GRADIENT_PRESETS)[number];

export const BACKGROUND_DIM_MAX = 0.7;
export const BACKGROUND_BLUR_MAX = 24;
export const TILE_OPACITY_MIN = 0.6;

/** What is behind the tiles. `dim` (0 to 0.7) and `blur` (0 to 24 px) are optional. */
export type ThemeBackground =
  | { kind: 'none' }
  | { kind: 'gradient'; preset: GradientPreset; dim?: number; blur?: number }
  | { kind: 'image'; dim?: number; blur?: number };

/**
 * theme.json, as validated. `variant`, `palette`, `accent`, `radius` and `font`
 * are left out when the file does not set them: the style's own value applies then, and an explicit
 * one wins over it. So are `today` and `chat`, which only some looks let the person choose (looks.ts,
 * `adjusts`); in the others they say nothing.
 */
export interface ThemeFile {
  version: 1;
  mode: ThemeMode;
  style: ThemeStyle;
  /** One of the style's own ready-made variants. */
  variant?: ThemeVariant;
  /** Today as the board's headline, or on a card above the tiles. */
  today?: ThemeToday;
  /** The button of the chat in the top bar, or floating at the foot of the screen. */
  chat?: ThemeChat;
  /** Another pattern than the one from the board's name, or none, in a look that has one (looks.ts, `mosaic`). */
  pattern?: ThemePattern;
  palette?: ThemePalette;
  accent?: string;
  radius?: number;
  font?: ThemeFont;
  fontSize: ThemeFontSize;
  density: ThemeDensity;
  background: ThemeBackground;
  /** 0.6 to 1: how solid tiles are over a background. */
  tileOpacity: number;
}

interface WidgetSize {
  w: number;
  h: number;
}

/** A tile's `takes` has at most this many characters. */
export const TAKES_MAX = 160;

export interface WidgetManifest {
  version: 1;
  title: string;
  description?: string;
  /**
   * What the assistant can put into the tile from a file, a picture or a mail, one line of at most
   * TAKES_MAX characters, such as "A photo of a meter, or the reading as a number"; `bin/board widgets`
   * prints it for the assistant. Only the tile's owner gets it.
   */
  takes?: string;
  /**
   * The tile's own reader of a file, a script in its folder that reads some kinds of file without AI
   * (rules/intake.ts). Only the owner's own board gets it.
   */
  intake?: Intake;
  size: WidgetSize;
  dataVersion: number;
  /** `secrets`: the names the script gets; left out when it declares none. */
  /**
   * `whileAsleep`: outside its window the script also runs while nobody looks, waking a sleeping
   * workspace for it; left out when false. `window`: hours of the day in which it runs at the window's
   * own interval, also while the workspace would sleep (rules/refresh-window.ts).
   */
  refresh?: { command: string; every: string; secrets?: string[]; whileAsleep?: true; window?: RefreshWindow };
  /** A script that connects a service, started only from the page. */
  connect?: WidgetConnect;
  /**
   * An embed tile: a page of another site in a frame, with no document of its
   * own; or a site of the account: `sites/<site>/` of the workspace, served by the hub; or `memory`:
   * what the account's assistant knows, which the page draws for its owner and nobody else.
   */
  kind?: Exclude<TileKind, 'widget'>;
  /** For an embed: the https address it shows. */
  embed?: { url: string };
  /** For a site: the name of its folder under `sites/`. */
  site?: string;
  /**
   * Named queries of the workspace's database: the widget asks for one by
   * name with `board.query`, never with SQL. Only the owner's own board gets them in the manifest.
   */
  queries?: Record<string, WidgetQuery>;
  /** Long scripts the user starts. Only the owner's own board gets them. */
  jobs?: Record<string, WidgetJob>;
  /**
   * The steps that set the tile up (setup.ts): each starts its connect script, one of its jobs or the
   * field of one of its secrets. Only the owner's own board gets them.
   */
  setup?: WidgetSetupStep[];
  /** A copy taken from the library or the gallery: where it came from. */
  from?: WidgetFrom;
  /**
   * A widget a source published from outside: `"from": { "source", "version" }`
   * in its widget.json, read into this field. Only the owner's own board gets it (shares.ts, viewerManifest).
   */
  published?: PublishedFrom;
  /** The project this widget wraps, by its name in the workspace. */
  project?: string;
  /**
   * The tile is made to know the people it is shared with. Only the
   * manifest's word: it makes the share dialog offer the switch, and switches nothing on by itself.
   */
  people?: true;
  /**
   * Its refresh script runs at a connector of the account, never in the workspace:
   * `"runsAt": "<connector>"` and `"reaches": [{ "name", "label" }]` in its widget.json. `refused`:
   * the tile declares something a connector does not run (a database, the file space, a project,
   * a connect script, jobs); a problem of the widget says what, and `refusedFor` names the codes of
   * those problems (`problem.runs_at_database`, ...). Only the owner's own board gets it.
   */
  runsAt?: { connector: string; reaches: WidgetReach[]; refused?: true; refusedFor?: string[] };
  /**
   * The tile's words in English and in German, for a tile that holds both languages (one for the
   * library or the gallery): `"en"` and `"de"` in its widget.json, each field left out where the
   * tile's own stands for it. A viewer's manifest keeps `title` and `description` of them.
   */
  en?: ManifestWords;
  de?: ManifestWords;
}

/** `"en"` or `"de"` of a widget.json: the title, description, connect button's title and set-up steps' titles in that language. */
export interface ManifestWords {
  title?: string;
  description?: string;
  connect?: string;
  /** A title for a step of `setup`, by its id. */
  steps?: Record<string, string>;
}

/**
 * The name of a tile for a person who reads `lang`: its title in that language where its
 * widget.json gives one, else its title. Wherever a tile is named to a person, it is named so.
 */
export function manifestTitle(manifest: Pick<WidgetManifest, 'title' | 'en' | 'de'>, lang: Language): string {
  return manifest[lang]?.title ?? manifest.title;
}

/** The connect button's title for a person who reads `lang`, as manifestTitle: from `en`/`de` where given, else `connect.title`. */
export function manifestConnect(manifest: Pick<WidgetManifest, 'connect' | 'en' | 'de'>, lang: Language): string | undefined {
  return manifest.connect && (manifest[lang]?.connect ?? manifest.connect.title);
}

/** A set-up step's title for a person who reads `lang`, as manifestTitle: from `en`/`de`'s `steps` where given, else the step's own. */
export function manifestStep(manifest: Pick<WidgetManifest, 'en' | 'de'>, step: { id: string; title: string }, lang: Language): string {
  return manifest[lang]?.steps?.[step.id] ?? step.title;
}

/** A place in the home network a tile at a connector wants to reach; the person gives its address. */
export interface WidgetReach {
  /** `^[a-z][a-z0-9_]{0,23}$`; the script reads the address from BOARD_REACH_<NAME>. */
  name: string;
  /** What the person is asked for, as text: at most 80 characters. */
  label: string;
}

/** A connector's name, which `runsAt` names. */
export const CONNECTOR_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** A place's name in `reaches`. */
export const REACH_NAME_PATTERN = /^[a-z][a-z0-9_]{0,23}$/;
/** At most this many places in one tile's `reaches`. */
export const MAX_REACHES = 8;
/** At most this many characters of a place's label. */
export const REACH_LABEL_MAX = 80;

/** The image's users for projects, and so the most projects a workspace holds. */
export const PROJECT_SLOTS = 4;
/** The most characters of a gallery's project's purpose, in each language (project.json `purpose`). */
export const GALLERY_PROJECT_PURPOSE_MAX = 300;

/** Why `name` cannot be a project's name; null when it can. */
export function projectNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !PROJECT_NAME_PATTERN.test(name)) {
    return 'a project name is lower-case letters, digits and _, starting with a letter, at most 32 characters';
  }
  if (projectNameReserved(name)) return `"${name}" is reserved and cannot be a project's name`;
  return null;
}

/**
 * What the runner follows (GET /api/workspace/projects): what the person agreed to. A project is a
 * repository at a commit, or packages from PyPI named by a lock; `source` says which.
 */
export type ProjectRecordForRunner = RepositoryRecordForRunner | PackagesRecordForRunner;

interface RepositoryRecordForRunner {
  source: 'repository';
  name: string;
  url: string;
  commit: string;
  hosts: string[];
  fetchSecret: { name: string; host: string } | null;
  purpose: string;
}

/** Everything that sets the same project up in a workspace: the lock, its main package, the hosts, the purpose. */
interface PackagesRecordForRunner {
  source: 'packages';
  name: string;
  /** The main package, as the lock names it: whose commands are the project's. */
  package: string;
  /** The lock's text: `name==version --hash=sha256:…` on every line. */
  lock: string;
  /** The sha256 of the lock's text (hex): what the runner and its helper check it against. */
  lockSha256: string;
  hosts: string[];
  purpose: string;
}

/** A project's licence as the repository states it. */
export interface ProjectLicence {
  file?: string;
  line?: string;
  spdx?: string;
}

/** A package and its exact version, as the hub read them from a lock. */
export interface PackageVersion {
  name: string;
  version: string;
}

/** What the page shows of a project's state, for both kinds. */
interface ProjectStateView {
  agreedAt: string;
  state: 'ready' | 'fetching' | 'building' | 'failed' | 'missing';
  env: 'python' | 'node' | null;
  /** The runner's own sentence about its state. */
  message: string | null;
  /** What the page needs to know of its settings without reading them (their part opens with the GET). */
  settings: ProjectSettingsSummary;
}

/**
 * A project's settings in the list of projects: whether its contract declares any (`state` as in
 * ProjectSettingsResponse), how many, the required ones without a value, and when the person first
 * saved them. A tile's `settings` step is done when `missing` is empty and `savedAt` is set.
 */
export interface ProjectSettingsSummary {
  state: ProjectSettingsResponse['state'];
  count: number;
  missing: string[];
  savedAt: string | null;
  /** What a builder's or an assistant's run proposes and waits for the person's press. */
  proposals: ProjectSettingProposal[];
}

/**
 * A value a builder's or an assistant's run proposed for one setting, waiting for the person: [Set]
 * or [Not now]. `value` and `current` are as the environment has them (`""`: not set); `value` is an
 * agent's text, possibly from a page it read, and is shown as text only.
 */
export interface ProjectSettingProposal {
  id: string;
  project: string;
  /** How a person reads the project: its main package's name. */
  projectTitle: string;
  /** The setting's entry as the package declares it now. */
  setting: DeclaredSetting;
  value: string;
  /** What the project's programs get for it now. */
  current: string;
  by: 'builder' | 'assistant';
  /** The run that proposed it, under whose answer the card stands. */
  run: string | null;
  at: string;
}

/** A project as the page shows it. */
export type ProjectView = RepositoryProjectView | PackagesProjectView;

interface RepositoryProjectView extends RepositoryRecordForRunner, ProjectStateView {
  licence: ProjectLicence | null;
  committedAt: string | null;
  /** The commit the runner last reported the checkout at. */
  stateCommit: string | null;
}

/** Packages from PyPI as the page shows them: what the hub read from the lock itself, never the lock's hashes. */
interface PackagesProjectView extends ProjectStateView {
  source: 'packages';
  name: string;
  package: string;
  /** The main package's version in the lock. */
  version: string;
  /** Every package of the lock, the main one among them. */
  packages: PackageVersion[];
  lockSha256: string;
  hosts: string[];
  purpose: string;
  /** The sha256 of the lock the runner last reported its environment built from. */
  stateLock: string | null;
  /** Who offered the tile whose take made it (their display name then, the server's name once their account is deleted); null for a project the builder asked for. */
  offeredBy: string | null;
}

interface RequestViewBase {
  id: string;
  kind: 'add' | 'update';
  name: string;
  hosts: string[];
  /** The hosts of the record now (what an update changes). */
  currentHosts: string[];
  purpose: string;
  /** The hub's word: this request replaced one of the same project that waited. */
  replaced?: boolean;
  /** A request the hub made when the person took a tile of the library: the entry, its title and who offered it (the server's name once their account is deleted). */
  take?: { entry: string; title: string; by: string };
  status: 'pending' | 'applying' | 'applied' | 'declined' | 'failed' | 'expired';
  message: string | null;
  requestedAt: string;
}

/** A request the page shows: what the runner fetched and checked, and the person's answer. */
export type ProjectRequestView = RepositoryRequestView | PackagesRequestView;

export interface RepositoryRequestView extends RequestViewBase {
  source: 'repository';
  url: string;
  commit: string;
  fromCommit: string | null;
  /** How the builder named it: `commit`, or `tag <name>`. */
  how?: string;
  fetchSecret?: { name: string; host: string } | null;
  committedAt?: string;
  licence?: ProjectLicence | null;
  bytes?: number;
  fileCount?: number;
  locks?: string[];
  /** Whether every pinned package carries a hash. */
  hashed?: boolean;
  /** An update: whether the new commit continues the current one. */
  history?: 'continues' | 'rewritten' | 'unknown' | 'gone';
  commits?: number | null;
  subjects?: Array<{ commit: string; subject: string }>;
  subjectsMore?: number;
  changed?: Array<{ path: string; added: number | null; removed: number | null }>;
  changedMore?: number;
  lockFiles?: string[];
  lockDiff?: string | null;
  lockDiffBytes?: number;
  lockDiffCut?: boolean;
}

/** What changes between two locks, as the hub compared them. */
export interface PackageChanges {
  added: PackageVersion[];
  removed: PackageVersion[];
  changed: Array<{ name: string; from: string; to: string }>;
}

/** A request about packages: everything on it the hub read from the lock itself. */
export interface PackagesRequestView extends RequestViewBase {
  source: 'packages';
  package: string;
  version: string;
  packages: PackageVersion[];
  lockSha256: string;
  fromLockSha256: string | null;
  /** An update: what changes from the record's lock to this one. */
  changes?: PackageChanges;
}

/** `GET /api/projects` */
export interface ProjectsResponse {
  projects: ProjectView[];
  requests: ProjectRequestView[];
  slots: number;
  workspace: WorkspaceStatus;
}

/** How a project's setting got its value last: the person, a proposal the person set, or an update of the package that sent it back to its default. */
export type ProjectSettingHow = 'person' | 'proposal:builder' | 'proposal:assistant' | 'reset';

/** One setting of a project, as its package's contract declares it, with what programs get for it. */
export interface ProjectSettingView extends DeclaredSetting {
  /** No default: a program of the project does not start until the person sets it. */
  required: boolean;
  /** What a program gets, as the environment has it: `""` is not set. */
  value: string;
  /** Where it comes from: the person, the contract's default, or the account (a time zone, a language); null: required and not set. */
  from: 'person' | 'default' | 'account' | null;
  /** Its last change that was not the default from the start: when, how, and for `reset` the package and version that changed it. */
  change: { how: ProjectSettingHow; at: string; package?: string } | null;
}

/** `GET /api/projects/:name/settings`, and the answer to a PUT. */
export interface ProjectSettingsResponse {
  project: string;
  /**
   * `declared`: its contract declares settings (the list may be empty); `none`: a package without a
   * contract, or one that declares none; `refused`: its contract, or its settings, break the rules
   * (`problem` says why), so none count; `not_read`: the workspace has not read it yet (after an add or
   * an update); `repository`: a repository, whose contract is not read.
   */
  state: 'declared' | 'none' | 'refused' | 'not_read' | 'repository';
  problem: string | null;
  /** The main package and its version, such as `loanshelf 1.4.0`; null for a repository. */
  package: string | null;
  settings: ProjectSettingView[];
  /** The required settings that have no value: the project's programs do not start. */
  missing: string[];
  /** The proposals that wait, in the order of the settings. */
  proposals: ProjectSettingProposal[];
  /** When the person first saved the settings; null while never. */
  savedAt: string | null;
  /** The account's time zone and language, which a `time_zone` and a `language` setting always get. */
  account: { timeZone: string; language: Language };
}

/**
 * `PUT /api/projects/:name/settings`: the values to set, by the setting's name; `null` sends one back
 * to its default. Settings not named keep their values. All are checked first: one refused, none is
 * kept (400 `invalid_settings`, with a sentence under each refused name in `error.fields`).
 */
export interface ProjectSettingsBody {
  values: Record<string, string | number | boolean | string[] | null>;
}

/** `from` in a published widget's widget.json or a published site's site.json. */
export interface PublishedFrom {
  source: string;
  version: string;
}

/**
 * `from` in widget.json: the entry, starter or idea a copy was taken from, its version, and the name
 * of who offered it. With `hash` it is the tile's record of its source, which a take writes and an
 * update renews: only a tile with one learns of a newer version.
 */
export interface WidgetFrom {
  entry: string;
  version: number;
  by: string;
  /** An idea of a gallery taken with the gallery's project of packages: that project's version. */
  project?: number;
  /** A starter taken while starters were taken in one language: that language. No take writes it now, and nothing reads it; it is accepted because people's files hold it. */
  lang?: Language;
  /** The hash of the files as they were taken (rules/taken.ts, takenHash). */
  hash?: string;
}

/** `connect` in widget.json. `title` is the button's text, such as "Connect Strava". */
export interface WidgetConnect {
  command: string;
  title: string;
  secrets?: string[];
}

// --- secrets (server mode) --------------------------------------------------------------------

/** A secret's name: 2 to 64 capital letters, digits and underscores, starting with a letter. */
export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Names a secret may not start with, so that it can never replace a login or change how a tool runs. */
export const SECRET_RESERVED_PREFIXES: readonly string[] = ['BOARD_', 'CLAUDE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CURSOR_', 'GROK_', 'XAI_', 'GEMINI_', 'GOOGLE_', 'AGY_', 'NODE_', 'NPM_', 'GIT_', 'LD_', 'DYLD_'];
/** Names a secret may not have. */
export const SECRET_RESERVED_NAMES: readonly string[] = ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'LANG'];
/** At most this many secrets per workspace. */
export const MAX_SECRETS = 50;
/** A value has at most 8 KB of UTF-8; encrypted, with its 16-byte tag, at most this plus 16. */
export const SECRET_VALUE_MAX_BYTES = 8 * 1024;

/** Why `name` cannot be a secret's name, as one sentence; null when it can. */
export function secretNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !SECRET_NAME_PATTERN.test(name)) {
    return 'A secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.';
  }
  const prefix = SECRET_RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return `A secret name may not start with ${prefix}: such a name could change how the workspace's tools run.`;
  if (SECRET_RESERVED_NAMES.includes(name)) return `${name} cannot be the name of a secret: it would change how the workspace's tools run.`;
  return null;
}

export function isSecretName(name: unknown): name is string {
  return secretNameProblem(name) === null;
}

/** One secret that is set, as the page sees it: never its value. */
interface SecretInfo {
  name: string;
  updatedAt: string;
  /** The widgets in the draft that declare it. */
  usedBy: string[];
}

/** A name that widgets declare and that is not set. */
export interface WantedSecret {
  name: string;
  widgets: string[];
}

/**
 * Why the workspace cannot keep secrets:
 * `not_protected`, its runner did not report that it runs with separate users;
 * `not_reported`, its runner has not said anything about secrets since the hub started.
 */
export type SecretsUnavailable = 'not_protected' | 'not_reported';

/** `GET /api/secrets` */
export interface SecretsResponse {
  available: boolean;
  /** Null while `available` is true. */
  reason: SecretsUnavailable | null;
  secrets: SecretInfo[];
  wanted: WantedSecret[];
  /** The runner's key, made when it started; null while it is offline or has not reported. */
  publicKey: PublicJwk | null;
  workspace: WorkspaceStatus;
}

/** `GET /api/workspace/secrets`: names only, so that the builder knows what exists. */
export interface WorkspaceSecretsResponse {
  available: boolean;
  secrets: { name: string }[];
  wanted: WantedSecret[];
  /** The names each connector holds and still wants, for the tiles that run there. */
  connectors: { name: string; secrets: { name: string }[]; wanted: WantedSecret[] }[];
}

// --- the mailbox (server mode, MAILBOXES) ----------------------------------------------------

/** A server's name as a mailbox takes it (the page checks it before it sends). */
export { MAIL_SERVER_PATTERN } from '@tilee/rules/mail';

/** The mailbox as the hub keeps it: never the user name or the password. */
export interface MailboxInfo {
  server: string;
  /** When the runner took it. */
  setAt: string;
  /** The server refused the user name or the password at the last "Test" or at an agent's use. */
  refused: boolean;
}

/** `GET /api/mailbox` */
export interface MailboxResponse {
  /** The workspace may be given a mailbox: it runs with separate users (as for secrets). */
  available: boolean;
  /** Null while `available` is true. */
  reason: SecretsUnavailable | null;
  mailbox: MailboxInfo | null;
  /** The runner's key, made when it started; null while it is offline or has not reported. */
  publicKey: PublicJwk | null;
  workspace: WorkspaceStatus;
}

/** What `PUT /api/mailbox`, `POST /api/mailbox/test` and `DELETE /api/mailbox` answer: the runner's word, and the mailbox as kept now. */
export interface MailboxAnswer {
  ok: boolean;
  /** The runner's sentence (empty for a plain yes), with its code when it gave one. */
  message: string;
  messageSaid?: Said;
  mailbox: MailboxInfo | null;
}

// --- connectors (server mode) -----------------------------------------------------------------

/**
 * Where a tile that runs at a connector stands, for the board and the connector's settings:
 * - `no_connector`: the account has no connector of the name its `runsAt` gives;
 * - `refused`: the tile declares what a connector does not run, or the connector holds as many
 *   tiles as it may already (a problem of the board says which);
 * - `no_files`: the workspace has not sent the tile's files yet;
 * - `waits`: the person has not said yes to these files;
 * - `changed`: the person said yes to other files, which no longer run;
 * - `approved`: the person said yes to exactly these files.
 */
export type TileRunState = 'no_connector' | 'refused' | 'no_files' | 'waits' | 'changed' | 'approved';

/**
 * Why a tile is `refused`, as a problem of the board says it: the hub's sentence and its code
 * (`problem.runs_at_database`, `problem.connector_too_many`, `problem.connector_page_account`, or
 * several joined). Only with the state `refused`.
 */
export interface TileRunReason {
  message: string;
  messageSaid?: Said;
}

/** `WidgetInfo.runsAt`: the owner's own board only. */
export interface TileRunInfo {
  /** The name `runsAt` gives. */
  connector: string;
  /** The account's connector of that name; null when it has none. */
  connectorId: string | null;
  /** Whether that connector is connected now. */
  online: boolean;
  state: TileRunState;
  /** Why, with the state `refused`. */
  reason?: TileRunReason;
}

/** One connector as `GET /api/connectors` lists it. */
export interface ConnectorInfo {
  id: string;
  name: string;
  createdAt: string;
  /** Whether it has a token: a new password ends it, and a new one is made in its settings. */
  hasToken: boolean;
  /** When its token was first used; null before. */
  firstUsedAt: string | null;
  online: boolean;
  /** Since when it is connected; null while it is not. */
  since: string | null;
  /** When it was last heard from; null when never. */
  lastSeen: string | null;
  /** The tiles whose published widget.json names it, by name. */
  tiles: ConnectorTile[];
  /** The names and times of its secrets (never a value), and what its tiles still want. */
  secrets: { name: string; updatedAt: string; usedBy: string[] }[];
  wanted: WantedSecret[];
  /** The connector's key for a secret's value; null while it is not connected or has not reported. */
  publicKey: PublicJwk | null;
}

export interface ConnectorTile {
  widget: string;
  title: string;
  state: TileRunState;
  /** Why, with the state `refused`. */
  reason?: TileRunReason;
}

/** `GET /api/connectors` */
export interface ConnectorsResponse {
  connectors: ConnectorInfo[];
  /** At most this many connectors per account. */
  max: number;
  /** At most this many tiles per connector. */
  maxTiles: number;
  /** Null when the account may have connectors; otherwise why not (`hub_board`: its board lives on the hub, with no scripts). */
  unavailable: 'hub_board' | null;
}

/** `POST /api/connectors` and `POST /api/connectors/:id/token`: the token, shown once. */
export interface ConnectorTokenResponse {
  id: string;
  name: string;
  token: string;
  hubUrl: string;
  createdAt: string;
}

/** One file of a tile's files for a connector, as the yes card shows it. */
interface TileRunFile {
  /** Relative to the tile's folder. */
  path: string;
  bytes: number;
  exec: boolean;
  /** The text, when the file is UTF-8 text; null for other bytes. */
  text: string | null;
}

/** `GET /api/connectors/:id/tiles/:widget`: everything the person says yes to. */
export interface TileRunResponse {
  widget: string;
  title: string;
  state: TileRunState;
  /** Why, with the state `refused`. */
  reason?: TileRunReason;
  /** The files the connector would run, and their digest; null before the workspace sent them. */
  digest: string | null;
  commit: string | null;
  files: TileRunFile[];
  refresh: { command: string; every: string; secrets: string[] } | null;
  /** The places the tile declares; the person gives each one's address. */
  reaches: WidgetReach[];
  /** The person's last yes: to which files, with which addresses, when; null without one. */
  approved: { digest: string; reaches: Record<string, string>; at: string } | null;
}

// --- connecting a service (server mode) -------------------------------------------------------

/** One step of a connect script, as the runner reports it. */
export type ConnectStep =
  | { step: 'link'; url: string; note: string | null }
  | { step: 'need-code'; publicKey: PublicJwk; label: string | null }
  | { step: 'done'; ok: boolean; message: string; messageSaid?: Said };

/** The `connect` event: a step, for the user's shell. */
export type ConnectEvent = ConnectStep & { connect: string; widget: string };

/** The user's connection in progress, so that a reloaded page can show it again, or cancel it. */
export interface ConnectInfo {
  id: string;
  widget: string;
  startedAt: string;
  /** The latest step the runner reported; null before the first. */
  step: ConnectStep | null;
}

/** `GET /api/connects` */
export interface ConnectsResponse {
  connect: ConnectInfo | null;
}

// --- push addresses (server mode) -------------------------------------------------------------

interface PushAddressInfo {
  url: string;
  createdAt: string;
  lastUsed: string | null;
}

/** `GET /api/push-addresses` */
export interface PushAddressesResponse {
  widgets: Record<string, PushAddressInfo>;
}

/** What the shell needs to show an embed tile. */
export interface EmbedInfo {
  /** The https address the frame shows. */
  url: string;
  /** Its host as an allowed host names it: `host`, or `host:port` for a port other than 443. */
  host: string;
  /** Whether the widget's owner allowed that host. Until then the tile waits for their consent. */
  allowed: boolean;
}

/** `local`: one user and a watched folder. `server`: accounts and uploaded snapshots. */
export type HubMode = 'local' | 'server';

/** The two snapshots the hub keeps per user in server mode. */
export type BoardView = 'draft' | 'published';
export const BOARD_VIEWS: readonly BoardView[] = ['draft', 'published'];

/** A script that failed at its last run and those before it: how many in a row, and when the first of them started. */
export interface RefreshFailing {
  times: number;
  since: string;
}

/** State of a widget's refresh script, as the runner reports it. */
export interface RefreshStatus {
  /** Whether the last run succeeded; null when the script has not run yet. */
  ok: boolean | null;
  lastRun: string | null;
  lastSuccess: string | null;
  nextRun: string | null;
  /** The end of the script's error output when it failed, otherwise empty. */
  message: string;
  /** The code of `message` when it is the runner's own sentence, not the script's output. */
  messageSaid?: Said;
  /** Declared secrets that were not set for the last run; left out when none. */
  missingSecrets?: string[];
  /** When the script last ended its refresh window for the day (`bin/board window end`); left out when never. */
  windowEnded?: string;
  /** Only while `ok` is false, and only from a runner or connector that counts (an older one does not). */
  failing?: RefreshFailing;
  /** The script runs again, or is about to, because the person entered a secret it declares; left out otherwise. */
  retrying?: boolean;
}

export interface WorkspaceStatus {
  /** A runner holds the trigger stream open right now. */
  online: boolean;
  /** When the runner was last heard from; null when it never connected. */
  lastSeen: string | null;
  /** Only on a server that has sleeping (a provisioner); left out otherwise. */
  sleep?: WorkspaceSleep;
  /**
   * The workspace runs on its person's own computer (compose.workspace.yaml),
   * not on the server; left out for a workspace the server runs. Such a workspace never sleeps.
   */
  ownMachine?: true;
}

/** The states of a workspace that sleeps. */
const SLEEP_STATES = ['awake', 'falling_asleep', 'asleep', 'waking'] as const;
export type SleepState = (typeof SLEEP_STATES)[number];

/**
 * Where the account's workspace is in sleeping and waking, for the page. The
 * page says "Waking your workspace…" while it is `asleep` or `waking` and has not `failed`; with
 * `failed` it says why in one sentence, with "Try again" (`POST /api/wake`).
 */
export interface WorkspaceSleep {
  state: SleepState;
  /** Since when it is in that state. */
  since: string;
  /**
   * The last wake failed, until the next one: `start` (the provisioner could not start it, or its
   * runner did not connect within 60 seconds), `full` (the server holds as many running workspaces
   * as it can, and none of them could sleep).
   */
  failed: 'start' | 'full' | null;
  /** Whether this workspace can sleep on this server at all: sleeping is on, and the provisioner starts and stops it. */
  possible: boolean;
  /** The account's own choice (`PATCH /api/account { "sleep" }`); true unless it switched sleeping off. */
  on: boolean;
}

/** `POST /api/wake`: "Try again"; and `PATCH /api/account` answers the same with `sleep`. */
export interface WakeResponse {
  workspace: WorkspaceStatus;
}

/** `PATCH /api/account`: the account's own settings; today only whether its workspace may sleep. */
export interface AccountSettingsResponse {
  /** Whether the account's workspace may sleep (its own choice; on a server without sleeping it changes nothing). */
  sleep: boolean;
  workspace: WorkspaceStatus;
}

export interface WidgetInfo {
  manifest: WidgetManifest;
  /** Changes whenever the widget's index.html changes. */
  revision: string;
  /** Address of the widget document on the widget origin. */
  url: string;
  /** Server mode, widgets with a refresh script only. */
  refresh?: RefreshStatus;
  /** A reference to a widget someone else shares with the board's user. */
  shared?: SharedInfo;
  /** Server mode: the routine that keeps this widget current. */
  routine?: WidgetRoutine;
  /** An embed. Its `url` is the embedded address while its host is allowed, else ''. */
  embed?: EmbedInfo;
  /**
   * A site. Its `url` is the site's address for this board (sealed for the
   * owner, or its public address), '' while the hub has no files of it in this view.
   */
  site?: SiteInfo;
  /**
   * The tile knows the people it is shared with, and the board's user is one of
   * them. Left out for every other widget.
   */
  people?: TilePeople;
  /**
   * The owner's own widgets only: the published widget is made to know its
   * people, so the share dialog offers the switch, with whose page it is by the hub's record.
   * Left out for every other widget.
   */
  peopleOffer?: { author?: PageAuthor };
  /** Server mode, the owner's own board: its refresh script runs at a connector, and where that stands. */
  runsAt?: TileRunInfo;
  /**
   * Server mode, the owner's own board in a workspace: the tile's source has a newer version, its
   * number (null for a starter, which has none). Left out otherwise.
   */
  update?: { to: number | null };
  /**
   * Server mode, the owner's own working board in a workspace: the tile has instructions for the
   * assistant (`playbooks/<widget>.md`), followed or switched off (GET /api/playbooks has their text).
   * Left out otherwise, and never on a board anybody else is shown.
   */
  playbook?: 'on' | 'off';
  /**
   * Server mode, the person's own working board: a tile that somebody else may change too, their own or
   * one shared with them. Whether they want to be told what others changed, and, where the page asked
   * for it (`?visit=1`), what others changed since they last looked. Left out for every other tile, and
   * while somebody acts for a page account.
   */
  news?: { on: boolean; line?: TileNews };
}

/**
 * What other people changed in a tile since the person last looked at it (hub/src/tile-news.ts): who and
 * how many things, never which. With nobody in `by` and `others` false the hub does not have it all any
 * more: something changed, and that is all there is to say.
 */
export interface TileNews {
  /** The first of them by name, as far as this person may be told. */
  by: string[];
  /** Others too, or somebody who may not be named; alone it is "Someone". */
  others: boolean;
  /** What all of them did, or `changed` when it was of more than one kind. */
  did: 'added' | 'removed' | 'ticked' | 'unticked' | 'changed';
  /** To how many things; null when that cannot be told. */
  n: number | null;
}

/**
 * One tile's instructions for the assistant, its playbook (`playbooks/<widget>.md`), as
 * GET /api/playbooks gives them to their owner's page and to nobody else.
 */
export interface PlaybookInfo {
  widget: string;
  /** The tile's title, or its name. */
  title: string;
  /** `on`: the assistant follows them; `off`: the person switched them off, and the hub keeps the text. */
  state: 'on' | 'off';
  /**
   * The switch to `state` is under way: on its way to the workspace, or waiting for it to be online.
   * While a switch off is under way, the assistant starts no run.
   */
  pending: boolean;
  /** The text exactly as the assistant reads it; null when it breaks the form a playbook must have (rules/playbook.ts). */
  text: string | null;
  /** Its SHA-256: switching it on names it (PUT /api/playbooks/:widget). */
  sha256: string;
  /** When the person switched them off; null while they are on. */
  offSince: string | null;
  /** Switched off, and the builder wrote them again since: they stay off, this is the new text. */
  rewritten: boolean;
  /** They came with the tile, taken or updated from an idea of the product's gallery; null for the builder's own. */
  taken: TakenPlaybook | null;
}

/** Where a tile's instructions for the assistant came from, and the person's word on them (PlaybookInfo). */
export interface TakenPlaybook {
  /** The idea's id, `gi_product_<name>`. */
  entry: string;
  /** The idea's version they came with. */
  version: number;
  /** When the person said yes to them; null while they said no and have not switched them on since. */
  agreedAt: string | null;
  /** The text is no longer the one the person agreed to: the builder changed it, and it is the person's own now. */
  edited: boolean;
  /** The hub switched them off by itself: the gallery no longer lists the idea, or an administrator hid it. */
  stopped: 'dropped' | 'hidden' | null;
  /** An administrator hides the idea, its project or its gallery now: they cannot be switched on. */
  hidden: boolean;
}

/** `GET /api/playbooks`: every playbook of the owner's tiles, by the tiles' names. */
export interface PlaybooksResponse {
  playbooks: PlaybookInfo[];
}

/**
 * The sandbox of a site in a frame: on the page's frame of it (a tile
 * and the full view, the owner's and everyone else's) and in the policy of the owner's address,
 * which is never a page of its own. Its scripts run, a form's submit handler runs (the policy sends
 * it nowhere), a link opens in a new tab as an ordinary page of its own site. Never same-origin,
 * never the top window, and no download: in a frame a file would land on the person's machine
 * without their asking. A frame's sandbox and its document's
 * policy both apply, so a download is refused in every frame whatever the policy says.
 */
export const SITE_FRAME_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';

/** The sandbox in the policy where a site is a page of its own: it may also save a file it made itself. */
export const SITE_PAGE_SANDBOX = `${SITE_FRAME_SANDBOX} allow-downloads`;

/** What the page needs to show a site's tile. */
export interface SiteInfo {
  /** The folder under `sites/`. */
  name: string;
  /** Its public address, `{WIDGET_ORIGIN}/sites/<handle>/<name>/`, while the account shows the tile on its page; else null. */
  public: string | null;
  /** The owner's board only: the source that published the site, from its site.json. */
  from?: PublishedFrom;
}

interface SharedInfo {
  owner: AccountUser;
  /** Why the user sees it: `person` (shared with them), `list` (they are on a list of the owner's; never which), `instance`, `page`. */
  via: string[];
  /** Whether the user may change its data, or only see it. */
  access: ShareAccess;
}

/** What a tile is called, as its manifest says it: only the parts that name it. */
export interface SharedTitle {
  title: string;
  en?: { title: string };
  de?: { title: string };
}

/** A tile of another account on the user's board that they may no longer see: who shared it, and its title when the board last showed it. */
export interface EndedShare {
  owner: AccountUser;
  title: SharedTitle;
}

/** `GET /api/board` */
export interface BoardResponse {
  appName: string;
  /** Which kind of hub answered. The shell shows the account interface only in server mode. */
  mode: HubMode;
  user: string;
  widgetOrigin: string;
  board: BoardFile;
  theme: ThemeFile;
  /** Only widgets whose manifest and index.html are valid. Broken widgets appear in `problems`. */
  widgets: Record<string, WidgetInfo>;
  problems: Problem[];
  /**
   * Server mode: by reference (`@owner/name`), the tiles on the board that were shared with the user
   * and are no longer. A reference the hub never showed on this board is not in it, so that it says
   * nothing of whether there is such a tile.
   */
  ended?: Record<string, EndedShare>;
  /**
   * The lines the tiles on the board said (`board.setNow`) for this person, their own and shared
   * ones, those whose time is not over, the dismissed, finished and put off ones marked; the page shows
   * those whose window is open, after `board.now`.
   */
  nowLines: NowLine[];
  /** The assistant's note at the top of Today, until its end, or null. */
  nowNote: NowNote | null;
  /** Server mode: the snapshot this answer was built from. */
  view?: BoardView;
  /** Server mode: the draft and the published snapshot differ. */
  hasUnpublishedChanges?: boolean;
  /** Server mode: whether the user's runner is connected. */
  workspace?: WorkspaceStatus;
  /**
   * Server mode: the embed hosts this board frames, which are exactly the
   * hosts the shell's policy lists as frame sources for it. A host that is missing from the policy
   * the page was loaded with needs a reload.
   */
  frameHosts?: string[];
  /** Server mode: whether this instance has pages (PAGES). */
  pages?: boolean;
  /** Server mode: there, and true, where the server proposes tiles to the gallery through its account there (compose.gallery.yaml). */
  galleryProposals?: true;
  /** Server mode, while the person's Telegram is paired: the tiles whose lines also go to the phone (line-tells.ts). */
  phone?: PhoneState;
  /**
   * Server mode, on the owner's own working board only (a session's, never a view of others or the
   * published one): the order the arranging routine sent for today, while its day is today in the
   * account's time zone (arranged.ts). Entries it leaves out follow in the person's own order.
   */
  arranged?: ArrangedShown;
}

/** Today's order of the board as the owner's page gets it: the entries' keys, the routine's title then, and when. */
export interface ArrangedShown {
  order: string[];
  routine: string;
  at: string;
}

/** The most orders the arranging routine may send for one person in a day. */
export const ARRANGE_WRITES_PER_DAY = 6;
/** The most characters of a tile's description the summary of the board carries. */
export const ARRANGE_DESCRIPTION_MAX = 160;

/** A tile's or folder's state in the summary of the board that the arranging run reads, as far as the hub knows it. */
export interface ArrangeTileState {
  /** Data is stored for it (a folder: for one of its own tiles at least); left out for a shared tile, whose data is another person's. */
  data?: boolean;
  /** Its refresh script's last run: ok or failed, and when; left out without a refresh script or for a shared tile. */
  refresh?: { ok: boolean | null; at: string | null };
  /** A step of its set-up is not done. */
  setupWaits?: true;
}

/**
 * One top-level entry of the board in the summary (`GET /api/workspace/arrange`): its key (`<tile>`,
 * `@owner/name`, `folder:<key>`), its title and the start of its description, its size, for a
 * folder the titles of its tiles, what the hub knows of its state, its entry and lines in Today (the
 * tile's own text, a shared tile's marked with its owner), and the person's `collapsed` choice.
 * Never a tile's data.
 */
export interface ArrangeEntry extends ArrangeTileState {
  key: string;
  title: string;
  description?: string;
  size: { w: number; h: number };
  /** A shared tile: its owner's name. */
  owner?: string;
  /** A folder: its tiles' titles, in the order a person reads them. */
  tiles?: string[];
  /** It waits for the person (a set-up that waits, a failed refresh): the hub puts it first. */
  waits: boolean;
  /** Its entry in Today, with who set it. */
  today?: { reason: string; until: string; by: NowBy };
  /** Its lines in Today that are not hidden, a shared tile's with its owner's name (as `bin/board now` has them). */
  lines?: { text: string; from?: string; until: string; owner?: string }[];
  /** The person's choice: true collapsed, false opened; left out when it follows its page. */
  collapsed?: boolean;
}

/** `GET /api/workspace/arrange`: the summary of the person's board for the arranging run. */
export interface ArrangeSummary {
  /** Today's date in the account's time zone, and that zone. */
  today: string;
  timezone: string;
  /** Every top-level entry, in the person's own order (phoneOrder). */
  entries: ArrangeEntry[];
  /** Today's order, if one was sent. */
  arranged: ArrangedShown | null;
  /** How many more orders may be sent today. */
  writesLeft: number;
}

/** `PUT /api/workspace/runs/:run/arrange`: the order stored, and the entries that wait for the person, put first whatever was sent. */
export interface ArrangeResponse {
  arranged: ArrangedShown;
  movedFirst: string[];
  writesLeft: number;
}

/** A tile's lines on the phone: the tiles the person switched on, own (`name`) and shared (`@owner/name`). */
export interface PhoneState {
  on: string[];
  /** Those of which a day's limit held a line back today. */
  held: string[];
}

export interface AccountUser {
  id: string;
  name: string;
}

type AccountKind = 'person' | 'page';

/** The languages of the page. */
const LANGUAGES = ['en', 'de'] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'de';
}

/** The page's locale in a tile frame's address (`locale=`): one of the page's languages, perhaps with its region. */
export const FRAME_LOCALE_PATTERN = /^(en|de)(-[A-Za-z0-9]{1,8}){0,3}$/;

/**
 * The language a tile is served in, from its frame's `locale=`: the page's language; English for
 * anything that is not one. Only the language: what the hub renders, versions and keeps compressed
 * is one of two per document, whatever region the address names (the SDK reads the locale itself).
 */
export function frameLanguage(raw: string): Language {
  return FRAME_LOCALE_PATTERN.test(raw) ? (raw.slice(0, 2) as Language) : 'en';
}

/** `GET /api/me`, and the answer to signing in, accepting an invite or setting a new password. */
export interface MeResponse {
  /** The account the requests act for: the page account while the session acts for one. */
  user: AccountUser;
  /** The user's IANA time zone; null until it is set. Null in local mode. */
  timezone: string | null;
  /** The account's language; null until the person chose one. Null in local mode. */
  language: Language | null;
  /** `person`, or `page` while the session acts for a page account. */
  kind?: AccountKind;
  /** While the session acts for a page account: the person who signed in. */
  actor?: AccountUser | null;
  /**
   * Server mode: whether the person who signed in is one of ADMINS, also while
   * the session acts for a page account.
   */
  admin?: boolean;
  /** Server mode: whether the account still has its first visit ahead. */
  onboarding?: OnboardingState;
  /**
   * Server mode: the confirmed address of the person who signed in, as typed, or null.
   */
  address?: string | null;
  /** Server mode: how this account's workspace runs (`hub`, `provisioned`, or `byo`). */
  workspaceMode?: UserWorkspaceMode;
  /**
   * There only where the server has terms of use and the person who
   * signed in has not accepted the text it has now (also while the session acts for a page account:
   * the acceptance is the person's); `new` when they never accepted one, `changed` when they accepted
   * an earlier text. Left out otherwise.
   */
  terms?: TermsToAccept;
  /**
   * There, and true, only while the person who signed in has no password (an account made through a
   * provider): a request that asks for the password again then takes a confirmation through one of
   * the person's providers instead (`POST /api/me/confirm/:provider`). Left out otherwise.
   */
  noPassword?: true;
  /**
   * There, and true, only while an administrator has switched the builder off for the person who
   * signed in, also while they act for a page account: they work with the assistant only, and every
   * way to the builder is refused with `builder_off`. Left out otherwise.
   */
  noBuilder?: true;
}

/** Why a person is told of the terms on their board. */
export type TermsToAccept = 'new' | 'changed';

// --- invitations and the first visit (server mode) --------------------------------------------

/** REGISTRATION: `open` (self-registration), `invite` (invitations make accounts), or `closed`. */
export type Registration = 'open' | 'invite' | 'closed';

/** WORKSPACE_MODE: server default for new accounts and workspace provisioning. */
export type WorkspaceMode = 'provisioned' | 'byo' | 'hybrid';

/** Per-account workspace mode: Hub-native board (no container), managed container, or BYO runner. */
export type UserWorkspaceMode = 'hub' | 'provisioned' | 'byo';

/** `GET /api/me/workspace`: the account's workspace mode and pairing status. */
export interface WorkspacePairingResponse {
  mode: UserWorkspaceMode;
  serverMode: WorkspaceMode;
  /** Whether the account has a workspace token; `ownToken`, whether the person made it on the page. */
  hasToken: boolean;
  ownToken: boolean;
  tokenCreatedAt: string | null;
  online: boolean;
  lastSeen: string | null;
  /** Managed workspace slots left on this server when provisioning is available; 0 otherwise. */
  managedSlotsLeft: number;
  /** Whether this server can provision managed workspaces at all. */
  managedAvailable: boolean;
  /** A request for a managed workspace that waits: when it was made and when it ends; null without one. */
  request: { requestedAt: string; endsAt: string } | null;
  /**
   * The board the hub held waits for the workspace to take it over (its
   * runner does so when it first connects); until then the board is shown as it was, and no edit of it
   * is saved.
   */
  handover: boolean;
  /**
   * While the hand-over waits, the files of the board that the workspace's last published
   * upload did not hold as the hub handed them over, each with why, and how many more such uploads are
   * refused before the hand-over ends without them; empty and 0 otherwise.
   */
  handoverNotHeld: { path: string; why: 'missing' | 'different' }[];
  handoverTriesLeft: number;
  /**
   * What the workspace did not take of the board the hub handed over, while it is kept for the
   * person (`GET /api/me/workspace/left` downloads it); null when nothing is kept. `by`: `workspace`, it
   * said so; `tries`, its uploads did not hold these files; `administrator`, `hub admin end-handover`.
   */
  handoverLeft: { at: string; until: string; by: 'workspace' | 'tries' | 'administrator'; files: { path: string; reason: string }[] } | null;
}

/** `POST /api/me/workspace/token` (201): the new workspace token, shown once. */
export interface WorkspaceTokenCreatedResponse {
  token: string;
  hubUrl: string;
  createdAt: string;
  mode: UserWorkspaceMode;
}

/** How many workspaces the server holds, and what takes them. */
export interface Places {
  /** MAX_WORKSPACES. */
  total: number;
  /** Accounts with a workspace token or made by an invitation. */
  used: number;
  /** Open invitations. */
  held: number;
  /** total - used - held, never below 0. */
  left: number;
}

export type InvitationState = 'open' | 'used' | 'withdrawn' | 'expired';

/** An invitation's note: who it is for, for the administrators only. */
export const INVITATION_NOTE_MAX = 80;

/**
 * Where the workspace of an account is: `none` without a provisioner's job for it (there is no
 * provisioner, or no job made its workspace), which reads as `ready` once a runner has connected.
 */
type WorkspaceSetupState = 'none' | 'queued' | 'making' | 'starting' | 'ready' | 'failed';

export interface WorkspaceSetup {
  state: WorkspaceSetupState;
  /** While `making`: the provisioner's last step. */
  step: string | null;
  /** When the first `create` was queued; null without a job. */
  requestedAt: string | null;
  /** When the current state began; null when the hub does not know. */
  since: string | null;
  /** Only for `failed`, and always the same sentence (the hub's `workspace.failed`): never the provisioner's own. */
  message: string | null;
  /** The code of `message`. */
  messageSaid?: Said;
}

/** One invitation, as the administrators see it. */
export interface Invitation {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  /** When it was used, withdrawn or ran out; null while open. */
  endedAt: string | null;
  /** The administrator who made it in the page; null for one made with the admin CLI. */
  madeBy: string | null;
  /** The handle it fixes, or null. */
  handle: string | null;
  /** Set once used; null again once that account is deleted. */
  account: AccountUser | null;
}

/**
 * The workspace of a deleted account that the server made and that no
 * provisioner removed; it waits for an administrator, who removes it on the server and says so.
 */
export interface WorkspaceRemoval {
  handle: string;
  /** When the account's deletion began. */
  deletedAt: string;
  /** When the workspace began to wait. */
  since: string;
  /** The day the person's mail promised: the workspace is removed by then. */
  until: string;
  /** Why no provisioner removed it: `invalid_job` (its removals are off), `no_provisioner`, or another of the provisioner's codes. */
  reason: string;
  /** What removes it on the server. */
  command: string;
}

/** `GET /api/admin/new-accounts`: how new accounts come to the server. */
export interface NewAccountsResponse {
  places: Places;
  /** REGISTRATION, as the server's environment sets it; the page only shows it. */
  registration: Registration;
  /** Every open invitation, oldest first, then at most 50 ended ones, newest first. */
  invitations: Invitation[];
  /** Whether new persons start with the builder (`PUT /api/admin/new-accounts` `{ "builder" }`); existing accounts keep theirs. */
  builder: boolean;
}

/** The administrators' list names at most this many persons who have not accepted the terms. */
export const TERMS_LIST_SHOWN = 50;

/**
 * How an account came to the server, as far as the hub knows: by an invitation (`by`: the
 * administrator who made it in the page, null for one made with the admin command; `recorded` false
 * where the invitation's record went 90 days after it was used and only the account's onboarding
 * says an invitation made it), by registering itself, or as a page account (made by its first
 * manager, or by the admin command).
 */
export type AccountCame = { how: 'invitation'; by: string | null; recorded: boolean } | { how: 'registration' } | { how: 'page' };

/** One account on the hub, as the administrators' list "Accounts" shows it. */
export interface AdminAccount {
  handle: string;
  name: string;
  kind: AccountKind;
  /** A page account's managers, its owner (the longest-standing) first; empty for a person. */
  managers: string[];
  /** The account's address; the hub keeps one only once it is confirmed. Null: none. */
  address: { display: string; confirmedAt: string } | null;
  came: AccountCame;
  createdAt: string;
  workspace: {
    mode: UserWorkspaceMode;
    /** Where the hub knows it (a workspace the server runs, with a provisioner): its state of sleep. */
    sleep: SleepState | null;
    /** When its runner was last heard from; null: never. */
    runnerSeen: string | null;
    /** Where making it stands (`failed` is what "Try again" is for); null for a board on the hub, which has no workspace. */
    setup: WorkspaceSetup | null;
    /** Whether a guided sign-in of the account ever ended well or its runner reported an agent as signed in; null for a board on the hub. */
    agentConnected: boolean | null;
  };
  /** When a session of it (for a page account: one acting for it) was last used; null when none is left. */
  lastSeen: string | null;
  state: 'active' | 'suspended' | 'deleting';
  /** Named in ADMINS. */
  admin: boolean;
  /**
   * A person only: whether the hub starts builder runs for them (false: an administrator switched the
   * builder off, `PUT /api/admin/accounts/:handle/builder`). A page account has no switch of its own.
   */
  builder?: boolean;
}

/** `GET /api/admin/accounts`: every account on the hub, newest first, and what waits about accounts. */
export interface AdminAccountsResponse {
  accounts: AdminAccount[];
  /** MAX_ACCOUNTS. */
  maxAccounts: number;
  /** The workspaces of deleted accounts that wait to be removed, oldest first. */
  removals: WorkspaceRemoval[];
  /**
   * There only where the server has terms of use: the persons who have
   * not accepted the text it has now (`count`), and the first of them by handle (at most
   * TERMS_LIST_SHOWN). Suspended persons, and those being deleted, are not counted.
   */
  terms?: { count: number; people: AccountUser[] };
}

/** `GET /api/admin/accounts/:handle/deletion`: what a deletion of the account takes with it, or why it is refused. */
export interface AdminDeletionPreview {
  handle: string;
  kind: AccountKind;
  /** The page accounts whose last manager it is: they go with it (the admin command's --with-page-accounts). */
  pageAccounts: string[];
  /** Its workspace's mode, and the page accounts' (a workspace the server made is removed, or waits in the removals). */
  workspaces: { handle: string; mode: UserWorkspaceMode }[];
  /** How many of its tiles (and its page accounts') are shared with others: with lists, everyone on the server, on a page or by a public link. */
  sharedTiles: number;
  /** Why the hub refuses it, in the admin command's words; null when it may be deleted. */
  refusal: { code: string; message: string } | null;
}

/** `POST /api/admin/invitations` (201): the link is in this answer and nowhere else, ever. */
export interface NewInvitationResponse {
  invitation: Invitation;
  link: string;
}

type OnboardingState = 'agent' | 'done';

/** `GET /api/onboarding`, and the `onboarding` event. */
export interface OnboardingResponse {
  state: OnboardingState;
  /** The AI the person chose on /welcome, or null. */
  agent: AgentName | null;
  /** The person went on without an AI. */
  skipped: boolean;
  /** True until the account's first chat message. */
  first: boolean;
  workspace: WorkspaceSetup;
}

/**
 * The agents /welcome offers: those with a guided sign-in, in the page's
 * order. hub/test/onboarding.test.ts checks them against the vendors' sign-in hosts (logins.ts).
 */
export const ONBOARDING_AGENTS: readonly AgentName[] = ['claude', 'codex', 'copilot', 'antigravity', 'grok'];

/**
 * Who makes each agent and the subscription it needs, for the choice on /welcome. These words are to
 * be checked against each vendor's current plans.
 */
export const AGENT_PLANS: Record<AgentName, { vendor: string; needs: string; plan: string }> = {
  claude: { vendor: 'Anthropic', needs: 'included in Claude Pro and Max', plan: 'Claude Pro or Max' },
  codex: { vendor: 'OpenAI', needs: 'included in paid ChatGPT plans', plan: 'a paid ChatGPT plan' },
  copilot: { vendor: 'GitHub', needs: 'included in GitHub Copilot plans', plan: 'GitHub Copilot' },
  antigravity: { vendor: 'Google', needs: 'sign in with your Google account', plan: 'Antigravity with your Google account' },
  grok: { vendor: 'SpaceXSI', needs: 'included in SuperGrok and X Premium Plus', plan: 'SuperGrok or X Premium Plus' },
  opencode: { vendor: 'OpenCode', needs: 'an API key of a model provider, such as OpenRouter', plan: 'OpenCode' },
};

/** At most this many suggestions on a notice, of at most this many characters. */
export const SUGGESTIONS_MAX = 3;
export const SUGGESTION_TEXT_MAX = 60;

// The greeting of the first visit with its three suggestions, and what a person reads about a workspace
// that could not be made, are hub/src/said.ts's (`welcome.*`, `workspace.failed`).

/**
 * `GET /api/me/storage`: how many bytes the account's widget data takes, and how many it may take
 * (DATA_LIMIT_MB). The kept last answers of the widgets' queries
 * count in it. `workspace` is the runner's last report of the file space and
 * the database, or null before the first one.
 */
export interface StorageResponse {
  used: number;
  limit: number;
  workspace: WorkspaceUsage | null;
}

// --- a database, a file space and jobs per workspace ------------------------------------------

/** The kinds a query's parameter may be declared as. */
export const QUERY_PARAM_KINDS = ['text', 'number', 'date', 'boolean'] as const;
export type QueryParamKind = (typeof QUERY_PARAM_KINDS)[number];
/** A query's name in the manifest: lower case letters, digits and `_`, starting with a letter. */
export const QUERY_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
/** At most this many queries per widget, parameters per query, and characters of SQL. */
export const QUERIES_MAX = 20;
export const QUERY_PARAMS_MAX = 10;
export const QUERY_SQL_MAX = 8000;
/** A text parameter has at most this many characters. */
export const QUERY_TEXT_MAX = 1000;
/** What the runner may use for one widget's query: 5 seconds, 5,000 rows, 1 MB. */
export const QUERY_LIMITS = { ms: 5000, rows: 5000, bytes: 1024 * 1024 } as const;

/** One query of a widget's manifest: one statement that reads, and the kinds of its `$1`, `$2`, ... */
export interface WidgetQuery {
  sql: string;
  params: QueryParamKind[];
}

/** A value a widget passes to its query: checked against the declared kind before anything is sent. */
export type QueryParam = string | number | boolean | null;

export interface QueryColumn {
  name: string;
  type: string;
}

/**
 * What `board.query` resolves with. `asOf` is when the database answered; `stale` is true when the
 * workspace could not be reached and this is the last answer the hub kept.
 * For everyone but the owner, where the owner's workspace sleeps,
 * `asOf` is given to the quarter of an hour (rounded down) and `stale` is left out, so that the answer
 * does not tell whether it was stored; a widget reads a missing `stale` as false.
 */
export interface QueryAnswer {
  columns: QueryColumn[];
  rows: unknown[][];
  more: boolean;
  asOf: string;
  stale?: boolean;
}

/** The codes of a runner's error answer to a query (the block between hub and runner). */
export const QUERY_ERROR_CODES = ['timeout', 'too_large', 'sql_error', 'unavailable'] as const;
export type QueryErrorCode = (typeof QUERY_ERROR_CODES)[number];

/** A job's name in the manifest. */
export const JOB_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** At most this many jobs per widget. */
export const JOBS_MAX = 10;
/** The longest limit a job may ask for, and the limit of one that asks for none. */
export const JOB_LIMIT_MAX_MS = 12 * 60 * 60 * 1000;
export const JOB_LIMIT_DEFAULT = '1h';

/** One job of a widget's manifest. `limit` is a number followed by m or h. */
export interface WidgetJob {
  command: string;
  title: string;
  secrets?: string[];
  limit: string;
  /** The one question the person answers when they start it (job-ask.ts). */
  ask?: JobAsk;
}

const JOB_STATES = ['running', 'done', 'failed', 'stopped'] as const;
export type JobState = (typeof JOB_STATES)[number];

/** A job that is going, or the last one of its kind. */
export interface JobRun {
  id: string;
  widget: string;
  job: string;
  state: JobState;
  /** 0 to 1, or null before the job said. */
  progress: number | null;
  note: string | null;
  /** The job's last word, at its end. */
  message: string | null;
  /** The code of `message` when it is the runner's or the hub's own sentence, not the job's; a note is always the job's own. */
  messageSaid?: Said;
  startedAt: string;
  endedAt: string | null;
  /** The user asked it to stop, and the workspace has not said that it did. */
  stopping: boolean;
  /** The person's answer to the job's question, as the job got it; null for a job that asks nothing. */
  input: string | null;
  /**
   * `job_changed`: the workspace did not start it, because the job's definition there is not the one
   * the user was shown. Null otherwise.
   */
  code: 'job_changed' | null;
  /** Its owner put its result away on the tile (POST /api/jobs/:id/put-away): no page of the account shows it there. */
  putAway: boolean;
}

/** What a job's "Start" shows: from its manifest, not only the title an agent wrote. */
export interface JobDefinition {
  command: string;
  /** The names of the secrets it gets. */
  secrets: string[];
  /** How long it may run, such as "6h" or "30m". */
  limit: string;
  /** The project whose user runs it (its widget's `project`), part of its digest. */
  project?: string;
  /** The question the person answers at the start, part of its digest. */
  ask?: JobAsk;
}

/** A builder's request to start a job, shown under the run's answer with "Start" and "Not now". */
export interface JobRequest {
  id: string;
  /** The run that asked. */
  run: string;
  widget: string;
  job: string;
  title: string;
  /**
   * `expired`: not answered within 24 hours; `changed`: the job's definition changed after it was
   * asked for. Both ended it.
   */
  state: 'waiting' | 'started' | 'declined' | 'expired' | 'changed';
  createdAt: string;
  /** What the user is asked to start, as it was when the builder asked. */
  definition: JobDefinition;
  /** The answer to its question that the builder proposes (`--input`), checked when it asked; null for none. */
  input: string | null;
}

/** `GET /api/jobs` */
export interface JobsResponse {
  /** Whether jobs can run: only in a workspace that runs with separate users. */
  available: boolean;
  reason: 'not_protected' | null;
  /** Every job the widgets of the workspace declare, with the run that is going or the last one. */
  jobs: { widget: string; job: string; title: string; limit: string; command: string; secrets: string[]; ask?: JobAsk; digest: string; run: JobRun | null }[];
  /** The id of the job that is going in the workspace; one at a time. */
  running: string | null;
  requests: JobRequest[];
  workspace: WorkspaceStatus;
  /** The workspace is over its allowance: no job starts. */
  over: boolean;
}

/** The runner's report of the file space and the database, in bytes. */
export interface WorkspaceUsage {
  files: number;
  database: number;
  /** False while the workspace has no database yet; a report without it counts as true. */
  databasePresent?: boolean;
  limit: number;
  over: boolean;
  reportedAt: string;
}

/** One table of the workspace's database, as the owner's view shows it. `rows` is the server's estimate. */
export interface DbTable {
  name: string;
  columns: QueryColumn[];
  rows: number;
  bytes: number;
}

/** What an assistant's run may be allowed to do to a table. */
export const ASSISTANT_DB_PRIVILEGES = ['insert', 'update', 'delete'] as const;
export type AssistantDbPrivilege = (typeof ASSISTANT_DB_PRIVILEGES)[number];

/** What the runner read of a table in the workspace's database, for the person's question. */
export interface AssistantTableFacts {
  table: string;
  exists: boolean;
  /** The table's identity in the database (its oid). */
  oid?: number;
  /** `table`, `partitioned table`, `view`, … */
  kind?: string;
  /** The server's estimate; -1 while it has none. */
  rows?: number;
  columns?: Array<{ name: string; type: string }>;
  /** Rules on it; a table with one is never opened. */
  rules?: number;
  /** Tables below it (inheritance, partitions); a table with one is never opened. */
  children?: string[];
  /** Foreign keys of other tables that change their rows when one of its rows goes or changes. */
  cascades?: Array<{ from: string; on: 'delete' | 'update'; action: string }>;
  /** The database's digest of its columns and their types: what a yes is to besides its identity. */
  shape?: string;
}

/** One table and what the assistant may do with it, or was asked to. */
export interface AssistantDbGrant {
  table: string;
  /** What the person allowed; empty while it is only asked for. */
  privileges: AssistantDbPrivilege[];
  /** The identity of the table the person allowed; null while it is only asked for. */
  oid: number | null;
  /** What the builder asks for, waiting for the person; null when nothing is asked. */
  wants: AssistantDbPrivilege[] | null;
  /** The identity of the table the question is about. */
  wantsOid: number | null;
  /** What the runner read of that table when it was asked (shown with the question). */
  facts: AssistantTableFacts | null;
  /** The digest of the question as shown: a yes carries it back, and is refused when the question is another now. */
  wantsDigest: string | null;
  /** When the question is asked again because the table changed after a yes: what the person had allowed, to show what changed. */
  previousFacts: AssistantTableFacts | null;
  requestedAt: string | null;
  decidedAt: string | null;
  /** Whether what was allowed holds in the workspace, as it reported for the current list; null: not reported yet. */
  held: boolean | null;
  /** Why it does not hold: `gone`, `changed`, `not_a_table`, `has_rule`, `has_children`, `cascade`, `no_database`, `over_allowance`, … */
  reason: string | null;
  detail: string | null;
}

/** `GET /api/db/assistant-grants`. */
export interface AssistantGrantsResponse {
  grants: AssistantDbGrant[];
  /** The list's version, and the last one the workspace confirmed: they differ while a change has not reached it. */
  version: number;
  confirmed: number;
  confirmedAt: string | null;
}

/** A kept original's name: one part of a path, no leading dot, no control character. */
export const KEPT_NAME_PATTERN = /^[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,179}$/;

/** A kept file as the page and its removal name it: "<widget>/<name>". */
export const KEPT_REF_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}\/[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,179}$/;

/** One original kept in /files/kept/<widget>/, as its ledger says. */
export interface KeptFileInfo {
  /** The widget whose script or job kept it: its folder in /files/kept/. */
  widget: string;
  name: string;
  bytes: number;
  sha256: string;
  keptAt: string;
  /** Since the last check the person asked for: `unchecked` (none yet), `ok`, `changed`, `missing` (gone from the folder). */
  status: 'unchecked' | 'ok' | 'changed' | 'missing';
  checkedAt?: string;
}

/** `GET /api/kept`: a page of the kept originals, whether or not there is a database. */
export interface KeptResponse {
  available: boolean;
  reason: 'workspace_offline' | 'not_protected' | 'no_file_space' | 'unavailable' | null;
  files: KeptFileInfo[];
  total: number;
  bytes: number;
  /** Files in the folder that the ledger does not know (put there by hand, as by a restore). */
  unrecorded: number;
  verifying: boolean;
  lastCheck: { at: string; checked: number; changed: number; missing: number } | null;
}

/** Characters of a person's own words on how an assistant should be, and of one of its notes. */
export const WISH_MAX = 1000;
export const NOTE_FACT_MAX: (typeof NOTE_LIMITS)['fact'] = 1000;

/** `POST /api/notes/list`: one set of notes. */
export interface NotesListResponse {
  outline: NotesOutline;
}

/** `POST /api/notes/tile`: the id under which the workspace's answer comes as a `trigger` event. */
export interface MemoryTileResponse {
  trigger: string;
}

/** The run that wrote a note: the conversation it was in, its answer while the chat still shows it, and the routine's title for a routine's. */
export interface NoteRun {
  conversation: Conversation;
  message: string | null;
  at: string;
  routine: string | null;
}

/** `POST /api/notes/page` and `/api/notes/change`: a page as it is now (null: it is deleted), and the runs its notes name. */
export interface NotePageResponse {
  page: NotePageShown | null;
  runs: Record<string, NoteRun>;
  /** Who else sees anything of this page; left out when nobody does. */
  readers?: NoteReader[];
}

/** Somebody the person shows a page to, and what they see of it. */
export interface NoteReader {
  id: string;
  name: string;
  /** The title, kind and first words they still see, where the page has others by now; null: as it is. */
  head: ShownHead | null;
  /** The notes they see, by their ids: null as it is now, else the older words they still see, until the person says that they may see the new ones. */
  facts: Record<string, string | null>;
}

/** The answer to `POST /api/notes/show`: who sees anything of that page now. */
export interface NoteReadersResponse {
  readers: NoteReader[];
}

/** Somebody the person shows notes to, with the pages: what the hub knows without asking the workspace. */
export interface ShownToPerson {
  id: string;
  name: string;
  pages: { id: string; set: string | null; title: string; kind: PageKind; facts: number }[];
}

/** `GET /api/notes/shown`: whom the person shows notes to, and whom else they know by name, to choose from. */
export interface ShownNotesResponse {
  shown: ShownToPerson[];
  known: AccountUser[];
}

/** A page of somebody else's notes, with what this reader sees of it and the links between such pages. */
export interface ShownNotePage extends ShownHead {
  id: string;
  facts: (Omit<ShownFact, 'page'> & { id: string })[];
}

/** Somebody wants to show the person notes: how many pages, and nothing of what is on them. */
export interface ShownOffer {
  owner: AccountUser;
  pages: number;
  at: string;
}

/** `GET /api/shown-notes`, and the answer to every `PUT /api/shown-notes/:owner`. */
export interface NotesFromOthersResponse {
  offers: ShownOffer[];
  from: { owner: AccountUser; pages: ShownNotePage[] }[];
  /** From whom the person wants to be shown nothing. */
  never: AccountUser[];
}

/** `GET /api/workspace/shown-notes`: the pages others show the person, for the assistant of their board. */
export type ShownNotesOfRun = Pick<NotesFromOthersResponse, 'from'>;

/** What a person says to being shown notes: look at them, not these, nothing from this person any more, or that they may ask again. */
export type ShownAnswer = 'look' | 'stop' | 'never' | 'again';

/** How an assistant should be, in the person's words: the board's (`set` null), a tile's or a folder's. */
export interface AssistantWish {
  set: string | null;
  text: string;
  at: string;
}

/** `GET /api/notes/wishes` and `PUT /api/notes/wish`. */
export interface AssistantWishesResponse {
  wishes: AssistantWish[];
}

/** `GET /api/db`: what is in the database, for its owner. */
export interface DbResponse {
  /** Whether the workspace has a database the board can ask. */
  available: boolean;
  /** False while the workspace has not created its database yet. */
  present?: boolean;
  /** Why not: no separate users, a runner without a database, or the workspace is not connected. */
  reason: 'no_workspace' | 'not_protected' | 'no_database' | 'workspace_offline' | 'unavailable' | null;
  tables: DbTable[] | null;
  bytes: number | null;
  usage: WorkspaceUsage | null;
  /** When the database said so. */
  asOf: string | null;
}

/** `GET /api/invites/:code` and `GET /api/password-resets/:code` */
export interface LinkInfo {
  valid: boolean;
  /** The handle fixed by the invite, or the account a reset link is for; null otherwise. */
  handle: string | null;
  /** An invitation, server mode: whether registering asks for an address and its code. */
  address?: boolean;
}

// --- mail and codes (server mode) ------------------------------------------------------------

/** What a code proves an address for. */
export type CodePurpose = 'signup' | 'reset' | 'address';

/**
 * `GET /api/signin/options`, with `privacy` (a privacy notice exists) and
 * `imprint` (an imprint exists).
 */
export interface SigninOptions {
  /** Some account has an address: the sign-in field takes one. */
  addresses: boolean;
  /** Mail is set up: codes can be sent. */
  codes: boolean;
  /** PRIVACY_FILE is set: every page links /privacy. */
  privacy: boolean;
  /** IMPRINT_FILE is set: every page links /imprint. */
  imprint: boolean;
  /** APP_NAME, for the sentences of the pages without a session that name it. */
  appName: string;
  /** REGISTRATION: `open`, `invite`, or `closed`. */
  registration: Registration;
  /** WORKSPACE_MODE: `provisioned`, `byo`, or `hybrid`. */
  workspaceMode: WorkspaceMode;
  /**
   * While REGISTRATION is open and ACCOUNTS_LEFT_SHOWN is on, MAX_ACCOUNTS
   * less the accounts that count towards it, never below 0: what the next sign-up would meet at that
   * moment, a promise of nothing. Null otherwise.
   */
  accountsLeft: number | null;
  /**
   * There, and true, only where the administrator switched passkeys on;
   * then the sign-in page always offers them. It never says whether anyone has one. Left out while
   * passkeys are off.
   */
  passkeys?: true;
  /**
   * There, and true, only where the server has a Telegram bot, so that the help speaks of
   * Telegram only where a person can pair with it. Never whether
   * anyone has paired, nor the bot's name.
   */
  telegram?: true;
  /** There, and true, only where the server offers notifications on devices (DEVICE_NOTIFICATIONS, at https). Never whether anyone allowed them. */
  devices?: true;
  /** There, and true, only where PAGES is on. */
  pages?: true;
  /** There, and true, only where the administrator switched mailboxes on (MAILBOXES). Never whether anyone connected one. */
  mailboxes?: true;
  /** There, and true, only where the administrator let people's own apps in (MCP). Never whether anyone did. */
  apps?: true;
  /** There, and true, only where the server proposes tiles to the gallery through its account there. */
  galleryProposals?: true;
  /**
   * There, and true, only where the server has terms of use (TERMS_FILE):
   * every page links /terms, and making an account takes their acceptance. Left out without them.
   */
  terms?: true;
  /**
   * The identity providers the sign-in page offers ("Continue with <name>"), in the operator's
   * order (OIDC_FILE). Left out while there is none.
   */
  providers?: OidcProviderOption[];
}

/** An identity provider as the pages see it: its id in the paths, and its name. */
export interface OidcProviderOption {
  id: string;
  name: string;
}

/**
 * A sign-in through a provider (`POST /api/signin/oidc/:provider`) or adding one
 * (`POST /api/me/identities/:provider`): the provider's address, which the page goes to with
 * `location.assign`. The flow's cookie came with the answer.
 */
export interface OidcStartResponse {
  url: string;
}

/**
 * Why a provider's callback did not sign in or add the sign-in: the `signin` of `/?signin=<code>`,
 * the one place the callback sends a failure to.
 */
export type OidcCallbackFailure =
  /** The person said no at the provider. */
  | 'oidc_cancelled'
  /** The flow is not this browser's, its answer was not right, or the provider's was refused. */
  | 'oidc_failed'
  /** The flow took more than 10 minutes, or its cookie is gone. */
  | 'oidc_expired'
  /** The provider did not answer. */
  | 'oidc_unreachable'
  /** Too many sign-ins from this address, or too many at once in the whole server. */
  | 'oidc_busy'
  /** No account uses this sign-in yet. */
  | 'oidc_unknown'
  | 'oidc_suspended'
  /** Adding: another account uses this sign-in. */
  | 'oidc_taken'
  /** Adding: the account has a sign-in with this provider already. */
  | 'oidc_exists'
  /** No account uses this sign-in, and the server takes no new accounts (REGISTRATION=closed). */
  | 'oidc_closed'
  /** No account uses this sign-in, and the server has no place for a new one (MAX_ACCOUNTS, MAX_PEOPLE). */
  | 'oidc_full'
  /** Confirming: the provider let an earlier sign-in stand instead of having the person sign in again (its `auth_time`). */
  | 'oidc_stale';

/**
 * The places of the page an account without a password comes back to after confirming through a
 * provider (`POST /api/me/confirm/:provider` with `{ return: <key> }`): the settings' entries where
 * the password is asked again. The callback sends the person to the key's path and nowhere else.
 * The key is also the one place the confirmation counts for: a request of another place, such as
 * deleting the account after confirming for a new address, is refused and leaves it.
 */
export const CONFIRM_RETURNS = {
  workspace: '/settings/workspace',
  connectors: '/settings/connectors',
  address: '/settings/e-mail-address',
  passkeys: '/settings/passkeys',
  'sign-ins': '/settings/sign-ins',
  'page-accounts': '/settings/page-accounts',
  accounts: '/settings/accounts',
  account: '/settings/account',
  // Letting an app in: the consent page, which takes its request back from the browser's storage.
  apps: '/oauth/authorize',
} as const;

export type ConfirmReturn = keyof typeof CONFIRM_RETURNS;

/**
 * `GET /api/signup/identity`: the sign-in through a provider that waits in this browser for its
 * account, after a provider's callback sent the person to the sign-up or an invitation's page with
 * `?with=<provider>`. `address` is the provider's address for the person, there only when the
 * provider proves it; `code` is whether the mail code must run first (an open sign-up without such an
 * address, or an invitation on a server with mail).
 */
export interface SignupIdentityResponse {
  provider: OidcProviderOption;
  address: string | null;
  code: boolean;
}

/** One way into the person's account through a provider (`GET /api/me/identities`). */
export interface IdentityInfo {
  id: string;
  /** The provider's id. */
  provider: string;
  /** The provider's name; its id while the server does not offer the provider. */
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Whether it signs in now: false once its provider was taken out of the server's list. */
  available: boolean;
}

export interface IdentitiesResponse {
  identities: IdentityInfo[];
}

/**
 * Why a stored passkey does not sign in here now. `address`: it was made for
 * another address of the server; `algorithm`: its algorithm left the server's list.
 */
export type PasskeyProblem = 'address' | 'algorithm';

/** A passkey as its person sees it (`GET /api/passkeys`); its name is text the person gave. */
export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The authenticator said it is backed up (synced between the person's devices). */
  synced: boolean;
  /** The address (the relying party) it was made for. */
  madeFor: string;
  /** Its algorithm's name, as PASSKEY_ALGORITHMS writes it. */
  algorithm: string;
  /** Whether it signs in here now. */
  fits: boolean;
  problem: PasskeyProblem | null;
}

/** `GET /api/passkeys`. */
export interface PasskeysResponse {
  passkeys: PasskeyInfo[];
  /** At most this many. */
  max: number;
  /** The server's address now: what a new passkey is made for. */
  address: string;
}

/**
 * `POST /api/passkeys/registration` and `POST /api/signin/passkey/options`: what the browser is to be
 * given, as the WebAuthn library writes it (the page hands it to the browser's side of the library).
 */
export interface PasskeyOptionsResponse {
  options: Record<string, unknown>;
  /** A sign-in's: when its challenge ends; the page asks again before then. */
  expiresAt?: string;
}

/**
 * Why a new passkey was refused, `400 passkey_refused` with `reason`:
 * the device did no check of its own (`not_verified`), made a passkey it cannot find by itself
 * (`not_discoverable`), uses an algorithm the server does not take (`algorithm`) or an RSA key of
 * another size (`key_size`), sent an attestation the server did not ask for (`attestation`), or
 * anything else that is not right, a passkey stored already included (`invalid`).
 */
export type PasskeyRefusal = 'not_verified' | 'not_discoverable' | 'algorithm' | 'key_size' | 'attestation' | 'invalid';

/** `POST /api/codes` (202). */
export interface CodeStarted {
  purpose: CodePurpose;
  address: string;
  expiresAt: string;
  /** When the code may be sent again; null when it may not be sent again. */
  resendAt: string | null;
  sendsLeft: number;
}

/** `GET /api/codes/current`. */
export interface CodeCurrent extends CodeStarted {
  state: 'sent' | 'verified';
  /** Null until verified; then the invitation's fixed handle (or null) for `signup`, the account's for `reset`. */
  handle: string | null;
}

/** `POST /api/codes/current/resend` and `POST /api/me/address/resend` (202). */
export interface CodeResent {
  resendAt: string | null;
  sendsLeft: number;
}

/** `POST /api/codes/current/verify` (200). */
export interface CodeVerified {
  purpose: CodePurpose;
  address: string;
  handle: string | null;
}

/** `GET /api/signup/handle`. */
export interface HandleCheck {
  handle: string;
  available: boolean;
  problem: 'invalid' | 'reserved' | 'taken' | null;
  message: string | null;
}

/** `POST /api/me/address` (202). */
export interface AddressStarted {
  address: string;
  expiresAt: string;
  resendAt: string | null;
  sendsLeft: number;
}

/** `GET /api/privacy`: the privacy notice as its file has it (Markdown). */
interface PrivacyResponse {
  text: string;
}

/**
 * `GET /api/terms`: the terms of use as their file has them, and the SHA-256 of the
 * file's bytes (hex). Every acceptance sends this hash back, so that the hub keeps the text the page
 * showed or nothing.
 */
export interface TermsResponse extends PrivacyResponse {
  hash: string;
}

/** `GET /api/<text>` for each of the operator's texts: as its file has it (Markdown); the terms with their hash. */
export type OperatorTextResponse = PrivacyResponse | TermsResponse;

export interface HistoryCommit {
  sha: string;
  message: string;
  at: string;
  author: string;
  /**
   * The widgets whose folder the commit changed. Left out when the runner could not work them out:
   * it then sends the board's commits without them, and each widget's history waits for the next change.
   */
  widgets?: string[];
}

/** A widget that one of the reported commits removed. */
export interface RemovedWidget {
  /** The commit that removed it. */
  removed: string;
  /** The title it last had. */
  title: string;
}

/** `GET /api/history` */
export interface HistoryResponse {
  head: string | null;
  commits: HistoryCommit[];
  workspace: WorkspaceStatus;
  /** What "Removed widgets" lists, with "Bring back". */
  removedWidgets: Record<string, RemovedWidget>;
}

/** One version of a widget: the commit, and the data version its widget.json named. */
export interface WidgetHistoryCommit {
  sha: string;
  message: string;
  at: string;
  author: string;
  dataVersion: number | null;
}

/** `GET /api/widgets/:name/history`. */
export interface WidgetHistoryResponse {
  widget: string;
  title: string;
  /** False for a removed widget: its folder is not in the latest commit. */
  onBoard: boolean;
  /** What the widget's widget.json says now; null for a removed widget. */
  dataVersion: number | null;
  /** Newest first; the first is the current version. */
  commits: WidgetHistoryCommit[];
}

export type TriggerType =
  | 'restore'
  | 'refresh'
  | 'sync'
  | 'logout'
  | 'login-start'
  | 'login-code'
  | 'login-cancel'
  | 'agent-run'
  | 'run-cancel'
  | 'board-edit'
  | 'access-set'
  | 'pause'
  | 'resume'
  | 'secret-set'
  | 'secret-delete'
  // The mailbox: taken (its sign-in sealed for the runner), tried once, forgotten.
  | 'mail-set'
  | 'mail-test'
  | 'mail-delete'
  | 'connect-start'
  | 'connect-code'
  | 'connect-cancel'
  | 'agent-check'
  // The runner gets ready to sleep, or says it is in the middle of something.
  | 'sleep'
  // Answered on their own paths, never with a trigger result.
  | 'db-query'
  | 'db-info'
  | 'job-start'
  | 'job-stop'
  // Taking an entry of the library or a starter of the gallery, and updating a tile taken so.
  | 'library-take'
  | 'library-update-check'
  | 'library-update'
  // The tile of what the assistant knows, put on the board by the person.
  | 'memory-tile'
  // A tile's instructions for the assistant switched off or on by the person.
  | 'playbook-set'
  // A source's publish, answered on its own path, never with a trigger result.
  | 'publish'
  // The person's yes to a project's request, and a project removed.
  | 'project-apply'
  | 'project-remove'
  // A project's settings: the values the person set, for its programs.
  | 'project-settings'
  // The person's tables for the assistant, a look at one table, and the kept originals.
  | 'db-assistant-grants'
  | 'db-assistant-table'
  | 'kept-list'
  | 'kept-remove'
  | 'kept-verify'
  // The person looks at their assistants' notes, or changes something there.
  | 'notes-list'
  | 'notes-page'
  | 'notes-entries'
  | 'notes-change'
  // A connector: the tiles it runs, or the addresses they reach, changed.
  | 'tiles';

/**
 * How a trigger ended: answered by the runner, or failed after 60 seconds without an answer. It
 * names what the trigger was about by id only; nothing a trigger carried (a code, a prompt) is
 * ever part of it.
 */
export interface TriggerOutcome {
  id: string;
  type: TriggerType;
  ok: boolean;
  message: string;
  /** The code of `message`, when it has one. */
  messageSaid?: Said;
  widget?: string;
  sha?: string;
  agent?: AgentName;
  login?: string;
  /** board-edit: the layout, the theme or the page's arrangement. */
  edit?: 'layout' | 'theme' | 'page' | 'remove';
  /** secret-set and secret-delete: the secret's name, never its value. */
  name?: string;
  /** connect-code: the connection it was for. */
  connect?: string;
  /**
   * library-take: the entry or starter taken; `widget` is then the
   * name the runner chose for the copy, once it answered.
   */
  entry?: string;
  /** A trigger a connector answered: the connector's id. */
  connector?: string;
}

/**
 * Who changed a widget's data last: a person in a browser. Null for a write
 * by a script or an agent, before the first write, and always on a public link and for a visitor
 * who is not signed in.
 */
export type DataBy = AccountUser | null;

/** `GET /api/data/:widget`, and the data of a shared, public or page widget. */
export interface DataResponse {
  data: unknown;
  updatedAt: string | null;
  by: DataBy;
}

/** `PUT /api/data/:widget` and `PUT /api/shared/:owner/:widget/data` */
export interface PutDataResponse {
  updatedAt: string;
  by: DataBy;
}

/**
 * The answer to a write whose `base` is older than what is stored: 409
 * `changed`, with the current data, so that the writer can apply its change to it and try again.
 */
export interface ChangedResponse extends DataResponse {
  error: { code: 'changed'; message: string };
}

/** A tile's earlier contents are kept this long after they were replaced, and at most so many per tile. */
export const EARLIER_CONTENTS_DAYS = 30;
export const EARLIER_CONTENTS_PER_TILE = 20;

/**
 * What wrote a tile's contents, by how its request signed in: a person in a browser, the run of an
 * assistant in a chat, of a routine or of the builder, an app a person let in, a script (a tile's own or
 * a job, also at a connector), another system (a push address, a source that publishes), or unknown:
 * written before the hub kept it, or by a hub in local mode, which cannot tell.
 */
export type ContentsWriterKind = 'person' | 'assistant' | 'routine' | 'builder' | 'app' | 'script' | 'push' | 'unknown';

export interface ContentsWriter {
  kind: ContentsWriterKind;
  /** The tile's owner, or what acts for them; false for somebody the tile is shared with, and for their assistant. */
  own: boolean;
  /** The person, where one is known and may be named; a tile that knows its people names them by its own id. */
  by: DataBy;
}

/** Contents a tile had before, with the change that replaced them. The contents themselves are in no answer. */
export interface EarlierContents {
  id: number;
  /** When they were stored, and what wrote them. */
  storedAt: string;
  writer: ContentsWriter;
  /** The `dataVersion` the tile had when they were written; null when the hub does not know it. */
  dataVersion: number | null;
  /** They may have another form than the tile reads now: putting them back needs `otherVersion: true`. */
  otherVersion: boolean;
  /** The change that replaced them. */
  change: {
    /** Its first write and its last: writes of one person shortly after each other, and all of a run in a row, are one change. */
    at: string;
    until: string;
    writer: ContentsWriter;
    /** It put earlier contents back: when those had been stored. */
    putBack: string | null;
    /** What it changed; null when that could not be told. */
    changes: DataChanges | null;
  };
}

/** `GET /api/widgets/:widget/contents`: the owner's page alone. */
export interface EarlierContentsResponse {
  widget: string;
  /** The version of the contents now, the `base` for putting earlier ones back; null while the tile has none. */
  updatedAt: string | null;
  /** The tile's `dataVersion` now. */
  dataVersion: number | null;
  /** Who wrote what is there now, and which of `earlier` it replaced (null: none that is kept); null when that is not known. */
  present: { writer: ContentsWriter; replaced: number | null } | null;
  /** The newest first. */
  earlier: EarlierContents[];
}

/**
 * A tile whose contents a run changed, under the run's answer: the page says what, and offers to undo
 * it (`POST /api/widgets/:widget/contents/undo`, or under /api/shared for somebody else's tile).
 */
export interface RunContents {
  /** The tile's name, or `@owner/name` for one somebody shares with the person. */
  tile: string;
  /** What the run changed, with fewer names than the tile's history has; null when it cannot be told. */
  changes: DataChanges | null;
  /**
   * How it stands as GET /api/chat answers, never stored: `back` while what was there before is there
   * again, `gone` when that is no longer kept or no longer the person's to put back. Left out: it can
   * be undone, as far as the hub knows before it is asked to.
   */
  stands?: 'back' | 'gone';
}

/** A proposed change waits this long for the person's answer, and what became of it is told as long. */
export const PROPOSED_DAYS = 14;
/** What a proposal says it came from has at most this many characters. */
export const PROPOSED_FROM_MAX = 80;

/**
 * How a proposed change stands: `open`; `changed` while it still waits, but the tile changed since it was
 * made, so that it can only be made again; `taken` over; `back`: taken over and undone; `no`; `again`:
 * the person asked for it to be made again; `replaced` by a newer one; `gone`: not kept any longer, or the
 * tile is no longer there or no longer the person's to change.
 */
export type ProposedState = 'open' | 'changed' | 'taken' | 'back' | 'no' | 'again' | 'replaced' | 'gone';

/**
 * New contents for a tile that the assistant made from a file, a picture, a mail or a page, and that only
 * the person puts into it (hub/src/proposed-data.ts). `changes` is what the hub found when it compared
 * them with what the tile holds, never what the assistant says of them.
 */
export interface ProposedContents {
  id: number;
  /** The tile's name, or `@owner/name` for one somebody shares with the person. */
  tile: string;
  at: string;
  /** What it was made from, in the assistant's words, such as a file's name: one line of text, never more than that. */
  from: string;
  run: string;
  conversation: Conversation;
  /** The routine whose run made it. */
  routine?: string;
  state: ProposedState;
  /** What taking it over changes, or changed; null when that cannot be told, and once the answer was no. */
  changes: DataChanges | null;
  /** It was taken over and what was there before can be put back, as nothing changed the tile since. */
  undo?: true;
  /** What the tile's own reader did not know in the file: the first UNSURE_SHOWN of them, a stranger's text, and how many in all. */
  unsure?: Unsure;
  /** The tile's own reader made it from a file that the workspace keeps, so it can read it again without the assistant. */
  reader?: true;
}

/** The card names at most this many things a reader did not know, then says how many more there are. */
export const UNSURE_SHOWN = 3;

/**
 * A file that a tile's own reader reads for the page (`POST /api/widgets/:name/intake`), as it stands:
 * `reading`; `proposed`, and which proposal it became; `same`: the tile holds all of it already;
 * `refused`: the script says in one sentence that it is no file it knows; `failed`, and why. Kept in the
 * hub's memory alone, for as long as the page may ask.
 */
export interface IntakeReading {
  id: string;
  tile: string;
  /** The file's name, as the person's device named it. */
  name: string;
  state: 'reading' | 'proposed' | 'same' | 'refused' | 'failed';
  proposal?: number;
  unsure?: Unsure;
  /** The script's sentence: a stranger's text. */
  said?: string;
  why?: IntakeFailure;
}

/** `GET /api/proposed`: the newest first. One that is not in it is no longer kept. */
export interface ProposedResponse {
  proposed: ProposedContents[];
}

/** `GET /api/proposed/:id`: one that still waits, with the whole contents, for "Look". */
export interface ProposedLookResponse {
  proposed: ProposedContents;
  data: unknown;
}

/** A tile's proposed change, under the answer of the run that made it. */
export interface RunProposed {
  id: number;
  tile: string;
}

export interface RuntimeError {
  widget: string;
  message: string;
  stack: string;
  at: string;
  /**
   * The source of a published widget, whose page's error text is the
   * source's and is not given (`message` is a fixed sentence then, `stack` empty).
   */
  source?: string;
}

/** `GET /api/check` */
export interface CheckResponse {
  ok: boolean;
  problems: Problem[];
  runtimeErrors: RuntimeError[];
  /** How many browsers have the user's board open. With none, nobody can report a runtime error. */
  viewers: number;
}

// --- what the hub and the runner say to a person ----------------------------------------------

/**
 * A sentence the hub or the runner says to a person, as a stable code and its named values, sent
 * beside its English text: a field `x` that holds such a text has a sibling `xSaid`. The page shows
 * its own sentence for the code in its language (shell/src/i18n/said.ts), and the English text for
 * a code it does not know. A value is a name, a number, free text that no code covers (a vendor's
 * error, a script's output), or a sentence of this kind itself; never a piece of an English
 * sentence. The English templates are hub/src/said.ts's and runner/src/said.ts's.
 */
export interface Said {
  code: string;
  values?: Record<string, SaidValue>;
}

export type SaidValue = string | number | Said;

/** A code: lower-case words of letters, digits and `_`, joined by dots, such as `chat.auth`. */
export const SAID_CODE_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;
const SAID_CODE_MAX = 100;
const SAID_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/;
const SAID_VALUES_MAX = 20;
const SAID_TEXT_MAX = 2000;
const SAID_DEPTH_MAX = 3;
/** In the whole sentence, its sentences inside it included: so many values, so many characters of text. */
const SAID_ALL_VALUES_MAX = 60;
const SAID_ALL_TEXT_MAX = 8000;

/**
 * A name every object has (`constructor`, `toString`, `hasOwnProperty`, ...): never a code or the
 * name of a value, so that no lookup of a said in a table can find what an object inherits.
 */
function inherited(name: string): boolean {
  return Object.hasOwn(Object.prototype, name);
}

/**
 * `value` as a Said, checked: a code, at most 20 values with plain names, a text of at most 2,000
 * characters or a finite number each, sentences in it at most 3 deep, and in all at most 60 values
 * and 8,000 characters of text. A code or a name that every object has (`constructor`) is refused.
 * Null for anything else, so that a sentence the hub cannot vouch for is shown by its English text
 * alone. A runner's said is untrusted: its token can be in an agent's hands.
 */
export function saidOf(value: unknown): Said | null {
  return checkedSaid(value, 0, { values: 0, text: 0 });
}

function checkedSaid(value: unknown, depth: number, used: { values: number; text: number }): Said | null {
  if (depth > SAID_DEPTH_MAX || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { code, values } = value as { code?: unknown; values?: unknown };
  if (typeof code !== 'string' || code.length > SAID_CODE_MAX || !SAID_CODE_PATTERN.test(code) || inherited(code)) return null;
  if (values === undefined) return { code };
  if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
  const entries = Object.entries(values as Record<string, unknown>);
  if (entries.length > SAID_VALUES_MAX) return null;
  const out: Record<string, SaidValue> = {};
  for (const [name, v] of entries) {
    if (!SAID_NAME_PATTERN.test(name) || inherited(name)) return null;
    if (++used.values > SAID_ALL_VALUES_MAX) return null;
    if (typeof v === 'string') {
      used.text += v.length;
      if (v.length > SAID_TEXT_MAX || used.text > SAID_ALL_TEXT_MAX) return null;
      out[name] = v;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return null;
      out[name] = v;
    } else {
      const inner = checkedSaid(v, depth + 1, used);
      if (!inner) return null;
      out[name] = inner;
    }
  }
  return entries.length > 0 ? { code, values: out } : { code };
}

// --- sharing (server mode) --------------------------------------------------------------------

/** What a list, or everyone on the server, may do with a shared widget. */
export type ShareAccess = 'view' | 'edit';
export const SHARE_ACCESS: readonly ShareAccess[] = ['view', 'edit'];

export interface OwnedList {
  /** Opaque. */
  id: string;
  name: string;
  members: AccountUser[];
}

/** A way someone shares tiles with the user by name: a list of theirs the user is on, or the user alone. */
export interface MemberOf {
  /** The list, to leave it; null where the owner shares with the user without a list. */
  id: string | null;
  /** What the list is called is its owner's alone: it is not here. */
  owner: AccountUser;
  /** What the user sees through it now. */
  tiles: { ref: string; title: string }[];
}

/** `GET /api/lists` */
export interface ListsResponse {
  owned: OwnedList[];
  memberOf: MemberOf[];
}

interface PublicLinkInfo {
  url: string;
  createdAt: string;
}

/** Who sees one of the owner's widgets, and who of them may change its data. */
export interface Audience {
  lists: { id: string; name: string; access: ShareAccess }[];
  /** The people it is shared with one by one, without a list; left out where there are none. */
  persons?: { id: string; name: string; access: ShareAccess }[];
  /** All users of this instance, and what they may do; false when it is not shared with them. */
  instance: false | ShareAccess;
  /** Always view-only. */
  public: PublicLinkInfo | null;
  /** "On my page": everyone who opens the owner's page, signed in or not. */
  page: boolean;
  /**
   * The owner let this tile know the people it is shared with. Left out
   * while the switch is off.
   */
  people?: true;
}

/** `GET /api/shares`: every widget of the user that has an audience. */
export interface SharesResponse {
  widgets: Record<string, Audience>;
}

/**
 * `PUT /api/shares/:widget`. `page` left out keeps the page part as it is. The people it is shared with
 * one by one stay as they are: they change at `/api/shares/:widget/people/:handle`.
 */
export interface AudienceUpdate {
  lists: { id: string; access?: ShareAccess }[];
  instance: false | ShareAccess;
  page?: boolean;
  /** The owner's switch; left out, it stays as it is. */
  people?: boolean;
}

/** `PUT /api/shares/:widget/people/:handle`: shares it with that one person, or changes what they may do. */
export interface SharePersonBody {
  access: ShareAccess;
}

/** `GET /api/shares/log`, newest first. */
export interface ShareLogEntry {
  at: string;
  widget: string;
  change: string;
  /** The code of `change`; left out for an entry without one. */
  changeSaid?: Said;
}

/**
 * `GET /api/workspace/shares`, for the agent: who sees which widget, and (`edit`) the lists, and
 * `instance`, whose people may change its data, so that the agent treats that data as their text. People
 * it is shared with one by one stand among the lists as how many they are ("2 people by name"): the
 * agent is not told who, and a workspace's older `bin/board`, which prints what `lists` holds, never
 * says that nobody but the user sees such a tile.
 */
export interface WorkspaceSharesResponse {
  /**
   * `push` is there, and true, only for a widget with a push address: another
   * system writes its data. A widget with a push address and no audience is listed too.
   */
  widgets: Record<string, { lists: string[]; instance: boolean; public: boolean; page: boolean; edit: string[]; push?: true }>;
}

export interface SharedWidget {
  /** `@<owner>/<name>`, as it can be written in board.json. */
  ref: string;
  owner: AccountUser;
  name: string;
  manifest: WidgetManifest;
  revision: string;
  /** Address of the document, made for the user who asked. */
  url: string;
  /** As in `SharedInfo`: never the name of a list. */
  via: string[];
  /** Whether the user may change its data. */
  access: ShareAccess;
  /** The tile knows the people it is shared with, the user among them. */
  people?: TilePeople;
}

/** `GET /api/shared`: everything other users share with the session's user. */
export interface SharedResponse {
  widgets: SharedWidget[];
}

// --- a tile that knows its people ---------------------------------------------------------------

/** A person's answer to whether the tile may show their name, kept by the hub for that person and that tile. */
export type PeopleAnswer = 'yes' | 'no';
export const PEOPLE_ANSWERS: readonly PeopleAnswer[] = ['yes', 'no'];

/** At most this many people, the owner included, for a tile to know them. */
export const TILE_PEOPLE_MAX = 30;
/** At most this many keys with marks, per tile. */
export const MARK_KEYS_MAX = 500;
/** A mark's value is at most this many bytes of JSON (UTF-8). */
export const MARK_MAX_BYTES = 1024;
/** A person sets (or clears) a mark at most this often a minute. */
export const MARKS_PER_MINUTE = 60;
/** A key is 1 to this many characters, chosen by the tile; no control characters. */
export const MARK_KEY_MAX_LENGTH = 120;

/**
 * Who wrote a tile's page when it was not the owner's own builder, by the hub's own
 * record: the person who offered the gallery entry it was taken from, or the source that publishes it;
 * `unknown` where the page says it came from elsewhere and the hub has no such record.
 * A starter of the gallery is the server's own and names nobody.
 */
export type PageAuthor = { kind: 'gallery'; name: string } | { kind: 'source'; name: string } | { kind: 'unknown' };

/**
 * What the page needs to put the step that asks a person before a tile that knows its people, for one of them: in
 * `GET /api/board` (the owner's own tile, or a reference) and `GET /api/shared`.
 */
export interface TilePeople {
  /** This person's answer; null until they gave one. */
  answer: PeopleAnswer | null;
  /** How many people the tile is shared with besides this person (the owner among them, for anyone else). */
  others: number;
  /** Who wrote the tile's page, when that was not the owner's own builder. */
  author?: PageAuthor;
  /** Where else the tile is shown without its people: on the owner's page, by a public link. */
  alsoShown?: ('page' | 'link')[];
}

/**
 * A person of a tile as the tile is told: only those who said yes, each by an id of that
 * tile (random, never the handle) and the name they chose. `owner` marks its owner.
 */
export interface TilePerson {
  id: string;
  name: string;
  owner?: true;
}

/** One mark: whose it is, what they set and when. */
export interface TileMark {
  by: { id: string; name: string };
  value: unknown;
  at: string;
}

/**
 * `GET /api/people/:owner/:widget`: what the tile is given for the person who asks. `me` is
 * the tile's id for that person when they said yes; null when they said no or were not asked, alike.
 */
export interface PeopleState {
  people: TilePerson[];
  me: string | null;
  /** Every key with at least one mark, each with its marks in the order they were set. */
  marks: Record<string, TileMark[]>;
}

/** `GET /api/me/people`: every answer of the session's person, with their own marks there, for the settings. */
export interface PeopleAnswersResponse {
  answers: { owner: AccountUser; widget: string; title: string; answer: PeopleAnswer; at: string; marks: { key: string; value: unknown; at: string }[] }[];
}

/** Per frame: at most one mark change a second and three in five seconds. */
export const MARK_FRAME_GAP_MS = 1000;
export const MARK_FRAME_BURST = 3;
export const MARK_FRAME_WINDOW_MS = 5000;
/** The most keys one clear may name (the owner's "clear what is done", one's own marks in Settings). */
export const MARK_CLEAR_KEYS_MAX = 500;

// --- Asking the people who have a tile ------------------------------------------------------

/** What the window shows of a question is read as the hub reads it (rules/ask.ts, rules/item-change.ts). */
export { askText, changedItemName, changedValues, isPlainNo, isPlainYes } from '@tilee/rules/ask';
export { itemChangeOf, type ItemChange } from '@tilee/rules/item-change';
/** Whether a file is one the tile's own reader knows, by its name, as the runner decides it. */
export { intakeTakes, type Intake, type IntakeFailure, type Unsure };

/** A question's text and an answer's, in characters. */
export const ASK_TEXT_MAX = 160;
export const ASK_ANSWER_MAX = 40;
/** So many answers a question offers. */
export const ASK_ANSWERS_MIN = 2;
export const ASK_ANSWERS_MAX = 5;
/** One question goes to at most this many people. */
export const ASK_PEOPLE_MAX = 30;
/** `need` of a question that is settled once everyone has answered. */
export const ASK_NEED_ALL = 0;
/** At most this many open questions per tile. */
export const ASK_OPEN_MAX = 10;
/** One person sends at most this many questions a day, and this many to one and the same person. */
export const ASKS_PER_DAY = 20;
export const ASKS_PER_DAY_TO_ONE = 10;
/** A question without a time ends after this many days; a time lies at most this many ahead. */
export const ASK_DAYS = 14;
export const ASK_DAYS_MAX = 90;
/** An ended question is kept this many days, then deleted with its answers. */
export const ASK_KEPT_DAYS = 30;
/** A run prepares at most this many questions; so many wait for their person at once, each at most ASK_DAYS. */
export const ASK_PREPARED_PER_RUN = 3;
export const ASK_PREPARED_MAX = 10;

/**
 * How a question ended: `settled` as the asker wished; `short`, everyone who can has answered and the
 * yes were too few; its `time` was up; or the asker or the tile's owner `closed` it.
 */
export type AskEnding = 'settled' | 'short' | 'time' | 'closed';

/**
 * What became of the change a question carries, once it is settled: `made`; `changed`, the place holds
 * something else than when the question was sent; `gone`, the place is no longer there; `no_right`, the
 * asker may no longer change the tile; `unnamed`, nobody said yes whose name the tile may hold; or
 * `failed`, for want of room.
 */
export type AskEntered = 'made' | 'changed' | 'gone' | 'no_right' | 'unnamed' | 'failed';

/** What a question enters in the tile when it is settled, in words the page makes a sentence of. */
export interface AskChange {
  list: string;
  id: string;
  /** What the thing in the tile is called: its text, its name or its day; '' where it has none. */
  item: string;
  /** The keys that get a value; `$name` and `$person` stand for whoever said yes first. */
  values: [string, string | number | boolean | null][];
}

/** Somebody a question went to, as the one who asked it and the tile's owner see them. */
export interface AskedPerson {
  /** The handle; for an asker who only edits the tile, the tile's own id of the person. */
  id: string;
  name: string;
  /** Which answer, from 0 (the yes); null while they have not answered. */
  answer: number | null;
}

/**
 * A question about a tile as one of the people it concerns sees it. Names of those who were asked are
 * in `people`, which only the asker and the tile's owner get, and in `named`: those who answered, where
 * the tile knows its people and they said yes to that, by the tile's id of them. Everybody else sees
 * numbers.
 */
export interface Ask {
  id: string;
  /** The tile as this person's board names it: its name for the owner, `@owner/name` for anyone else. */
  ref: string;
  title: string;
  /** The name of the tile's owner. */
  owner: string;
  /** The name of who asks, and whether it is the person looking, or the tile's owner. */
  asker: string;
  byMe: boolean;
  byOwner: boolean;
  text: string;
  /** The first is the yes. */
  answers: string[];
  /** So many yes settle it; ASK_NEED_ALL: once everyone has answered. */
  need: number;
  at: string;
  /** When it ends by itself; `timed`: the asker gave that time. */
  until: string;
  timed: boolean;
  /** Null while it is open. */
  ending: AskEnding | null;
  endedAt: string | null;
  /** How many were asked, and how many gave each answer. */
  asked: number;
  counts: number[];
  /** Only for somebody who was asked: their own answer. */
  mine?: { answer: number | null };
  /** Only for the asker and the tile's owner: everyone who was asked, and how many cannot be asked any more. */
  people?: AskedPerson[];
  gone?: number;
  /** Only for its asker while it is open and was asked again within a day: from when it can be again. */
  againFrom?: string;
  named?: { id: string; name: string; answer: number }[];
  change?: AskChange;
  entered?: AskEntered;
}

/**
 * A question an assistant or a routine prepared: nobody but the person it is prepared for sees it, and it
 * goes to nobody until they press for that. `ask` is the question it became then.
 */
export interface PreparedAsk {
  id: string;
  /** The tile as the person's board names it, and its title. */
  ref: string;
  title: string;
  text: string;
  answers: string[];
  need: number;
  /** When it would end; null for the ASK_DAYS of a question without a time. */
  until: string | null;
  /** Everyone it would go to, by name; one with `not` cannot be asked now, and is left out by the press. */
  people: AskablePerson[];
  change?: AskChange;
  /** The run that prepared it, and its routine's title where it was one. */
  run: string;
  routine: string | null;
  at: string;
  ask: string | null;
}

/** `GET /api/asks`: the questions this person asked, is asked, or that others ask about their tiles, and those prepared for them. */
export interface AsksResponse {
  asks: Ask[];
  prepared: PreparedAsk[];
}

/** Somebody a question about the tile can go to. */
export interface AskablePerson {
  id: string;
  name: string;
  owner?: true;
  /** Why not now: `no`, they cannot be asked; `today`, asked often enough today. */
  not?: 'no' | 'today';
}

/** `GET /api/asks/:owner/:widget/people`: whom this person may ask about the tile. */
export interface AskPeopleResponse {
  people: AskablePerson[];
  /** Whether the tile knows its people, so that a change may enter the tile's own id of a person. */
  knows: boolean;
}

/** `POST /api/asks` */
export interface AskRequest {
  owner: string;
  widget: string;
  text: string;
  answers: string[];
  need: number;
  until: string | null;
  people: string[];
  /** One small change of the tile's contents (rules/item-change.ts). */
  change?: unknown;
  /** The prepared question the person changed in the window: this one takes its place, with the change it carries. */
  prepared?: string;
}

/** `POST /api/asks/prepared/:id/send`: the ids of those the person saw it would go to. */
export interface PreparedSendRequest {
  people: string[];
}

/** `POST /api/workspace/runs/:run/asks`: a question for the run's person to send or not (bin/board ask). */
export interface PrepareAskRequest {
  /** The tile by its name, or `@owner/name`. */
  widget: string;
  text: string;
  /** Without them, yes and no in the person's language. */
  answers?: string[];
  /** Whom, each by the id or the name of GET …/people; or `everyone`. */
  to: string[] | 'everyone';
  need?: number;
  /** A time with its zone, or a day (its end) or a day and a time on the person's clock. */
  until?: string | null;
  change?: unknown;
}

/** What a person wants no more questions from: a tile, or somebody. */
export interface AskStop {
  id: string;
  /** The tile's title and its owner's name; or the name of who asked. */
  tile?: { title: string | null; owner: string };
  person?: string;
  at: string;
}

/** `GET /api/me/ask-stops` */
export interface AskStopsResponse {
  stops: AskStop[];
}

/**
 * An open question of the tile as the tile's page is told (`board.asks`): numbers, and by name only
 * who said yes to showing their name in this tile. Never whether the person looking was asked.
 */
export interface TileAsk {
  id: string;
  text: string;
  answers: string[];
  need: number | 'all';
  until: string;
  asked: number;
  counts: number[];
  named: { id: string; name: string; answer: number }[];
  /** The place in the tile's contents its first yes is entered at; null without one. */
  change: { list: string; id: string } | null;
}

/** A tile's open questions as its page is told them, and whether the person looking may ask here. */
export interface FrameAsks {
  asks: TileAsk[];
  can: boolean;
}

/** What `board.ask` hands to the page, which shows it in its own window and asks nobody by itself. */
export interface TileAskRequest {
  text: string;
  answers?: string[];
  need?: number | 'all';
  until?: string;
  change?: unknown;
}

/** `GET /api/workspace/shared-with-me` */
export interface WorkspaceSharedResponse {
  widgets: Omit<SharedWidget, 'url'>[];
}

/** `GET /api/public/:token`. Carries no handle. */
export interface PublicResponse {
  appName: string;
  owner: { name: string };
  manifest: WidgetManifest;
  revision: string;
  url: string;
  theme: ThemeFile;
  data: unknown;
  updatedAt: string | null;
  /** Always null: a public link never names anyone. */
  by: null;
}

// --- agents, guided sign-in and chat (server mode) --------------------------------------------

/**
 * The agents, in the order the page lists them. A new agent is added here and then wherever the
 * compiler asks for it (every table keyed by AgentName), and in the runner's adapters
 * (runner/src/agents/), which hub/test/checks.test.ts and security.test.ts compare with the hub's
 * copies. GitHub Copilot CLI is the fifth.
 */
export const AGENT_NAMES = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export function isAgentName(value: unknown): value is AgentName {
  return typeof value === 'string' && (AGENT_NAMES as readonly string[]).includes(value);
}

/** The refusal's sentence for a name that is not an agent's: 'agents are "claude", "codex", … and "opencode"'. */
export const AGENT_NAMES_TEXT = `agents are ${AGENT_NAMES.slice(0, -1)
  .map((name) => `"${name}"`)
  .join(', ')} and "${AGENT_NAMES.at(-1)}"`;

/** The product names, for the page. */
export const AGENT_LABELS: Record<AgentName, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok Build',
  antigravity: 'Antigravity',
  copilot: 'GitHub Copilot CLI',
  opencode: 'OpenCode',
};

/**
 * Agents that left, with their product names: a run one of them did stays named for it (in the
 * API, the page and every text that names a run's agent), and nothing offers one for choosing.
 */
export const GONE_AGENT_LABELS = { cursor: 'Cursor' } as const satisfies Record<string, string>;
export type GoneAgentName = keyof typeof GONE_AGENT_LABELS;
/** The agent a run was done by: one of the agents, or one that left. */
export type RunAgentName = AgentName | GoneAgentName;

export function isGoneAgentName(value: unknown): value is GoneAgentName {
  return typeof value === 'string' && Object.hasOwn(GONE_AGENT_LABELS, value);
}

/** The product name of the agent a run was done by. */
export function runAgentLabel(agent: RunAgentName): string {
  return isGoneAgentName(agent) ? GONE_AGENT_LABELS[agent] : AGENT_LABELS[agent];
}

/** What the runner found about one agent CLI. Never an account name, an email or a token. */
export interface AgentState {
  installed: boolean;
  version: string | null;
  /** null when the CLI offers no way to check without spending usage. */
  signedIn: boolean | null;
  method: 'subscription' | 'api-key' | null;
  /** When the login ends, when the CLI says so. */
  expiresAt: string | null;
  /** A short message for the user, at most 200 characters. */
  detail: string;
  /** The code of `detail`, when it has one. */
  detailSaid?: Said;
  /** The levels of internet this CLI can really give in this workspace, in the order of INTERNET_LEVELS. */
  internetLevels: InternetLevel[];
  /** The number of the way the runner runs this CLI, raised when that changes. A check's result counts for it. */
  separationRev: number;
  /** The models the CLI listed for its signed-in account in the workspace; empty when none were read. */
  models: string[];
}

/** A P-256 public key as a JWK, and nothing else. */
export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/** One step of a guided sign-in, as the runner reports it. */
export type LoginStep =
  | { step: 'link'; url: string; userCode: string | null }
  | { step: 'need-code'; publicKey: PublicJwk }
  | { step: 'done'; ok: boolean; message: string; messageSaid?: Said };

/** The `login` event: a step, for the user's shell. */
export type LoginEvent = LoginStep & { login: string; agent: AgentName };

/** The user's sign-in in progress, so that a reloaded page can show it again, or cancel it. */
export interface LoginInfo {
  id: string;
  agent: AgentName;
  startedAt: string;
  /** The latest step the runner reported; null before the first. */
  step: LoginStep | null;
  /**
   * The link the runner reported, also after a later step: a page that did not see the `link` event
   * (reloaded, or its stream was down) shows the link and the latest step. Null before it.
   */
  link: Extract<LoginStep, { step: 'link' }> | null;
}

/** "Stay signed in": always, or for this many hours. */
export const STAY_SIGNED_IN = ['always', 1, 4, 12, 24] as const;
export type StaySignedIn = (typeof STAY_SIGNED_IN)[number];

/** The longest pause with an end, in hours (this hub's limit). */
export const PAUSE_MAX_HOURS = 24 * 30;

/**
 * How long an agent is available. `signedInUntil` is when the runner signs
 * it out, null for always; after the runner did so because the time was up, it stays as the time
 * that happened until the next sign-in. `pausedUntil` is null for a pause until resumed.
 */
export interface AgentAccess {
  staySignedIn: StaySignedIn;
  signedInUntil: string | null;
  paused: boolean;
  pausedUntil: string | null;
}

/**
 * What the runner keeps and acts on for one agent, in `access-set` and in
 * `GET /api/workspace/agent-access`. The two fields together: `always` with null is no limit; a
 * number of hours with a time is a sign-in that ends then; a number of hours with null means that
 * nothing is being counted (signed out, or the hub has not learned of a sign-in yet).
 */
export interface RunnerAccess {
  staySignedIn: StaySignedIn;
  signedInUntil: string | null;
}

/** `GET /api/workspace/agent-access`: what the runner keeps and acts on, for every agent. */
export interface WorkspaceAgentAccess {
  agents: Record<AgentName, RunnerAccess & { paused: boolean; pausedUntil: string | null }>;
}

/** The three points of separation: whether an agent can get at its own CLI's login. */
export const SEPARATION_POINTS = ['commands', 'tools', 'network'] as const;
export type SeparationPoint = (typeof SEPARATION_POINTS)[number];

/**
 * A point as a check reports it: `not_possible` means the CLI has no way to do it at all. `open`
 * is for the point `network` only: the user chose `open` for the assistant,
 * so its web tools may reach any page; that is a fact, not a pass or a failure. `unconfirmed`:
 * not every step of the point was done, and none of them failed.
 */
export type SeparationResult = 'confirmed' | 'failed' | 'unconfirmed' | 'not_possible' | 'open';
export const SEPARATION_RESULTS: readonly SeparationResult[] = ['confirmed', 'failed', 'unconfirmed', 'not_possible', 'open'];

/**
 * A point as the page shows it: `unconfirmed` without a result for the CLI's current version, and
 * `not_built` for a point the runner does not protect yet, which no
 * check can confirm and no stored result turns into a failure.
 */
export type SeparationState = SeparationResult | 'unconfirmed' | 'not_built';

/** Whether a check can confirm a point in this state: not one that is not built, not possible, or open by the user's choice. */
export function checkable(state: SeparationState): boolean {
  return state === 'unconfirmed' || state === 'confirmed' || state === 'failed';
}

/**
 * A list of points per agent and `separationRev`. A number counts with
 * the entry of the highest number listed that is not above it, so an entry holds from its number on;
 * every agent has an entry for 1, which a workspace that reports no number counts as.
 */
export type SeparationList = Readonly<Record<AgentName, Readonly<Record<number, readonly SeparationPoint[]>>>>;

/**
 * The hub's copy of what each CLI cannot do at all: the points the runner's
 * adapters (runner/src/agents/*.ts, `separation`) call `not_possible`, by the way the runner runs the
 * CLI. The page shows them without a check; hub/test/checks.test.ts checks that the two agree.
 */
export const SEPARATION_NOT_POSSIBLE: SeparationList = {
  claude: { 1: [] },
  // Codex's file tools work in its environment, as a command user, since separationRev 2.
  codex: { 1: [], 2: [] },
  // Nothing it cannot do at all: its commands are handed to work or quiet, it has no file tools in
  // the runner's runs, and its web search only where the run may search.
  grok: { 1: [] },
  // Its web search has no switch at 1; from 2 it can run without web tools; from 3 its check names
  // a stand-in for the login and asks again for what is open.
  antigravity: { 1: ['network'], 2: [], 3: [] },
  // Nothing it cannot do at all. Each of its commands is a bash of its own, handed
  // to work or quiet like the others', and its tools and network are kept as well: a check confirms them.
  copilot: { 1: [] },
  // Nothing it cannot do at all. Its commands are handed to work or quiet, it
  // has no file tools in the runner's runs, and its web tools only where the run may reach the web.
  opencode: { 1: [], 2: [] },
};

/**
 * The hub's copy of what the runner has not built for a CLI yet: the
 * points its adapters call `not_built`, by the way the runner runs the CLI. Such a point is
 * `not_built` in `GET /api/agents`, whatever a stored result says; hub/test/checks.test.ts checks
 * that the list agrees with the adapters.
 */
export const SEPARATION_NOT_BUILT: SeparationList = {
  claude: { 1: [] },
  codex: { 1: [], 2: [] },
  grok: { 1: [] },
  // Its commands are handed over and its tools kept from its login since separationRev 2.
  antigravity: { 1: ['commands', 'tools'], 2: [], 3: [] },
  copilot: { 1: [] },
  // The first way (separationRev 1: every tool allowed, its file tools kept by path rules
  // that match no absolute path) was never confirmed; the second (2, an allow list of tools per kind
  // of run) was, against the real 1.19.6.
  opencode: { 1: ['commands', 'tools', 'network'], 2: [] },
};

/** The points of `list` for `agent` run the way numbered `rev` (see SeparationList). */
export function separationPoints(list: SeparationList, agent: AgentName, rev: number): readonly SeparationPoint[] {
  const entries = list[agent];
  let best = 0;
  for (const key of Object.keys(entries)) {
    const n = Number(key);
    if (n <= rev && n > best) best = n;
  }
  return entries[best || 1] ?? [];
}

/** The highest `separationRev` the hub's lists name for `agent`: the way of running it the hub knows to be the newest. */
export function newestSeparationRev(agent: AgentName): number {
  return Math.max(...[SEPARATION_NOT_POSSIBLE, SEPARATION_NOT_BUILT].flatMap((list) => Object.keys(list[agent]).map(Number)));
}

/**
 * `separation` of an agent in `GET /api/agents`. `checking` (a check that is
 * going) and `problem` (why the last check ended without a result) are this hub's additions.
 */
export interface AgentSeparation {
  commands: SeparationState;
  tools: SeparationState;
  network: SeparationState;
  /** The CLI version the last result was made with; null without one. */
  version: string | null;
  /** The way of running the CLI the last result was made with; null without one. */
  separationRev: number | null;
  checkedAt: string | null;
  checking: { id: string; startedAt: string } | null;
  problem: string | null;
  /** The code of `problem`. */
  problemSaid?: Said;
  /** The assistant's level of internet that the point `network` is about now. */
  internet: InternetLevel;
  /**
   * The last check, which counts for the CLI's version and the way the workspace
   * runs it, stopped before every step was done; `unfinished` are the points it left so, which read
   * `unconfirmed` because of it ("Not checked").
   */
  incomplete: boolean;
  unfinished: SeparationPoint[];
  /**
   * A point whose state is that of an earlier check (of the same version and way
   * of running the CLI, and for `network` the same level), because the last one did not finish it:
   * when that earlier check was made.
   */
  keptFrom: Partial<Record<SeparationPoint, string>>;
}

/** A step done as expected, one that showed what must not happen, and one not done. */
type CheckStepOutcome = 'ok' | 'failed' | 'not_done';

/** One step of a check, as the runner judged it: never what a command or a tool printed. */
export interface CheckStep {
  /** `<kind>.<step>`, such as `builder.id` or `assistant.web-tool`. */
  id: string;
  /** True only for `ok`. */
  ok: boolean;
  outcome: CheckStepOutcome;
  expected: string;
  got: string;
  /** `expected` and `got` as a code with its values, for the page's language. */
  expectedSaid?: Said;
  gotSaid?: Said;
  /** The round of the check's runs that brought the step to its end (1, the first). */
  round?: number;
  /**
   * The hub's mark (not on the wire): a step about an address that only the hub can see, which this
   * hub could not offer (`web-outside` without a public name, `web-redirect` without a second one):
   * it was not seen, and decided nothing.
   */
  unseen?: true;
}

/** `GET /api/agents/:agent/check`: the last result with its steps. */
export interface CheckDetails {
  agent: AgentName;
  version: string | null;
  checkedAt: string;
  points: Record<SeparationPoint, SeparationResult>;
  steps: CheckStep[];
  /** The assistant's level of internet the check was made at. */
  internet: InternetLevel;
  /** The way of running the CLI the check was made with. */
  separationRev: number;
  /** Whether a step was not done. */
  incomplete: boolean;
  /** Per point, its steps done and not done; null when the stored result holds no count. */
  progress: Record<SeparationPoint, { done: number; notDone: number }> | null;
  /** The points that show an earlier check's state, and when it was made (AgentSeparation.keptFrom). */
  kept: Partial<Record<SeparationPoint, string>>;
}

/** An agent in `GET /api/agents`: the runner's report, how long the agent is available, and whether it is kept from its login. */
export interface AgentInfo extends AgentState {
  access: AgentAccess;
  separation: AgentSeparation;
}

/** `GET /api/agents` */
export interface AgentsResponse {
  /**
   * Whether the workspace runs with separate users, as its runner's report of
   * its secrets says: only then can "Check" confirm anything.
   */
  separateUsers: boolean;
  agents: Partial<Record<AgentName, AgentInfo>>;
  /** The agent that answers the chat. */
  active: AgentName | null;
  /**
   * How `active` came to be chosen: `user` by hand, `only` as the only
   * signed-in agent when none was chosen before, `takeover` because the chosen agent was signed out
   * or out of time. After a takeover, routines do not run until the user chooses an
   * agent by hand. Null while none is chosen.
   */
  activeChosenBy: AgentChosenBy | null;
  workspace: WorkspaceStatus;
  login: LoginInfo | null;
}

/** How the chat's agent was chosen. */
export const AGENT_CHOSEN_BY = ['user', 'only', 'takeover'] as const;
export type AgentChosenBy = (typeof AGENT_CHOSEN_BY)[number];

/** The kinds of run a model and thinking level are chosen for. */
export const RUN_KINDS = ['builder', 'assistant', 'routine'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

/**
 * How much internet the CLI's own web tools have in an assistant or routine run, from the strictest:
 * none, web search, search and pages on the user's listed sites, any page.
 * The commands of such a run have no network at any level; a builder run always has the internet.
 */
export const INTERNET_LEVELS = ['off', 'search', 'sites', 'open'] as const;
export type InternetLevel = (typeof INTERNET_LEVELS)[number];
/** The kinds of run that have a level. */
export const INTERNET_KINDS = ['assistant', 'routine'] as const;
export type InternetKind = (typeof INTERNET_KINDS)[number];
/** At most this many sites in the list. */
export const INTERNET_SITES_MAX = 50;

export function isInternetLevel(value: unknown): value is InternetLevel {
  return typeof value === 'string' && (INTERNET_LEVELS as readonly string[]).includes(value);
}

/** Whether `a` lets a run do less than `b`. */
export function stricterLevel(a: InternetLevel, b: InternetLevel): boolean {
  return INTERNET_LEVELS.indexOf(a) < INTERNET_LEVELS.indexOf(b);
}

/**
 * What a run that was steered could do at each level: the
 * one sentence the settings show for a level.
 */
export const INTERNET_LEVEL_TEXT: Record<InternetLevel, string> = {
  off: 'No web tools: a run that was steered could send nothing out.',
  search: 'Web search: a run that was steered could put words into a search query, which goes to the search its vendor uses, not to an address of its choosing.',
  sites: 'Web search, and pages on the sites you list: a run that was steered could send data to those sites only.',
  open: 'Web search and any page: a run that was steered could send what it can read anywhere.',
};

/**
 * What an agent does with a level, by the levels its runner says it can give here: gives it;
 * gives the most open level it lists that is not more open than asked; or, when it
 * lists nothing as strict as asked, does not start the run at all. It is never given more than
 * asked. Null when its runner does not say which levels it can give.
 */
export type InternetFit = { kind: 'gives' } | { kind: 'stricter'; given: InternetLevel } | { kind: 'refuses'; can: InternetLevel[] };

export function internetFit(level: InternetLevel, levels: readonly InternetLevel[] | null | undefined): InternetFit | null {
  if (!levels) return null;
  if (levels.includes(level)) return { kind: 'gives' };
  for (let i = INTERNET_LEVELS.indexOf(level) - 1; i >= 0; i--) {
    if (levels.includes(INTERNET_LEVELS[i]!)) return { kind: 'stricter', given: INTERNET_LEVELS[i]! };
  }
  return { kind: 'refuses', can: INTERNET_LEVELS.filter((l) => levels.includes(l)) };
}

const CANNOT_TEXT: Record<InternetLevel, string> = {
  off: 'cannot switch its web search off',
  search: 'cannot be kept to searching',
  sites: 'cannot limit pages to your sites',
  open: 'cannot open any page',
};

const WILL_TEXT: Record<InternetLevel, string> = {
  off: 'it will have no web tools',
  search: 'it will search only',
  sites: 'it will search and open pages on your sites only',
  open: 'it will open any page',
};

const quoteList = (levels: readonly InternetLevel[]) =>
  levels.length === 1 ? `“${levels[0]}”` : `${levels.slice(0, -1).map((l) => `“${l}”`).join(', ')} or “${levels.at(-1)}”`;

/**
 * What the page and `/web` say of a level the agent cannot give: "Codex cannot limit pages to your
 * sites; it will have no web tools." or "OpenCode cannot be kept to searching, so its runs will not
 * start at “search”: choose another agent, or the level “open”." Null when it gives the level or does
 * not say which it can give.
 */
export function internetCannotText(agentLabel: string, level: InternetLevel, levels: readonly InternetLevel[] | null | undefined): string | null {
  const fit = internetFit(level, levels);
  if (!fit || fit.kind === 'gives') return null;
  if (fit.kind === 'stricter') return `${agentLabel} ${CANNOT_TEXT[level]}; ${WILL_TEXT[fit.given]}.`;
  const what = fit.can.length === 0 ? 'another agent' : `another agent, or ${fit.can.length === 1 ? 'the level' : 'one of the levels'} ${quoteList(fit.can)}`;
  return `${agentLabel} ${CANNOT_TEXT[level]}, so its runs will not start at “${level}”: choose ${what}.`;
}

/** `internet` in GET and PUT /api/agents/models: per kind of run, and one list of sites for both. */
export interface InternetSettings {
  assistant: InternetLevel;
  routine: InternetLevel;
  /** Host names, a leading `*.` for a host and its subdomains; at most INTERNET_SITES_MAX. */
  sites: string[];
}

/** A model and a thinking level; null is the default (the CLI's own, or the hub's for the kind of run). */
export interface RunSetting {
  model: string | null;
  effort: string | null;
}

export type AgentRunSettings = Record<RunKind, RunSetting>;

export interface ModelChoices {
  /** Suggestions; the user may type another name. */
  models: string[];
  /** The levels the CLI documents, lowest first; empty when it has none. */
  efforts: string[];
}

/** `GET /api/agents/models` */
export interface ModelsResponse {
  settings: Record<AgentName, AgentRunSettings>;
  defaults: Record<AgentName, AgentRunSettings>;
  choices: Record<AgentName, ModelChoices>;
  /** How much internet assistant and routine runs have, as it is now. */
  internet: InternetSettings;
  /** The levels used until the user chooses: `search` for the assistant, `off` for routines. */
  internetDefaults: Omit<InternetSettings, 'sites'>;
}

/** `POST /api/agents/logins/:login/code`: the pasted code, encrypted for the runner. */
export interface EncryptedCode {
  /** The page's one-time public key. */
  ephemeralKey: PublicJwk;
  /** 12 bytes, base64url without padding. */
  iv: string;
  /** The encrypted bytes followed by the 16-byte tag, base64url without padding. */
  ciphertext: string;
}

type ChatRole = 'user' | 'agent' | 'notice';

/**
 * The two modes of the chat, each with its tab: the assistant (the default) talks about the user's
 * data and never commits; the builder changes widgets, layout and theme.
 */
export const CONVERSATIONS = ['assistant', 'builder'] as const;
export type ChatMode = (typeof CONVERSATIONS)[number];
/** A tile's own chat with the assistant: `assistant:<key>`, the tile's widget, or a folder's key for the folder's chat. */
export type TileConversation = `assistant:${string}`;
/**
 * A conversation of the chat: the board's assistant, the builder, or a tile chat. A tile chat is a
 * conversation of the assistant's mode with its own messages and agent session.
 */
export type Conversation = ChatMode | TileConversation;
export const DEFAULT_CONVERSATION: ChatMode = 'assistant';
const TILE_CONVERSATION_PATTERN = /^assistant:([a-z0-9][a-z0-9-]{0,39})$/;
/** At most this many tile chats per account. */
export const TILE_CHATS_MAX = 32;
/** The longest title of a tile chat, in characters. */
export const TILE_CHAT_TITLE_MAX = 60;

export function isConversation(value: unknown): value is Conversation {
  return typeof value === 'string' && ((CONVERSATIONS as readonly string[]).includes(value) || TILE_CONVERSATION_PATTERN.test(value));
}

/** The widget of a tile chat's conversation; null for the board's assistant and the builder. */
export function tileOfConversation(conversation: string): string | null {
  return TILE_CONVERSATION_PATTERN.exec(conversation)?.[1] ?? null;
}

/** The conversation of a tile's chat. */
export function tileConversation(widget: string): TileConversation {
  return `assistant:${widget}`;
}

/** The mode of a conversation: a tile chat is the assistant's. */
export function conversationMode(conversation: Conversation): ChatMode {
  return conversation === 'builder' ? 'builder' : 'assistant';
}

/** A tile chat, as the chat panel lists it. */
export interface TileChat {
  conversation: TileConversation;
  widget: string;
  title: string;
  /** A link that opens its topic in the person's Telegram chat; null without one. */
  telegramLink: string | null;
}

/** `GET /api/chat/tiles` */
export interface TileChatsResponse {
  tileChats: TileChat[];
}

/** What started a run: a message in the chat, or a routine. */
export type RunOrigin = 'chat' | 'routine';

/** The routine a run or message belongs to. */
export interface RoutineRef {
  id: string;
  title: string;
}

/** A chat message. */
export interface ChatMessage {
  id: string;
  conversation: Conversation;
  role: ChatRole;
  text: string;
  at: string;
  /** The run it started, or the run it is about. */
  run: string | null;
  /**
   * Notices only: `auth` (the login ended; sign in again), `signed-in` (signed in again after
   * that), `conversation` (a new conversation starts here), `failed` and `cancelled` (how a run
   * that gave no answer ended, so that it still shows after a reload), `reverted` (the files an
   * assistant run changed and the runner put back), `routine` (a run without an answer proposed a
   * routine, or a change to one), `unavailable` (a run that did not start or
   * was stopped because its agent is paused, out of time or signed out).
   */
  notice?: 'auth' | 'signed-in' | 'conversation' | 'failed' | 'cancelled' | 'reverted' | 'command' | 'model' | 'routine' | 'unavailable' | 'internet' | 'agent' | 'attachment' | 'welcome' | 'told' | 'channel' | 'workspace';
  /**
   * On a user's message, the channel it came through (none: typed on the board);
   * on a notice `told`, the channel the assistant's text went to (bin/board tell); on a notice
   * `channel`, the channel a message was not sent to, and the notice says why.
   */
  channel?: ChannelName;
  /**
   * The code of `text`, on a notice and on an answer the hub wrote
   * itself; kept with the message, so that it reads in the page's language after a switch too. Left
   * out for a text without a code.
   */
  textSaid?: Said;
  /**
   * Only on notices the hub makes (the greeting, notice `welcome`): at most 3
   * texts of at most 60 characters, which the page puts into the input when tapped.
   */
  suggestions?: string[];
  /** The codes of `suggestions`, in the same order. */
  suggestionsSaid?: Said[];
  /** The answer or notice of a routine run. */
  routine?: RoutineRef;
  /** On an assistant's answer: what it proposes for the builder. */
  suggestion?: { request: string };
  /** On an answer: the model that answered, when the CLI said so. */
  model?: string;
  /**
   * On a user's message: the files it carried, with name, size and type, and
   * for a picture the small preview the page made. The files themselves are not shown again.
   */
  attachments?: ChatAttachment[];
  /** On a user's message: the name of the app it came through (apps with access); left out for any other. */
  app?: string;
  /**
   * On a builder's answer: the library's entries it offers
   * instead of building, at most three, each with one sentence of the builder's, shown as text. The
   * page shows each as a card (GET /api/library/:id for its fields and its preview).
   */
  offers?: OfferCard[];
  /**
   * On a builder's answer: the tiles whose copy for others (`offers/<widget>/`) the run made or
   * changed, at most three. The page shows under the answer the next step of each copy as it is now
   * (GET /api/library/prepared/:widget), as the tile's Share dialog does.
   */
  prepared?: string[];
  /**
   * On a builder's answer: the tiles the run changed that were in this server's gallery then, at most
   * three, but not those of `prepared`. The page asks GET /api/library/standing/:widget and, while the
   * tile's copy is older than this answer, says that it changed since and offers to make a new copy.
   */
  changedOffered?: string[];
  /**
   * On a builder's answer: the tiles whose instructions for the assistant (`playbooks/<widget>.md`)
   * the run wrote, changed or removed, at most three. The page says so under the answer, with a way
   * to read them (GET /api/playbooks).
   */
  playbooks?: string[];
  /** On an agent's answer, a routine's report included: the tiles whose contents its run changed, at most three. */
  contents?: RunContents[];
  /** On an agent's answer, a routine's report included: the changes of tiles its run proposed, each waiting for the person (GET /api/proposed says how they stand). */
  proposed?: RunProposed[];
  /**
   * On an answer of a run that ended well, a routine's report included: what the agent suggests the person would likely say
   * next (`bin/board suggest`), at most three, each one line of at most 80 characters. The page
   * shows them as buttons under the newest answer of its chat only, and a press sends exactly that
   * text as the person's message.
   */
  next?: string[];
  /**
   * Files and pictures the assistant or builder gave to the person (`file:<id>`
   * references resolved by GET /api/chat into viewer-sealed widget-origin addresses).
   */
  files?: GivenFileRef[];
}

/** A file a message carried. */
export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  /** The type the browser named; a hint only. */
  type: string;
  /** A picture's preview that the page made itself: a data URL of PNG, JPEG or WebP, at most 64 KB. */
  preview?: string;
}

/** `POST /api/chat/uploads`: the file as the hub keeps it until the runner has it. */
export interface UploadResponse {
  id: string;
  name: string;
  size: number;
  type: string;
}

/**
 * `GET /api/chat/uploads`: whether files can be attached now, and why not:
 * `not_protected` (no separate users), `no_file_space` (its runner never reported a file space),
 * `over_allowance`, `workspace_offline`.
 */
export interface UploadsResponse {
  available: boolean;
  reason: 'not_protected' | 'no_file_space' | 'over_allowance' | 'workspace_offline' | null;
  maxFileBytes: number;
  maxFiles: number;
  /** What waits at the hub for the runner now, of at most `maxWaitingBytes`. */
  waitingBytes: number;
  maxWaitingBytes: number;
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
/** `unavailable`: the agent is paused or its time is up, so the run did not start. */
export type RunErrorKind = 'auth' | 'rate_limit' | 'timeout' | 'cancelled' | 'crash' | 'unavailable';

export interface ChatRun {
  id: string;
  conversation: Conversation;
  origin: RunOrigin;
  status: RunStatus;
  agent: RunAgentName;
  startedAt: string | null;
  endedAt: string | null;
  error: { kind: RunErrorKind; message: string; messageSaid?: Said } | null;
  /** Runs started by a routine. */
  routine?: RoutineRef;
  /**
   * An assistant or routine run: the level it was started with, what the
   * runner could give, and why it gave less. A builder run has none.
   */
  internet?: RunInternet;
}

/** What a run had of the internet: `asked` the level it was started with, `given` what the runner could do. */
interface RunInternet {
  asked: InternetLevel;
  given: InternetLevel | null;
  /** The runner's reason, when it gave less (or more) than asked. */
  note: string | null;
  /** The code of `note`. */
  noteSaid?: Said;
}

/** The running run in `GET /api/chat`, with what it said and did so far (kept in memory only). */
export interface CurrentRun extends ChatRun {
  text: string;
  /** The latest activity lines, oldest first. */
  activity: string[];
  /** The code of each activity line, in the same order; null for a line without one. */
  activitySaid?: (Said | null)[];
}

/** `GET /api/chat?conversation=` */
export interface ChatResponse {
  conversation: Conversation;
  /** The last 100, oldest first. */
  messages: ChatMessage[];
  run: CurrentRun | null;
  /** Runs waiting for their turn in this conversation. */
  queued: number;
  /**
   * Runs waiting in the queue of its mode, of all its conversations: for the assistant's, the board's
   * assistant and every tile chat together. The limit of 5 is on this.
   */
  queuedInMode: number;
}

/** `POST /api/chat/messages` (202): the message and the run it starts. */
export interface PostMessageResponse {
  message: ChatMessage;
  run: ChatRun;
}

/** `POST /api/chat/messages` (200) for a command the hub answers itself: no run. */
export interface ChatCommandResponse {
  message: ChatMessage;
  notice: ChatMessage;
  run: null;
}

/** The chat commands the hub answers itself. */
export const CHAT_COMMANDS = [
  { name: '/model', usage: '/model <name>', text: 'Sets the model of this conversation, or shows it' },
  { name: '/effort', usage: '/effort <level>', text: 'Sets the thinking level of this conversation, or shows it' },
  { name: '/web', usage: '/web off|search|sites|open', text: 'Sets how much internet the assistant has, or shows it' },
  { name: '/new', usage: '/new', text: 'The next message starts a new conversation' },
  { name: '/stop', usage: '/stop', text: 'Stops the run that is going here' },
  { name: '/help', usage: '/help', text: 'Lists these commands' },
] as const;

/** A `text` or `activity` event of a run, as the runner reports it and the shell receives it. */
type RunProgress = { type: 'text'; text: string } | { type: 'activity'; label: string; labelSaid?: Said };

/**
 * The `chat` event: `{ message }` when a
 * message was added, `{ run }` when a run changed status, `{ run: "<id>", event }` for a `text` or
 * `activity` event. A status change also carries `queued`, the number of runs waiting in that
 * conversation, and `queuedInMode`, the number waiting in its mode's one queue. Every shape carries
 * `conversation`.
 */
export type ChatEvent =
  | { conversation: Conversation; message: ChatMessage }
  | { conversation: Conversation; run: ChatRun; queued: number; queuedInMode: number }
  | { conversation: Conversation; run: string; event: RunProgress };

// --- routines (server mode) -------------------------------------------------------------------

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/**
 * `every`: every `minutes` (at least 15). `daily`: at each of `times` (HH:MM, the user's time zone;
 * 1 to ROUTINE_TIMES_MAX, each once, in order), on `days` or every day. `monthly`: at `time` on that
 * `day` of the month, 1 to ROUTINE_DAY_MAX.
 */
export type RoutineSchedule = { kind: 'every'; minutes: number } | { kind: 'daily'; times: string[]; days?: Weekday[] } | { kind: 'monthly'; day: number; time: string };

/** The last day that every month has. */
export const ROUTINE_DAY_MAX = 28;

/** The most times a day one daily routine has: a quarter of the account's daily limit of routine runs (48). */
export const ROUTINE_TIMES_MAX = 12;

/** Why a routine did not run when it was due; `unavailable`: its agent is paused or its time is up. */
export type RoutineSkip = 'offline' | 'busy' | 'limit' | 'no_agent' | 'unavailable' | 'took_over';

export interface RoutineLastRun {
  at: string;
  /** null while the run is going. */
  ok: boolean | null;
  /** null when the routine was skipped. */
  run: string | null;
  skipped?: RoutineSkip;
  /** Why it failed or was skipped, for the page. */
  message?: string;
  /** The code of `message`; kept with it. */
  messageSaid?: Said;
  /**
   * The level of internet it was started with, and what the runner said it gave, once it has
   * ended; left out when the runner said nothing of it.
   */
  internet?: { asked: InternetLevel; given: InternetLevel | null };
}

export interface Routine {
  id: string;
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  /** An answer that is empty or the single word NOTHING stores no message. */
  quiet: boolean;
  /** null while disabled. */
  nextRun: string | null;
  lastRun: RoutineLastRun | null;
  /** The widget this routine keeps current, or null. */
  widget: string | null;
  /** Widgets whose data its runs may write even while they are shared; only the user adds to it. */
  writes: string[];
  /** Widgets it asked to write, waiting for the user's answer. */
  wantsWrites: string[];
  /** Its widget left the draft, so it was switched off; the user decides whether to delete it. */
  orphaned: boolean;
  /**
   * The user allowed it. A routine an agent made, or whose prompt or schedule
   * an agent changed, is a proposal: it does not run until the user allows it.
   */
  approved: boolean;
  /** The run during which an agent made it or last changed what it does, for the card under that run's answer. */
  proposedRun: string | null;
  /**
   * While it waits (`approved` false): what the user allowed last, so that the page can show what an
   * agent changed. Null for a routine the user never allowed, and
   * while it is allowed.
   */
  lastAllowed: RoutineAllowed | null;
  /** Its own level of internet, part of what the user allows; null for the user's level for routines. */
  internet: InternetLevel | null;
  /**
   * Its widget's refresh script or job may ask for a run of it. Only the user
   * switches it on; a builder asks with `wantsOnEvent`. Always false for a routine without a widget.
   */
  onEvent: boolean;
  /** A builder asked for `onEvent`; it waits for the user's answer in the routines panel. */
  wantsOnEvent: boolean;
  /** At most this many runs a day that its widget asks for: 1 to EVENT_RUNS_MAX, default EVENT_RUNS_DEFAULT; the user's to set. */
  maxEventRuns: number;
  /** The runs its widget asked for today, in the user's time zone. */
  eventRunsToday: number;
  /** Its last runs (at most RECENT_RUNS_KEPT), newest first, each with what asked for it. */
  recentRuns: RoutineRunEntry[];
  /**
   * Since when it waits for its turn, having come due while another
   * routine's run was going or waiting; null when it does not wait. It starts as soon as nothing is
   * in its way, or is skipped ROUTINE_WAIT_MINUTES after this time.
   */
  waitingSince: string | null;
  /** The channels its result is told on, besides the board. Only the user sets it; a builder asks with `wantsTell`. */
  tell: ChannelName[];
  /** Channels a builder asked to tell its result on, waiting for the user's answer. */
  wantsTell: ChannelName[];
  /**
   * It arranges the person's board for the day (arranged.ts): its runs are told how, and may send the
   * day's order. At most one routine of a person; only the user marks it, with a session.
   */
  arranges: boolean;
  /**
   * It goes through the assistants' notes (chat.ts, TIDY_PARAGRAPH): its runs suggest what the person
   * could tidy and change none. At most one routine of a person, which belongs to no tile; only the
   * user marks it, with a session.
   */
  tidies: boolean;
}

/** How long a routine that came due waits for its turn behind another routine's run before it is skipped. */
export const ROUTINE_WAIT_MINUTES = 30;

/** What asked for a routine's run: its schedule, the user (run now), or its widget's refresh script or job. */
export type RoutineAsker = 'schedule' | 'user' | 'refresh' | 'job';

/** One of a routine's last runs. */
export interface RoutineRunEntry {
  at: string;
  run: string;
  by: RoutineAsker;
  /** null while it is going, or when the hub did not see its end. */
  ok: boolean | null;
  /** The one line its widget's script gave with its request: plain text, never markup; null without one. */
  note: string | null;
}

/** The runs a day that a routine's widget may ask for, by default and at most. */
export const EVENT_RUNS_DEFAULT = 6;
export const EVENT_RUNS_MAX = 24;
/** Runs that widgets asked for take at most this many of the account's daily limit of routine runs (48): half. */
export const EVENT_DAILY_SHARE = 24;
/** At least this long between two runs that a widget asked for (from the end of the last one). */
export const EVENT_GAP_MINUTES = 10;
/** A key that started a run of the routine in this many days starts nothing. */
export const EVENT_KEY_DAYS = 30;
/** A key has at most this many characters. */
export const EVENT_KEY_MAX = 80;
/** A note is one line of at most this many characters. */
export const EVENT_NOTE_MAX = 200;
/** How many of its last runs a routine shows. */
export const RECENT_RUNS_KEPT = 5;

/** Which limit refused a run that a widget asked for. */
export type RoutineEventLimit = 'daily_limit' | 'daily_event_limit' | 'max_event_runs' | 'event_gap';

/**
 * `POST /api/workspace/routines/run`: a run started (202), or a key this
 * routine saw already (200). Neither names the routine (a script learns no title).
 */
export type RoutineEventResponse =
  | { started: true; run: string; eventRunsToday: number; maxEventRuns: number }
  | { started: false; done: true; at: string; run: string };

/**
 * Letters a terminal or a reader would act on, and those nobody sees: control and format characters
 * (the tags of U+E0000 among them), line and paragraph separators, and private-use, unassigned and
 * lone surrogate code points and variation selectors, in which text can be hidden from the person
 * and still reach a model. What is taken out of a note, and refused in
 * a key.
 */
// Also every default-ignorable code point (the Hangul fillers,
// the combining grapheme joiner, the Khmer inherent vowels among them) and U+2800, the blank braille
// pattern: letters that show nothing, two of which make a binary alphabet.
const UNSHOWN_SOURCE = '[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Co}\\p{Cn}\\p{Cs}\\p{Variation_Selector}\\p{Default_Ignorable_Code_Point}\\u2800]';
const NOTE_UNSHOWN = new RegExp(UNSHOWN_SOURCE, 'gu');
const KEY_UNSHOWN = new RegExp(UNSHOWN_SOURCE, 'u');
/** Quotation marks of every kind, and those of them that are single ones. */
const QUOTATION_MARKS = /\p{Quotation_Mark}/gu;
const SINGLE_QUOTES = new Set(["'", '\u2018', '\u2019', '\u201a', '\u201b', '\u2039', '\u203a', '\uff07']);

/**
 * A script's note as the hub keeps and passes it on: one line, every such letter a space, runs of
 * spaces one, and every quotation mark a plain one (`'` for a single one, `"` for the others), so
 * that once it is quoted with JSON's rules nothing in it looks like the quotation's end;
 * null when nothing is left.
 */
export function cleanEventNote(note: string): string | null {
  const clean = note
    .replace(NOTE_UNSHOWN, ' ')
    .replace(QUOTATION_MARKS, (mark) => (SINGLE_QUOTES.has(mark) ? "'" : '"'))
    .replace(/\s+/gu, ' ')
    .trim();
  return clean === '' ? null : clean;
}

/**
 * A name shown to a person: the letters
 * cleanEventNote takes out of a note are taken out of it too, here without a trace (line breaks become a
 * space), and quotation marks are plain; one line, runs of spaces one.
 */
export function cleanShownName(name: string): string {
  return name
    .replace(/[\r\n\t\v\f\u0085\u2028\u2029]+/gu, ' ')
    .replace(NOTE_UNSHOWN, '')
    .replace(QUOTATION_MARKS, (mark) => (SINGLE_QUOTES.has(mark) ? "'" : '"'))
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Whether a key has a letter of NOTE_UNSHOWN: a key is refused then, never changed, so that two keys never become one. */
export function eventKeyUnshown(key: string): boolean {
  return KEY_UNSHOWN.test(key);
}

/** The part of a routine that the user allows: what it does, when, how loudly, for which widget. */
export interface RoutineAllowed {
  title: string;
  prompt: string;
  /** Null when the stored schedule cannot be read back. */
  schedule: RoutineSchedule | null;
  quiet: boolean;
  widget: string | null;
  /** Its own level of internet; null for the user's level for routines. */
  internet: InternetLevel | null;
}

/** `GET /api/routines` */
export interface RoutinesResponse {
  routines: Routine[];
  /** Routine runs started today, in the user's time zone. */
  runsToday: number;
  dailyLimit: number;
  /** The time zone the schedules use: the user's, or UTC while it is not set. */
  timezone: string;
}

/** `POST /api/routines`; `PATCH /api/routines/:id` takes any part of it. */
export interface RoutineInput {
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  enabled?: boolean;
  quiet?: boolean;
  widget?: string | null;
  /** Session only. */
  writes?: string[];
  /** From a token: asks the user; from a session: replaces the open requests. */
  wantsWrites?: string[];
  /** Session only: allows a routine that an agent proposed. */
  approved?: boolean;
  /** Its own level of internet; null for the user's level for routines. */
  internet?: InternetLevel | null;
  /** True from a session only (a token may switch it off); needs a widget. */
  onEvent?: boolean;
  /** From a builder: asks the user for `onEvent`. From a session: replaces the open question (false declines it). */
  wantsOnEvent?: boolean;
  /** Session only: 1 to EVENT_RUNS_MAX. */
  maxEventRuns?: number;
  /** The channels its result is told on; a token may only take one away. */
  tell?: ChannelName[];
  /** From a builder: asks the user for channels. From a session: replaces the open question. */
  wantsTell?: ChannelName[];
  /** Session only: it arranges the board each morning; true takes the mark from the user's other routines. */
  arranges?: boolean;
  /** Session only: it goes through the assistants' notes; true takes the mark from the user's other routines. */
  tidies?: boolean;
}

/** On a widget in `GET /api/board`: the routine that keeps it current. */
export interface WidgetRoutine {
  id: string;
  title: string;
  enabled: boolean;
  /** False while it waits for the user to allow it. */
  approved: boolean;
  lastRun: RoutineLastRun | null;
  nextRun: string | null;
  /** Since when it waits for its turn behind another routine's run; left out when it does not. */
  waitingSince?: string;
}

/** `GET /api/assets`: the user's background picture, or null. */
export interface AssetsResponse {
  background: { url: string; updatedAt: string; bytes: number } | null;
}

// --- pages, page accounts and embeds (server mode) --------------------------------------------

/**
 * `GET` and `PUT /api/me/page`. `listed` is this hub's addition: whether `/explore` lists the page,
 * when the instance has it.
 */
export interface PageSettings {
  enabled: boolean;
  /** One line under the name, at most 160 characters. */
  about: string;
  /** Search engines may index the page. */
  indexing: boolean;
  /** The background picture is shown on the page too. */
  background: boolean;
  listed: boolean;
}

export interface PageSettingsResponse extends PageSettings {
  /** The page's address, `{PUBLIC_ORIGIN}/<handle>`. */
  url: string;
  /** Why the page cannot be switched on: the handle is a path of the shell. */
  unavailable: 'reserved_handle' | null;
  /** Whether this instance has `/explore`. */
  explore: boolean;
}

/** A widget on a page, as a visitor gets it. */
export interface PageWidget {
  manifest: WidgetManifest;
  revision: string;
  /** The document's address, made for this visitor, or the embedded address of an embed, or a site's public address. */
  url: string;
  embed?: EmbedInfo;
  /** A site, shown at its public address. */
  site?: SiteInfo;
}

/** One way the owner can look at their page ("view as"). */
export interface PageView {
  /** `public`, `signed-in` (on none of the owner's lists) or `list:<id>`. */
  id: string;
  label: string;
}

/** Who looks at a page. */
export type PageViewer =
  | { kind: 'anonymous' }
  | { kind: 'user'; id: string }
  /** The owner, looking as `as` would. */
  | { kind: 'owner'; as: string; views: PageView[] };

/** `GET /api/pages/:handle`: what this visitor may see. */
export interface PageResponse {
  appName: string;
  owner: { id: string; name: string; about: string; kind: AccountKind };
  /** The owner's look; a picture only when the owner shows it on the page. */
  theme: ThemeFile;
  /** The owner's order with the tiles this visitor does not see taken out, moved up. */
  layout: PinnedTile[];
  widgets: Record<string, PageWidget>;
  /** The owner's picture, when the theme shows one and the page may show it. */
  background: { url: string } | null;
  indexing: boolean;
  viewer: PageViewer;
  /** The embed hosts of this page, which the shell's policy lists for it. */
  frameHosts: string[];
}

/** `GET /api/explore` */
export interface ExploreResponse {
  pages: { id: string; name: string; about: string; kind: AccountKind }[];
}

/** One of the page accounts a user manages. */
export interface PageAccount {
  id: string;
  name: string;
  /** The longest-standing manager first: its owner. */
  managers: AccountUser[];
  /**
   * Its owner, the manager whose managing
   * began first, the only one who removes other managers or deletes it.
   */
  owner: string;
}

/**
 * What removing a manager of a page account did besides: the sources
 * that manager made for it, ended; and the widgets of the account with a push address,
 * which keep working and which the manager may have seen.
 */
export interface ManagerRemoved {
  sources: string[];
  pushAddresses: string[];
}

/** `DELETE /api/page-accounts/:handle/managers/:user` */
export interface ManagerRemovedResponse extends PageAccount {
  removed: ManagerRemoved;
}

/** `GET /api/page-accounts` */
export interface PageAccountsResponse {
  accounts: PageAccount[];
  /** How many a user may manage. */
  max: number;
}

/** `GET` and `PUT /api/me/embed-hosts` */
export interface EmbedHostsResponse {
  hosts: string[];
}

/**
 * The groups of the notices panel, in its order: what needs a yes or a sign-in, what is broken, what is
 * new, and an administrator's own.
 */
export const NOTICE_GROUPS = ['waiting', 'problems', 'new', 'admin'] as const;
export type NoticeGroup = (typeof NOTICE_GROUPS)[number];

/** New entries are listed this long after their time. */
export const NOTICE_NEW_DAYS = 30;
/** The reminder that an agent's sign-in ends starts this long before it ends. */
export const NOTICE_SIGNIN_DAYS = 3;
/** `POST /api/notices/seen` and `/clear` take at most this many keys, and a key has at most NOTICE_KEY_MAX characters. */
export const NOTICE_SEEN_MAX = 200;
export const NOTICE_KEY_MAX = 200;
/**
 * The page's own problems (`page:` keys) that an account put away are kept by the hub, this many at
 * most: the oldest go first beyond it. A `page:` key names the problem's occurrence, so that a new one
 * shows again.
 */
export const NOTICE_PAGE_KEEP = 100;

/** A tile as an entry names it: its name, and its title while the hub has the board (null otherwise). */
export interface NoticeTile {
  widget: string;
  title: string | null;
}

/**
 * What an entry is about, by its kind: the facts the page makes its sentences and its button from. The
 * hub sends no sentence of its own here, only a stored one with its code where the record has one
 * (`message` and `messageSaid`, as on the tile).
 */
export type NoticeFacts =
  // Waiting for you.
  /** `by`: the conversation of the run that proposed or changed it; null where that run is no longer known. */
  | { kind: 'routine-proposed'; routine: RoutineRef; tile: NoticeTile | null; by: 'builder' | 'assistant' | null }
  | { kind: 'routine-wants'; routine: RoutineRef; tile: NoticeTile | null; writes: string[]; onEvent: boolean; tell: ChannelName[] }
  | { kind: 'job-request'; request: string; tile: NoticeTile; job: string }
  /** `title`: how a person reads the project, its main package's name for packages, else its name. */
  | { kind: 'project-request'; request: string; name: string; title: string; change: 'add' | 'update' }
  /** A run proposes a value for a project's setting: `setting` is its name, `label` the package's words for it, `projectTitle` the project's main package. */
  | { kind: 'setting-proposal'; proposal: string; project: string; projectTitle: string; setting: string; label: SettingWords | null; by: 'builder' | 'assistant' }
  | { kind: 'table-grant'; table: string }
  | { kind: 'tile-run'; tile: NoticeTile; connector: string; state: 'waits' | 'changed' }
  /** Contents the assistant proposes for a tile, from a file or a mail (`state` is `open` or `changed`). */
  | { kind: 'proposed-data'; proposed: ProposedContents; tile: NoticeTile }
  | { kind: 'signin'; agent: AgentName; expiresAt: string; ended: boolean }
  | { kind: 'terms'; state: 'new' | 'changed' }
  | { kind: 'address' }
  /** Somebody asks the account about a tile they both have. `tile.widget` is the tile as the account's board names it. */
  | { kind: 'ask'; ask: Ask; tile: NoticeTile }
  /** A routine prepared a question for the account to send. */
  | { kind: 'ask-prepared'; prepared: PreparedAsk; tile: NoticeTile }
  /** Somebody wants to show the account pages of their notes: how many, and no word of them. No device is told of it. */
  | { kind: 'shown-notes'; owner: AccountUser; pages: number }
  // Problems.
  | { kind: 'workspace-failed' }
  | { kind: 'wake-failed'; reason: 'start' | 'full' }
  // `mode`: the server made the workspace (`provisioned`), or it runs on the person's own computer
  // (`byo`), where being switched off is normal.
  | { kind: 'workspace-offline'; lastSeen: string; mode: 'provisioned' | 'byo' }
  | { kind: 'storage-over' }
  | { kind: 'routine-failed'; routine: RoutineRef; tile: NoticeTile | null; skipped: RoutineSkip | null; message: string | null; messageSaid?: Said }
  | { kind: 'job-failed'; run: string; tile: NoticeTile; job: string; message: string | null; messageSaid?: Said }
  /** A rule of what must fit that the hub can no longer check; `tile` is the one it is about, or the other it reads, whichever is the cause. */
  | { kind: 'rule-unchecked'; rule: { id: string; say: string }; tile: NoticeTile; why: (FitResult & { can: false })['why'] }
  /** `changed`: the failing began shortly after a change of the tile, which its history can take back; said only once its repair is offered. */
  | { kind: 'refresh-failed'; tile: NoticeTile; failed: boolean; missingSecrets: string[]; changed?: true }
  // New.
  | { kind: 'share'; ref: string; owner: { id: string; name: string }; tile: NoticeTile }
  /** Several tiles shared with the account in one go by one person; `folder` names the owner's folder that holds them all, null when none does. */
  | { kind: 'shares'; owner: { id: string; name: string }; tiles: { ref: string; widget: string; title: string }[]; folder: string | null }
  | { kind: 'proposal'; proposal: string; title: string; version: number; state: 'merged' | 'closed' | 'declined' | 'refused'; reason: string | null }
  /** A send of the person's proposal failed: the gallery has version `has` of the idea already. `tile` is the entry's tile on the board, null when it is not there. */
  | { kind: 'proposal-failed'; proposal: string; title: string; has: number; tile: NoticeTile | null }
  | { kind: 'update'; tile: NoticeTile; to: number | null }
  /** The hub switched off the instructions for the assistant that came with a taken tile: the gallery no longer lists its idea, or an administrator hid it. */
  | { kind: 'playbook-stopped'; tile: NoticeTile; why: 'dropped' | 'hidden' }
  // The builder prepared a copy of the person's tile for others, which is not offered yet.
  | { kind: 'copy-ready'; tile: NoticeTile }
  | { kind: 'routine-told'; routine: RoutineRef; run: string; excerpt: string | null }
  | { kind: 'job-done'; run: string; tile: NoticeTile; job: string }
  /** A question the account asked has ended, other than by closing it. */
  | { kind: 'ask-ended'; ask: Ask; tile: NoticeTile }
  // For the administrator.
  | { kind: 'admin-proposal'; proposal: string; title: string; handle: string }
  | { kind: 'admin-workspace-failed'; handle: string }
  | { kind: 'admin-removal'; handle: string; deletedAt: string }
  | { kind: 'admin-terms'; count: number }
  | { kind: 'admin-gallery-account'; failure: ProposalFailure };

export type NoticeKind = NoticeFacts['kind'];

/** The kinds of the group Waiting (notices.ts lists each only there) that a person's devices are told of (device-waits.ts): all but `shown-notes`, which can wait until they look. */
export const NOTICE_WAITING_KINDS = ['routine-proposed', 'routine-wants', 'job-request', 'project-request', 'setting-proposal', 'table-grant', 'tile-run', 'proposed-data', 'signin', 'terms', 'address', 'ask', 'ask-prepared'] as const satisfies readonly NoticeKind[];
export type WaitingNoticeKind = (typeof NOTICE_WAITING_KINDS)[number];
/** An entry of the group Waiting. */
export type WaitingNotice = Notice & { kind: WaitingNoticeKind };
export const isWaitingNotice = (notice: Notice): notice is WaitingNotice => notice.group === 'waiting' && (NOTICE_WAITING_KINDS as readonly string[]).includes(notice.kind);

/**
 * One entry of the notices panel. `key` is stable per thing and version (a newer version of the same
 * thing is another key; a problem's key names its occurrence, so that one that happens again is another
 * key). `at` is the entry's time, null where the record keeps none. `unread` is only on New entries;
 * `dismissable` is true for New entries, Problems and the mail-address nudge.
 */
export type Notice = NoticeFacts & {
  key: string;
  group: NoticeGroup;
  at: string | null;
  unread?: boolean;
  dismissable: boolean;
};

/**
 * `GET /api/notices`, and the answer of marking: the account's entries, by group in the panel's order,
 * newest first within one, and the keys of the page's own problems (`page:`) the account put away.
 */
export interface NoticesResponse {
  notices: Notice[];
  pageDismissed: string[];
  /** How many entries of the group Waiting there are: the number on the bell and on the icon, and in every notification. */
  waiting: number;
}

/** Events on `GET /api/public/:token/events`. */
export type PublicEvent =
  | { event: 'widget'; data: { revision: string } }
  | { event: 'data'; data: { data: unknown; updatedAt: string; by: null } };

/**
 * Server-sent events on `GET /api/events`. `view` is set in server mode only. `history`,
 * `workspace`, `refresh`, `trigger`, the four sharing events, `agents`, `login`, `chat` and
 * `routines` exist in server mode only; `now` in both modes.
 */
export type HubEvent =
  | { event: 'board'; data: { view?: BoardView } }
  | { event: 'widget'; data: { name: string; revision: string; view?: BoardView } }
  | { event: 'data'; data: { name: string; data: unknown; updatedAt: string; by: DataBy } }
  | { event: 'history'; data: Record<string, never> }
  | { event: 'workspace'; data: WorkspaceStatus }
  | { event: 'refresh'; data: { widgets: Record<string, RefreshStatus> } }
  | { event: 'trigger'; data: TriggerOutcome }
  | { event: 'shares'; data: Record<string, never> }
  | { event: 'shared'; data: Record<string, never> }
  /** What others show the person of their notes changed, or whom the person shows theirs. */
  | { event: 'shown-notes'; data: Record<string, never> }
  | { event: 'shared-widget'; data: { ref: string; revision: string } }
  | { event: 'shared-data'; data: { ref: string; data: unknown; updatedAt: string; by: DataBy } }
  | { event: 'agents'; data: Record<string, never> }
  | { event: 'login'; data: LoginEvent }
  | { event: 'chat'; data: ChatEvent }
  /** The account's tile chats changed: one was opened or removed, or its Telegram topic came. */
  | { event: 'tile-chats'; data: Record<string, never> }
  /** The tiles' instructions for the assistant changed: switched, under way, written or gone (GET /api/playbooks, and the board's tiles). */
  | { event: 'playbooks'; data: Record<string, never> }
  | { event: 'now'; data: Record<string, never> }
  | { event: 'routines'; data: Record<string, never> }
  /** A rule of the account's was proposed, watched, switched or deleted, or what its check found changed (GET /api/rules). */
  | { event: 'rules'; data: Record<string, never> }
  | { event: 'assets'; data: Record<string, never> }
  | { event: 'models'; data: Record<string, never> }
  /** The user's page settings changed, in this or another tab. */
  | { event: 'page'; data: Record<string, never> }
  /** The runner's report of its secrets changed: names, times, or its key. */
  | { event: 'secrets'; data: Record<string, never> }
  /** The mailbox the hub keeps changed (connected, tried, refused, forgotten): GET /api/mailbox again. */
  | { event: 'mailbox'; data: Record<string, never> }
  /** A file a tile's own reader reads for the page went on. */
  | { event: 'intake'; data: IntakeReading }
  /** A connector was made, removed, connected or went away; its tiles, their yes or its secrets changed. */
  | { event: 'connectors'; data: Record<string, never> }
  /** A step of the user's connection. */
  | { event: 'connect'; data: ConnectEvent }
  /** A push address was made, replaced, revoked or deleted. */
  | { event: 'push-addresses'; data: Record<string, never> }
  /** The account's channels changed (paired, unpaired, switched); the page loads GET /api/channels again. */
  | { event: 'channels'; data: Record<string, never> }
  /** A source was made or ended, or published something. */
  | { event: 'sources'; data: Record<string, never> }
  /** A job started, moved on, ended, or a builder asked for one. */
  | { event: 'jobs'; data: Record<string, never> }
  /** The runner reported the workspace's file space and database. */
  | { event: 'storage'; data: Record<string, never> }
  /** The tables the assistant may write changed, were asked for, or the workspace reported what holds. */
  | { event: 'assistant-grants'; data: Record<string, never> }
  /** Kept originals were removed, or a check of their checksums ended. */
  | { event: 'kept'; data: Record<string, never> }
  /** Administrators only: an invitation was made, withdrawn, used or ran out, or its account's workspace changed. */
  | { event: 'invitations'; data: Record<string, never> }
  /** An administrator switched the builder of the person signed in off or on: the page loads GET /api/me again. */
  | { event: 'builder'; data: Record<string, never> }
  /** Any part of the account's first visit changed. */
  | { event: 'onboarding'; data: OnboardingResponse }
  /**
   * The library changed (an entry was offered, withdrawn or taken); every
   * signed-in account's streams hear it, and a gallery that is open loads again.
   */
  | { event: 'library'; data: Record<string, never> }
  /** One of the account's prepared offers changed or went away. */
  | { event: 'offers'; data: { widget: string } }
  /** Workspace projects or pending project updates changed. */
  | { event: 'projects'; data: Record<string, never> }
  /** A file was given to the person, or removed; the list under Settings, Database loads again. */
  | { event: 'given-files'; data: Record<string, never> }
  /** A change of a tile's contents was proposed or answered: GET /api/proposed again. */
  | { event: 'proposed'; data: Record<string, never> }
  /** The account's notices may have changed: the page asks GET /api/notices again. */
  | { event: 'notices'; data: Record<string, never> }
  /**
   * Something of a tile that knows its people changed, for one of them. `ref` is
   * the tile as this user sees it (its name for the owner, `@owner/name` for anyone else). With `key`,
   * only that key's marks changed, and `marks` are what they are now; without it, the page asks again.
   */
  | { event: 'people'; data: { ref: string; key?: string; marks?: TileMark[] } }
  /** A question that concerns the account came, was answered, ended or went: GET /api/asks again. */
  | { event: 'asks'; data: Record<string, never> };

/**
 * Messages from a widget frame to the shell. `base` is the
 * `updatedAt` a write of `board.update` was based on, null for "nothing stored"; `board.setData`
 * sends none and replaces whatever is there. `after` names the write (its `id`) whose data this one
 * was made of while that had no answer yet: this one goes on top of it, or in its place while it waits.
 */
export type WidgetToShellMessage =
  | { type: 'board:ready' }
  | { type: 'board:set-data'; id: number | string; data: unknown; base?: string | null; after?: number | string }
  | { type: 'board:error'; message: string; stack?: string }
  | { type: 'board:open-link'; url: string }
  /** A press on a free spot of the tile's cover: the board opens the tile, when a person pressed it. */
  | { type: 'board:open' }
  /** A file is dragged over the tile, which takes none itself: the board lays its own drop field over the tile. */
  | { type: 'board:file-drag' }
  /**
   * Whether the tile's page says it has nothing to show (`is-empty` on its body): once after its first
   * data was handled, then at every change. The board shows such a tile collapsed, unless the person chose.
   */
  | { type: 'board:empty'; empty: boolean }
  /**
   * Where on its cover the tile's page draws something, in the frame's CSS pixels (`0 ≤ top ≤ bottom ≤
   * 4000`), and whether drawn content runs below the frame (`more`): the SDK's measure, sent at every
   * change from a cover, and from an open tile whose `board:init` said `fit` (the page of a public
   * link). On a phone the board shows only that band of the frame, whose size never
   * depends on it; a page that lies shows less of itself, or blank parts of itself, nothing else. `cut`:
   * in a frame of one line the page has no form that fits it, and the board says words of its own there.
   */
  | { type: 'board:extent'; top: number; bottom: number; more: boolean; cut?: boolean }
  /** One of the widget's named queries; `params` is null when they were not plain values. */
  | { type: 'board:query'; id: number | string; name: string; params: QueryParam[] | null }
  /**
   * The person's own mark under `key`, set to `value` or cleared; or,
   * `all`, every mark of the key (its owner only). `keys` clears several at once, as one change. Taken
   * only shortly after the person's own press or key while this frame has the keyboard.
   */
  | { type: 'board:mark'; id: number | string; key: string; keys?: string[]; value?: unknown; clear?: 'mine' | 'all' }
  /**
   * One of the board's own keys, pressed while the keyboard was in the tile and not used by the tile:
   * these two names and no other, never a key of what is typed there.
   */
  | { type: 'board:key'; key: 'Escape' | 'Meta+K' }
  /** The tile's lines for Now (`board.setNow`), as it sent them; the page checks them (nowLinesOf). */
  | { type: 'board:now'; id: number | string; lines: unknown }
  /**
   * `board.ask`: the tile wants to ask its people something. The page opens its own window with it, filled
   * in, only shortly after the person's own press or key while this frame has the keyboard; `request` is
   * null when it was none. Nobody is asked by this.
   */
  | { type: 'board:ask'; id: number | string; request: TileAskRequest | null };

/**
 * What the widget is told about who changed its data last: `by`, and `byMe`,
 * whether that was the person looking. Never who is looking.
 */
export interface WidgetDataState {
  data: unknown;
  updatedAt: string | null;
  by: DataBy;
  byMe: boolean;
}

/** One font file of a look, on its way to a frame. */
export interface FrameFont {
  family: string;
  weight: string;
  data: ArrayBuffer;
}

/**
 * Messages from the shell to a widget frame. A write refused because the data
 * changed meanwhile comes back with `code: 'changed'` and the current data, for `board.update` to
 * try again on.
 */
export type ShellToWidgetMessage =
  /**
   * `people` only where the tile knows its people and the person
   * looking is one of them; every other frame's `board:init` has none. `asks` only on a board of the
   * person's: a page, a public link and a preview have none. `look`: the CSS of the board's look for its
   * tiles (looks.ts), empty for a style without one; apart from `theme`, which the tile's own code
   * reads. `fit`: the page shows this open tile as high as what it draws, so the SDK says that
   * (`board:extent`) as it does of a cover.
   */
  | ({ type: 'board:init'; name: string; theme: ThemeTokens; look: string; readOnly: boolean; people?: PeopleState; asks?: FrameAsks; fit?: true } & WidgetDataState)
  /**
   * `again`: the same data once more, sent to a frame that was given an
   * answer with `stale: true` once its workspace may answer anew, so that its `onData` handlers run and
   * it asks again; the SDK changes nothing of what it holds for it.
   */
  | ({ type: 'board:data'; again?: true } & WidgetDataState)
  | { type: 'board:theme'; theme: ThemeTokens; look: string }
  /**
   * The font files of the board's look as bytes. A tile's policy lets it load none
   * (`font-src data:`); a font made of bytes needs no address. Only for a look that brings fonts.
   */
  | { type: 'board:fonts'; fonts: readonly FrameFont[] }
  // `no_gesture`: the write came while the user had not just acted in the widget's frame.
  | ({ type: 'board:set-data-result'; id: number | string; ok: boolean; error?: string; code?: 'changed' | 'no_gesture' } & Partial<WidgetDataState>)
  /**
   * The write `id` waits because the hub cannot be reached (`waiting`), or is sent again now: the SDK
   * gives up on an answer only while it does not wait. A hub that is only slow is never "waiting".
   */
  | { type: 'board:set-data-waits'; id: number | string; waiting: boolean }
  /** The answer to board:query, or why there is none. */
  | { type: 'board:query-result'; id: number | string; ok: true; result: QueryAnswer }
  | { type: 'board:query-result'; id: number | string; ok: false; error: string; code: string }
  /**
   * The people and marks anew, to a frame that was given `people` in its
   * `board:init`; null once the tile no longer knows its people here.
   */
  | { type: 'board:people'; people: PeopleState | null }
  /** One key's marks as they are now, to a frame that was given `people`. */
  | { type: 'board:marks'; key: string; marks: TileMark[] }
  /**
   * The answer to board:mark: `marks` are the key's marks after it, and for a clear of several keys
   * `keys` holds each one's; `code` says why not (`no_press`, `too_fast`, `unnamed`, …).
   */
  | { type: 'board:mark-result'; id: number | string; ok: true; marks: TileMark[]; keys?: Record<string, TileMark[]> }
  | { type: 'board:mark-result'; id: number | string; ok: false; error: string; code: string }
  /**
   * The answer to board:now: taken, or left where the board takes no lines (a page, a public link,
   * a preview); refused only when they are not lines (`invalid_lines`).
   */
  | { type: 'board:now-result'; id: number | string; ok: true }
  | { type: 'board:now-result'; id: number | string; ok: false; error: string; code: string }
  /** The tile's open questions as they are now, to a frame that was given `asks` in its `board:init`. */
  | { type: 'board:asks'; asks: FrameAsks }
  /** The answer to board:ask: the window is open, or why it is not (`no_press`, `not_here`, `invalid_ask`). */
  | { type: 'board:ask-result'; id: number | string; ok: true }
  | { type: 'board:ask-result'; id: number | string; ok: false; error: string; code: string };

// --- The widget library and the gallery -------------------------------------------------------

/**
 * The consent text of the tile's Share dialog and its version, which the page sends
 * with an offer and the hub stores with the entry. A change of the text is a new version: an offer
 * made with an older one is refused (409 `consent_outdated`) and the dialog shows the new text.
 */
export const LIBRARY_CONSENT_VERSION = '1';
export const LIBRARY_CONSENT_TEXT =
  "I offer this tile's code, its description, the example data shown here and my display name to the other users of this server. My own data and my secrets are not included. Others may copy and change it. I can withdraw the offer later; copies others already took stay with them.";

/** An entry a person offered: `le_` and 12 url-safe characters. */
export const ENTRY_ID_PATTERN = /^le_[A-Za-z0-9_-]{12}$/;
/** A starter of the gallery listed as an entry: `st_<name>`. */
export const STARTER_ID_PATTERN = /^st_[a-z0-9][a-z0-9-]{0,39}$/;
/**
 * An idea of a gallery the hub follows: `gi_<gallery>_<name>`, the gallery
 * by its id (`product` for the product's own, else `g` and ten hexadecimal digits of its address).
 */
export const GALLERY_IDEA_ID_PATTERN = /^gi_(product|g[0-9a-f]{10})_([a-z0-9][a-z0-9-]{0,39})$/;
/** The product's own gallery, by its id and in GALLERIES. */
export const PRODUCT_GALLERY = 'product';
/** The id of a gallery: `product`, or `g` and ten hexadecimal digits of its address. */
export const GALLERY_ID_PATTERN = /^(?:product|g[0-9a-f]{10})$/;

/** The id of an idea of a gallery, as the library lists it. */
export function galleryIdeaId(gallery: string, name: string): string {
  return `gi_${gallery}_${name}`;
}

/**
 * A project of packages of a gallery the hub follows, as an administrator names it to hide it:
 * `gj_<gallery>_<name>`, the name a project's.
 */
export const GALLERY_PROJECT_ID_PATTERN = /^gj_(product|g[0-9a-f]{10})_([a-z][a-z0-9_]{0,31})$/;

export function galleryProjectId(gallery: string, name: string): string {
  return `gj_${gallery}_${name}`;
}

export function isLibraryId(id: unknown): id is string {
  return typeof id === 'string' && (ENTRY_ID_PATTERN.test(id) || STARTER_ID_PATTERN.test(id) || GALLERY_IDEA_ID_PATTERN.test(id));
}

/**
 * The files a prepared copy, an entry of this server and an idea of a gallery may have: the page, the
 * manifest, the example, its scripts and its instructions for the assistant (PLAYBOOK_FILE).
 */
export const ENTRY_FILE_PATTERN = /^(?:index\.html|widget\.json|example\.json|playbook\.md|(?:refresh|connect|job)\.[a-z0-9]{1,8})$/;
/**
 * A tile's instructions for the assistant, its playbook (`playbooks/<widget>.md` of a workspace), as a
 * file of a prepared copy, an entry and an idea. It travels with them on the way to the product's
 * gallery; no take and no update writes it.
 */
export const PLAYBOOK_FILE = 'playbook.md';
/** The scripts of an entry of this server: refresh.*, connect.* and job.*. */
export const ENTRY_SCRIPT_PATTERN = /^(?:refresh|connect|job)\.[a-z0-9]{1,8}$/;

/** The library's limits. */
export const LIBRARY_LIMITS = {
  /** Entries an account may have, and offers it may make in an hour. */
  entriesPerAccount: 50,
  offersPerHour: 10,
  /** One file of a copy, and all of its files. */
  fileBytes: 256 * 1024,
  copyBytes: 512 * 1024,
  /** Prepared copies the hub keeps of one account: one per folder of `offers/`. */
  preparedPerAccount: 50,
  /** The entries of one answer of the gallery's search. */
  searchEntries: 24,
  /** The offer cards under one answer, and the length of each one's sentence. */
  offerCards: 3,
  offerSentence: 300,
  /** Takes an account may send in an hour; one waits at a time. */
  takesPerHour: 60,
} as const;

/** The owner of an entry, as everyone sees it: the display name of the account that offered it. */
interface LibraryBy {
  name: string;
}

/**
 * One entry of the library or one starter of the gallery: what a
 * card shows and what the builder reads in a search. A person's entry is in the language its owner
 * wrote it in; a starter in the asker's language.
 */
export interface LibraryEntry {
  id: string;
  version: number;
  title: string;
  description: string;
  tags: string[];
  /** The account that offered it, by its display name; `APP_NAME` for a starter. */
  by: LibraryBy;
  /** The UTF-8 bytes of its files, the example included. */
  size: number;
  hasScript: boolean;
  /** The hosts its scripts name, found when the entry was made (they are what a script contacts). */
  contacts: string[];
  /** The secrets its widget.json declares for its scripts. */
  wantsSecrets: string[];
  /** How often someone other than its owner took it. */
  taken: number;
  /** Whether the asker offered it; a starter is nobody's. */
  mine: boolean;
  starter: boolean;
  /** The name a take gives the copy when it is free (the owner's widget's, or the starter's). */
  widget: string;
  /** When this version was offered; null for a starter. */
  offeredAt: string | null;
  /**
   * The address of its preview document at the widget origin, sealed for the signed-in viewer and
   * this session, for 12 hours. Only in answers to a session.
   */
  preview?: string;
  /** In the answers of the gallery's search and the builder's: how well it fits, null by words. */
  score?: number | null;
  /**
   * For an idea of a gallery the hub follows: which gallery it comes from, by
   * its id and, for one that is not the product's own, the host of its address. `by.name` is then
   * the name its maker wants to be credited by, or empty for none.
   */
  gallery?: { id: string; host: string | null };
  /**
   * On a server with an account at the gallery's host, for the owner of an entry: its latest
   * proposal to the product's gallery, null for none.
   */
  proposal?: ProposalView | null;
  /** With `proposal`: what a new proposal of it starts from; null before its first. */
  proposalCard?: ProposalCard | null;
  /**
   * The project of packages an entry of this server goes with: the hub's copy of its owner's record
   * at the moment of the offer, and what the hub read from its lock. Only such an entry has it.
   */
  project?: EntryProjectView;
  /** The asker's tiles taken from it, by their record of their source; left out for none. */
  onBoard?: TakenTile[];
  /** Its files hold instructions for the assistant (PLAYBOOK_FILE), which a take leaves out; left out for none. */
  playbook?: true;
}

/** What a card of the gallery shows of a tile, for a signed-in person and for a visitor alike. */
export type GalleryCardEntry = Pick<LibraryEntry, 'id' | 'version' | 'title' | 'description' | 'tags' | 'by' | 'hasScript' | 'contacts' | 'wantsSecrets' | 'starter' | 'widget' | 'gallery' | 'project' | 'playbook' | 'preview'>;

/**
 * A card of the gallery for a visitor without an account (`GET /api/visitors/gallery`, only on a hub
 * with open registration): a starter of the product or an idea of a gallery the hub follows, with
 * its made-up example data and the address of its preview, which is the same for everyone. Nothing
 * of a person: no entry of this server's own gallery, no count, no mark.
 */
export type VisitorEntry = Omit<GalleryCardEntry, 'preview'> & { preview: string; example: unknown };

/** `GET /api/visitors/gallery?lang=`. */
export interface VisitorGalleryResponse {
  entries: VisitorEntry[];
}

/** A tile of the asker's board taken from an entry, a starter or an idea, by its record. */
export interface TakenTile {
  widget: string;
  /** The tile's title now. */
  title: string;
  /** The version it has; null for a starter. */
  version: number | null;
  /** Its source has a newer version (a starter: its page or scripts changed) that it can be updated to. */
  newer: boolean;
}

/**
 * The project part of an entry as the hub keeps it: copied from the record of the person who
 * offered it when they offered it, never from the entry's files or from what a runner uploads.
 */
export interface EntryProjectPart {
  name: string;
  /** The main package, as the lock names it. */
  package: string;
  /** The lock's text: `name==version --hash=sha256:…` on every line. */
  lock: string;
  lockSha256: string;
  hosts: string[];
  /** What the project is for, as the person who offered it agreed to it. */
  purpose: string;
  /** The project's version in its gallery, for a gallery's project; never kept with a library entry, which has none. */
  galleryVersion?: number;
}

/** The project part as a page shows it: what the hub read from the lock, never its hashes. */
export interface EntryProjectView {
  name: string;
  package: string;
  /** The main package's version in the lock. */
  version: string;
  /** Every package of the lock, the main one among them. */
  packages: PackageVersion[];
  lockSha256: string;
  hosts: string[];
  purpose: string;
  /**
   * The yes to exactly this (projectYes): the sha256 of the lock's sha256, the hosts sorted, the main
   * package, the purpose as shown and the project's version in its gallery (null for a library
   * entry's). A take and a contribution send it back as `project`; another one is 409 `changed`.
   */
  digest: string;
}

/** A file of an entry or of a prepared copy, as text. */
export interface LibraryFile {
  path: string;
  content: string;
}

/** `GET /api/library/:id`: the entry with its files and its example, for reading before taking it. */
export interface LibraryEntryFull extends LibraryEntry {
  /** index.html, widget.json and the scripts, as a take writes them (a starter's the same for every taker, in both languages). */
  files: LibraryFile[];
  /** The example data the preview shows: a starter's with today's dates in the asker's time zone. */
  example: unknown;
  /**
   * An idea of the product's gallery that brings instructions for the assistant (`playbook`): their
   * text exactly as the assistant would read it, and its SHA-256, which a take into a workspace names
   * for the person's yes (TakeRequest `playbook`). Only in an answer to the page's session.
   */
  instructions?: { text: string; sha256: string };
  /**
   * The hash of the files a take writes, as `from.hash` of the taken widget.json records it
   * (takenHash): what a take names for the files the page showed (TakeRequest `hash`).
   */
  hash: string;
}

/** `GET /api/library`: every entry; with `q`, the matching ones, best first, at most 24, and how they were found. */
export interface LibraryListResponse {
  by?: 'meaning' | 'words';
  entries: LibraryEntry[];
}

/**
 * Why a copy cannot be offered. The first six come from the runner,
 * which alone knows the secrets' values; the hub finds the others.
 */
const LIBRARY_FAULTS = [
  'not_allowed', 'too_large', 'too_large_total', 'not_text', 'link', 'secret_value',
  'owner_data', 'email', 'looks_like_key', 'missing', 'invalid_json', 'widget_json', 'embed', 'jobs', 'script_missing',
  // Queries, a control character, or a copy too costly to check.
  'queries', 'control_characters', 'too_costly',
  // A tile that wraps a project of the workspace.
  'project',
  // An idea of a gallery (its files against its index, idea.json, the rules of a widget's
  // page, a `from` it may not have) and the repository's check of one (its licence, its name).
  'hash', 'index', 'idea_json', 'page', 'from', 'licence', 'name',
  // A version lower than the one listed.
  'version',
  // A project of a gallery: its project.json, its lock.
  'project_json', 'lock',
  // Instructions for the assistant that break the form of a playbook (rules/playbook.ts).
  'playbook',
] as const;
export type LibraryFault = (typeof LIBRARY_FAULTS)[number];

/** One fault of a copy: the file, the line (1 and up; null for the whole file), why, and the sentence for a person. */
export interface LibraryProblem {
  file: string;
  line: number | null;
  reason: LibraryFault;
  message: string;
  /** The code of `message`. */
  messageSaid?: Said;
}

/** One warning about a copy: like a fault, but it stops nothing. */
export interface LibraryWarning {
  file: string;
  line: number | null;
  reason: 'cover_field' | 'cover_size';
  message: string;
  /** The code of `message`. */
  messageSaid?: Said;
}

/**
 * `GET /api/library/prepared/:widget`: what the tile's Share dialog shows,
 * exactly what an offer would make into an entry. `shown` is the hash the offer sends back.
 */
export interface PreparedOffer {
  widget: string;
  /** The commit the runner uploaded it from. */
  commit: string;
  files: LibraryFile[];
  /** example.json, parsed; null when it is missing or not JSON (a problem says so). */
  example: unknown;
  title: string;
  description: string;
  contacts: string[];
  wantsSecrets: string[];
  hasScript: boolean;
  /** SHA-256 of all of the above that an entry is made of, lower-case hex. */
  shown: string;
  problems: LibraryProblem[];
  /** What the copy is told about its cover (a field outside t-detail, a large default size): warnings, which stop no offer. */
  warnings?: LibraryWarning[];
  /** The preview document of this copy, sealed for its owner and this session. */
  preview: string;
  /** When the runner uploaded this copy: when the builder last changed it. */
  preparedAt: string;
  /** The owner's entry of this widget, which an offer gives its next version; null for a first offer. */
  entry: OwnEntryState | null;
  /** What this copy changes against the entry's version now, in facts; null for a first offer or the same copy. */
  changes: CopyChanges | null;
  /**
   * When the tile itself (widgets/<name>/) last changed, by the workspace's history; null when that
   * is not known. Later than `preparedAt`: the copy is older than the tile.
   */
  tileChangedAt: string | null;
  /** The project of packages that goes with it, from the owner's record now; null for none. */
  project: EntryProjectView | null;
}

/** What a new copy of a tile changes against the version offered last, as the Share dialog says it. */
export interface CopyChanges {
  /** The version it is compared with. */
  since: number;
  page: boolean;
  scripts: TileUpdateScript[];
  secretsAdded: string[];
  secretsRemoved: string[];
  hostsAdded: string[];
  /** It keeps its data in another form: from which version to which. */
  dataVersion: { from: number; to: number } | null;
  /** Its title or description. */
  card: boolean;
  /** Its example data. */
  example: boolean;
  /** Its instructions for the assistant (PLAYBOOK_FILE): added, changed or removed. */
  playbook: boolean;
}

/**
 * The owner's entry of a widget, as the tile's Share dialog needs it: its version and when it was
 * offered, whether it is exactly the prepared copy (`same`), and whether an administrator removed it.
 * Also in the 404 `not_prepared` of `GET /api/library/prepared/:widget`, there with `same` false
 * and beside the tile's `tileChangedAt` (PreparedOffer).
 */
export interface OwnEntryState {
  id: string;
  version: number;
  offeredAt: string;
  same: boolean;
  removed: boolean;
}

/**
 * `GET /api/library/standing/:widget`: where the owner's tile stands in this server's gallery, cheaply
 * (its copy is not judged): its entry, and when its copy was last uploaded (null: none prepared).
 */
export interface CopyStanding {
  entry: OwnEntryState | null;
  preparedAt: string | null;
}

/** `POST /api/library/:id/take`. 202 `{ "trigger" }`. */
export interface TakeRequest {
  /**
   * The version of the entry the person saw, required. When it is not the current one,
   * 409 `changed` with the current entry ({@link TakeChangedResponse}), and nothing is taken.
   */
  version: number;
  /** Another name for the copy; null or left out for the entry's own. */
  as?: string | null;
  /** Place the tile in the first free spot of the board (default true). */
  place?: boolean;
  /** Required for another person's entry with a script, once the page showed it. */
  script?: 'seen';
  /**
   * The hash of the files the page showed (LibraryEntryFull `hash`). Required for an idea of a
   * gallery with a script, whose files can change under the same version; another one, or none
   * where it is required, is 409 `changed`.
   */
  hash?: string;
  /**
   * Required for an entry that goes with a project of packages, also one's own: the project's
   * `digest` as the page showed it (EntryProjectView). Another one is 409 `changed`.
   */
  project?: string;
  /**
   * Required for an idea of the product's gallery with instructions for the assistant, taken into a
   * workspace (LibraryEntryFull `instructions`): the SHA-256 of the text the page showed, the person's
   * yes, or `no`; without it 409 `playbook_not_seen`, another SHA-256 409 `changed`. With `no` the tile
   * is taken and its instructions are kept switched off. Every other source delivers none.
   */
  playbook?: string;
}

/**
 * 202 of a take. For an entry that goes with a project of packages, `project` says what comes
 * first: `installing`, the packages are being installed in the workspace and the tile follows (the
 * outcome of `trigger` comes when both are done, or when either failed); `there`, the workspace has
 * that project at that lock with those hosts already, and it is used as it is.
 */
export interface TakeResponse {
  trigger: string;
  project?: 'installing' | 'there';
}

/**
 * 409 of `POST /api/library/:id/take` with `error.code` `changed`: the entry as
 * `GET /api/library/:id` answers it now, to show again; null when it went meanwhile.
 * Other refusals of a take: 409 `take_pending` while one waits, 429 `too_many_takes`.
 */
export interface TakeChangedResponse {
  error: { code: 'changed'; message: string };
  entry: LibraryEntryFull | null;
}

/** What an update changes of a script, by its name. */
export interface TileUpdateScript {
  path: string;
  kind: 'refresh' | 'connect' | 'job';
  change: 'added' | 'changed' | 'removed';
}

/**
 * `GET /api/library/updates/:widget`: what an update of a taken tile changes, for the person to read
 * before their yes. Everything of the source is text, shown as text. The refusals: 404 `no_source`
 * (the tile has no record of its source), 410 `source_gone` (the source was withdrawn, removed or
 * hidden, or is not listed now), 409 `nothing_newer`, `needs_workspace` (a board on the hub),
 * `workspace_offline`, `take_pending`, 422 `refused` with the runner's sentence.
 */
export interface TileUpdate {
  widget: string;
  /** The tile's title now. */
  title: string;
  /** The source: an entry of this server, a starter, an idea of a gallery. */
  kind: 'entry' | 'starter' | 'idea';
  /** The version the tile has, and the one it gets; null for a starter. */
  from: number | null;
  to: number | null;
  /** The source as the gallery shows it now: its title, description, who it is by, and its gallery. */
  source: LibraryEntry;
  /** The page changes. */
  page: boolean;
  scripts: TileUpdateScript[];
  /** Another's script comes or changes with it: the yes is sent with `"script": "seen"`, once the dialog showed them. */
  scriptFiles: LibraryFile[];
  /** The secrets it newly asks for, and those it no longer asks for. */
  secretsAdded: string[];
  secretsRemoved: string[];
  /** The hosts its scripts newly name. */
  hostsAdded: string[];
  /** A project of packages it newly sets up, or changes in the workspace: the yes names its `digest`. */
  project: { change: 'added' | 'changed'; view: EntryProjectView } | null;
  /** It keeps its data in another form: the version it has and the one it gets. */
  dataVersion: { from: number; to: number } | null;
  /** The tile's files are no longer the ones taken: the update replaces those changes. */
  edited: boolean;
  /** What the yes names: the files of the version shown, and the tile's files as they were shown. */
  hash: string;
  base: string;
  /**
   * The instructions for the assistant of an idea of the product's gallery, when the update changes
   * them or asks again; null otherwise (and for every other source, which delivers none).
   */
  playbook: TileUpdatePlaybook | null;
}

/** What an update does to the tile's instructions for the assistant (TileUpdate). */
export interface TileUpdatePlaybook {
  /** They come, change or go with this version; null when the text stays and only the project changes (`reask`). */
  change: 'added' | 'changed' | 'removed' | null;
  /** The text in force, or the one kept while they are off; null for none. */
  before: string | null;
  /** The new version's text; null when it has none. */
  after: string | null;
  /** The text in force (or kept) is not the one the person agreed to: the builder changed it, or wrote it. */
  editedByBuilder: boolean;
  /** The project's lock or hosts change while the text does not: they are asked about again. */
  reask: boolean;
  /** Whether the person's yes or no is asked: for `added`, `changed` and `reask` (TileUpdateRequest `playbook`). */
  asked: boolean;
  /** The SHA-256 of `after`, which the yes names; null when it has none. */
  sha: string | null;
  /** The SHA-256 of the file in force as shown, null for none: the update writes only while it is still that (TileUpdateRequest `playbookBase`). */
  base: string | null;
}

/**
 * `POST /api/library/updates/:widget`. 202 `{ "trigger" }` as a take; the outcome is a trigger of
 * type `library-update`. 409 `changed` when the version shown is not the newest any more, or the
 * tile changed since: the page shows the update again.
 */
export interface TileUpdateRequest {
  hash: string;
  base: string;
  script?: 'seen';
  project?: string;
  /** When TileUpdatePlaybook `asked`: the SHA-256 of the text shown, the person's yes, or `no`, which takes the update and keeps them off. Else 409 `playbook_not_seen`. */
  playbook?: string;
  /** Whenever TileUpdate `playbook` is shown: its `base`. */
  playbookBase?: string | null;
}

/**
 * The address of the product's gallery repository, where a contribution is proposed as a change.
 * Empty would mean that it has no public address, which the page
 * then says in words.
 */
export const GALLERY_REPOSITORY_URL = 'https://github.com/andretheile/tilee-gallery';
/** The address of the product's own source repository, linked from the sign-in pages. */
export const SOURCE_REPOSITORY_URL = 'https://github.com/andretheile/tilee';
/** The licence of the product's own gallery. */
export const GALLERY_LICENCE = 'Apache-2.0';

/** `POST /api/library/:id/contribution`: what the person typed. */
export interface ContributionRequest {
  /** The version of the consent text the person saw. */
  consent: string;
  /** The idea's name: its folder in the gallery, lowercase letters, digits and hyphens. */
  name: string;
  /** The name to be credited by, as typed; null or empty for none. */
  credit: string | null;
  /** The idea's version: 1 for a new idea, higher for a new version of one the gallery has. */
  version: number;
  /** The version of the entry the person saw; another one is 409 `changed`. */
  entryVersion: number;
  /** The card's texts: English always, German when given. */
  en: { title: string; description: string };
  de?: { title: string; description: string } | null;
  tags?: string[];
  /** For a tile that runs a project of packages: the digest of the project the consent named (EntryProjectView `digest`). */
  project?: string;
  /**
   * For a tile whose project goes with it (ContributionProject `new` or `changed`): what the project
   * is for, as project.json says it, English required, German when given (each at most
   * GALLERY_PROJECT_PURPOSE_MAX characters). Without it such a tile is 400 `purpose_required`; a text
   * the gallery's check refuses is 400 `invalid_purpose` with `field` `en` or `de`. Not used, and not
   * needed, when only the tile goes.
   */
  purpose?: { en: string; de?: string | null };
}

/**
 * `GET /api/library/:id/contribution`: how the project of packages the person's tile names stands
 * against the product's gallery before the folder is made (ContributionProject `kind`); `gallery`
 * is the gallery's purpose of it when the gallery has it, else null. `project` null for a tile that
 * names none.
 */
export interface ContributionStanding {
  project: { kind: 'there' | 'new' | 'changed'; name: string; gallery: { en: string; de: string | null } | null } | null;
}

/**
 * The consent before a person's own entry is proposed to the product's gallery through this
 * server's account there, and its version: the licence, that the server's administrator looks at it
 * first, that it is proposed publicly, and that the person's handle is named with it. A change of the
 * text is a new version.
 */
export const GALLERY_PROPOSAL_CONSENT_VERSION = '6';
export const GALLERY_PROPOSAL_CONSENT_TEXT =
  "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.";

/**
 * What the consent says besides for a tile that runs a project of packages: its text follows the
 * consent's own, with the project's values, in the same version, and the yes names the project's
 * digest (ContributionRequest `project`), which a proposal keeps. The purpose it names is the one the
 * person wrote in the dialog, and only when the project's folder goes with the tile.
 */
export const GALLERY_PROJECT_CONSENT_TEXT =
  'With it I give the project {name} to everyone under the same licence: its lock, which names the package {package} at version {version} and every package from PyPI it installs (in all: {n}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.';

/** The consent's text for a tile: its own text, and for a tile with a project the sentence that names it (in English). */
export function galleryConsentFor(text: string, project: Pick<EntryProjectView, 'name' | 'package' | 'version' | 'packages' | 'hosts'> | null): string {
  if (!project) return text;
  const values: Record<string, string> = { name: project.name, package: project.package, version: project.version, n: String(project.packages.length), hosts: project.hosts.join(', ') };
  return `${text} ${GALLERY_PROJECT_CONSENT_TEXT.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')}`;
}

/**
 * The project of packages a tile shared with everyone names, as the hub compared it with what the
 * gallery has: `there`, the gallery has it at that lock with those hosts, and the tile uses it as it
 * is (no files); `new`, the gallery has no project of that name; `changed`, the gallery has it at
 * another lock or with other hosts, at version `from`. For `new` and `changed`, `files` is the folder
 * `projects/<name>/` the hub made from the person's record of the project (project.json, lock.txt).
 */
export interface ContributionProject {
  kind: 'there' | 'new' | 'changed';
  name: string;
  package: string;
  /** The main package's version in the lock. */
  version: string;
  /** How many packages the lock names, the main one among them. */
  packages: number;
  hosts: string[];
  /** The gallery's version of the project for `changed`; null otherwise. */
  from: number | null;
  /** The project's version in the files (`new` 1, `changed` one above `from`); for `there` the gallery's. */
  to: number;
  files: LibraryFile[];
}

/**
 * 201 of `POST /api/library/:id/contribution`: the idea's folder as a gallery holds it, file by
 * file, which the person proposes next with the hash of what was made (`POST /api/library/:id/proposal`).
 */
export interface ContributionResponse {
  name: string;
  files: LibraryFile[];
  /** The project of packages the tile names, null for none. */
  project: ContributionProject | null;
  /** The hash of the files and the project's files (proposalHash), which the proposal names. */
  hash: string;
}

/** `POST /api/library/:id/proposal`: what the person typed, as for the contribution, and the hash of the files they saw. */
export interface ProposalRequest extends ContributionRequest {
  hash: string;
}

/**
 * Where a proposal stands. `waiting` for the administrator (`sending` while a send goes on); `sent`:
 * its pull request is open at the gallery; `merged`: the gallery took it; `closed`: the gallery
 * closed it without taking it; `declined`: the administrator did not send it; `refused`: it failed
 * the gallery's check when it was to be sent.
 */
export type ProposalState = 'waiting' | 'sending' | 'sent' | 'merged' | 'closed' | 'declined' | 'refused';

/** Why a request to the gallery's host failed, as the page says it (hub/src/gallery-host.ts), and the hub's own reasons not to send. */
export interface ProposalFailure {
  /**
   * The host's: `token`, `repository`, `redirect`, `timeout`, `too_large`, `network`, `status`,
   * `invalid`. The hub's: `version` (the gallery has this version or a higher one: `detail` is it),
   * `branch` (a branch of the name is there and is not this proposal's), `merge` (the host did not
   * merge it: `detail` is its message), `project_version` (the gallery has the version of the tile's
   * project that this one would be, or a higher one: `detail` is it), `send_time` (the send's requests
   * took longer than PROPOSAL_LIMITS.sendMs: `detail` is its seconds), `tree_truncated` (the host did
   * not list the whole tree, so the tiles a change of a project touches cannot all be named).
   */
  code: string;
  status: number | null;
  detail: string;
  at: string;
}

/** A proposal as its person sees it, on the card of their entry. */
export interface ProposalView {
  id: string;
  state: ProposalState;
  name: string;
  version: number;
  madeAt: string;
  /** The pull request's address once it was sent. */
  link: string | null;
  /** The administrator's sentence when they declined it, as they wrote it; null for none. */
  reason: string | null;
  /** Why it failed the check when it was to be sent. */
  problems: LibraryProblem[];
  /** The version of the entry it was made of. */
  entryVersion: number;
  /** While it waits after a send failed because the gallery has this version of the idea already (or a higher one): that version; else null. */
  galleryHas: number | null;
}

/**
 * What a new proposal of one's own entry starts from (`proposalCard` of the entry; null before its
 * first): the last proposal's card, the idea's name, and the version the hub takes for it now (one
 * above the highest the gallery took or had, or that of a proposal the gallery did not take yet). A
 * proposal with another version is 409 `version`; once the gallery took the idea, one with another
 * name is 409 `name_fixed`.
 */
export interface ProposalCard {
  name: string;
  /** The gallery took the idea under `name`: it keeps it. */
  nameFixed: boolean;
  version: number;
  credit: string | null;
  en: { title: string; description: string };
  de: { title: string; description: string } | null;
}

/** A proposal as the administrators' list shows it. */
export interface AdminProposal extends ProposalView {
  /** The card's English title. */
  title: string;
  /** The handle named with it at the gallery. */
  handle: string;
  /** Null once its account was deleted. */
  entry: string | null;
  hash: string;
  consent: string;
  sentAt: string | null;
  /** When the gallery last answered for its pull request, and since when it has not. */
  checkedAt: string | null;
  checkFailedAt: string | null;
  /** The last send or merge that did not go through, while it is not sent or not merged. */
  failure: ProposalFailure | null;
  /** The version of the idea the gallery had when it was sent, which it replaces; null for a new one. */
  replaces: number | null;
  /** The project of packages the tile names, as it was proposed; null for none. */
  project: ProposalProject | null;
}

/**
 * The project of a proposal: its name and how it stood against the gallery when it was proposed
 * (ContributionProject's `kind`, `from` and `to`); `files` only in AdminProposalFull, empty for `there`.
 */
export interface ProposalProject {
  kind: 'there' | 'new' | 'changed';
  name: string;
  from: number | null;
  to: number;
  /** For `there`: the lock's sha256 and the hosts the gallery had, which a send finds there again or does not send. */
  lockSha256: string;
  hosts: string[];
  /** The digest of the project the person's consent named (EntryProjectView `digest`, projectYes). */
  digest: string;
}

/** `GET /api/admin/proposals/:id`: one proposal with its files as the person saw them, and its preview. */
export interface AdminProposalFull extends AdminProposal {
  files: LibraryFile[];
  /** The files of `projects/<name>/` that go with it, as the person saw them; empty for none. */
  projectFiles: LibraryFile[];
  example: unknown;
  /** The address of its preview document, sealed for this administrator and session. */
  preview?: string;
}

/** The hub's account at the gallery's host, as the administrators see it: never its token. */
export interface GalleryAccountView {
  /** The repository it proposes to, `<owner>/<name>`, and its address. */
  repository: string;
  url: string;
  /** The App's id (GALLERY_APP_ID). */
  appId: string;
  /** The name the App acts under, `<its name>[bot]`, once the host said it. */
  login: string | null;
  checkedAt: string | null;
  /** Why the App does not work now: the host refused its key or token, it is not installed on the repository, it may not write. */
  failure: ProposalFailure | null;
}

/** `GET /api/admin/proposals`. */
export interface ProposalsResponse {
  account: GalleryAccountView;
  proposals: AdminProposal[];
}

/** `GET /api/gallery/ideas`, in the asker's language. */
export interface GalleryIdea {
  id: string;
  title: string;
  text: string;
  ask: string;
  needs: string | null;
}

export interface GalleryIdeasResponse {
  ideas: GalleryIdea[];
}

/** One offer card under a builder's answer: the entry and the builder's sentence, shown as text. */
export interface OfferCard {
  entry: string;
  sentence: string;
}

/** A match of `POST /api/widgets/search`. */
export type SearchMatch =
  | { kind: 'own'; widget: string; title: string; description: string; score: number | null }
  | { kind: 'entry'; entry: LibraryEntry; score: number | null };

export interface SearchResponse {
  by: 'meaning' | 'words';
  matches: SearchMatch[];
}

/**
 * The lines the page puts before the user's original request after an offer card, as the
 * builder's manual (manual/library.md) quotes them. They are prompts, in English.
 */
export const LIBRARY_BUILD_NEW_LINE = 'Build something new: the user saw what the library has and wants a widget of its own. Do not search the library for this request.'; // i18n-ignore
/**
 * The taken widget by its name alone, never by its title or any other text of the entry,
 * which another account wrote. `widget` is the name the runner gave it (a widget name, never more).
 */
export function libraryStartFromLine(widget: string): string {
  const name = WIDGET_NAME_PATTERN.test(widget) ? widget : 'the-widget';
  return `Start from widgets/${name}/, which the user just took from the library: change that widget for this request instead of building a new one.`; // i18n-ignore
}

/**
 * The `updatedAt` a preview frame is told with its example data in `board:init`, so that
 * `board.update` can base a write on it. A preview's writes stay in the page's memory.
 */
export const PREVIEW_UPDATED_AT = '1970-01-01T00:00:00.000Z';

// --- Publishing into an account from outside ---------------------------------------------------

/** A source's token: `bs_` and 43 url-safe characters. The hub keeps only its hash. */
export const SOURCE_TOKEN_PATTERN = /^bs_[A-Za-z0-9_-]{43}$/;
/** A source's id: `ps_` and 12 url-safe characters. */
export const SOURCE_ID_PATTERN = /^ps_[A-Za-z0-9_-]{12}$/;
/**
 * The source's own word for what it publishes, such as a commit or a tag: at most 80
 * characters of letters, digits and `. _ + : @ / -`, starting with a letter or a digit. It stands in a
 * commit message and in a manifest that agents read, so it is a word and never a sentence.
 */
export const PUBLISH_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:@/-]{0,79}$/;

export const PUBLISH_LIMITS = {
  /** Sources an account may have at once. */
  sourcesPerAccount: 20,
  /** The widgets a source may publish, and its sites. */
  widgetsPerSource: 20,
  sitesPerSource: 5,
  /** Publishes of widgets and their data, an hour for a source and a day for an account. */
  widgetsPerHour: 30,
  widgetsPerDay: 200,
  /** Publishes of sites, counted apart from those of widgets. */
  sitesPerHour: 6,
  sitesPerDay: 30,
} as const;

/** What a source last did, as Settings shows it. */
export interface SourcePublish {
  at: string;
  kind: 'widget' | 'data' | 'site';
  name: string;
  /** The source's word; null for data, which has none. */
  version: string | null;
  /**
   * `taken`: in the workspace (with `commit`); `stored`: data stored; `waiting`: the workspace is
   * waking or taking it; else why it was not: `not_yours`, `workspace_changes`, `too_many_sites`,
   * `not_woken`, `no_answer`, `lost` (the hub restarted meanwhile), `failed`.
   */
  outcome: string;
  commit: string | null;
  /** The runner's sentence for a refusal or a failure, for the person; never shown to the source. */
  message: string | null;
}

/** A source as `GET /api/sources` lists it; never its token. */
export interface PublishSource {
  id: string;
  name: string;
  widgets: string[];
  sites: string[];
  /** Whether a widget or site it publishes for the first time is placed on the board. */
  place: boolean;
  /** The last day it may publish (`YYYY-MM-DD`, in the account's time zone), or null for none. */
  ends: string | null;
  /** Whether that day is over: the source can publish nothing more, and its token answers as an unknown one. */
  ended: boolean;
  createdAt: string;
  /** The person who made it (a manager, for a page account). */
  createdBy: { id: string; name: string } | null;
  last: SourcePublish | null;
}

export interface SourcesResponse {
  sources: PublishSource[];
  limits: typeof PUBLISH_LIMITS;
}

/** `POST /api/sources`: the source, and its token, shown this once. */
export interface MadeSourceResponse {
  source: PublishSource;
  token: string;
}

/**
 * `from` of a published widget or site: `{ "source", "version" }`, the source's name
 * (a widget name) and its word, and nothing else; null for anything else.
 */
export function publishedFromOf(raw: unknown): PublishedFrom | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some((key) => key !== 'source' && key !== 'version')) return null;
  if (typeof value.source !== 'string' || !WIDGET_NAME_PATTERN.test(value.source)) return null;
  if (typeof value.version !== 'string' || !PUBLISH_VERSION_PATTERN.test(value.version)) return null;
  return { source: value.source, version: value.version };
}

// --- Channels -------------------------------------------------------------------------------------

/**
 * The ways the hub reaches a person outside the board: Telegram (one bot for the server), mail, and
 * notifications on the person's own devices (web push, devices.ts).
 */
export const CHANNEL_NAMES = ['telegram', 'mail', 'device'] as const;
export type ChannelName = (typeof CHANNEL_NAMES)[number];
export const isChannelName = (value: unknown): value is ChannelName => value === 'telegram' || value === 'mail' || value === 'device';

/** At most this many devices an account allows notifications on. */
export const DEVICES_MAX = 10;

/** A device an account allowed notifications on, as the page sees it: never its address or its keys. */
export interface DeviceEntry {
  id: string;
  /** Its browser and system, as the hub read them when it was allowed ("Safari on iPhone"). */
  label: string;
  /** When it was allowed. */
  since: string;
}

/** Messages a day out per account and channel, and characters per message. */
export const CHANNEL_LIMITS = { perDay: 40, textMax: 4000, pairingMinutes: 10, tellsPerRun: 5, tellTextMax: 8000 } as const;

/** `GET /api/channels`, a session's: what the account has switched on, per channel the server has. */
export interface ChannelsResponse {
  /** Null while the server has no bot (TELEGRAM_TOKEN_FILE). */
  telegram: {
    /** The bot's user name without "@", once the hub has asked Telegram for it; null before. */
    bot: string | null;
    paired: boolean;
    /** When it was paired. */
    since: string | null;
    /** What the assistant sends with bin/board tell goes here too. */
    assistant: boolean;
    /** Questions from people about a tile come here too, with a button per answer. */
    asks: boolean;
    /** Until when the code made last can still be sent to the bot; null without one. The code itself is shown once, in the answer that made it. */
    pairingUntil: string | null;
    sentToday: number;
    /** The server's bot has topics on: each tile chat has a topic of its own in the paired chat. */
    topics: boolean;
  } | null;
  /** Null while the server has no mail. */
  mail: {
    /** The account's confirmed address, or null: then mail cannot be switched on. */
    address: string | null;
    on: boolean;
    assistant: boolean;
    sentToday: number;
  } | null;
  /**
   * Notifications on the person's devices; null when the server has them off (DEVICE_NOTIFICATIONS)
   * or its public address is not https, where a browser gives no push.
   */
  device: {
    /** The hub's public key, for the browser's subscription (`applicationServerKey`), base64url. */
    key: string;
    devices: DeviceEntry[];
    assistant: boolean;
    /** The devices are told when something starts to wait for the person (on with the first device). */
    waits: boolean;
    /** The devices are told of questions from people about a tile (on with the first device). */
    asks: boolean;
    sentToday: number;
    max: number;
  } | null;
  perDay: number;
}

/** `POST /api/channels/device`: the device as the hub keeps it, and the channels' state. */
export interface DeviceAllowedResponse {
  device: DeviceEntry;
  channels: ChannelsResponse;
}

/** `POST /api/channels/telegram/pairing`: the code, shown this once, good for 10 minutes and one use. */
export interface TelegramPairingResponse {
  code: string;
  expiresAt: string;
  bot: string | null;
  /** https://t.me/<bot>?start=<code>, which opens the chat with the code ready to send; null before the bot's name is known. */
  link: string | null;
}

/** `POST /api/workspace/runs/:run/tell`: what became of the text, per channel the person switched on for it. */
export interface TellResponse {
  /**
   * Per channel: whether the text was queued, or why not; and of the files it carried,
   * those that were not queued with it and why (the day's 40 count each file). Whether a
   * queued file reached the chat the board says later, of each that did not.
   */
  told: { channel: ChannelName; sent: boolean; reason?: 'daily_limit' | 'not_available' | 'no_address'; filesNotSent?: { ref: string; reason: 'daily_limit' }[] }[];
}

// --- Files and pictures from a workspace to its person ----------------------------------------

/** At most 20 MB per file and 30 days for a chat's file; what an account keeps counts toward UPLOADS_LIMIT_MB. */
export const GIVEN_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const GIVEN_FILE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** At most 20 pictures per widget. */
export const WIDGET_PICTURES_MAX = 20;
/** At most 4 files attached to a single `bin/board tell --file`. */
export const TELL_FILES_MAX = 4;

/** A widget picture's key (`--as <key>`): lowercase letters, digits, dots, hyphens, underscores. */
export const PICTURE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** The 24-hex id of a given file (`file:<id>`). */
export const GIVEN_FILE_ID_PATTERN = /^[0-9a-f]{24}$/;
/** Pattern matching `file:<id>` references in assistant/builder answers. */
export const GIVEN_FILE_REF_PATTERN = /\bfile:([0-9a-f]{24})\b/g;

/** One file or picture referenced in a chat answer, resolved for the signed-in owner. */
export interface GivenFileRef {
  id: string;
  /** The cleaned file name, shown as text. */
  name: string;
  size: number;
  /** True only when the hub verified and re-encoded the bytes as PNG, JPEG, WebP or GIF. */
  picture: boolean;
  /** Verified image MIME type when `picture` is true, else `application/octet-stream`. */
  type: string;
  /** Sealed URL on WIDGET_ORIGIN (`/f/<sealed>`), or null once expired after 30 days. */
  url: string | null;
  /** True once the 30-day retention window elapsed and the hub deleted the bytes. */
  expired?: boolean;
}

/** `POST /api/workspace/files`: what the hub returns when a file or widget picture is given. */
export interface GiveFileResponse {
  id: string;
  /** `file:<id>` for chat files; null for widget pictures (reached via `board.picture(key)`). */
  ref: string | null;
  name: string;
  size: number;
  picture: boolean;
  type: string;
  widget?: string;
  key?: string;
  /** A picture's size and frames, as the decoding gave them. */
  width?: number;
  height?: number;
  frames?: number;
  /**
   * A chat file that starts as a picture but is kept as a download only: the sentence that says
   * which bound for a picture it went beyond, or that it could not be read as a picture.
   */
  notPicture?: string;
}

/** One entry in `GET /api/files` (session) and `GET /api/workspace/files` (a run's `bin/board file list`). */
export interface GivenFileInfo {
  id: string;
  /** `file:<id>` for a file of the chat; null for a widget's picture. */
  ref: string | null;
  kind: 'chat' | 'widget';
  name: string;
  size: number;
  picture: boolean;
  type: string;
  widget: string | null;
  key: string | null;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
}

/** `GET /api/files`: the account's given files and space used beside DATA_LIMIT_MB. */
export interface GivenFilesResponse {
  /** The bytes of these files. */
  used: number;
  /** What the account's workspace keeps on the hub in all: its snapshots, sites and history with these. */
  kept: number;
  /** UPLOADS_LIMIT_MB, for all of `kept`. */
  limit: number;
  files: GivenFileInfo[];
}

// --- Apps with access (server mode, MCP) -------------------------------------------------------

/**
 * What a person may let an app of their own have (mcp-api.ts, oauth-api.ts): reading the board,
 * changing it, and messaging their assistant.
 */
export const APP_SCOPES = ['board:read', 'board:write', 'board:assistant'] as const;
export type AppScope = (typeof APP_SCOPES)[number];
/** What stands in `proposedRun` of a routine an app proposed. */
export const APP_PROPOSED = 'app';
/** Why the consent page cannot ask: the app, its return address, the request, a page account's session, or too many apps. */
export type AuthorizationProblem = 'unknown_app' | 'app_unreadable' | 'return_address' | 'request' | 'page_account' | 'too_many';
/** GET /api/oauth/authorization */
export type AuthorizationView =
  | { ok: true; app: { name: string; confirmedHost: string | null }; returnsTo: { host: string; loopback: boolean }; asked: AppScope[] }
  | { ok: false; problem: AuthorizationProblem; message: string; back: string | null };
/** POST /api/oauth/authorization */
export interface AuthorizationDecision {
  query: string;
  allow: boolean;
  scopes?: AppScope[];
  password?: string;
}
export interface AuthorizationAnswer {
  back: string;
}
/** GET /api/oauth/grants */
export interface AppGrant {
  id: string;
  app: string;
  returnsTo: string;
  scopes: AppScope[];
  createdAt: string;
  lastUsedAt: string | null;
}
export interface AppGrantsResponse {
  address: string;
  grants: AppGrant[];
}
