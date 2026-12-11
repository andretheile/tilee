// The rules of a board's files that the hub and the runner apply alike:
// what a take may bring and how large, how an edit of the layout, the page or
// the look is written into board.json and theme.json, where a new tile goes, what a board.json that
// cannot be read means, and what a board that goes from the hub to a workspace may hold.
//
// One text in two places: hub/src/shared/board-rules.ts and runner/src/board-rules.ts. The runner's
// image is built from runner/ alone and cannot import the hub's copy; hub/test/board-rules.test.ts
// compares the two files byte for byte, so that they cannot drift, and holds the hub's and the
// runner's use of them together. It imports nothing; Buffer is Node's.

/** A widget's name. */
export const RULES_WIDGET_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A reference to another account's widget on a board. */
const RULES_WIDGET_REF = /^@[a-z0-9][a-z0-9_-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;
export const RULES_GRID_COLUMNS = 12;
/** The last row a tile of an edit may reach, as the runner checks an edit. */
const RULES_MAX_ROW = 10_000;
/**
 * A board's tiles, sub-tiles included: a board.json that holds more is
 * not laid out, and what reads one here counts them before it looks at any.
 */
export const RULES_MAX_TILES = 200;
/** A topic's name, `groupTitle` of a main tile. */
export const RULES_GROUP_TITLE_MAX = 60;
/** How far down a new tile's free spot is looked for. */
const PLACE_ROWS = 100_000;

type Json = Record<string, unknown>;

export const isJsonObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPrimitive = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isInt = (v: unknown): v is number => Number.isInteger(v);

/** An own property, also for a key such as "__proto__" that JSON.parse can produce. */
function setOwn(target: Json, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** A sub-tile of a main tile: five fields, on its main tile's own grid, one level deep. */
export interface SubTile {
  widget: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A tile of `pinned`; a main tile has sub-tiles, and only then a topic's title and way of showing. */
export interface Tile {
  widget: string;
  x: number;
  y: number;
  w: number;
  h: number;
  groupTitle?: string;
  subMode?: 'drill' | 'tabs';
  subTiles?: SubTile[];
}

/** Every widget a list of tiles names, its sub-tiles' too. */
export function allTileWidgets(tiles: readonly Tile[]): string[] {
  const out: string[] = [];
  for (const tile of tiles) {
    out.push(tile.widget);
    if (tile.subTiles) for (const sub of tile.subTiles) out.push(sub.widget);
  }
  return out;
}

/**
 * How many tiles a `pinned` list of a file holds, every list of sub-tiles included, valid or not:
 * what is counted before any tile is looked at. It stops as soon as the count
 * is over `RULES_MAX_TILES`, so it takes at most that many steps.
 */
export function countFileTiles(pinned: readonly unknown[]): number {
  let count = pinned.length;
  for (const entry of pinned) {
    if (count > RULES_MAX_TILES) break;
    if (isJsonObject(entry) && Array.isArray(entry.subTiles)) count += entry.subTiles.length;
  }
  return count;
}

/** Whether a file's tiles name `name`, as a tile or as a sub-tile. */
function namesWidget(pinned: readonly unknown[], name: string): boolean {
  return pinned.some((t) => isJsonObject(t) && (t.widget === name || (Array.isArray(t.subTiles) && t.subTiles.some((s) => isJsonObject(s) && s.widget === name))));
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

export function overlaps(a: Tile, b: Tile): boolean {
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
 * The page's tiles, as placed by the user, then the file's tiles that the page cannot have shown
 * yet (`unseen`), moved down below anything they would overlap. `exists` says whether a widget of
 * the account still has its folder. On the hub nothing is unseen but a tile a take or "Bring back"
 * placed a moment ago.
 *
 * Main tiles: a page tile's sub-tiles whose folder is gone are dropped, and with the
 * last of them its title and way of showing. A main tile of the file that the page cannot have shown
 * is kept with its title, its way of showing and those of its sub-tiles that the page cannot have
 * shown either and does not name; a sub-tile just put into a main tile that the page has joins that
 * main tile's sub-tiles. Each kept sub-tile passes the checks of a tile and is moved down, on its main
 * tile's own grid, below the sub-tiles it would overlap. A file over `RULES_MAX_TILES` tiles, counted
 * first, gives nothing: such a board is not laid out, so the page cannot have shown any of it.
 */
export function mergePinned(fromFile: unknown, page: readonly Tile[], unseen: (widget: string) => boolean, exists: (widget: string) => boolean): Merged {
  const kept: string[] = [];
  const dropped: string[] = [];
  const placed: Tile[] = [];
  for (const tile of page) {
    if (!tile.widget.startsWith('@') && !exists(tile.widget)) {
      dropped.push(tile.widget);
      continue;
    }
    const copy: Tile = { widget: tile.widget, x: tile.x, y: tile.y, w: tile.w, h: tile.h };
    if (tile.subTiles && tile.subTiles.length > 0) {
      const keptSubs: SubTile[] = [];
      for (const sub of tile.subTiles) {
        if (!sub.widget.startsWith('@') && !exists(sub.widget)) dropped.push(sub.widget);
        else keptSubs.push({ widget: sub.widget, x: sub.x, y: sub.y, w: sub.w, h: sub.h });
      }
      if (keptSubs.length > 0) {
        if (tile.groupTitle) copy.groupTitle = tile.groupTitle;
        if (tile.subMode) copy.subMode = tile.subMode;
        copy.subTiles = keptSubs;
      }
    }
    placed.push(copy);
  }
  const pinned: unknown[] = [...placed];
  const named = new Set(allTileWidgets(page));
  /** The file's sub-tiles of `entry` that the page cannot have shown and does not name, onto `onto`. */
  const keepSubTiles = (entry: Json, onto: SubTile[]): SubTile[] => {
    const out = [...onto];
    for (const sub of Array.isArray(entry.subTiles) ? entry.subTiles : []) {
      if (!isJsonObject(sub) || typeof sub.widget !== 'string' || !(RULES_WIDGET_NAME.test(sub.widget) || RULES_WIDGET_REF.test(sub.widget))) continue;
      if (named.has(sub.widget) || !unseen(sub.widget)) continue;
      const { x, y, w, h } = sub;
      if (!isInt(x) || !isInt(y) || !isInt(w) || !isInt(h) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > RULES_GRID_COLUMNS || y + h > RULES_MAX_ROW) continue;
      const tile: SubTile = { widget: sub.widget, x, y, w, h };
      while (out.some((t) => overlaps(t, tile)) && tile.y < RULES_MAX_ROW) tile.y += 1;
      named.add(sub.widget);
      kept.push(sub.widget);
      out.push(tile);
    }
    return out;
  };
  const file = Array.isArray(fromFile) && countFileTiles(fromFile) <= RULES_MAX_TILES ? fromFile : [];
  for (const entry of file) {
    if (!isJsonObject(entry) || typeof entry.widget !== 'string') continue;
    if (named.has(entry.widget)) {
      // A main tile the page has: something may have put a sub-tile into it a moment ago.
      const main = placed.find((t) => t.widget === entry.widget);
      if (main && Array.isArray(entry.subTiles)) {
        const subs = keepSubTiles(entry, main.subTiles ?? []);
        if (subs.length > 0) main.subTiles = subs;
      }
      continue;
    }
    if (!unseen(entry.widget)) continue;
    named.add(entry.widget);
    kept.push(entry.widget);
    const { x, y, w, h } = entry;
    if (![x, y, w, h].every(isInt)) {
      pinned.push(entry); // the builder's own entry, as it wrote it; bin/board check reports it
      continue;
    }
    const tile: Tile = { widget: entry.widget, x: x as number, y: y as number, w: w as number, h: h as number };
    while (placed.some((t) => overlaps(t, tile)) && tile.y < RULES_MAX_ROW) tile.y += 1;
    // Its title and way of showing as the hub reads them, only beside sub-tiles: a wrong one is left out.
    const subs = keepSubTiles(entry, []);
    if (subs.length > 0) {
      const title = typeof entry.groupTitle === 'string' ? entry.groupTitle.trim() : '';
      if (title.length >= 1 && title.length <= RULES_GROUP_TITLE_MAX) tile.groupTitle = title;
      if (entry.subMode === 'drill' || entry.subMode === 'tabs') tile.subMode = entry.subMode;
      tile.subTiles = subs;
    }
    placed.push(tile);
    pinned.push(tile);
  }
  return { pinned, kept, dropped };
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
 * board.json with `name`'s tiles taken off the board and the page (a widget removed from a board on
 * the hub); null when the file is no board to change, the same text when it named none.
 * A sub-tile is taken out of its main tile alone, the main tile's title and way of showing going with
 * its last sub-tile; a main tile's sub-tiles stay on the board, each a tile of its own at the first
 * free spot, in the order of their grid. A board over `RULES_MAX_TILES` tiles,
 * counted first, is no board to change.
 */
export function withoutTile(text: string, name: string): string | null {
  const parsed = parseBoardText(text);
  if (!parsed.ok) return null;
  const board = parsed.board;
  if (Array.isArray(board.pinned) && countFileTiles(board.pinned) > RULES_MAX_TILES) return null;
  const named = (t: unknown) => isJsonObject(t) && t.widget === name;
  let changed = false;
  const out: Json = {};
  for (const key of Object.keys(board)) {
    let value = board[key];
    if (key === 'pinned' && Array.isArray(value) && namesWidget(value, name)) {
      const released: SubTile[] = [];
      const rest: unknown[] = [];
      for (const t of value) {
        if (named(t)) {
          if (isJsonObject(t) && Array.isArray(t.subTiles)) {
            for (const sub of t.subTiles) if (isJsonObject(sub) && typeof sub.widget === 'string' && sub.widget !== name) released.push(sub as unknown as SubTile);
          }
          continue;
        }
        if (isJsonObject(t) && Array.isArray(t.subTiles) && t.subTiles.some(named)) {
          const subs = t.subTiles.filter((s) => !named(s));
          const tile: Json = {};
          for (const k of Object.keys(t)) {
            if (subs.length === 0 && (k === 'subTiles' || k === 'groupTitle' || k === 'subMode')) continue;
            setOwn(tile, k, k === 'subTiles' ? subs : t[k]);
          }
          rest.push(tile);
        } else rest.push(t);
      }
      const byPlace = (a: SubTile, b: SubTile) => (isInt(a.y) && isInt(b.y) ? a.y - b.y : 0) || (isInt(a.x) && isInt(b.x) ? a.x - b.x : 0);
      for (const sub of released.sort(byPlace)) {
        const spot = freeSpot(rest, { w: isInt(sub.w) ? sub.w : 4, h: isInt(sub.h) ? sub.h : 3 });
        rest.push(spot ? { widget: sub.widget, ...spot } : sub);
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
  const w = Math.min(Math.max(size.w, 2), RULES_GRID_COLUMNS);
  const h = Math.min(Math.max(size.h, 1), 48);
  for (let y = 0; y < PLACE_ROWS; y++) {
    for (let x = 0; x + w <= RULES_GRID_COLUMNS; x++) {
      const tile = { x, y, w, h };
      if (!tiles.some((t) => overlaps({ widget: '', ...t }, { widget: '', ...tile }))) return tile;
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
  if (countFileTiles(pinned) > RULES_MAX_TILES) return null;
  // A widget is on the board once, as a tile or as a sub-tile: one named twice leaves the board without tiles.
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
  return RULES_WIDGET_NAME.test(name) ? name : null;
}

// ---------------------------------------------------------------- what a take may bring

/** What a take may write: the files of an offer but example.json. */
export const TAKE_FILE = /^(?:index\.html|widget\.json|(?:refresh|connect|job)\.[a-z0-9]{1,8})$/;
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
 * Why a manifest that came from someone else is no tile any board takes, or null: no queries, embed
 * or site; a project only when `project` vouches for it, and jobs only beside such a project.
 */
function manifestShapeProblem(manifest: unknown, project?: ProjectVouch): string | null {
  if (!isJsonObject(manifest)) return 'widget.json is not a JSON object';
  if (manifest.queries !== undefined) return 'widget.json declares queries, which an entry may not have';
  if (manifest.kind === 'embed' || manifest.embed !== undefined) return 'widget.json is an embed, which an entry cannot be';
  if (manifest.kind === 'site' || manifest.site !== undefined) return 'widget.json is a site, which an entry cannot be';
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
    const size = Buffer.byteLength(file.content);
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
  return parts.length === 3 && parts[0] === 'widgets' && RULES_WIDGET_NAME.test(parts[1] ?? '') && (parts[2] === 'index.html' || parts[2] === 'widget.json');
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
  const html = Buffer.byteLength(indexHtml);
  const json = Buffer.byteLength(widgetJson);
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
