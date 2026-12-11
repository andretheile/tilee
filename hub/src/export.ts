// Taking one's tiles along: the rules of the archive, what a workspace's runner
// sends for it, and the hub's state while one is made.
//
// - What the archive holds, under one top folder `<handle>-tiles-<day>/`:
//   `README.txt`, `board.json`, `theme.json`, `widgets/<name>/<path>` for every file of a tile's
//   folder that `exportPathProblem` takes, and `data/<name>.json` for each of those tiles that has
//   data on the hub. Nothing else: a list of what is in, never of what is out.
// - Where the files come from: a board the hub keeps, from the hub's published view; a board
//   in a workspace, from its runner, which reads them at its newest commit and sends them to
//   `PUT /api/workspace/export/:id` (`parseExportUpload`); where the workspace cannot be reached and the
//   person asks for it, from what the hub holds of that board, the README saying what is missing.
// - What the runner sends is a stranger's: its form, every name and every size are
//   checked before anything of it is used, the hub keeps it in memory only, and what the person gets
//   is always an archive the hub wrote itself, of files under names the hub took.
//
// runner/src/export.ts has the runner's copy of the names' rule and the bounds; hub/test/export.test.ts
// holds the two together.

import { randomUUID } from 'node:crypto';
import { RateLimiter } from './limiter.ts';
import { WIDGET_NAME_PATTERN } from './shared/types.ts';

/**
 * A few an hour for one person, all the accounts the person acts for together, counted once the
 * work begins: the hub's files read, or the runner asked, whatever it answers.
 */
export const EXPORTS_PER_HOUR = 6;
/** Parts of archives made at once on the hub, each while a worker makes it; one download at a time for an account. */
export const EXPORTS_AT_ONCE = 2;
/** How long the hub waits for the runner's answer to begin, from the trigger. */
export const EXPORT_WAIT_MS = 60_000;
/** How long the runner's answer may take to arrive, once it began: as long as a published site's. */
export const EXPORT_BODY_MS = 5 * 60_000;
/**
 * How long one archive may take to go out in all, once its first part was made: what its size needs at
 * EXPORT_TOTAL_RATE, and at least EXPORT_SEND_MS (a fixed 5 minutes would cut honest readers of a
 * large archive well above the least rate).
 */
export const EXPORT_SEND_MS = 5 * 60_000;
export const EXPORT_TOTAL_RATE = 64 * 1024;
/** From this long after its first part on, an archive is read at least EXPORT_MIN_RATE bytes a second on average, or cut. */
export const EXPORT_GRACE_MS = 30_000;
export const EXPORT_MIN_RATE = 16 * 1024;
/** What all archives being sent hold of the hub's memory together: their files and the parts on their way. */
export const EXPORT_HELD_BYTES = 256 * 1024 * 1024;

/** The bounds of the downloads in time and memory (tests make them small). */
export interface ExportBounds {
  waitMs: number;
  bodyMs: number;
  sendMs: number;
  /** Bytes a second: the archive's size at it is its time in all, when that is longer than `sendMs`. */
  totalRate: number;
  graceMs: number;
  /** Bytes a second. */
  minRate: number;
  /** How often a send's rate is looked at. */
  checkMs: number;
  heldBytes: number;
}

/** How long an archive of at most `bytes` may take to go out in all. */
export function exportSendMs(bounds: ExportBounds, bytes: number): number {
  return Math.max(bounds.sendMs, Math.ceil((bytes / bounds.totalRate) * 1000));
}

export const EXPORT_BOUNDS: Readonly<ExportBounds> = {
  waitMs: EXPORT_WAIT_MS,
  bodyMs: EXPORT_BODY_MS,
  sendMs: EXPORT_SEND_MS,
  totalRate: EXPORT_TOTAL_RATE,
  graceMs: EXPORT_GRACE_MS,
  minRate: EXPORT_MIN_RATE,
  checkMs: 5_000,
  heldBytes: EXPORT_HELD_BYTES,
};

/** What a runner may send of a board's files: at most 2,000 files, 5 MB a file, 32 MB in all. */
export const EXPORT_FILES_MAX = 2000;
export const EXPORT_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const EXPORT_FILES_MAX_BYTES = 32 * 1024 * 1024;
/** The first line of the runner's body, which names the files: at most 256 KB, read on the main loop. */
export const EXPORT_HEADER_MAX_BYTES = 256 * 1024;
/** The files a runner names as left out, at most; how many more there were is a number. */
export const EXPORT_LEFT_MAX = 200;
/** A path inside the archive's top folder: at most 300 characters, 10 folders below a tile's own. */
export const EXPORT_PATH_MAX = 300;
const EXPORT_DEPTH_MAX = 10;
/** Everything an archive is made of, the data included; beyond it the hub refuses before it reads. */
export const EXPORT_MAX_BYTES = 1024 * 1024 * 1024;

/** Why a runner left a file out, as its header says. */
export const EXPORT_LEFT_WHY = ['secret', 'too_large', 'too_many', 'total', 'name', 'link', 'same_name'] as const;
export type ExportLeftWhy = (typeof EXPORT_LEFT_WHY)[number] | 'damaged' | 'device';

/** Why the workspace's files could not be had (409 `workspace_unreachable`). */
export type UnreachableReason = 'offline' | 'timeout' | 'failed';

/**
 * One part of a name in a tile's folder: 1 to 100 characters, none of them a control character, one
 * that changes the direction of text or shows nothing, or one that a file system of Windows or macOS
 * takes otherwise (`/ \ : * ? " < > |`).
 */
const PART = /^[^\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff/\\:*?"<>|]{1,100}$/u;

/**
 * Why `rel` cannot be a file of the archive, or null when it can: exactly `board.json`, `theme.json`,
 * or `widgets/<name>/<path>` with a widget's name and a path of at most 10 folders whose
 * every part PART takes and none starts with a dot (`.env`, `.git`), starts or ends with a space, or
 * ends with a dot. The whole is at most 300 characters. Never absolute, never `..`, never `\`.
 */
export function exportPathProblem(rel: string): string | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > EXPORT_PATH_MAX) return 'a path of 1 to 300 characters';
  if (rel === 'board.json' || rel === 'theme.json') return null;
  const parts = rel.split('/');
  if (parts[0] !== 'widgets' || parts.length < 3) return 'board.json, theme.json or a file in widgets/<name>/';
  if (!WIDGET_NAME_PATTERN.test(parts[1] ?? '')) return 'a tile’s folder named as a widget is';
  if (parts.length > EXPORT_DEPTH_MAX + 3) return 'at most 10 folders inside a tile’s folder';
  for (const part of parts.slice(2)) {
    if (!PART.test(part)) return 'letters, digits and the usual marks, without control characters or / \\ : * ? " < > |';
    if (part.startsWith('.')) return 'no name that starts with a dot';
    if (part.startsWith(' ') || part.endsWith(' ') || part.endsWith('.')) return 'no name that starts or ends with a space or ends with a dot';
  }
  return null;
}

/**
 * A part of a name that Windows keeps for a device, with any extension and in any case (`CON`,
 * `nul.js`, `COM1.txt`, `lpt\u00b9`): no file or folder of that name can be unpacked there. What Windows looks at is the part before the first dot without the spaces
 * and dots at its end, so `con .txt` is CON too.
 */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/iu;

function isDeviceName(part: string): boolean {
  return DEVICE.test((part.split('.')[0] ?? '').replace(/[ .]+$/u, ''));
}

/** A part of a name as a file system that ignores case and form takes it: NFKC, then a case fold (upper case, then lower case). */
export function foldedName(part: string): string {
  return part.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');
}

/**
 * The files of an archive, in their order, without those whose names an unpacking on Windows or macOS
 * would take otherwise: a name with a part that is a device's (`device`), and a file whose
 * name, or a folder above it, is already another file's or folder's once case and form are folded
 * (`aσ` and `aς`, `ﬁle` and `file`, a file `a` and a folder `A/`; `same_name`). The first keeps the
 * name; each one left out is named, as the runner names what it leaves out.
 */
export function unpackableNames<T extends { path: string }>(files: readonly T[]): { kept: T[]; left: ExportLeft[] } {
  const kept: T[] = [];
  const left: ExportLeft[] = [];
  const fileNames = new Set<string>();
  const folderNames = new Set<string>();
  for (const file of files) {
    const parts = file.path.split('/');
    if (parts.some(isDeviceName)) {
      left.push({ path: shownText(file.path, 200), why: 'device' });
      continue;
    }
    // Joined by a character no part has, so that a part NFKC turns into one with a slash stays one part.
    const folded = parts.map(foldedName);
    const whole = folded.join('\u0000');
    const folders = folded.slice(0, -1).map((_, i) => folded.slice(0, i + 1).join('\u0000'));
    if (fileNames.has(whole) || folderNames.has(whole) || folders.some((folder) => fileNames.has(folder))) {
      left.push({ path: shownText(file.path, 200), why: 'same_name' });
      continue;
    }
    fileNames.add(whole);
    for (const folder of folders) folderNames.add(folder);
    kept.push(file);
  }
  return { kept, left };
}

/** A file the runner sent, its bytes a view into the body. */
export interface ExportFile {
  path: string;
  bytes: Uint8Array;
  executable: boolean;
}

/** A file the runner left out, and why. */
export interface ExportLeft {
  path: string;
  why: ExportLeftWhy;
}

/** What a runner answered: the board's files at its newest commit, or why it has none. */
export type RunnerExport =
  | { ok: true; commit: string | null; files: ExportFile[]; left: ExportLeft[]; leftMore: number }
  | { ok: false; message: string };

type UploadParse = { ok: true; answer: RunnerExport } | { ok: false; status: 400 | 413; code: string; message: string };

const SHA = /^[0-9a-f]{4,64}$/;
/** What shows nothing, or changes the direction of text, in a name the README repeats. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;

/** A name or a message of the runner's as the README and the page may show it: one line, visible letters, at most `max` characters. */
export function shownText(text: string, max: number): string {
  const clean = text.replace(HIDDEN, '?').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * The runner's body: one line of JSON, then the files' bytes one after another.
 *
 *   { "version": 1, "commit": "<sha>" | "", "files": [{ "path", "size", "exec"? }], "left": [{ "path", "why" }], "leftMore"? }
 *   { "version": 1, "error": "<why there are no files>" }
 *
 * Every path is one exportPathProblem takes, each once (also when only the case differs), every size
 * within its bound, and the bytes after the line exactly the sizes added up.
 */
export function parseExportUpload(body: Uint8Array): UploadParse {
  const bad = (message: string): UploadParse => ({ ok: false, status: 400, code: 'invalid_export', message });
  const end = body.subarray(0, EXPORT_HEADER_MAX_BYTES + 1).indexOf(10);
  if (end < 0) return bad(`the body starts with one line of JSON of at most ${EXPORT_HEADER_MAX_BYTES / 1024} KB, then the files' bytes`);
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, end)));
  } catch {
    return bad('the first line of the body must be JSON');
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) return bad('the first line must be a JSON object');
  const h = header as Record<string, unknown>;
  if (h.version !== 1) return bad('version must be 1');
  if (h.error !== undefined) {
    if (typeof h.error !== 'string' || body.length !== end + 1) return bad('"error" is a sentence, and nothing follows it');
    return { ok: true, answer: { ok: false, message: shownText(h.error, 300) || 'the workspace could not read its files' } };
  }
  const commit = h.commit === undefined || h.commit === null || h.commit === '' ? null : h.commit;
  if (commit !== null && (typeof commit !== 'string' || !SHA.test(commit))) return bad('commit must be a commit sha');
  if (!Array.isArray(h.files)) return bad('files must be a list of { "path", "size" }');
  if (h.files.length > EXPORT_FILES_MAX) return { ok: false, status: 413, code: 'export_too_large', message: `at most ${EXPORT_FILES_MAX} files` };
  const entries: { path: string; size: number; executable: boolean }[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const [index, item] of h.files.entries()) {
    const f = item as { path?: unknown; size?: unknown; exec?: unknown } | null;
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || typeof f.size !== 'number' || (f.exec !== undefined && typeof f.exec !== 'boolean')) {
      return bad(`files[${index}] must be { "path", "size", "exec"? }`);
    }
    const problem = exportPathProblem(f.path);
    if (problem) return bad(`files[${index}]: "${shownText(f.path, 120)}" is not a name the archive takes (${problem})`);
    const key = f.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) return bad(`files[${index}]: "${shownText(f.path, 120)}" is there twice, perhaps in another case`);
    seen.add(key);
    if (!Number.isSafeInteger(f.size) || f.size < 0) return bad(`files[${index}]: size must be a whole number of bytes`);
    if (f.size > EXPORT_FILE_MAX_BYTES) return { ok: false, status: 413, code: 'export_too_large', message: `${shownText(f.path, 120)} has more than 5 MB` };
    total += f.size;
    if (total > EXPORT_FILES_MAX_BYTES) return { ok: false, status: 413, code: 'export_too_large', message: 'the files have more than 32 MB together' };
    entries.push({ path: f.path, size: f.size, executable: f.exec === true });
  }
  const left: ExportLeft[] = [];
  if (h.left !== undefined) {
    if (!Array.isArray(h.left) || h.left.length > EXPORT_LEFT_MAX) return bad(`left must be a list of at most ${EXPORT_LEFT_MAX} { "path", "why" }`);
    for (const [index, item] of h.left.entries()) {
      const l = item as { path?: unknown; why?: unknown } | null;
      if (!l || typeof l !== 'object' || typeof l.path !== 'string' || !(EXPORT_LEFT_WHY as readonly unknown[]).includes(l.why)) {
        return bad(`left[${index}] must be { "path", "why": one of ${EXPORT_LEFT_WHY.join(', ')} }`);
      }
      left.push({ path: shownText(l.path, 200), why: l.why as ExportLeftWhy });
    }
  }
  const leftMore = h.leftMore === undefined ? 0 : h.leftMore;
  if (typeof leftMore !== 'number' || !Number.isSafeInteger(leftMore) || leftMore < 0 || leftMore > 1_000_000) return bad('leftMore must be a whole number');
  if (body.length - end - 1 !== total) return bad(`the files' sizes add up to ${total} bytes, and ${body.length - end - 1} follow the first line`);
  const files: ExportFile[] = [];
  let at = end + 1;
  for (const entry of entries) {
    files.push({ path: entry.path, bytes: body.subarray(at, at + entry.size), executable: entry.executable });
    at += entry.size;
  }
  return { ok: true, answer: { ok: true, commit, files, left, leftMore } };
}

/** The body of an upload, as the runner makes it (and the tests). */
export function exportUploadBody(upload: { commit: string | null; files: { path: string; bytes: Uint8Array; exec?: boolean }[]; left?: { path: string; why: string }[]; leftMore?: number }): Buffer {
  const header = JSON.stringify({
    version: 1,
    commit: upload.commit ?? '',
    files: upload.files.map((f) => (f.exec ? { path: f.path, size: f.bytes.byteLength, exec: true } : { path: f.path, size: f.bytes.byteLength })),
    left: upload.left ?? [],
    ...(upload.leftMore ? { leftMore: upload.leftMore } : {}),
  });
  return Buffer.concat([Buffer.from(`${header}\n`), ...upload.files.map((f) => Buffer.from(f.bytes))]);
}

/** The day an archive is named after, in the account's time zone (UTC without one): `YYYY-MM-DD`. */
export function exportDay(now: number, timeZone: string | null): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

/** The archive's top folder and file name, from the handle and the day only. */
export function exportName(handle: string, day: string): string {
  return `${handle}-tiles-${day}`;
}

/** What the README says of where the files came from. */
export type ExportSource = { from: 'workspace' } | { from: 'hub' } | { from: 'hub-instead'; scripts: string[] };

interface ReadmeFacts {
  appName: string;
  host: string;
  handle: string;
  day: string;
  source: ExportSource;
  left: readonly ExportLeft[];
  leftMore: number;
}

const WHY_EN: Record<ExportLeftWhy, string> = {
  secret: 'it holds the value of a secret',
  too_large: 'it is larger than 5 MB',
  too_many: 'the archive takes at most 2,000 files of a workspace',
  total: 'the archive takes at most 32 MB of a workspace’s files',
  name: 'its name is not one the archive takes',
  link: 'it is a link or another repository, not a file',
  same_name: 'another file or folder has the same name in another case or form',
  damaged: 'the server’s copy of it is damaged',
  device: 'its name is one Windows keeps for a device (such as CON, NUL or COM1)',
};
const WHY_DE: Record<ExportLeftWhy, string> = {
  secret: 'sie enthält den Wert eines Secrets',
  too_large: 'sie ist größer als 5 MB',
  too_many: 'das Archiv nimmt höchstens 2.000 Dateien eines Arbeitsbereichs auf',
  total: 'das Archiv nimmt höchstens 32 MB an Dateien eines Arbeitsbereichs auf',
  name: 'ihr Name ist keiner, den das Archiv aufnimmt',
  link: 'sie ist ein Link oder ein anderes Repository, keine Datei',
  same_name: 'eine andere Datei oder ein anderer Ordner hat denselben Namen in anderer Schreibung',
  damaged: 'die Kopie auf dem Server ist beschädigt',
  device: 'ihr Name ist einer, den Windows für ein Gerät freihält (etwa CON, NUL oder COM1)',
};

/** The short text file at the top of the archive, in English and German. */
export function exportReadme(f: ReadmeFacts): string {
  const lines: string[] = [];
  const listLeft = (why: Record<ExportLeftWhy, string>, more: (n: number) => string) => {
    for (const l of f.left) lines.push(`  ${l.path}: ${why[l.why]}`);
    if (f.leftMore > 0) lines.push(`  ${more(f.leftMore)}`);
  };
  lines.push(
    `The tiles of @${f.handle} on ${f.appName} (${f.host}), ${f.day}`,
    '(Deutsch weiter unten.)',
    '',
    `This folder holds the code of your tiles as your board was on ${f.day}. It is laid out as a workspace’s board is:`,
    '',
    '  board.json         where the tiles are on the board',
    '  theme.json         the board’s look',
    '  widgets/<name>/    one folder for each tile (sub-tiles too), with every file in it',
    '  data/<name>.json   each tile’s data, as the server kept it',
    '',
    'The data of a tile you share with others holds what they wrote into it too.',
    '',
    'To put a tile into another board, here or on another server, copy its folder into that board’s widgets/ folder and add the tile to its board.json, or ask the builder there to place it. To bring its data along, run this in that workspace:',
    '',
    '  bin/board data set <name> data/<name>.json',
    '',
    'Not in it: keys and other secrets, the sign-ins of agents, tokens, the board’s history, the workspace’s database and file space, and tiles other people share with you.',
  );
  if (f.source.from === 'hub-instead') {
    lines.push('', 'Made from what the server holds, because your workspace could not be reached: each tile’s page (index.html) and its widget.json are in it. Missing are the other files of the tiles’ folders, such as scripts.');
    if (f.source.scripts.length > 0) lines.push(`Tiles whose widget.json names a script: ${f.source.scripts.join(', ')}.`);
  }
  if (f.left.length > 0 || f.leftMore > 0) {
    lines.push('', 'Left out:');
    listLeft(WHY_EN, (n) => `and ${n} more`);
  }
  lines.push(
    '',
    '----------------------------------------------------------------------',
    '',
    `Die Kacheln von @${f.handle} auf ${f.appName} (${f.host}), ${f.day}`,
    '',
    `Dieser Ordner enthält den Code deiner Kacheln, so wie dein Board am ${f.day} war. Er ist aufgebaut wie das Board eines Arbeitsbereichs:`,
    '',
    '  board.json         wo die Kacheln auf dem Board liegen',
    '  theme.json         das Aussehen des Boards',
    '  widgets/<name>/    ein Ordner für jede Kachel (auch Unterkacheln), mit jeder Datei darin',
    '  data/<name>.json   die Daten jeder Kachel, wie der Server sie gespeichert hat',
    '',
    'Die Daten einer Kachel, die du mit anderen teilst, enthalten auch, was diese hineingeschrieben haben.',
    '',
    'Um eine Kachel in ein anderes Board zu bringen, hier oder auf einem anderen Server, kopiere ihren Ordner in den Ordner widgets/ jenes Boards und trage die Kachel in dessen board.json ein, oder bitte den Builder dort, sie zu platzieren. Ihre Daten bringst du mit, wenn du in jenem Arbeitsbereich dies ausführst:',
    '',
    '  bin/board data set <name> data/<name>.json',
    '',
    'Nicht darin: Schlüssel und andere Secrets, die Anmeldungen der Agenten, Tokens, der Verlauf des Boards, die Datenbank und der Dateispeicher des Arbeitsbereichs, und Kacheln, die andere mit dir teilen.',
  );
  if (f.source.from === 'hub-instead') {
    lines.push('', 'Aus dem gemacht, was der Server hat, weil dein Arbeitsbereich nicht erreichbar war: Die Seite jeder Kachel (index.html) und ihre widget.json sind darin. Es fehlen die anderen Dateien der Kachel-Ordner, etwa Skripte.');
    if (f.source.scripts.length > 0) lines.push(`Kacheln, deren widget.json ein Skript nennt: ${f.source.scripts.join(', ')}.`);
  }
  if (f.left.length > 0 || f.leftMore > 0) {
    lines.push('', 'Weggelassen:');
    listLeft(WHY_DE, (n) => `und ${n} weitere`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The tiles whose widget.json names a script, which only a workspace runs (a refresh, a connection, a
 * job): what an archive made from the hub's files lacks.
 */
export function tilesWithScripts(files: Readonly<Record<string, string>>): string[] {
  const out: string[] = [];
  for (const [rel, text] of Object.entries(files)) {
    const m = /^widgets\/([a-z0-9][a-z0-9-]{0,39})\/widget\.json$/.exec(rel);
    if (!m) continue;
    try {
      const manifest = JSON.parse(text) as Record<string, unknown> | null;
      if (manifest && typeof manifest === 'object' && (manifest.refresh !== undefined || manifest.connect !== undefined || manifest.jobs !== undefined)) out.push(m[1]!);
    } catch {
      // Not JSON: the archive has it as it is.
    }
  }
  return out.sort();
}

interface Waiting {
  user: string;
  /** The runner's answer began to arrive: its body has `bodyMs` now, and no second one is read. */
  arriving: boolean;
  timer: NodeJS.Timeout;
  resolve: (answer: RunnerExport | 'offline' | 'timeout' | 'ended' | 'closing') => void;
}

/**
 * What the hub holds while archives are made and sent, each within its
 * bound:
 *
 * - the hour's counts, per person (whichever account the person acts for);
 * - one download at a time for an account, from its start to the last byte sent: all that a wait for
 *   the runner holds;
 * - EXPORTS_AT_ONCE parts of archives made at once on the hub, each only while a worker makes it;
 * - the bytes the archives being sent hold, together at most `heldBytes`;
 * - the runners' answers waited for.
 *
 * A restart loses all of it: an archive being made ends (the page says the download did not finish),
 * and the counts start anew. An account being deleted is forgotten: its wait and its
 * archive end, its count goes.
 */
export class TileExports {
  readonly perHour: RateLimiter;
  readonly bounds: ExportBounds;
  readonly #accounts = new Set<string>();
  /** What each archive being sent holds of the hub's memory (`hold`). */
  readonly #held = new Map<string, number>();
  /** What ends the archive an account is sent now, once it is handed over. */
  readonly #sending = new Map<string, () => void>();
  readonly #waiting = new Map<string, Waiting>();
  /** Parts waiting for one of the hub's places, in turn. */
  readonly #queue: (() => void)[] = [];
  #partsNow = 0;
  #closed = false;

  constructor(now: () => number = Date.now, bounds: Partial<ExportBounds> = {}) {
    this.perHour = new RateLimiter(EXPORTS_PER_HOUR, 60 * 60_000, now, 10_000, 'forget');
    this.bounds = { ...EXPORT_BOUNDS, ...bounds };
  }

  /** The account's one place, from its start to the last byte sent, given back with the function it returns; null while it has one. */
  begin(user: string): (() => void) | null {
    if (this.#closed || this.#accounts.has(user)) return null;
    this.#accounts.add(user);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#accounts.delete(user);
      this.#held.delete(user);
      this.#sending.delete(user);
    };
  }

  /** Room for what the account's archive holds while it is sent; false when all of them would hold more than `heldBytes`. */
  hold(user: string, bytes: number): boolean {
    if (!this.#accounts.has(user)) return false;
    if (this.heldBytes - (this.#held.get(user) ?? 0) + bytes > this.bounds.heldBytes) return false;
    this.#held.set(user, bytes);
    return true;
  }

  /** A part of an archive, made with one of the hub's EXPORTS_AT_ONCE places, waiting its turn for one. */
  async make<T>(work: () => Promise<T>): Promise<T> {
    if (this.#partsNow < EXPORTS_AT_ONCE) this.#partsNow++;
    else await new Promise<void>((resolve) => this.#queue.push(resolve));
    try {
      return await work();
    } finally {
      // The place goes to the next in turn, or back.
      const next = this.#queue.shift();
      if (next) next();
      else this.#partsNow--;
    }
  }

  /** While the account's archive is sent: `stop` cuts it, when the account is forgotten or the hub stops. */
  sending(user: string, stop: () => void): void {
    if (this.#accounts.has(user)) this.#sending.set(user, stop);
  }

  /** Ends what is made for the account now: its runner's answer is no longer waited for (`ended`), and its archive is cut. */
  end(user: string): void {
    for (const [id, waiting] of this.#waiting) if (waiting.user === user) this.#settle(id, 'ended');
    this.#sending.get(user)?.();
  }

  /** An account's deletion, its step for what the hub keeps in memory: nothing of the account stays, its count of the hour neither. */
  forget(user: string): void {
    this.end(user);
    this.perHour.forget(user);
  }

  /** The hub stops: every wait ends (`closing`) and every archive is cut, before the database closes. */
  close(): void {
    this.#closed = true;
    for (const id of [...this.#waiting.keys()]) this.#settle(id, 'closing');
    for (const stop of [...this.#sending.values()]) stop();
    for (const next of this.#queue.splice(0)) next();
  }

  /** Whether anything of the account is held: a place, bytes, a wait, an archive sent, a count (the tests ask). */
  holds(user: string): boolean {
    return this.#accounts.has(user) || this.#held.has(user) || this.#sending.has(user) || [...this.#waiting.values()].some((w) => w.user === user) || this.perHour.holds(user);
  }

  /** How many downloads are under way now, one an account (`hub admin load` has no line for it; the tests ask). */
  get making(): number {
    return this.#accounts.size;
  }

  /** How many parts of archives workers make now (at most EXPORTS_AT_ONCE). */
  get partsNow(): number {
    return this.#partsNow;
  }

  /** What the archives being sent hold of the hub's memory together. */
  get heldBytes(): number {
    let held = 0;
    for (const bytes of this.#held.values()) held += bytes;
    return held;
  }

  /**
   * Asks the runner with `send(id)` and waits for its answer: the files, or why there are none;
   * `offline` when it could not be asked, `timeout` when its answer did not begin within `ms` or did
   * not arrive whole within `bodyMs` after that, `ended` when `end` stopped the wait, `closing` when
   * the hub stops.
   */
  ask(user: string, send: (id: string) => boolean, ms = this.bounds.waitMs): Promise<RunnerExport | 'offline' | 'timeout' | 'ended' | 'closing'> {
    if (this.#closed) return Promise.resolve('closing');
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#settle(id, 'timeout'), ms);
      timer.unref?.();
      this.#waiting.set(id, { user, arriving: false, timer, resolve });
      if (!send(id)) this.#settle(id, 'offline');
    });
  }

  /** Whether the account's runner is asked for `id` now and its answer has not begun: only then is one read. */
  waiting(user: string, id: string): boolean {
    const waiting = this.#waiting.get(id);
    return waiting?.user === user && !waiting.arriving;
  }

  /**
   * The runner's answer to `id` begins to arrive: the wait for its beginning ends, and its
   * body has `bodyMs`, which its path's own deadline answers first. False when nothing waits for it, or
   * an answer to it arrives already.
   */
  arriving(user: string, id: string): boolean {
    const waiting = this.#waiting.get(id);
    if (!waiting || waiting.user !== user || waiting.arriving) return false;
    waiting.arriving = true;
    clearTimeout(waiting.timer);
    waiting.timer = setTimeout(() => this.#settle(id, 'timeout'), this.bounds.bodyMs + 5_000);
    waiting.timer.unref?.();
    return true;
  }

  /** The runner's answer to `id`; false when nothing waits for it (any more). */
  answer(user: string, id: string, answer: RunnerExport): boolean {
    const waiting = this.#waiting.get(id);
    if (!waiting || waiting.user !== user) return false;
    this.#settle(id, answer);
    return true;
  }

  #settle(id: string, answer: RunnerExport | 'offline' | 'timeout' | 'ended' | 'closing'): void {
    const waiting = this.#waiting.get(id);
    if (!waiting) return;
    this.#waiting.delete(id);
    clearTimeout(waiting.timer);
    waiting.resolve(answer);
  }
}
