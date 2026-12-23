// The rules of a board's files that the hub and the runner apply alike:
// what a take may bring and how large, how an edit of the layout, the page or
// the look is written into board.json and theme.json, where a new tile goes, what a board.json that
// cannot be read means, and what a board that goes from the hub to a workspace may hold.
//
// One text that the hub and the runner both import (the workspace package @tilee/rules);
// hub/test/board-rules.test.ts holds the runner's use of it together. It imports only the kinds of
// tiles beside it, so that Node runs it as it is in the hub's image and in a workspace's. The page reads
// the board's model from it too (through hub/src/shared), so it uses nothing that only Node has.

import { hasOwnPage } from './tile-kinds.ts';

/** A widget's name: `widgets/<name>/` in the workspace. */
export const WIDGET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Whose a widget is in a reference to it: a handle, with the server behind it for somebody on another one (addresses.ts). */
export const OWNER_PATTERN = /[a-z0-9][a-z0-9_-]{0,39}(?:@[a-z0-9_.-]{1,253}(?::[1-9][0-9]{0,4})?)?/;
/** A widget someone else shares, as it appears in board.json: `@<owner>/<widget name>`. */
export const WIDGET_REF_PATTERN = new RegExp(`^@(${OWNER_PATTERN.source})\\/([a-z0-9][a-z0-9-]{0,39})$`);
/** A connector's name, which `runsAt` of a widget.json names. */
export const CONNECTOR_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** A place's name in `reaches` of a widget.json. */
export const REACH_NAME_PATTERN = /^[a-z][a-z0-9_]{0,23}$/;
/** A job's name in `jobs` of a widget.json: lower-case letters, digits and -, starting with a letter. */
export const JOB_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** At most this many jobs per widget. */
export const JOBS_MAX = 10;
/** The longest limit a job may ask for. */
export const JOB_LIMIT_MAX_MS = 12 * 60 * 60 * 1000;
export const GRID_COLUMNS = 12;
/** The last row a tile of an edit may reach, as the runner checks an edit. */
export const MAX_ROW = 10_000;
/**
 * How many widgets a board may have, the tiles of its folders included, and so how many tiles an
 * arrangement may have: a board.json that holds more is not laid out, and what reads one here counts
 * them before it looks at any.
 */
export const BOARD_MAX_WIDGETS = 200;
/** The longest name of a folder (`groupTitle`). */
export const GROUP_TITLE_MAX = 60;
/** The highest place an entry may have in its column on a phone (`phone`): a column holds at most as many entries as a board tiles. */
export const PHONE_MAX = BOARD_MAX_WIDGETS;
/** How far down a new tile's free spot is looked for. */
const PLACE_ROWS = 100_000;

type Json = Record<string, unknown>;

export const isJsonObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPrimitive = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isInt = (v: unknown): v is number => Number.isInteger(v);
/** A text's size in UTF-8 bytes, as Node's Buffer.byteLength counts it (a lone surrogate as the 3 bytes of U+FFFD). */
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;
/** An entry's place in its column on a phone, as it is kept: a whole number from 0 to PHONE_MAX, or none. */
export const phoneField = (v: unknown): { phone?: number } => (isInt(v) && v >= 0 && v <= PHONE_MAX ? { phone: v } : {});
/** A tile's collapse, as it is kept: true (the user collapsed it) or false (the user opened it), or none (by itself). */
export const collapsedField = (v: unknown): { collapsed?: boolean } => (typeof v === 'boolean' ? { collapsed: v } : {});

/** An own property, also for a key such as "__proto__" that JSON.parse can produce. */
function setOwn(target: Json, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** A tile: on the board, in a folder (on the folder's own grid) and on the page alike. */
export interface PinnedTile {
  widget: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Its place in the column on a phone, on the board and in a folder (phoneOrder); never on the page. */
  phone?: number;
  /**
   * On the board and in a folder, never on the page: true, the person collapsed it to its bar, also
   * while it has something to show; false, the person opened it, also while its page says it is empty;
   * none, it is collapsed exactly while its page says it is empty (`body.is-empty`).
   */
  collapsed?: boolean;
}

/**
 * A folder: a named set of tiles that is one cover on the board. `folder` is its key (the pattern of
 * a widget's name), fixed for its life, which names its address (`/folder/<key>`) and its chat; equal
 * to a tile's name only when that tile is in this folder. `groupTitle` is its name; without one, its
 * cover tile's title stands in, and without that its key. `cover` names one of its tiles, whose cover
 * is the folder's; without it the page makes the cover from the folder's tiles. A folder holds at
 * least one tile, and no folder.
 */
export interface PinnedFolder {
  folder: string;
  groupTitle?: string;
  cover?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Its place in the board's column on a phone (phoneOrder). */
  phone?: number;
  subTiles: PinnedTile[];
}

/** An entry of `pinned`: a tile or a folder. */
export type PinnedEntry = PinnedTile | PinnedFolder;

export function isFolder(entry: PinnedEntry): entry is PinnedFolder {
  return 'folder' in entry;
}

/** Every widget name or `@owner/name` reference a list of entries names, the tiles of its folders included. */
export function allPinnedWidgets(entries: readonly PinnedEntry[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    if (isFolder(entry)) for (const sub of entry.subTiles) out.push(sub.widget);
    else out.push(entry.widget);
  }
  return out;
}

/**
 * How many tiles a `pinned` list of a file holds, every list of a folder's tiles included, valid or
 * not (a folder itself is no tile): what is counted before any tile is looked at. It stops as soon as the count
 * is over `BOARD_MAX_WIDGETS`, so it takes at most that many steps.
 */
export function countFileTiles(pinned: readonly unknown[]): number {
  let count = pinned.length;
  for (const entry of pinned) {
    if (count > BOARD_MAX_WIDGETS) break;
    // A folder is no tile of its own: its tiles count in its place.
    if (isJsonObject(entry) && Array.isArray(entry.subTiles)) count += entry.subTiles.length - (entry.folder !== undefined ? 1 : 0);
  }
  return count;
}

/** Whether a file's entries name `name`, as a tile or as a tile of a folder. */
function namesWidget(pinned: readonly unknown[], name: string): boolean {
  return pinned.some((t) => isJsonObject(t) && (t.folder === undefined ? t.widget === name : Array.isArray(t.subTiles) && t.subTiles.some((s) => isJsonObject(s) && s.widget === name)));
}

// ---------------------------------------------------------------- the file format

/**
 * JSON in the template's format: the top level one member per line, objects whose values are all
 * plain (a tile, a background) on one line, lists of them one per line, lists of plain values on one
 * line, two spaces per level. The same content always gives the same text.
 */
export function formatJson(value: unknown): string {
  return `${format(value, '')}\n`;
}

function format(value: unknown, indent: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every(isPrimitive)) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    const inner = `${indent}  `;
    return `[\n${value.map((v) => `${inner}${format(v, inner)}`).join(',\n')}\n${indent}]`;
  }
  if (isJsonObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    if (indent !== '' && keys.every((k) => isPrimitive(value[k]))) {
      return `{ ${keys.map((k) => `${JSON.stringify(k)}: ${JSON.stringify(value[k])}`).join(', ')} }`;
    }
    const inner = `${indent}  `;
    return `{\n${keys.map((k) => `${inner}${JSON.stringify(k)}: ${format(value[k], inner)}`).join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

// ---------------------------------------------------------------- board.json

/**
 * board.json as it is now, for an edit: a missing one starts as `{ "version": 1 }`; one that is no
 * JSON, or no object, refuses every edit of the layout and the page, and the file stays as it is
 * (an invalid board.json makes the trigger fail and leaves the file alone).
 */
export function parseBoardText(text: string | null | undefined): { ok: true; board: Json } | { ok: false; reason: 'invalid_json'; error: string } | { ok: false; reason: 'not_object' } {
  if (text === null || text === undefined) return { ok: true, board: { version: 1 } };
  let board: unknown;
  try {
    board = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: 'invalid_json', error: String((error as Error)?.message ?? error).slice(0, 120) };
  }
  if (!isJsonObject(board)) return { ok: false, reason: 'not_object' };
  return { ok: true, board };
}

export function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export interface Merged {
  pinned: unknown[];
  /** Tiles the page cannot have shown yet, kept from the file. */
  kept: string[];
  /** Tiles of the page whose widget no longer exists. */
  dropped: string[];
}

/**
 * The page's entries, as placed by the user, then the file's tiles that the page cannot have shown
 * yet (`unseen`), moved down below anything they would overlap. `exists` says whether a widget of
 * the account still has its folder. On the hub nothing is unseen but a tile a take or "Bring back"
 * placed a moment ago.
 *
 * Folders: a page folder's tiles whose widget is gone are dropped; a folder left without a tile goes,
 * and a cover tile that went takes `cover` with it. A folder of the file that the page does not name
 * is kept with its name and those of its tiles that the page cannot have shown either and does not
 * name; a tile just put into a folder that the page has joins that folder's tiles. Each kept tile
 * passes the checks of a tile and is moved down, on its folder's own grid, below the tiles it would
 * overlap. A file over `BOARD_MAX_WIDGETS` tiles, counted first, gives nothing: such a board is not laid
 * out, so the page cannot have shown any of it. Every entry, a folder's tiles too, keeps its place on
 * a phone (`phone`) when it has a whole number there, and every tile its collapse (`collapsed`) when it
 * is true or false; an entry no longer pinned takes its own with it.
 */
export function mergePinned(fromFile: unknown, page: readonly PinnedEntry[], unseen: (widget: string) => boolean, exists: (widget: string) => boolean): Merged {
  const kept: string[] = [];
  const dropped: string[] = [];
  const placed: PinnedEntry[] = [];
  const present = (widget: string): boolean => {
    if (widget.startsWith('@') || exists(widget)) return true;
    dropped.push(widget);
    return false;
  };
  for (const entry of page) {
    if (!isFolder(entry)) {
      if (present(entry.widget)) placed.push({ widget: entry.widget, x: entry.x, y: entry.y, w: entry.w, h: entry.h, ...phoneField(entry.phone), ...collapsedField(entry.collapsed) });
      continue;
    }
    const subs = entry.subTiles.filter((sub) => present(sub.widget)).map(({ widget, x, y, w, h, phone, collapsed }) => ({ widget, x, y, w, h, ...phoneField(phone), ...collapsedField(collapsed) }));
    if (subs.length > 0) placed.push(folderOf(entry, subs));
  }
  const pinned: unknown[] = [...placed];
  const fromPage = placed.length;
  const named = new Set(allPinnedWidgets(page));
  const folders = new Set(page.filter(isFolder).map((f) => f.folder));
  /** The file's tiles of folder `entry` that the page cannot have shown and does not name, onto `onto`. */
  const keepSubTiles = (entry: Json, onto: PinnedTile[]): PinnedTile[] => {
    const out = [...onto];
    for (const sub of Array.isArray(entry.subTiles) ? entry.subTiles : []) {
      if (!isJsonObject(sub) || typeof sub.widget !== 'string' || !(WIDGET_NAME_PATTERN.test(sub.widget) || WIDGET_REF_PATTERN.test(sub.widget))) continue;
      if (named.has(sub.widget) || !unseen(sub.widget)) continue;
      const { x, y, w, h } = sub;
      if (!isInt(x) || !isInt(y) || !isInt(w) || !isInt(h) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > GRID_COLUMNS || y + h > MAX_ROW) continue;
      const tile: PinnedTile = { widget: sub.widget, x, y, w, h, ...phoneField(sub.phone), ...collapsedField(sub.collapsed) };
      while (out.some((t) => overlaps(t, tile)) && tile.y < MAX_ROW) tile.y += 1;
      named.add(sub.widget);
      kept.push(sub.widget);
      out.push(tile);
    }
    return out;
  };
  const file = Array.isArray(fromFile) && countFileTiles(fromFile) <= BOARD_MAX_WIDGETS ? fromFile : [];
  for (const entry of file) {
    if (!isJsonObject(entry)) continue;
    if (entry.folder !== undefined) {
      if (typeof entry.folder !== 'string' || !WIDGET_NAME_PATTERN.test(entry.folder)) continue;
      const key = entry.folder;
      const index = placed.slice(0, fromPage).findIndex((e) => isFolder(e) && e.folder === key);
      const ours = placed[index];
      if (ours && isFolder(ours)) {
        // A folder the page has: something may have put a tile into it a moment ago.
        placed[index] = folderOf(ours, keepSubTiles(entry, ours.subTiles));
        pinned[index] = placed[index];
        continue;
      }
      if (folders.has(key)) continue;
      const { x, y, w, h } = entry;
      if (!isInt(x) || !isInt(y) || !isInt(w) || !isInt(h) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > GRID_COLUMNS || y + h > MAX_ROW) continue;
      const subs = keepSubTiles(entry, []);
      if (subs.length === 0) continue;
      folders.add(key);
      const folder = folderOf({ folder: key, groupTitle: typeof entry.groupTitle === 'string' ? entry.groupTitle.trim() : undefined, cover: typeof entry.cover === 'string' ? entry.cover : undefined, x, y, w, h, ...phoneField(entry.phone), subTiles: [] }, subs);
      while (placed.some((t) => overlaps(t, folder)) && folder.y < MAX_ROW) folder.y += 1;
      placed.push(folder);
      pinned.push(folder);
      continue;
    }
    if (typeof entry.widget !== 'string' || named.has(entry.widget) || !unseen(entry.widget)) continue;
    named.add(entry.widget);
    kept.push(entry.widget);
    const { x, y, w, h } = entry;
    if (![x, y, w, h].every(isInt)) {
      pinned.push(entry); // the builder's own entry, as it wrote it; bin/board check reports it
      continue;
    }
    const tile: PinnedTile = { widget: entry.widget, x: x as number, y: y as number, w: w as number, h: h as number, ...phoneField(entry.phone), ...collapsedField(entry.collapsed) };
    while (placed.some((t) => overlaps(t, tile)) && tile.y < MAX_ROW) tile.y += 1;
    placed.push(tile);
    pinned.push(tile);
  }
  return { pinned, kept, dropped };
}

/**
 * A folder as it is written: its key, its name when it is one the hub reads, its cover when that is
 * one of `subTiles`, its place, its place on a phone, and `subTiles`.
 */
function folderOf(folder: PinnedFolder, subTiles: PinnedTile[]): PinnedFolder {
  const title = folder.groupTitle?.trim();
  const cover = folder.cover !== undefined && subTiles.some((t) => t.widget === folder.cover) ? folder.cover : undefined;
  return {
    folder: folder.folder,
    ...(title && title.length <= GROUP_TITLE_MAX ? { groupTitle: title } : {}),
    ...(cover !== undefined ? { cover } : {}),
    x: folder.x,
    y: folder.y,
    w: folder.w,
    h: folder.h,
    ...phoneField(folder.phone),
    subTiles,
  };
}

/** The commit of board.json alone that `foldersFromTopics` made. */
export const FOLDERS_MESSAGE = 'Tiles that belonged together are in folders now';

/**
 * board.json with every entry of the shape before folders (`widget` and `subTiles`: a main tile and
 * its sub-tiles) written as a folder; null when the file holds none, or is no board to read (left
 * as it is). `{ widget: W, x, y, w, h, groupTitle?, subMode?, subTiles }` becomes
 * `{ folder: W, groupTitle?, cover: W, x, y, w, h, subTiles }` whose tiles are W at 0,0, at least 6
 * wide and as high as it was, then the sub-tiles moved down by that height; `subMode` goes, and any
 * other field stays. A main tile that is another account's (`@owner/name`) gives the folder the key of
 * its name, with `-2`, `-3`, ... when a tile or a folder of the board has that name. An entry with an
 * empty list is a tile of five fields. Running it on its own output changes nothing.
 *
 * The one reader of that shape. It runs in four places and no others: the runner at its start after
 * a hand-over, after a hand-over it takes while it runs, and after a restore; the hub at a restore of a
 * board that lives on the hub from its history.
 */
export function foldersFromTopics(text: string): string | null {
  const parsed = parseBoardText(text);
  if (!parsed.ok || !Array.isArray(parsed.board.pinned)) return null;
  const pinned = parsed.board.pinned;
  const isTopic = (e: unknown): e is Json => isJsonObject(e) && e.folder === undefined && typeof e.widget === 'string' && Array.isArray(e.subTiles);
  if (!pinned.some(isTopic)) return null;
  const taken = new Set<string>();
  for (const e of pinned) {
    if (!isJsonObject(e)) continue;
    if (typeof e.widget === 'string') taken.add(e.widget);
    if (typeof e.folder === 'string') taken.add(e.folder);
    if (Array.isArray(e.subTiles)) for (const sub of e.subTiles) if (isJsonObject(sub) && typeof sub.widget === 'string') taken.add(sub.widget);
  }
  const keyOf = (widget: string): string => {
    if (!widget.startsWith('@')) return widget;
    const base = widget.slice(widget.indexOf('/') + 1);
    for (let n = 1; n <= TAKE_MAX_TRIES * 2; n++) {
      const name = candidate(base, n);
      if (name && !taken.has(name)) {
        taken.add(name);
        return name;
      }
    }
    return base;
  };
  const rewritten = pinned.map((entry): unknown => {
    if (!isTopic(entry)) return entry;
    const widget = entry.widget as string;
    const subs = entry.subTiles as unknown[];
    const rest = Object.keys(entry).filter((k) => !['widget', 'groupTitle', 'subMode', 'subTiles', 'x', 'y', 'w', 'h'].includes(k));
    const out: Json = {};
    if (subs.length === 0) {
      setOwn(out, 'widget', widget);
      for (const k of ['x', 'y', 'w', 'h', ...rest]) if (k in entry) setOwn(out, k, entry[k]);
      return out;
    }
    const w = isInt(entry.w) ? Math.min(Math.max(entry.w, 6), GRID_COLUMNS) : 6;
    const h = isInt(entry.h) && entry.h >= 1 ? entry.h : 3;
    const moved = subs.map((sub) => {
      if (!isJsonObject(sub) || !isInt(sub.y)) return sub;
      const copy: Json = {};
      for (const k of Object.keys(sub)) setOwn(copy, k, k === 'y' ? (sub.y as number) + h : sub[k]);
      return copy;
    });
    setOwn(out, 'folder', keyOf(widget));
    if (entry.groupTitle !== undefined) setOwn(out, 'groupTitle', entry.groupTitle);
    setOwn(out, 'cover', widget);
    for (const k of ['x', 'y', 'w', 'h']) if (k in entry) setOwn(out, k, entry[k]);
    setOwn(out, 'subTiles', [{ widget, x: 0, y: 0, w, h }, ...moved]);
    for (const k of rest) setOwn(out, k, entry[k]);
    return out;
  });
  const board: Json = {};
  for (const key of Object.keys(parsed.board)) setOwn(board, key, key === 'pinned' ? rewritten : parsed.board[key]);
  return formatJson(board);
}

/** board.json with `pinned` replaced (a layout edit): every other field as the file has it. */
export function boardWithLayout(board: Json, pinned: unknown[]): Json {
  const out: Json = {};
  for (const key of Object.keys(board)) setOwn(out, key, key === 'pinned' ? pinned : board[key]);
  if (!('pinned' in board)) setOwn(out, 'pinned', pinned);
  return out;
}

/**
 * board.json with the page's arrangement replaced: `page.pinned`, the page's other
 * fields kept; null takes the arrangement away, and `page` goes when nothing else is left in it.
 */
export function boardWithPage(board: Json, pinned: unknown[] | null): Json {
  const page: Json = {};
  if (isJsonObject(board.page)) for (const key of Object.keys(board.page)) if (key !== 'pinned') setOwn(page, key, board.page[key]);
  if (pinned !== null) setOwn(page, 'pinned', pinned);
  const keep = pinned !== null || Object.keys(page).length > 0;
  const out: Json = {};
  for (const key of Object.keys(board)) {
    if (key === 'page') {
      if (keep) setOwn(out, key, page);
    } else setOwn(out, key, board[key]);
  }
  if (keep && !('page' in board)) setOwn(out, 'page', page);
  return out;
}

/**
 * board.json with `name`'s tile taken off the board and the page (a widget removed from a board on
 * the hub); null when the file is no board to change, the same text when it named none.
 * A tile of a folder is taken out of its folder; a folder left without a tile goes, and a cover tile
 * takes `cover` with it. A board over `BOARD_MAX_WIDGETS` tiles, counted first, is no board to change.
 */
export function withoutTile(text: string, name: string): string | null {
  const parsed = parseBoardText(text);
  if (!parsed.ok) return null;
  const board = parsed.board;
  if (Array.isArray(board.pinned) && countFileTiles(board.pinned) > BOARD_MAX_WIDGETS) return null;
  const named = (t: unknown) => isJsonObject(t) && t.widget === name;
  let changed = false;
  const out: Json = {};
  for (const key of Object.keys(board)) {
    let value = board[key];
    if (key === 'pinned' && Array.isArray(value) && namesWidget(value, name)) {
      const rest: unknown[] = [];
      for (const t of value) {
        if (isJsonObject(t) && t.folder !== undefined) {
          if (!Array.isArray(t.subTiles) || !t.subTiles.some(named)) {
            rest.push(t);
            continue;
          }
          const subs = t.subTiles.filter((s) => !named(s));
          if (subs.length === 0) continue;
          const folder: Json = {};
          for (const k of Object.keys(t)) {
            if (k === 'cover' && t.cover === name) continue;
            setOwn(folder, k, k === 'subTiles' ? subs : t[k]);
          }
          rest.push(folder);
        } else if (!named(t)) rest.push(t);
      }
      value = rest;
      changed = true;
    }
    if (key === 'page' && isJsonObject(value) && Array.isArray(value.pinned) && value.pinned.some(named)) {
      const page: Json = {};
      for (const k of Object.keys(value)) setOwn(page, k, k === 'pinned' ? (value.pinned as unknown[]).filter((t) => !named(t)) : value[k]);
      value = page;
      changed = true;
    }
    setOwn(out, key, value);
  }
  return changed ? formatJson(out) : text;
}

/** The first free spot, row by row from the top, beside the whole tiles of `pinned`, for a tile of this size (2 to 12 wide, 1 to 48 high). */
function freeSpot(pinned: readonly unknown[], size: { w: number; h: number }): { x: number; y: number; w: number; h: number } | null {
  const tiles = pinned.filter((t): t is { x: number; y: number; w: number; h: number } => isJsonObject(t) && ['x', 'y', 'w', 'h'].every((k) => isInt(t[k])));
  const w = Math.min(Math.max(size.w, 2), GRID_COLUMNS);
  const h = Math.min(Math.max(size.h, 1), 48);
  for (let y = 0; y < PLACE_ROWS; y++) {
    for (let x = 0; x + w <= GRID_COLUMNS; x++) {
      const tile = { x, y, w, h };
      if (!tiles.some((t) => overlaps(t, tile))) return tile;
    }
  }
  return null;
}

/**
 * board.json with a tile for widget `name` in the first free spot, row by row from the top, at the
 * widget's size (2 to 12 wide, 1 to 48 high, 4 by 3 without one): `pinned` when it has one already,
 * null when the file is no board to add to. Tiles that are not whole x/y/w/h objects stay as they
 * are; only the whole ones are kept free of.
 */
export function withTile(text: string, name: string, size: { w: number; h: number } | null): string | 'pinned' | null {
  let board: unknown;
  try {
    board = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isJsonObject(board)) return null;
  const record = board;
  const pinned = record.pinned === undefined ? [] : record.pinned;
  if (!Array.isArray(pinned)) return null;
  // Counted before any tile is looked at: a board over the limit is not laid out, and is no board to add to.
  if (countFileTiles(pinned) > BOARD_MAX_WIDGETS) return null;
  // A widget is on the board once, as a tile or in a folder: one named twice leaves the board without tiles.
  if (namesWidget(pinned, name)) return 'pinned';
  const spot = freeSpot(pinned, { w: size?.w ?? 4, h: size?.h ?? 3 });
  if (!spot) return null;
  setOwn(record, 'pinned', [...pinned, { widget: name, ...spot }]);
  return formatJson(record);
}

/** The size in a widget.json, when it has one the board can use. */
export function manifestSize(widgetJson: string | undefined): { w: number; h: number } | null {
  try {
    const manifest = JSON.parse(widgetJson ?? '') as { size?: { w?: unknown; h?: unknown } };
    const { w, h } = manifest?.size ?? {};
    return isInt(w) && isInt(h) ? { w, h } : null;
  } catch {
    return null;
  }
}

/** `<base>-<n>`, cut so that it is still a widget name. */
export function candidate(base: string, n: number): string | null {
  if (n === 1) return base;
  const suffix = `-${n}`;
  const name = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
  return WIDGET_NAME_PATTERN.test(name) ? name : null;
}

// ---------------------------------------------------------------- what a take may bring

/**
 * The files a prepared copy, an entry of this server and an idea of a gallery may have: the page, the
 * manifest, the example, its scripts and its instructions for the assistant (`playbook.md`).
 */
export const ENTRY_FILE_PATTERN = /^(?:index\.html|widget\.json|example\.json|playbook\.md|(?:refresh|connect|job)\.[a-z0-9]{1,8})$/;
/** At most this many prepared copies per workspace: one per folder of `offers/`. */
export const OFFERS_MAX = 50;
/** What a take may write: the files of an offer but example.json. */
export const TAKE_FILE = /^(?:index\.html|widget\.json|(?:refresh|connect|job)\.[a-z0-9]{1,8})$/;
/** One file of a take, and all of them together; so also a prepared copy's and an entry's. */
export const TAKE_FILE_MAX_BYTES = 256 * 1024;
export const TAKE_TOTAL_MAX_BYTES = 512 * 1024;
/**
 * The page, the manifest and the scripts it may name: refresh.*, connect.*, and job.* for an entry
 * that goes with a project of packages (the hub counts the same, with the example).
 */
export const TAKE_MAX_FILES = 5;
/** The entry's name, then `-2` … `-50`. */
export const TAKE_MAX_TRIES = 50;

/**
 * Whether the project a tile names may go with it, by its name: what only the caller knows (on the
 * hub, the record of the person who offered it; in the workspace, the runner's own record), never the
 * files. Only a project of packages may; without this, no project does.
 */
export type ProjectVouch = (name: string) => boolean;

/** The script a command names (`./refresh.mjs --x`), when it is one of `kind`. */
function namedScript(command: unknown, kind: 'refresh' | 'connect' | 'job'): string | null {
  if (typeof command !== 'string') return null;
  const first = command.trim().split(/\s+/)[0] ?? '';
  const file = first.startsWith('./') ? first.slice(2) : first;
  return new RegExp(`^${kind}\\.[a-z0-9]{1,8}$`).test(file) ? file : null;
}

/**
 * Why a manifest that came from someone else is no tile any board takes, or null: no queries, reader of files, embed
 * or site; a project only when `project` vouches for it, and jobs only beside such a project.
 */
function manifestShapeProblem(manifest: unknown, project?: ProjectVouch): string | null {
  if (!isJsonObject(manifest)) return 'widget.json is not a JSON object';
  if (manifest.queries !== undefined) return 'widget.json declares queries, which an entry may not have';
  if (manifest.intake !== undefined) return 'widget.json declares a script that reads files (intake), which an entry may not have yet';
  if (manifest.kind === 'embed' || manifest.embed !== undefined) return 'widget.json is an embed, which an entry cannot be';
  if (manifest.kind === 'site' || manifest.site !== undefined) return 'widget.json is a site, which an entry cannot be';
  if (!hasOwnPage(manifest)) return 'widget.json is a tile without a page of its own, which an entry cannot be';
  // An entry carries the word that it is made to know its people, never more.
  if (manifest.people !== undefined && manifest.people !== true) return 'widget.json says "people" other than true, which an entry may not';
  // A tile around a project is an entry only with a project of packages the caller vouches for.
  const vouched = typeof manifest.project === 'string' && project !== undefined && project(manifest.project);
  if (manifest.project !== undefined && !vouched) return 'widget.json names a project that is not a project of packages that goes with it, which an entry may not';
  if (manifest.jobs !== undefined && !vouched) return 'widget.json declares jobs, which only an entry with a project of packages may have';
  return null;
}

/**
 * Why these files are no entry a workspace takes, or null. widget.json is a JSON object
 * without queries or an embed, with a project and jobs only as `project` vouches for the project,
 * and the scripts are exactly those it names: every job's command names the same job.* script.
 */
export function entryShapeProblem(files: ReadonlyArray<{ path: string; content: string }>, project?: ProjectVouch): string | null {
  let manifest: unknown;
  try {
    manifest = JSON.parse(files.find((f) => f.path === 'widget.json')?.content ?? '');
  } catch {
    return 'widget.json is not JSON';
  }
  const shape = manifestShapeProblem(manifest, project);
  if (shape) return shape;
  const named = new Set<string>();
  for (const kind of ['refresh', 'connect'] as const) {
    const declared = (manifest as Json)[kind];
    if (declared === undefined) continue;
    const script = namedScript(isJsonObject(declared) ? declared.command : undefined, kind);
    if (!script) return `widget.json's ${kind} names no ${kind}.* script`;
    if (!files.some((f) => f.path === script)) return `widget.json names ${script}, which is not among the files`;
    named.add(script);
  }
  const jobs = (manifest as Json).jobs;
  if (jobs !== undefined) {
    if (!isJsonObject(jobs)) return 'widget.json\'s jobs is not an object of named jobs';
    let jobScript: string | null = null;
    for (const job of Object.values(jobs)) {
      const script = namedScript(isJsonObject(job) ? job.command : undefined, 'job');
      if (!script) return 'a job of widget.json names no job.* script';
      if (jobScript !== null && script !== jobScript) return 'the jobs of widget.json name more than one job.* script';
      if (!files.some((f) => f.path === script)) return `widget.json names ${script}, which is not among the files`;
      jobScript = script;
      named.add(script);
    }
  }
  const extra = files.find((f) => f.path !== 'index.html' && f.path !== 'widget.json' && !named.has(f.path));
  return extra ? `${extra.path} is a script widget.json does not name` : null;
}

/**
 * Everything asked of the files a take writes, or null: only the names TAKE_FILE allows, each
 * once, at most five, within the sizes, index.html and widget.json among them, and their shape, a
 * project as `project` vouches for it. The runner's check of a take trigger (take.ts, parseTake)
 * says the same in its own words.
 */
export function takeFilesProblem(files: ReadonlyArray<{ path: string; content: string }>, project?: ProjectVouch): string | null {
  if (files.length < 1 || files.length > TAKE_MAX_FILES) return `a take has 1 to ${TAKE_MAX_FILES} files`;
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (!TAKE_FILE.test(file.path)) return `"${file.path.slice(0, 80)}" is not a file a taken widget may have (index.html, widget.json, refresh.*, connect.* or job.*)`;
    if (seen.has(file.path)) return `${file.path} is there twice`;
    seen.add(file.path);
    const size = utf8Bytes(file.content);
    if (size > TAKE_FILE_MAX_BYTES) return `${file.path} is larger than 256 KB`;
    total += size;
  }
  if (total > TAKE_TOTAL_MAX_BYTES) return 'the files are larger than 512 KB together';
  if (!seen.has('index.html') || !seen.has('widget.json')) return 'a take needs index.html and widget.json';
  return entryShapeProblem(files, project);
}

/** Whether a take's files hold a script (refresh.*, connect.* or job.*), which only a workspace can run. */
export function takeHasScript(files: ReadonlyArray<{ path: string }>): boolean {
  return files.some((f) => f.path !== 'index.html' && f.path !== 'widget.json');
}

// ---------------------------------------------------------------- the board between the hub and a workspace

/** The commit a workspace that has a repository makes of the board the hub hands it. */
export const HANDOVER_MESSAGE = 'The board as it was on the hub';

/** Only the paths a board's snapshot has: board.json, theme.json and widgets/<name>/{index.html,widget.json}. */
export function isHandoverPath(rel: string): boolean {
  if (rel === 'board.json' || rel === 'theme.json') return true;
  const parts = rel.split('/');
  return parts.length === 3 && parts[0] === 'widgets' && WIDGET_NAME_PATTERN.test(parts[1] ?? '') && (parts[2] === 'index.html' || parts[2] === 'widget.json');
}

/**
 * Why a tile from someone else, among what the hub hands over, is not written into the workspace, or
 * null: it is judged as a take is (its shape and its sizes), without the scripts, which a snapshot never
 * carries, and without a project, which a board on the hub never takes. Only a tile the hand-over
 * names as someone else's is judged so (`handoverFiles`).
 */
export function takenTileProblem(indexHtml: string | undefined, widgetJson: string | undefined): string | null {
  if (indexHtml === undefined || widgetJson === undefined) return 'a tile from the library lacks index.html or widget.json';
  let manifest: unknown;
  try {
    manifest = JSON.parse(widgetJson);
  } catch {
    return 'widget.json is not JSON';
  }
  const shape = manifestShapeProblem(manifest);
  if (shape) return shape;
  const html = utf8Bytes(indexHtml);
  const json = utf8Bytes(widgetJson);
  if (html > TAKE_FILE_MAX_BYTES) return 'index.html is larger than 256 KB';
  if (json > TAKE_FILE_MAX_BYTES) return 'widget.json is larger than 256 KB';
  if (html + json > TAKE_TOTAL_MAX_BYTES) return 'the files are larger than 512 KB together';
  return null;
}

/**
 * The files of a hand-over that may be written, and the tiles that may not with why.
 * Only snapshot paths. A tile is someone else's when the hub put it on its board from the
 * library or the gallery and its files are still those it took (`fromOthers`, which the hub keeps and
 * sends with the hand-over): such a tile is judged by `takenTileProblem`. Every other tile is the
 * account's own, made by its own workspace before (a copy its builder took and changed included,
 * whatever its `from` says), and goes as it is, whatever files it has (an embed and a site have no
 * index.html). The hub filters what it hands over by this, and the runner again by the same.
 */
export function handoverFiles(files: Readonly<Record<string, string>>, fromOthers: ReadonlySet<string> | readonly string[] = []): { files: Record<string, string>; left: Record<string, string> } {
  const others = new Set(fromOthers);
  const out: Record<string, string> = {};
  const left: Record<string, string> = {};
  const widgets = new Set<string>();
  for (const [rel, text] of Object.entries(files)) {
    if (typeof text !== 'string' || !isHandoverPath(rel)) continue;
    const parts = rel.split('/');
    if (parts.length === 3) widgets.add(parts[1]!);
    else setOwn(out, rel, text);
  }
  for (const name of [...widgets].sort()) {
    const html = Object.hasOwn(files, `widgets/${name}/index.html`) ? files[`widgets/${name}/index.html`] : undefined;
    const json = Object.hasOwn(files, `widgets/${name}/widget.json`) ? files[`widgets/${name}/widget.json`] : undefined;
    const problem = others.has(name) ? takenTileProblem(html, json) : null;
    if (problem) {
      setOwn(left, name, problem);
      continue;
    }
    if (typeof html === 'string') setOwn(out, `widgets/${name}/index.html`, html);
    if (typeof json === 'string') setOwn(out, `widgets/${name}/widget.json`, json);
  }
  return { files: out, left };
}
