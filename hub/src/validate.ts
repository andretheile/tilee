// Validation of the workspace files. Every function here is total: it returns
// usable values plus a list of problems, and never throws on bad input.

import { problemOf, say } from './said.ts';
import { z } from 'zod';
import { normalizeHexColor, STYLE_PRESETS, themeBase, variantsOf } from './shared/theme.ts';
import {
  BACKGROUND_BLUR_MAX,
  BOARD_MAX_WIDGETS,
  PHONE_MAX,
  BACKGROUND_DIM_MAX,
  countTiles,
  GRADIENT_PRESETS,
  GRID_COLUMNS,
  GROUP_TITLE_MAX,
  MAX_SECRETS,
  THEME_FONT_SIZES,
  THEME_FONTS,
  THEME_PALETTES,
  THEME_PATTERNS,
  THEME_VARIANTS,
  THEME_STYLES,
  TILE_OPACITY_MIN,
  WIDGET_NAME_PATTERN,
  CONNECTOR_NAME_PATTERN,
  MAX_REACHES,
  REACH_LABEL_MAX,
  REACH_NAME_PATTERN,
  type WidgetReach,
  WIDGET_REF_PATTERN,
  embedHost,
  isLibraryId,
  JOB_LIMIT_DEFAULT,
  JOB_LIMIT_MAX_MS,
  JOB_NAME_PATTERN,
  JOBS_MAX,
  QUERIES_MAX,
  QUERY_NAME_PATTERN,
  QUERY_PARAM_KINDS,
  QUERY_PARAMS_MAX,
  QUERY_SQL_MAX,
  projectNameProblem,
  secretNameProblem,
  TAKES_MAX,
  type BoardFile,
  DEFAULT_BOARD_TITLE,
  isFolder,
  overlaps,
  type PinnedEntry,
  type Problem,
  type PinnedFolder,
  type PinnedTile,
  type ThemeBackground,
  type ThemeFile,
  type ThemeFont,
  type QueryParamKind,
  type WidgetConnect,
  type WidgetFrom,
  type PublishedFrom,
  publishedFromOf,
  type WidgetJob,
  type ManifestWords,
  type WidgetManifest,
  type WidgetQuery,
} from './shared/types.ts';
import { sqlShapeProblem } from './sql-shape.ts';
import { hiddenCharacterIn } from '@tilee/rules/project-request';
import { readIntake } from '@tilee/rules/intake';
import { readAsk } from '@tilee/rules/job-ask';
import { codePoints, CONTROL_OR_BIDI } from '@tilee/rules/text';
import { readWindow } from '@tilee/rules/refresh-window';
import { hasOwnPage, MEMORY_SIZE } from '@tilee/rules/tile-kinds';
import { SCRIPT_SIZE } from '@tilee/rules/tile-script';
import { refreshEveryMs } from './shared/refresh-trouble.ts';
import { SETUP_ID_PATTERN, SETUP_STEPS_MAX, SETUP_TITLE_MAX, setupAction, type SetupDoes, type WidgetSetupStep } from './shared/setup.ts';

const DEFAULT_WIDGET_SIZE = { w: 4, h: 3 } as const;
/** A site's tile is a page: the whole width and room to read, unless its manifest says otherwise. */
const DEFAULT_SITE_SIZE = { w: 12, h: 8 } as const;
const MAX_ROWS = 48;

type Issue = z.core.$ZodIssue;

// ---------------------------------------------------------------------------------------------
// Small schema helpers with messages written for the agent that has to fix the file.

function expected(what: string) {
  return { error: (issue: { input?: unknown }) => (issue.input === undefined ? 'is required' : `must be ${what}`) };
}

function integer(min: number, max: number) {
  return z
    .number(expected('a number'))
    .int({ error: 'must be an integer' })
    .min(min, { error: `must be at least ${min}` })
    .max(max, { error: `must be at most ${max}` });
}

/** A widget of this workspace, or a reference `@<owner>/<name>` to one someone shares. */
const widgetName = z
  .string(expected('a widget name'))
  .refine((value) => WIDGET_NAME_PATTERN.test(value) || WIDGET_REF_PATTERN.test(value), {
    error:
      'must be a widget name (lowercase letters, digits and hyphens, at most 40 characters) or a shared widget such as "@alex/shopping"',
  });

/** A place on a grid: the board's, or a folder's own. */
const placeFields = {
  x: integer(0, GRID_COLUMNS - 1),
  y: integer(0, 10_000),
  w: integer(1, GRID_COLUMNS),
  h: integer(1, MAX_ROWS),
};
const insideGrid = { error: `x + w must be at most ${GRID_COLUMNS}` };

/** A tile: in `pinned`, in a folder's `subTiles` and in `page.pinned` alike. */
const pinnedEntrySchema = z
  .object({ widget: widgetName, ...placeFields }, expected('an object'))
  .refine((entry) => entry.x + entry.w <= GRID_COLUMNS, insideGrid);

/** A folder's place; its key, name, cover and tiles are read one by one beside it, so that a wrong name never hides it. */
const folderPlaceSchema = z.object(placeFields, expected('an object')).refine((entry) => entry.x + entry.w <= GRID_COLUMNS, insideGrid);

const everyPattern = /^([1-9][0-9]*)([mhd])$/;

const manifestSchema = z.object(
  {
    version: z.literal(1, { error: 'must be 1' }).optional(),
    title: z
      .string(expected('a string'))
      .trim()
      .min(1, { error: 'must not be empty' })
      .max(80, { error: 'must be at most 80 characters' }),
    description: z.string(expected('a string')).max(500, { error: 'must be at most 500 characters' }).optional(),
    // Checked by takesOf() below: a bad line is a warning, and ignored.
    takes: z.unknown().optional(),
    // Checked by rules/intake.ts below: one that is not right is an error, and the tile reads no file by itself.
    intake: z.unknown().optional(),
    size: z.object({ w: integer(1, GRID_COLUMNS), h: integer(1, MAX_ROWS) }, expected('an object')).optional(),
    dataVersion: integer(1, 1_000_000).optional(),
    refresh: z
      .object(
        {
          command: z.string(expected('a string')).min(1, { error: 'must not be empty' }),
          every: z
            .string(expected('a string'))
            .regex(everyPattern, { error: 'must be a number followed by m, h or d, at least 1m (e.g. "15m")' }),
          // Checked by secretList() below: a bad list is a warning, not a widget that cannot be shown.
          secrets: z.unknown().optional(),
          // Checked below, for the same reason.
          whileAsleep: z.unknown().optional(),
          // Checked below (rules/refresh-window.ts), for the same reason.
          window: z.unknown().optional(),
          // Checked below, for the same reason.
          database: z.unknown().optional(),
        },
        expected('an object'),
      )
      .optional(),
    // Checked by connectOf() below, for the same reason.
    connect: z.unknown().optional(),
    // Checked by queriesOf() and jobsOf() below: a bad query or job is
    // left out with a problem, and the widget is still shown.
    queries: z.unknown().optional(),
    jobs: z.unknown().optional(),
    // Checked by setupOf() below, against the connect script, jobs and secrets it names.
    setup: z.unknown().optional(),
    // Where a copy taken from the library came from; checked by
    // fromOf() below, a bad one is a warning.
    from: z.unknown().optional(),
    // True or left out; anything else is a warning below, and ignored.
    people: z.unknown().optional(),
    // Where the refresh script runs, and the places it reaches; checked by runsAtOf() below.
    runsAt: z.unknown().optional(),
    reaches: z.unknown().optional(),
    kind: z.enum(['widget', 'embed', 'site', 'memory', 'script'], { error: 'must be "widget", "embed", "site", "memory" or "script"' }).optional(),
    // The folder under sites/ that a site's tile shows.
    site: z
      .string(expected('a site name'))
      .regex(WIDGET_NAME_PATTERN, { error: 'must be the name of a folder under sites/: lowercase letters, digits and hyphens, at most 40 characters' })
      .optional(),
    embed: z
      .object(
        {
          url: z
            .string(expected('a string'))
            .max(2048, { error: 'must be at most 2048 characters' })
            .refine((url) => embedHost(url) !== null, { error: 'must be an https address such as "https://example.org/"' }),
        },
        expected('an object'),
      )
      .optional(),
    // The project this widget wraps, by its name in the workspace.
    project: z
      .string(expected('a project name'))
      .refine((v) => projectNameProblem(v) === null, {
        error: 'must be the name of a project of the workspace (lower-case letters, digits and _, starting with a letter, at most 32 characters)',
      })
      .optional(),
  },
  expected('an object'),
);

const quoted = (values: readonly string[]) =>
  values.length === 1 ? `"${values[0]}"` : `${values.slice(0, -1).map((v) => `"${v}"`).join(', ')} or "${values.at(-1)}"`;

const fraction = (min: number, max: number) =>
  z
    .number({ error: `must be a number from ${min} to ${max}` })
    .min(min, { error: `must be from ${min} to ${max}` })
    .max(max, { error: `must be from ${min} to ${max}` });

const backgroundSchema = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('none') }, { error: 'none takes no other fields' }),
    z.strictObject(
      {
        kind: z.literal('gradient'),
        preset: z.enum(GRADIENT_PRESETS, { error: `must be ${quoted(GRADIENT_PRESETS)}` }),
        dim: fraction(0, BACKGROUND_DIM_MAX).optional(),
        blur: fraction(0, BACKGROUND_BLUR_MAX).optional(),
      },
      { error: 'a gradient is { "kind": "gradient", "preset", "dim", "blur" }' },
    ),
    z.strictObject(
      {
        kind: z.literal('image'),
        dim: fraction(0, BACKGROUND_DIM_MAX).optional(),
        blur: fraction(0, BACKGROUND_BLUR_MAX).optional(),
      },
      { error: 'an image is { "kind": "image", "dim", "blur" }' },
    ),
  ],
  { error: 'must be { "kind": "none" }, { "kind": "gradient", "preset" } or { "kind": "image" }' },
);

const themeFields = {
  mode: z.enum(['auto', 'light', 'dark'], { error: 'must be "auto", "light" or "dark"' }),
  style: z.enum(THEME_STYLES, { error: `must be ${quoted(THEME_STYLES)}` }),
  variant: z.enum(THEME_VARIANTS, { error: `must be ${quoted(THEME_VARIANTS)}` }),
  today: z.enum(['headline', 'card'], { error: 'must be "headline" or "card"' }),
  chat: z.enum(['bar', 'float'], { error: 'must be "bar" or "float"' }),
  pattern: z.enum(THEME_PATTERNS, { error: `must be ${quoted(THEME_PATTERNS)}` }),
  palette: z.enum(THEME_PALETTES, { error: `must be ${quoted(THEME_PALETTES)}` }),
  accent: z.string({ error: 'must be a hex colour such as "#4f7cff"' }).refine((v) => normalizeHexColor(v) !== null, {
    error: 'must be a hex colour such as "#4f7cff"',
  }),
  radius: z.number({ error: 'must be a number from 0 to 24' }).min(0, { error: 'must be from 0 to 24' }).max(24, {
    error: 'must be from 0 to 24',
  }),
  font: z.enum(THEME_FONTS as [ThemeFont, ...ThemeFont[]], { error: `must be ${quoted(THEME_FONTS)}` }),
  fontSize: z.enum(THEME_FONT_SIZES, { error: `must be ${quoted(THEME_FONT_SIZES)}` }),
  density: z.enum(['comfortable', 'compact'], { error: 'must be "comfortable" or "compact"' }),
  background: backgroundSchema,
  tileOpacity: fraction(TILE_OPACITY_MIN, 1),
};

// ---------------------------------------------------------------------------------------------

function formatPath(segments: readonly PropertyKey[]): string {
  let out = '';
  for (const segment of segments) {
    if (typeof segment === 'number') out += `[${segment}]`;
    else out += out ? `.${String(segment)}` : String(segment);
  }
  return out;
}

function joinPath(prefix: string, rest: string): string {
  if (!prefix) return rest;
  if (!rest) return prefix;
  return rest.startsWith('[') ? prefix + rest : `${prefix}.${rest}`;
}

/** One message per field, so a value that fails several checks is reported once. */
function issueMessages(issues: readonly Issue[], prefix = ''): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const issue of issues) {
    const where = joinPath(prefix, formatPath(issue.path));
    if (seen.has(where)) continue;
    seen.add(where);
    out.push(where ? `${where} ${issue.message}` : issue.message);
  }
  return out;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * How many unknown fields of one object are named one by one; the rest are counted in one more
 * warning. A file of a few thousand made-up fields would otherwise be as many problems, on every
 * answer that carries the board.
 */
const UNKNOWN_FIELDS_NAMED = 10;

function warnUnknownKeys(
  value: Record<string, unknown>,
  known: readonly string[],
  file: string,
  prefix: string,
  problems: Problem[],
): void {
  let unknown = 0;
  for (const key of Object.keys(value)) {
    if (known.includes(key) || key.startsWith('$')) continue;
    unknown += 1;
    if (unknown <= UNKNOWN_FIELDS_NAMED) {
      problems.push(problemOf('warning', file, say('problem.unknown_field', { field: joinPath(prefix, key.slice(0, 80)) })));
    }
  }
  if (unknown > UNKNOWN_FIELDS_NAMED) {
    const n = unknown - UNKNOWN_FIELDS_NAMED;
    problems.push(problemOf('warning', file, prefix ? say('problem.more_fields_in', { n, where: prefix }) : say('problem.more_fields', { n })));
  }
}

/** How many problems of one file are listed; the rest are counted in one more problem. */
const PROBLEMS_PER_FILE = 40;

/**
 * At most PROBLEMS_PER_FILE problems per file, in their order, and then one that says how many more
 * there are, at the level of the worst of them. What a runner uploads decides how many problems
 * there can be, and they go out with every board.
 */
export function capProblems(problems: readonly Problem[]): Problem[] {
  const shown = new Map<string, number>();
  const hidden = new Map<string, { count: number; error: boolean }>();
  const out: Problem[] = [];
  for (const problem of problems) {
    const count = shown.get(problem.file) ?? 0;
    if (count < PROBLEMS_PER_FILE) {
      shown.set(problem.file, count + 1);
      out.push(problem);
      continue;
    }
    const more = hidden.get(problem.file) ?? { count: 0, error: false };
    more.count += 1;
    more.error ||= problem.level === 'error';
    hidden.set(problem.file, more);
  }
  for (const [file, more] of hidden) {
    out.push(problemOf(more.error ? 'error' : 'warning', file, say('problem.more_problems', { n: more.count })));
  }
  return out;
}

/** Parses JSON text. On failure, records a problem and returns undefined. */
export function parseJson(text: string, file: string, problems: Problem[]): unknown {
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    problems.push(problemOf('error', file, say('problem.invalid_json', { error: (error as Error).message })));
    return undefined;
  }
}

function checkVersion(raw: Record<string, unknown>, file: string, problems: Problem[]): void {
  // version is optional and defaults to 1; any other value is a format this hub does not know.
  if (raw.version !== undefined && raw.version !== 1) {
    problems.push(problemOf('error', file, say('problem.version', { found: String(JSON.stringify(raw.version)) })));
  }
}

// ---------------------------------------------------------------------------------------------
// board.json

interface WidgetPresence {
  /** Every directory under widgets/ with a valid name. */
  dirs: ReadonlySet<string>;
}

/** `board.now` stays empty: the hub fills it from the Now data. */
export function validateBoard(raw: unknown, presence: WidgetPresence, problems: Problem[]): BoardFile {
  const file = 'board.json';
  const board: BoardFile = { version: 1, title: DEFAULT_BOARD_TITLE, now: [], pinned: [] };
  if (!isPlainObject(raw)) {
    problems.push(problemOf('error', file, say('problem.not_object')));
    return board;
  }
  warnUnknownKeys(raw, ['version', 'title', 'pinned', 'page'], file, '', problems);
  checkVersion(raw, file, problems);

  if (raw.title === undefined) {
    problems.push(problemOf('warning', file, say('problem.title_missing', { title: DEFAULT_BOARD_TITLE })));
  } else if (typeof raw.title !== 'string' || raw.title.trim() === '') {
    problems.push(problemOf('error', file, say('problem.title_empty')));
  } else {
    board.title = raw.title.trim().slice(0, 120);
  }

  // pinned. An arrangement that names a widget twice or has too many tiles is not laid out: the board shows no
  // tiles, and its problem says why; the page then has no order to follow either.
  if (raw.pinned !== undefined) board.pinned = validateTiles(raw.pinned, 'pinned', presence, problems, true) ?? [];

  // page: the page's own arrangement, the owner's own widgets only. One that
  // cannot be laid out is left out, and the page follows the board's order.
  if (raw.page !== undefined && raw.page !== null) {
    if (!isPlainObject(raw.page) || !Array.isArray(raw.page.pinned)) {
      problems.push({ level: 'error', file, message: 'page must be { "pinned": [...] }; the page follows the board\'s order' });
    } else {
      warnUnknownKeys(raw.page, ['pinned'], file, 'page', problems);
      const pinned = validateTiles(raw.page.pinned, 'page.pinned', presence, problems, false);
      if (pinned) board.page = { pinned: pinned.filter((entry): entry is PinnedTile => !isFolder(entry)) };
    }
  }

  return board;
}

/**
 * A list of entries: each one valid, inside the grid and not overlapping an earlier one. References to
 * other people's widgets are allowed on the board, never on the page: a page shows its owner's own.
 * On the board an entry may be a folder (`folder`, `groupTitle`, `cover`, its place and `subTiles`),
 * whose tiles are on a grid of their own with the same rules; a folder holds no folder. The page has
 * no folders.
 *
 * An arrangement names each widget at most once and has at most as many tiles as a board may have
 * widgets, whoever sends it. One that breaks this is a problem of the
 * board and is not laid out: null. More tiles than that are refused before any tile is looked at,
 * so that what it costs never depends on how many tiles a file holds. On the board a folder's tiles
 * count with the tiles: the lists are counted, valid or not, before any entry of them is looked at.
 *
 * An entry with `widget` and `subTiles` is the shape from before folders: it is shown as its widget's
 * tile alone, with a problem that says so; its list is not read.
 */
function validateTiles(raw: unknown, key: string, presence: WidgetPresence, problems: Problem[], references: boolean): PinnedEntry[] | null {
  const file = 'board.json';
  const zone = key === 'pinned' ? 'board' : 'page';
  const withFolders = key === 'pinned';
  const notLaidOut = zone === 'board' ? 'the board is not laid out until' : "the page follows the board's order until";
  if (Array.isArray(raw) && raw.length > BOARD_MAX_WIDGETS) {
    problems.push({
      level: 'error',
      file,
      message: `${key} has ${raw.length} tiles but a ${zone} shows at most ${BOARD_MAX_WIDGETS} widgets; ${notLaidOut} ${key} has at most ${BOARD_MAX_WIDGETS} tiles, one per widget`,
    });
    return null;
  }
  if (withFolders && Array.isArray(raw)) {
    const count = countTiles(raw);
    if (count > BOARD_MAX_WIDGETS) {
      problems.push({
        level: 'error',
        file,
        message: `${key} has ${count} tiles including the tiles of folders but a ${zone} shows at most ${BOARD_MAX_WIDGETS} widgets; ${notLaidOut} ${key} has at most ${BOARD_MAX_WIDGETS} tiles including the tiles of folders, one per widget`,
      });
      return null;
    }
  }
  const tiles: PinnedEntry[] = [];
  /** Where each widget was named first, on its own or in a folder. */
  const named = new Map<string, string>();
  /** Where each folder's key was named first. */
  const keys = new Map<string, string>();
  let twice = false;
  const unknownWidget = (where: string, name: string): void => {
    // A reference is checked against the shares when the board is served (shares.ts).
    if (WIDGET_REF_PATTERN.test(name)) return;
    if (!presence.dirs.has(name)) {
      problems.push(problemOf('error', file, say('problem.unknown_widget', { where, name })));
    }
  };
  /** A widget named a second time: the arrangement is not laid out. */
  const again = (where: string, widget: string): boolean => {
    const first = named.get(widget);
    if (first === undefined) {
      named.set(widget, where);
      return false;
    }
    problems.push({
      level: 'error',
      file,
      message: `${where} is "${widget}" again (also ${first}); a widget has one tile on the ${zone}, so ${notLaidOut} it is there once`,
    });
    twice = true;
    return true;
  };
  /** One tile of a list; null when it is not shown (its problems are added). At most BOARD_MAX_WIDGETS of them get here. */
  const tileOf = (entry: unknown, where: string, known: readonly string[]): PinnedTile | null => {
    const parsed = pinnedEntrySchema.safeParse(entry);
    if (!parsed.success) {
      for (const message of issueMessages(parsed.error.issues, where)) {
        problems.push({ level: 'error', file, message: `${message}; the tile is not shown` });
      }
      return null;
    }
    if (isPlainObject(entry)) warnUnknownKeys(entry, known, file, where, problems);
    const tile: PinnedTile = { widget: parsed.data.widget, x: parsed.data.x, y: parsed.data.y, w: parsed.data.w, h: parsed.data.h };
    return known.includes('phone') ? { ...tile, ...phoneOf(entry, where), ...collapsedOf(entry, where) } : tile;
  };
  /** A tile's collapse, when it has one the hub reads. */
  const collapsedOf = (entry: unknown, where: string): { collapsed?: boolean } => {
    if (!isPlainObject(entry) || entry.collapsed === undefined) return {};
    if (typeof entry.collapsed === 'boolean') return { collapsed: entry.collapsed };
    problems.push({ level: 'warning', file, message: `${where}.collapsed must be true or false, whether the user collapsed the tile or opened it; it is ignored` });
    return {};
  };
  /** An entry's place in its column on a phone, when it has one the hub reads. */
  const phoneOf = (entry: unknown, where: string): { phone?: number } => {
    if (!isPlainObject(entry) || entry.phone === undefined) return {};
    if (Number.isInteger(entry.phone) && (entry.phone as number) >= 0 && (entry.phone as number) <= PHONE_MAX) return { phone: entry.phone as number };
    problems.push({ level: 'warning', file, message: `${where}.phone must be a whole number from 0 to ${PHONE_MAX}, the entry's place in the column on a phone; it is ignored` });
    return {};
  };
  /** A folder of the board; null when it is not shown (its problems are added). */
  const folderOfEntry = (entry: Record<string, unknown>, where: string): PinnedFolder | null => {
    const notShown = (message: string): null => {
      problems.push({ level: 'error', file, message: `${message}; the folder is not shown` });
      return null;
    };
    if (entry.widget !== undefined) return notShown(`${where} has both "folder" and "widget", and an entry is a tile or a folder`);
    const folderKey = entry.folder;
    if (typeof folderKey !== 'string' || !WIDGET_NAME_PATTERN.test(folderKey)) {
      return notShown(`${where}.folder must be a folder's key (lowercase letters, digits and hyphens, at most 40 characters)`);
    }
    const place = folderPlaceSchema.safeParse(entry);
    if (!place.success) {
      for (const message of issueMessages(place.error.issues, where)) problems.push({ level: 'error', file, message: `${message}; the folder is not shown` });
      return null;
    }
    warnUnknownKeys(entry, FOLDER_FIELDS, file, where, problems);
    const first = keys.get(folderKey);
    if (first !== undefined) return notShown(`${where} is the folder "${folderKey}" again (also ${first}), and a key names one folder`);
    if (!Array.isArray(entry.subTiles)) return notShown(`${where}.subTiles must be the list of the folder's tiles`);
    keys.set(folderKey, where);
    const placed: PinnedTile[] = [];
    const placedAt: number[] = [];
    entry.subTiles.forEach((rawSub: unknown, subIndex) => {
      const subWhere = `${where}.subTiles[${subIndex}]`;
      if (isPlainObject(rawSub) && rawSub.folder !== undefined) {
        problems.push({ level: 'error', file, message: `${subWhere} is a folder, and a folder holds tiles, never a folder; it is not shown` });
        return;
      }
      const sub = tileOf(rawSub, subWhere, BOARD_TILE_FIELDS);
      if (!sub) return;
      const clash = placed.findIndex((other) => overlaps(sub, other));
      if (clash >= 0) {
        problems.push(problemOf('error', file, say('problem.overlaps', { where: subWhere, name: sub.widget, other: `${where}.subTiles[${placedAt[clash]}]`, otherName: placed[clash]!.widget })));
        return;
      }
      if (again(subWhere, sub.widget)) return;
      unknownWidget(subWhere, sub.widget);
      placed.push(sub);
      placedAt.push(subIndex);
    });
    if (placed.length === 0) return notShown(`${where} ("${folderKey}") has no tile that is shown, and a folder holds at least one`);
    const folder: PinnedFolder = { folder: folderKey, x: place.data.x, y: place.data.y, w: place.data.w, h: place.data.h, ...phoneOf(entry, where), subTiles: placed };
    if (entry.groupTitle !== undefined) {
      const trimmed = typeof entry.groupTitle === 'string' ? entry.groupTitle.trim() : '';
      if (trimmed.length >= 1 && trimmed.length <= GROUP_TITLE_MAX) folder.groupTitle = trimmed;
      else problems.push({ level: 'warning', file, message: `${where}.groupTitle must be a text of 1 to ${GROUP_TITLE_MAX} characters, the folder's name; it is ignored` });
    }
    if (entry.cover !== undefined) {
      if (typeof entry.cover === 'string' && placed.some((t) => t.widget === entry.cover)) folder.cover = entry.cover;
      else problems.push({ level: 'warning', file, message: `${where}.cover must name one of the folder's tiles; it is ignored, and the page makes the folder's cover` });
    }
    if (folder.groupTitle === undefined && folder.cover === undefined) {
      problems.push({ level: 'warning', file, message: `${where} ("${folderKey}") has neither "groupTitle" nor "cover"; its key stands in for its name` });
    }
    return folder;
  };
  if (!Array.isArray(raw)) {
    problems.push({ level: 'error', file, message: `${key} must be an array` });
    return tiles;
  }
  const placedAt: number[] = [];
  raw.forEach((entry: unknown, index) => {
    const where = `${key}[${index}]`;
    let shown: PinnedEntry | null;
    if (isPlainObject(entry) && entry.folder !== undefined) {
      if (!withFolders) {
        problems.push({ level: 'error', file, message: `${where} is a folder, and the page has none: it shows each tile on its own; it is not shown` });
        return;
      }
      shown = folderOfEntry(entry, where);
    } else {
      const old = withFolders && isPlainObject(entry) && entry.subTiles !== undefined;
      // Its problem says it all: the shape's other fields are not warned about one by one.
      shown = tileOf(entry, where, old ? [...TILE_FIELDS, 'subTiles', 'groupTitle', 'subMode'] : withFolders ? BOARD_TILE_FIELDS : TILE_FIELDS);
      if (shown && old) problems.push(problemOf('error', file, say('problem.topic_shape', { where, name: shown.widget })));
    }
    if (!shown) return;
    if (!isFolder(shown) && !references && WIDGET_REF_PATTERN.test(shown.widget)) {
      problems.push(problemOf('error', file, say('problem.not_own_on_page', { where, name: shown.widget })));
      return;
    }
    const clash = tiles.findIndex((other) => overlaps(shown, other));
    if (clash >= 0) {
      const other = tiles[clash]!;
      problems.push(problemOf('error', file, say('problem.overlaps', { where, name: isFolder(shown) ? shown.folder : shown.widget, other: `${key}[${placedAt[clash]}]`, otherName: isFolder(other) ? other.folder : other.widget })));
      return;
    }
    if (!isFolder(shown)) {
      // Only a tile that would be shown names its widget: one dropped above does not count.
      if (again(where, shown.widget)) return;
      unknownWidget(where, shown.widget);
    }
    placedAt.push(index);
    tiles.push(shown);
  });
  // A folder's key is a tile's name only when that tile is in the folder.
  const out = tiles.filter((entry, i) => {
    if (!isFolder(entry) || !named.has(entry.folder) || entry.subTiles.some((t) => t.widget === entry.folder)) return true;
    problems.push({ level: 'error', file, message: `${key}[${placedAt[i]}].folder is "${entry.folder}", the name of a tile outside it, and a folder's key names a tile only when that tile is in it; the folder is not shown` });
    return false;
  });
  return twice ? null : out;
}

/** The fields of a tile on the page, of one on the board or in a folder (its place on a phone and its collapse too), and of a folder. */
const TILE_FIELDS = ['widget', 'x', 'y', 'w', 'h'] as const;
const BOARD_TILE_FIELDS = [...TILE_FIELDS, 'phone', 'collapsed'] as const;
const FOLDER_FIELDS = ['folder', 'groupTitle', 'cover', 'x', 'y', 'w', 'h', 'phone', 'subTiles'] as const;

// ---------------------------------------------------------------------------------------------
// theme.json

export function validateTheme(raw: unknown, problems: Problem[]): ThemeFile {
  const file = 'theme.json';
  if (!isPlainObject(raw)) {
    problems.push(problemOf('error', file, say('problem.theme_not_object')));
    return themeBase(undefined);
  }
  // The file's fields over the base its style decides (themeBase): a style it names, or the standard look.
  const named = themeFields.style.safeParse(raw.style);
  const theme: ThemeFile = themeBase(named.success ? named.data : undefined);
  warnUnknownKeys(raw, ['version', ...Object.keys(themeFields)], file, '', problems);
  checkVersion(raw, file, problems);

  const field = <K extends keyof typeof themeFields>(key: K, apply: (value: z.infer<(typeof themeFields)[K]>) => void) => {
    if (raw[key] === undefined) return;
    const parsed = themeFields[key].safeParse(raw[key]);
    if (parsed.success) apply(parsed.data as z.infer<(typeof themeFields)[K]>);
    else {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? `${key}.${formatPath(issue.path)}` : key;
      // The base's value; palette, and accent, radius and font where the base has none, are the style's own.
      const base = theme[key as keyof ThemeFile];
      const own = key === 'accent' || key === 'radius' || key === 'font' ? STYLE_PRESETS[theme.style][key as 'accent' | 'radius' | 'font'] : undefined;
      const fallback =
        ['palette', 'variant', 'today', 'chat', 'pattern'].includes(key)
          ? "using the style's own"
          : base !== undefined
            ? `using ${JSON.stringify(base)}`
            : `using the style's own, ${JSON.stringify(own)}`;
      problems.push({ level: 'error', file, message: `${where} ${issue?.message ?? 'is invalid'}; ${fallback}` });
    }
  };
  field('mode', (v) => (theme.mode = v));
  field('style', (v) => (theme.style = v));
  field('variant', (v) => {
    const variants = variantsOf(theme.style);
    if (variants.includes(v)) theme.variant = v;
    else problems.push({ level: 'error', file, message: `variant is "${v}", which "${theme.style}" does not have${variants.length > 0 ? ` (it has ${quoted(variants)})` : ''}; using the style's own` });
  });
  field('today', (v) => (theme.today = v));
  field('chat', (v) => (theme.chat = v));
  field('pattern', (v) => (theme.pattern = v));
  field('palette', (v) => (theme.palette = v));
  field('accent', (v) => {
    const accent = normalizeHexColor(v);
    if (accent) theme.accent = accent;
  });
  field('radius', (v) => (theme.radius = v));
  field('font', (v) => (theme.font = v));
  field('fontSize', (v) => (theme.fontSize = v));
  field('density', (v) => (theme.density = v));
  field('background', (v) => (theme.background = normalizeBackground(v as ThemeBackground)));
  field('tileOpacity', (v) => (theme.tileOpacity = v));
  return theme;
}

/** dim and blur only when they say something; the background otherwise as given. */
function normalizeBackground(background: ThemeBackground): ThemeBackground {
  if (background.kind === 'none') return { kind: 'none' };
  const extra: { dim?: number; blur?: number } = {};
  if (background.dim !== undefined) extra.dim = background.dim;
  if (background.blur !== undefined) extra.blur = background.blur;
  return background.kind === 'gradient' ? { kind: 'gradient', preset: background.preset, ...extra } : { kind: 'image', ...extra };
}

type ThemeCheck = { ok: true; theme: ThemeFile } | { ok: false; message: string };

/**
 * A whole theme object sent from the page: the same rules as theme.json, but
 * strict, since nothing has to be shown from it: any problem, an unknown field included, refuses it.
 */
export function checkThemeBody(raw: unknown): ThemeCheck {
  const problems: Problem[] = [];
  const theme = validateTheme(raw, problems);
  const first = problems[0];
  if (first) return { ok: false, message: first.message.replace(/; using .*$/, '') };
  return { ok: true, theme };
}

// ---------------------------------------------------------------------------------------------
// widgets/<name>/widget.json

/** What the assistant can put into the tile from a file: one line, or null. */
function takesOf(raw: unknown, file: string, problems: Problem[]): string | null {
  if (raw === undefined) return null;
  const line = typeof raw === 'string' ? raw.trim() : '';
  if (line !== '' && codePoints(line) <= TAKES_MAX && !CONTROL_OR_BIDI.test(line)) return line;
  problems.push(problemOf('warning', file, say('problem.takes', { n: TAKES_MAX })));
  return null;
}

/** Returns the normalized manifest, or null when the widget cannot be shown. */
export function validateManifest(raw: unknown, file: string, problems: Problem[]): WidgetManifest | null {
  if (!isPlainObject(raw)) {
    problems.push(problemOf('error', file, say('problem.not_object')));
    return null;
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    for (const message of issueMessages(parsed.error.issues)) problems.push({ level: 'error', file, message });
    return null;
  }
  warnUnknownKeys(raw, ['version', 'title', 'description', 'takes', 'intake', 'size', 'dataVersion', 'refresh', 'kind', 'embed', 'site', 'connect', 'queries', 'jobs', 'setup', 'from', 'project', 'people', 'runsAt', 'reaches', 'en', 'de'], file, '', problems);

  const data = parsed.data;
  // The tile's words in each language; a field that is not right is left out with a warning.
  const words: Pick<WidgetManifest, 'en' | 'de'> = {};
  for (const lang of ['en', 'de'] as const) {
    const read = wordsOf(raw[lang], lang, file, problems);
    if (read) words[lang] = read;
  }
  // Only the manifest's word that the tile is made for it; it switches nothing on.
  if (data.people !== undefined && data.people !== true) problems.push(problemOf('warning', file, say('problem.people_not_true')));
  else if (data.people === true && !hasOwnPage(data)) problems.push(problemOf('warning', file, say('problem.people_kind')));
  // A site shows the files of sites/<site>/: it needs that name, and like an
  // embed it has no document and no data of its own.
  if (data.kind === 'site') {
    if (!data.site) {
      problems.push(problemOf('error', file, say('problem.site_no_name')));
      return null;
    }
    if (data.embed) problems.push(problemOf('warning', file, say('problem.embed_not_read')));
    if (data.refresh || data.connect !== undefined || data.queries !== undefined || data.jobs !== undefined) {
      problems.push(problemOf('warning', file, say('problem.site_no_data')));
    }
    if (data.setup !== undefined) problems.push({ level: 'warning', file, message: SETUP_NOT_READ });
    if (data.runsAt !== undefined || data.reaches !== undefined) problems.push(problemOf('warning', file, say('problem.runs_at_no_refresh')));
    const manifest: WidgetManifest = { version: 1, title: data.title, size: data.size ?? { ...DEFAULT_SITE_SIZE }, dataVersion: 1, kind: 'site', site: data.site, ...words };
    if (data.description !== undefined) manifest.description = data.description;
    return manifest;
  }
  if (data.site !== undefined) problems.push(problemOf('warning', file, say('problem.site_not_read')));
  // What the assistant knows: the page draws it from the workspace's notes, and nothing of it is here.
  if (data.kind === 'memory') {
    if (data.embed) problems.push(problemOf('warning', file, say('problem.embed_not_read')));
    if ([data.refresh, data.connect, data.queries, data.jobs, data.intake, data.setup, data.runsAt, data.reaches, data.project].some((field) => field !== undefined)) {
      problems.push(problemOf('warning', file, say('problem.memory_no_data')));
    }
    const manifest: WidgetManifest = { version: 1, title: data.title, size: data.size ?? { ...MEMORY_SIZE }, dataVersion: 1, kind: 'memory', ...words };
    if (data.description !== undefined) manifest.description = data.description;
    return manifest;
  }
  // A person's own script: its tile is drawn by the page, from what the script printed.
  if (data.kind === 'script') {
    if (!data.refresh) {
      problems.push(problemOf('error', file, say('problem.script_none')));
      return null;
    }
    if ([data.embed, data.connect, data.queries, data.jobs, data.intake, data.setup, data.runsAt, data.reaches, data.takes].some((field) => field !== undefined)) problems.push(problemOf('warning', file, say('problem.script_ignored')));
    const manifest: WidgetManifest = { version: 1, title: data.title, size: data.size ?? { ...SCRIPT_SIZE }, dataVersion: 1, kind: 'script', refresh: refreshOf(data.refresh, file, problems), ...words };
    if (data.description !== undefined) manifest.description = data.description;
    if (data.project !== undefined) manifest.project = data.project;
    return manifest;
  }
  // An embed shows another site: it needs its address, and has no data to refresh.
  if (data.kind === 'embed' && !data.embed) {
    problems.push(problemOf('error', file, say('problem.embed_no_url')));
    return null;
  }
  if (data.kind !== 'embed' && data.embed) {
    problems.push(problemOf('warning', file, say('problem.embed_not_read')));
  }
  if (data.kind === 'embed' && data.refresh) {
    problems.push(problemOf('warning', file, say('problem.embed_refresh')));
  }
  if (data.kind === 'embed' && data.connect !== undefined) {
    problems.push(problemOf('warning', file, say('problem.embed_connect')));
  }
  if (data.kind === 'embed' && (data.queries !== undefined || data.jobs !== undefined)) {
    problems.push(problemOf('warning', file, say('problem.embed_queries')));
  }
  const manifest: WidgetManifest = {
    version: 1,
    title: data.title,
    size: data.size ?? { ...DEFAULT_WIDGET_SIZE },
    dataVersion: data.dataVersion ?? 1,
    ...words,
  };
  if (data.description !== undefined) manifest.description = data.description;
  const from = fromOf(data.from, file, problems);
  if (from && 'source' in from) manifest.published = from;
  else if (from) manifest.from = from;
  if (data.kind === 'embed' && data.embed) {
    manifest.kind = 'embed';
    manifest.embed = { url: data.embed.url };
    if (data.setup !== undefined) problems.push({ level: 'warning', file, message: SETUP_NOT_READ });
    if (data.runsAt !== undefined || data.reaches !== undefined) problems.push(problemOf('warning', file, say('problem.runs_at_no_refresh')));
    return manifest;
  }
  const takes = takesOf(data.takes, file, problems);
  if (takes !== null) manifest.takes = takes;
  if (data.intake !== undefined) {
    const read = readIntake(data.intake);
    if ('intake' in read) manifest.intake = read.intake;
    else problems.push({ level: 'error', file, message: `${read.problem}; the tile reads no file by itself until it is` });
  }
  if (data.project !== undefined) manifest.project = data.project;
  if (data.people === true) manifest.people = true;
  if (data.refresh !== undefined) manifest.refresh = refreshOf(data.refresh, file, problems);
  const connect = connectOf(data.connect, `Connect ${data.title}`.slice(0, 60), file, problems);
  if (connect) manifest.connect = connect;
  const queries = queriesOf(data.queries, file, problems);
  if (queries) manifest.queries = queries;
  const jobs = jobsOf(data.jobs, file, problems);
  if (jobs) manifest.jobs = jobs;
  const setup = setupOf(data.setup, manifest, file, problems);
  if (setup) manifest.setup = setup;
  const runsAt = runsAtOf(raw as Record<string, unknown>, manifest, file, problems);
  if (runsAt) {
    manifest.runsAt = runsAt;
    // A connector never wakes the workspace: it runs whether or not the workspace sleeps.
    if (manifest.refresh?.whileAsleep) {
      delete manifest.refresh.whileAsleep;
      problems.push(problemOf('warning', file, say('problem.runs_at_while_asleep')));
    }
  }
  return manifest;
}

/** `refresh` of a widget.json: its script, how often it runs, and what it needs. */
function refreshOf(refresh: NonNullable<z.infer<typeof manifestSchema>['refresh']>, file: string, problems: Problem[]): NonNullable<WidgetManifest['refresh']> {
  const { command, every } = refresh;
  const secrets = secretList(refresh.secrets, 'refresh.secrets', file, problems);
  const read: NonNullable<WidgetManifest['refresh']> = secrets.length > 0 ? { command, every, secrets } : { command, every };
  // The script also runs while nobody looks, waking a sleeping workspace.
  const whileAsleep = refresh.whileAsleep;
  if (whileAsleep === true) read.whileAsleep = true;
  else if (whileAsleep !== undefined && whileAsleep !== false) {
    problems.push({ level: 'warning', file, message: 'refresh.whileAsleep must be true (the script also runs while nobody looks at the board, waking a sleeping workspace for it) or false; it is ignored' });
  }
  // Hours of the day in which it runs every few minutes; one that is not right keeps the runner
  // from running the script at all, as a `database` that is not true or false does.
  if (refresh.window !== undefined) {
    const window = readWindow(refresh.window, refreshEveryMs(every));
    if ('window' in window) read.window = window.window;
    else problems.push({ level: 'error', file, message: `${window.problem}; the workspace does not run the script until it is` });
  }
  // The script uses the workspace database, so the runner ensures it exists first.
  const database = refresh.database;
  if (database !== undefined && typeof database !== 'boolean') {
    problems.push({ level: 'warning', file, message: 'refresh.database must be true (the script uses the workspace database) or false; the workspace does not run the script until it is' });
  }
  return read;
}

/**
 * `"runsAt": "<connector>"` and `"reaches": [{ "name", "label" }]`: the refresh script runs at
 * that connector of the account, never in the workspace, and reaches the places the person gives an
 * address for. A name that is not a connector's is an error, and the script runs nowhere (the
 * runner leaves out every widget.json with `runsAt`). Whatever a connector does not run (a database,
 * the file space, a project, a connect script, jobs) and a list of places that is not one are errors
 * too: the tile is `refused`, and its script runs nowhere until they go.
 */
function runsAtOf(raw: Record<string, unknown>, manifest: WidgetManifest, file: string, problems: Problem[]): WidgetManifest['runsAt'] | null {
  if (raw.runsAt === undefined) {
    if (raw.reaches !== undefined) problems.push(problemOf('warning', file, say('problem.reaches_without_runs_at')));
    return null;
  }
  if (typeof raw.runsAt !== 'string' || !CONNECTOR_NAME_PATTERN.test(raw.runsAt)) {
    problems.push(problemOf('error', file, say('problem.runs_at_name')));
    return null;
  }
  if (!manifest.refresh) {
    problems.push(problemOf('warning', file, say('problem.runs_at_no_refresh')));
    return null;
  }
  const refusedFor: string[] = [];
  const refuse = (code: Parameters<typeof say>[0]) => {
    problems.push(problemOf('error', file, say(code)));
    refusedFor.push(code);
  };
  const refresh = raw.refresh as Record<string, unknown>;
  if (refresh.database === true) refuse('problem.runs_at_database');
  if (refresh.files === true) refuse('problem.runs_at_files');
  if (raw.project !== undefined) refuse('problem.runs_at_project');
  if (raw.connect !== undefined) refuse('problem.runs_at_connect');
  if (raw.jobs !== undefined) refuse('problem.runs_at_jobs');
  if (raw.queries !== undefined) problems.push(problemOf('warning', file, say('problem.runs_at_queries')));
  const reaches = reachesOf(raw.reaches);
  if (reaches === null) refuse('problem.runs_at_reaches');
  return { connector: raw.runsAt, reaches: reaches ?? [], ...(refusedFor.length ? { refused: true as const, refusedFor } : {}) };
}

/** `reaches`: absent or a list of at most 8 `{ "name", "label" }`, each name once; null when it is not one. */
function reachesOf(raw: unknown): WidgetReach[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_REACHES) return null;
  const out: WidgetReach[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || Object.keys(item).some((k) => k !== 'name' && k !== 'label')) return null;
    const { name, label } = item as { name?: unknown; label?: unknown };
    if (typeof name !== 'string' || !REACH_NAME_PATTERN.test(name) || out.some((r) => r.name === name)) return null;
    if (typeof label !== 'string' || !label.trim() || [...label].length > REACH_LABEL_MAX || /[\u0000-\u001f\u007f]/.test(label)) return null;
    out.push({ name, label: label.trim() });
  }
  return out;
}

const SETUP_NOT_READ = 'setup is read only for a tile with a page of its own; it is ignored';

/**
 * `setup`: at most six steps in order, each `{ "id", "title", "does" }`, where `does` names the
 * connect script, a job or a secret that the same widget.json declares, or the settings of the
 * project it names. A list with a step that is
 * not one is left out whole with an error, so that the page never shows steps out of their order.
 */
function setupOf(raw: unknown, manifest: WidgetManifest, file: string, problems: Problem[]): WidgetSetupStep[] | null {
  if (raw === undefined) return null;
  const left = (why: string) => {
    problems.push({ level: 'error', file, message: `${why}; setup is left out` });
    return null;
  };
  if (!Array.isArray(raw) || raw.length === 0) {
    return left('setup must be a list of steps, such as [{ "id": "signin", "title": "Sign in to Example", "does": "connect" }]');
  }
  if (raw.length > SETUP_STEPS_MAX) return left(`setup may name at most ${SETUP_STEPS_MAX} steps`);
  const secrets = new Set([...(manifest.refresh?.secrets ?? []), ...(manifest.connect?.secrets ?? []), ...Object.values(manifest.jobs ?? {}).flatMap((j) => j.secrets ?? [])]);
  const steps: WidgetSetupStep[] = [];
  for (const [i, step] of raw.entries()) {
    const where = `setup[${i}]`;
    if (!isPlainObject(step)) return left(`${where} must be { "id", "title", "does" }`);
    warnUnknownKeys(step, ['id', 'title', 'does'], file, where, problems);
    if (typeof step.id !== 'string' || !SETUP_ID_PATTERN.test(step.id)) {
      return left(`${where}.id must be a short lower-case name: letters, digits and -, starting with a letter, at most 24 characters`);
    }
    if (steps.some((s) => s.id === step.id)) return left(`${where}.id "${step.id}" is named twice`);
    const title = typeof step.title === 'string' ? step.title.trim() : '';
    if (!title || [...title].length > SETUP_TITLE_MAX || hiddenCharacterIn(title)) {
      return left(`${where}.title must be plain text of 1 to ${SETUP_TITLE_MAX} characters, without hidden characters`);
    }
    const action = setupAction(step.does);
    if (!action) return left(`${where}.does must be "connect", "job:<name>", "secret:<NAME>" or "settings"`);
    if (action.kind === 'connect' && !manifest.connect) return left(`${where}.does is "connect", but widget.json declares no connect script`);
    if (action.kind === 'job' && !manifest.jobs?.[action.job]) return left(`${where}.does names the job "${action.job.slice(0, 40)}", which widget.json does not declare`);
    if (action.kind === 'settings' && !manifest.project) return left(`${where}.does is "settings", but widget.json names no project (the settings are those of the project it names)`);
    if (action.kind === 'secret' && !secrets.has(action.name)) {
      return left(`${where}.does names the secret ${action.name.slice(0, 64)}, which no script of widget.json declares`);
    }
    steps.push({ id: step.id, title, does: step.does as SetupDoes });
  }
  return steps;
}

/**
 * `queries`: per name, one statement that reads and the kinds of its
 * parameters. A query that is not one is left out with an error, so that `bin/board check` fails
 * and names it, and the widget is still shown; asking for it then answers `unknown_query`. What the
 * shape check cannot see, the database's reading role keeps out (sql-shape.ts).
 */
function queriesOf(raw: unknown, file: string, problems: Problem[]): Record<string, WidgetQuery> | null {
  if (raw === undefined) return null;
  const example = '{ "weeks": { "sql": "select ... where day >= $1", "params": ["date"] } }';
  if (!isPlainObject(raw)) {
    problems.push({ level: 'error', file, message: `queries must be an object of named queries, such as ${example}; they are left out` });
    return null;
  }
  const names = Object.keys(raw);
  if (names.length > QUERIES_MAX) {
    problems.push({ level: 'error', file, message: `queries may name at most ${QUERIES_MAX} queries; they are left out` });
    return null;
  }
  const out: Record<string, WidgetQuery> = {};
  for (const name of names) {
    const where = `queries.${name.slice(0, 40)}`;
    const left = (why: string) => problems.push({ level: 'error', file, message: `${where} ${why}; the query is left out` });
    if (!QUERY_NAME_PATTERN.test(name)) {
      problems.push({ level: 'error', file, message: `${JSON.stringify(name.slice(0, 40))} is not a query name: lower case letters, digits and "_", starting with a letter, at most 40; the query is left out` });
      continue;
    }
    const query = raw[name];
    if (!isPlainObject(query)) {
      left(`must be { "sql": "select ...", "params": [...] }`);
      continue;
    }
    const extra = Object.keys(query).find((key) => key !== 'sql' && key !== 'params');
    if (extra !== undefined) {
      left(`has ${JSON.stringify(extra.slice(0, 40))}, which a query does not have: only "sql" and "params"`);
      continue;
    }
    if (typeof query.sql !== 'string' || !query.sql.trim()) {
      left('needs "sql": one statement of text');
      continue;
    }
    if (query.sql.length > QUERY_SQL_MAX) {
      left(`has more than ${QUERY_SQL_MAX} characters of SQL`);
      continue;
    }
    const params = query.params ?? [];
    if (!Array.isArray(params) || params.length > QUERY_PARAMS_MAX || !params.every((kind) => (QUERY_PARAM_KINDS as readonly unknown[]).includes(kind))) {
      left(`"params" must be a list of at most ${QUERY_PARAMS_MAX} kinds, each "text", "number", "date" or "boolean", in the order of $1, $2, ...`);
      continue;
    }
    const shape = sqlShapeProblem(query.sql, params.length);
    if (shape) {
      left(`cannot be a widget's query: ${shape}`);
      continue;
    }
    out[name] = { sql: query.sql, params: params as QueryParamKind[] };
  }
  return Object.keys(out).length > 0 ? out : null;
}

const JOB_LIMIT_PATTERN = /^([1-9][0-9]*)([mh])$/;

/** A job's limit in milliseconds, or null when it is not one (at most 12 hours). */
export function jobLimitMs(limit: string): number | null {
  const match = JOB_LIMIT_PATTERN.exec(limit);
  if (!match) return null;
  const ms = Number(match[1]) * (match[2] === 'h' ? 3_600_000 : 60_000);
  return ms <= JOB_LIMIT_MAX_MS ? ms : null;
}

/**
 * `jobs`: per name, the command, a title for the tile, the secrets it gets,
 * how long it may run, at most 12 hours, and the one question the person answers at its start. A
 * job that is not one is left out with an error.
 */
function jobsOf(raw: unknown, file: string, problems: Problem[]): Record<string, WidgetJob> | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    problems.push({ level: 'error', file, message: 'jobs must be an object of named jobs, such as { "backfill": { "command": "./backfill.mjs", "title": "Import everything", "limit": "6h" } }; they are left out' });
    return null;
  }
  const names = Object.keys(raw);
  if (names.length > JOBS_MAX) {
    problems.push({ level: 'error', file, message: `jobs may name at most ${JOBS_MAX} jobs; they are left out` });
    return null;
  }
  const out: Record<string, WidgetJob> = {};
  for (const name of names) {
    const where = `jobs.${name.slice(0, 40)}`;
    const left = (why: string) => problems.push({ level: 'error', file, message: `${where} ${why}; the job is left out` });
    if (!JOB_NAME_PATTERN.test(name)) {
      problems.push({ level: 'error', file, message: `${JSON.stringify(name.slice(0, 40))} is not a job name: lower case letters, digits and "-", starting with a letter, at most 40; the job is left out` });
      continue;
    }
    const job = raw[name];
    if (!isPlainObject(job)) {
      left('must be { "command": "./backfill.mjs", "title", "secrets", "limit" }');
      continue;
    }
    warnUnknownKeys(job, ['command', 'title', 'secrets', 'limit', 'database', 'ask'], file, where, problems);
    if (job.database !== undefined && typeof job.database !== 'boolean') {
      problems.push({ level: 'warning', file, message: `${where}.database must be true (the job uses the workspace database) or false; the workspace does not start the job until it is` });
    }
    if (typeof job.command !== 'string' || !job.command.trim()) {
      left('needs "command", such as "./backfill.mjs"');
      continue;
    }
    if (typeof job.title !== 'string' || !job.title.trim()) {
      left('needs "title": what the tile offers to start, such as "Import everything since 2020"');
      continue;
    }
    const limit = job.limit === undefined ? JOB_LIMIT_DEFAULT : job.limit;
    if (typeof limit !== 'string' || jobLimitMs(limit) === null) {
      left('has a "limit" that is not a number followed by m or h of at most 12 hours, such as "6h"');
      continue;
    }
    // One question the person answers at the start (job-ask.ts).
    const asked = job.ask === undefined ? null : readAsk(job.ask);
    if (asked && 'problem' in asked) {
      problems.push({ level: 'error', file, message: `${where}.${asked.problem.field} ${asked.problem.rule}; the job is left out` });
      continue;
    }
    const secrets = secretList(job.secrets, `${where}.secrets`, file, problems);
    const title = job.title.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 80);
    out[name] = { command: job.command.trim(), title, ...(secrets.length > 0 ? { secrets } : {}), limit, ...(asked ? { ask: asked.ask } : {}) };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * The secrets a script declares: valid names only, each once. A name that is
 * not allowed, or a list that is not one, is a warning; the runner refuses to run such a script and
 * says why, and the widget can still be shown.
 */
/**
 * `from`: `{ "entry", "version", "by" }`, with `"project"` and `"hash"` as a take writes them, and
 * `"lang"`, which takes of a starter wrote before a starter held both languages; or, for a widget a source
 * published, `{ "source", "version" }`; anything else is ignored with a warning.
 */
function fromOf(raw: unknown, file: string, problems: Problem[]): WidgetFrom | PublishedFrom | null {
  if (raw === undefined) return null;
  if (isPlainObject(raw) && raw.source !== undefined) {
    const mark = publishedFromOf(raw);
    if (mark) return mark;
    problems.push({ level: 'warning', file, message: 'from must be { "source": "<name>", "version": "<word>" }, as a publish writes it; it is ignored' });
    return null;
  }
  if (
    !isPlainObject(raw) ||
    !isLibraryId(raw.entry) ||
    !Number.isInteger(raw.version) ||
    (raw.version as number) < 1 ||
    (raw.version as number) > 1_000_000 ||
    typeof raw.by !== 'string' ||
    raw.by.length > 120 ||
    (raw.project !== undefined && (!Number.isInteger(raw.project) || (raw.project as number) < 1 || (raw.project as number) > 1_000_000)) ||
    (raw.lang !== undefined && raw.lang !== 'en' && raw.lang !== 'de') ||
    (raw.hash !== undefined && (typeof raw.hash !== 'string' || !/^[0-9a-f]{64}$/.test(raw.hash))) ||
    Object.keys(raw).some((key) => key !== 'entry' && key !== 'version' && key !== 'by' && key !== 'project' && key !== 'lang' && key !== 'hash')
  ) {
    problems.push({ level: 'warning', file, message: 'from must be { "entry": "<id>", "version": <number>, "by": "<name>", "project": <number>, "lang": "<language>", "hash": "<sha256>" }, as a take from the library writes it, "project" only for a gallery\'s project and "lang" only for a starter; it is ignored' });
    return null;
  }
  return {
    entry: raw.entry,
    version: raw.version as number,
    by: raw.by,
    ...(raw.project !== undefined ? { project: raw.project as number } : {}),
    ...(raw.lang !== undefined ? { lang: raw.lang as 'en' | 'de' } : {}),
    ...(raw.hash !== undefined ? { hash: raw.hash as string } : {}),
  };
}

function secretList(raw: unknown, where: string, file: string, problems: Problem[]): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    problems.push({ level: 'warning', file, message: `${where} must be a list of secret names, such as ["WEATHER_API_KEY"]; it is ignored` });
    return [];
  }
  if (raw.length > MAX_SECRETS) {
    problems.push({ level: 'warning', file, message: `${where} may name at most ${MAX_SECRETS} secrets; it is ignored` });
    return [];
  }
  const names: string[] = [];
  for (const name of raw) {
    const problem = secretNameProblem(name);
    if (problem) {
      problems.push({ level: 'warning', file, message: `${where}: ${JSON.stringify(String(name).slice(0, 64))} is not used. ${problem}` });
      continue;
    }
    if (!names.includes(name as string)) names.push(name as string);
  }
  return names;
}

/** `connect`: `command`, an optional `title`, and the secrets it declares. */
/** At most this many characters of a connect button's or a set-up step's title in `en`/`de`, as in the gallery's starters. */
const WORDS_SHORT_MAX = 80;

/**
 * `"en"` or `"de"` of a widget.json: `{ "title", "description", "connect", "steps" }`, each optional.
 * A field that is not right is left out with a warning; null when nothing of it is kept.
 */
function wordsOf(raw: unknown, lang: 'en' | 'de', file: string, problems: Problem[]): ManifestWords | null {
  if (raw === undefined) return null;
  const warn = (message: string) => problems.push({ level: 'warning', file, message });
  if (!isPlainObject(raw)) {
    warn(`${lang} must be { "title", "description", "connect", "steps" }, the tile's words in ${lang === 'en' ? 'English' : 'German'}; it is ignored`);
    return null;
  }
  warnUnknownKeys(raw, ['title', 'description', 'connect', 'steps'], file, lang, problems);
  const text = (key: string, max: number): string | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value === 'string' && value.trim() && value.trim().length <= max) return value.trim();
    warn(`${lang}.${key} must be a text of 1 to ${max} characters; it is ignored`);
    return undefined;
  };
  const out: ManifestWords = {};
  const title = text('title', 80);
  if (title !== undefined) out.title = title;
  const description = text('description', 500);
  if (description !== undefined) out.description = description;
  const connect = text('connect', WORDS_SHORT_MAX);
  if (connect !== undefined) out.connect = connect;
  if (raw.steps !== undefined) {
    const steps = raw.steps;
    if (isPlainObject(steps) && Object.entries(steps).every(([id, title]) => SETUP_ID_PATTERN.test(id) && typeof title === 'string' && title.trim() && title.trim().length <= WORDS_SHORT_MAX)) {
      out.steps = Object.fromEntries(Object.entries(steps).map(([id, title]) => [id, (title as string).trim()]));
    } else warn(`${lang}.steps must give each step of "setup" a title of 1 to ${WORDS_SHORT_MAX} characters, by its id; it is ignored`);
  }
  return Object.keys(out).length > 0 ? out : null;
}

function connectOf(raw: unknown, fallbackTitle: string, file: string, problems: Problem[]): WidgetConnect | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw) || typeof raw.command !== 'string' || !raw.command.trim()) {
    problems.push({ level: 'warning', file, message: 'connect must be { "command": "./connect.mjs", "title", "secrets" }; it is ignored' });
    return null;
  }
  warnUnknownKeys(raw, ['command', 'title', 'secrets', 'database'], file, 'connect', problems);
  // The script uses the workspace database, so the runner makes it first.
  if (raw.database !== undefined && typeof raw.database !== 'boolean') {
    problems.push({ level: 'warning', file, message: 'connect.database must be true (the script uses the workspace database) or false; the workspace does not run the script until it is' });
  }
  let title = fallbackTitle;
  if (typeof raw.title === 'string' && raw.title.trim()) {
    title = raw.title.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 60);
  } else if (raw.title !== undefined) {
    problems.push({ level: 'warning', file, message: `connect.title must be a short text, such as "Connect Strava"; "${fallbackTitle}" is shown instead` });
  }
  const secrets = secretList(raw.secrets, 'connect.secrets', file, problems);
  return secrets.length > 0 ? { command: raw.command.trim(), title, secrets } : { command: raw.command.trim(), title };
}

