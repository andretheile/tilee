// Editing the board from the page: the `board-edit` trigger. The user moves,
// resizes, removes and re-adds tiles, or changes the look, in the browser; the runner writes the
// change into the repository, uploads the draft at once, and commits it, so that it is part of the
// history like any other change.
//
// - A layout edit replaces `pinned` in board.json and keeps every other field as the file has it at
//   that moment, read fresh. A theme edit replaces theme.json. Both are written in one stable,
//   readable format (formatJson below), the template's own, so that a file the template made changes
//   only where the edit changed something.
// - A page edit replaces `pinned` in the `page` object of board.json, the arrangement of
//   the account's page, and keeps everything else; a layout edit keeps `page`.
// - Commits contain only the edited file: "Rearrange the board", "Rearrange the page" or "Change the
//   look of the board". A layout and a page edit waiting at once share board.json, so they share one
//   commit: "Rearrange the board and the page".
//   An edit of the same kind within 60 seconds of the previous one joins its commit (at most 10
//   minutes after the first). The commit is made when no chat run is going: a builder run commits
//   whatever is in the folder when it ends, the user's edit included, and an assistant run's check
//   is not to meet a commit it did not make.
//
// When the page's edit and a builder's edit of board.json meet:
// - The page's edit is applied to board.json as the builder left it a moment ago: only `pinned` is
//   replaced, so the builder's other changes to the file stay. The tiles of the page's list are
//   placed as the user placed them.
// - A tile in the file that the page's list leaves out is taken off the board, as the user asked,
//   unless the page cannot have shown it yet: a tile the builder pinned that had not been in an
//   uploaded draft for at least 3 seconds when the edit arrived. That one stays, moved down where it
//   would overlap the user's tiles, so a builder's new widget is not lost to an arrangement made a
//   moment before it appeared.
// - A tile of the page's list whose widget folder is gone (the builder deleted it meanwhile) is left
//   out.
// - Whatever writes board.json later wins, as with any file. A builder that writes back a copy it
//   read before the edit undoes the edit; AGENTS.md tells the builder to read board.json and
//   theme.json fresh before every change.
// - During an assistant run, the check after the run takes the edited file as the state before the
//   run (AssistantCheck.adopt), so it neither puts the user's change back nor blames the assistant.

import { answer, say, sentences, type Sentence } from './said.ts';
import path from 'node:path';
import type { Git } from './git.ts';
import type { TriggerResult } from './hub.ts';
import { WIDGET_NAME } from './limits.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { sleep } from './timing.ts';
import { groupWritable } from './tooling.ts';
import { allTileWidgets, boardWithLayout, boardWithPage, formatJson, isJsonObject, mergePinned, overlaps, parseBoardText, RULES_GRID_COLUMNS, RULES_GROUP_TITLE_MAX, RULES_MAX_TILES, RULES_PHONE_MAX, type Entry, type Folder, type Merged, type Tile } from '@tilee/rules/board-rules';

type EditKind = 'layout' | 'theme' | 'page' | 'projects';
const KINDS: readonly EditKind[] = ['layout', 'page', 'theme', 'projects'];
const EDIT_FILE: Readonly<Record<EditKind, string>> = { layout: 'board.json', theme: 'theme.json', page: 'board.json', projects: 'projects.json' };
// said-ignore: commit messages
export const EDIT_MESSAGE: Readonly<Record<EditKind, string>> = { layout: 'Rearrange the board', theme: 'Change the look of the board', page: 'Rearrange the page', projects: 'Record the projects the person agreed to' };
const BOTH_ARRANGEMENTS = 'Rearrange the board and the page'; // said-ignore: a commit message

/** The message of one commit that holds edits of these kinds (of one file). */
export function commitMessage(kinds: readonly EditKind[]): string {
  return kinds.includes('layout') && kinds.includes('page') ? BOTH_ARRANGEMENTS : EDIT_MESSAGE[kinds[0] ?? 'layout'];
}

// The rules' RULES_WIDGET_REF and RULES_MAX_ROW, which board-rules.ts keeps to itself.
const REF = /^@[a-z0-9][a-z0-9_-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_ROW = 10_000;
const THEME_MAX_BYTES = 16 * 1024;
const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };
/** How long the trigger's answer waits for the draft upload. */
const UPLOAD_WAIT_MS = 10_000;

// A tile, a folder and the names they hold: the rules the hub reads a layout
// by too, board-rules.ts.
export type { Entry, Tile } from '@tilee/rules/board-rules';

/** A page edit with `pinned` null takes the page's own arrangement away: the page follows the board's order again. */
type Edit = { kind: 'layout'; pinned: Entry[] } | { kind: 'page'; pinned: Tile[] | null } | { kind: 'theme'; theme: Record<string, unknown> };

export interface EditTimings {
  /** An edit within this long after the previous one of its kind joins its commit. */
  joinMs: number;
  /** The commit is made at the latest this long after the first edit it holds. */
  joinMaxMs: number;
  /** A pinned tile counts as shown on the page once it has been in an uploaded draft this long. */
  seenMs: number;
}

export const DEFAULT_EDIT_TIMINGS: EditTimings = { joinMs: 60_000, joinMaxMs: 10 * 60_000, seenMs: 3000 };

type Json = Record<string, unknown>;
const isObj = isJsonObject;
const isInt = (v: unknown): v is number => Number.isInteger(v);

// ---------------------------------------------------------------- the trigger

/** `{ "layout": { "pinned": [...] } }`, `{ "page": { "pinned": [...] } or null }` or `{ "theme": { ... } }`, checked. */
export function parseEdit(trigger: Json): Edit | { error: string } {
  const given = (['layout', 'page', 'theme'] as const).filter((k) => trigger[k] !== undefined);
  if (given.length !== 1) return { error: 'board-edit needs exactly one of "layout", "page" or "theme"' };
  if (given[0] === 'theme') {
    const theme = trigger.theme;
    if (!isObj(theme)) return { error: '"theme" must be an object' };
    if (Buffer.byteLength(JSON.stringify(theme)) > THEME_MAX_BYTES) return { error: '"theme" is larger than 16 KB' };
    if (theme.version !== undefined && theme.version !== 1) return { error: '"theme.version" must be 1' };
    // The hub checked the theme's values; the runner leaves them to the hub's validation
    // of the draft, so that a newer hub can add fields without a new runner.
    return { kind: 'theme', theme };
  }
  if (given[0] === 'page') {
    // The page's own arrangement, validated like `pinned`; null removes it.
    const page = trigger.page;
    if (page === null) return { kind: 'page', pinned: null };
    if (!isObj(page) || !Array.isArray(page.pinned)) return { error: '"page" must be { "pinned": [...] } or null' };
    const pinned = parseTiles(page.pinned, 'page.pinned', false);
    return 'error' in pinned ? pinned : { kind: 'page', pinned: pinned.filter((e): e is Tile => !('folder' in e)) };
  }
  const layout = trigger.layout;
  if (!isObj(layout) || !Array.isArray(layout.pinned)) return { error: '"layout" must be { "pinned": [...] }' };
  const pinned = parseTiles(layout.pinned, 'pinned', true);
  return 'error' in pinned ? pinned : { kind: 'layout', pinned };
}

/**
 * A list of entries as board.json holds them: tiles (names or references, integers on the grid), no
 * overlaps, each widget once; on the board also folders, whose tiles are on a grid of their own with
 * the same rules and hold no folder.
 */
function parseTiles(list: unknown[], what: string, allowFolders: boolean): Entry[] | { error: string } {
  if (list.length > RULES_MAX_TILES) return { error: `"${what}" has more than ${RULES_MAX_TILES} tiles` };
  // A folder's tiles count with the tiles, valid or not, before any is looked at.
  if (allowFolders && list.reduce<number>((n, raw) => n + (isObj(raw) && Array.isArray(raw.subTiles) ? raw.subTiles.length : 0), list.length) > RULES_MAX_TILES) {
    return { error: `"${what}" has more than ${RULES_MAX_TILES} tiles including the tiles of folders` };
  }
  const names = new Set<string>();
  const keys = new Set<string>();
  /** A place on a grid, or why it is none. */
  const placeOf = (raw: Json, at: string): { x: number; y: number; w: number; h: number } | { error: string } => {
    const { x, y, w, h } = raw;
    if (!isInt(x) || !isInt(y) || !isInt(w) || !isInt(h)) return { error: `${at}: x, y, w and h must be integers` };
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > RULES_GRID_COLUMNS || y + h > MAX_ROW) return { error: `${at} is outside the grid` };
    return { x, y, w, h };
  };
  /** An entry's place in its column on a phone (the board's and a folder's tiles, never the page's), or why it is none. */
  const phoneOf = (raw: Json, at: string): { phone?: number } | { error: string } => {
    if (raw.phone === undefined) return {};
    if (!allowFolders) return { error: `${at}: a tile of the page has no "phone"` };
    if (!isInt(raw.phone) || raw.phone < 0 || raw.phone > RULES_PHONE_MAX) return { error: `${at}: "phone" must be a whole number from 0 to ${RULES_PHONE_MAX}` };
    return { phone: raw.phone };
  };
  /** A tile's collapse (the board's and a folder's tiles, never the page's), or why it is none. */
  const collapsedOf = (raw: Json, at: string): { collapsed?: boolean } | { error: string } => {
    if (raw.collapsed === undefined) return {};
    if (!allowFolders) return { error: `${at}: a tile of the page has no "collapsed"` };
    if (typeof raw.collapsed !== 'boolean') return { error: `${at}: "collapsed" must be true or false` };
    return { collapsed: raw.collapsed };
  };
  /** One tile, checked against the tiles of its grid. */
  const tileOf = (raw: unknown, at: string, grid: readonly { x: number; y: number; w: number; h: number; widget?: string; folder?: string }[]): Tile | { error: string } => {
    if (!isObj(raw) || typeof raw.widget !== 'string' || !(WIDGET_NAME.test(raw.widget) || REF.test(raw.widget))) return { error: `${at} needs a widget name or @owner/name` };
    const widget = raw.widget;
    if (raw.subTiles !== undefined || raw.folder !== undefined) return { error: `${at} (${widget}): a tile has no "subTiles" or "folder"; a folder is { "folder", "groupTitle", "cover", x, y, w, h, "subTiles" }` };
    const place = placeOf(raw, `${at} (${widget})`);
    if ('error' in place) return place;
    const phone = phoneOf(raw, `${at} (${widget})`);
    if ('error' in phone) return phone;
    const collapsed = collapsedOf(raw, `${at} (${widget})`);
    if ('error' in collapsed) return collapsed;
    const tile: Tile = { widget, ...place, ...phone, ...collapsed };
    if (names.has(widget)) return { error: `${at}: "${widget}" is pinned twice` };
    const other = grid.find((t) => overlaps(t, tile));
    if (other) return { error: `${at}: "${widget}" overlaps "${other.widget ?? other.folder}"` };
    names.add(widget);
    return tile;
  };
  const pinned: Entry[] = [];
  for (const [i, raw] of list.entries()) {
    const at = `${what}[${i}]`;
    if (!allowFolders || !isObj(raw) || raw.folder === undefined) {
      const tile = tileOf(raw, at, pinned as Tile[]);
      if ('error' in tile) return tile;
      pinned.push(tile);
      continue;
    }
    const key = raw.folder;
    if (typeof key !== 'string' || !WIDGET_NAME.test(key)) return { error: `${at}: "folder" must be a folder's key, the pattern of a widget's name` };
    if (raw.widget !== undefined) return { error: `${at} (${key}): an entry is a tile or a folder, never both` };
    if (keys.has(key)) return { error: `${at}: the folder "${key}" is there twice` };
    const place = placeOf(raw, `${at} (${key})`);
    if ('error' in place) return place;
    const clash = pinned.find((t) => overlaps(t, place));
    if (clash) return { error: `${at}: the folder "${key}" overlaps "${'folder' in clash ? clash.folder : clash.widget}"` };
    if (!Array.isArray(raw.subTiles) || raw.subTiles.length === 0) return { error: `${at} (${key}): a folder holds its tiles in "subTiles", at least one` };
    const subTiles: Tile[] = [];
    for (const [j, subRaw] of raw.subTiles.entries()) {
      const sub = tileOf(subRaw, `${at}.subTiles[${j}]`, subTiles);
      if ('error' in sub) return sub;
      subTiles.push(sub);
    }
    const phone = phoneOf(raw, `${at} (${key})`);
    if ('error' in phone) return phone;
    const folder: Folder = { folder: key, ...place, ...phone, subTiles };
    if (raw.groupTitle !== undefined) {
      if (typeof raw.groupTitle !== 'string' || raw.groupTitle.trim().length === 0 || raw.groupTitle.trim().length > RULES_GROUP_TITLE_MAX) {
        return { error: `${at} (${key}): groupTitle must be 1 to ${RULES_GROUP_TITLE_MAX} characters` };
      }
      folder.groupTitle = raw.groupTitle.trim();
    }
    if (raw.cover !== undefined) {
      if (typeof raw.cover !== 'string' || !subTiles.some((t) => t.widget === raw.cover)) return { error: `${at} (${key}): cover must name one of the folder's tiles` };
      folder.cover = raw.cover;
    }
    keys.add(key);
    pinned.push({ folder: folder.folder, ...(folder.groupTitle ? { groupTitle: folder.groupTitle } : {}), ...(folder.cover ? { cover: folder.cover } : {}), ...place, ...phone, subTiles });
  }
  // A folder's key is a tile's name only when that tile is in the folder.
  for (const entry of pinned) {
    if ('folder' in entry && names.has(entry.folder) && !entry.subTiles.some((t) => t.widget === entry.folder)) {
      return { error: `the folder "${entry.folder}" has the name of a tile outside it` };
    }
  }
  return pinned;
}

// ---------------------------------------------------------------- the file format, and merging a layout

// The format, the merge and what an edit does to board.json are the rules the hub applies too, to a
// board that lives on the hub: rules/board-rules.ts, the hub's too.
export { formatJson, mergePinned } from '@tilee/rules/board-rules';

/** The widgets pinned in a board.json text (on their own and in folders); empty for anything unreadable. */
export function pinnedNames(text: string | undefined | null): Set<string> {
  const names = new Set<string>();
  if (!text) return names;
  try {
    const board: unknown = JSON.parse(text);
    if (isObj(board) && Array.isArray(board.pinned)) {
      for (const e of board.pinned) {
        if (!isObj(e)) continue;
        if (e.folder !== undefined) {
          if (Array.isArray(e.subTiles)) for (const sub of e.subTiles) if (isObj(sub) && typeof sub.widget === 'string') names.add(sub.widget);
        } else if (typeof e.widget === 'string') names.add(e.widget);
      }
    }
  } catch {
    // not JSON: nothing is pinned as far as the page can tell
  }
  return names;
}

// ---------------------------------------------------------------- the editor

/** What the editor needs to know about chat runs (chat.ts). */
interface EditRuns {
  builderGoing(): boolean;
  busy(): boolean;
  whenIdle(): Promise<void>;
  /** Inside the git lock: an assistant run going now takes the file as it is now. */
  adopt(rel: string): Promise<void>;
}

export const NO_RUNS: EditRuns = { builderGoing: () => false, busy: () => false, whenIdle: async () => {}, adopt: async () => {} };

interface BoardEditorOptions {
  dir: string;
  git: Git;
  log: Logger;
  withGitLock: <T>(fn: () => Promise<T>) => Promise<T>;
  runs: EditRuns;
  /** Uploads the draft now, and resolves once it is on the hub (or the upload failed). */
  uploadDraft: () => Promise<void>;
  /** A commit was made: HEAD moved. */
  afterCommit: () => void;
  timings?: Partial<EditTimings>;
}

export class BoardEditor {
  private readonly opts: BoardEditorOptions;
  private readonly timings: EditTimings;
  private readonly pending = new Map<EditKind, { firstAt: number; timer: ReturnType<typeof setTimeout> }>();
  /** Kinds whose commit waits for the runs to end. */
  private readonly waiting = new Set<EditKind>();
  private serial: Promise<unknown> = Promise.resolve();
  /** When each pinned widget was first in an uploaded draft; 0 for tiles the page has shown for sure. */
  private readonly seen = new Map<string, number>();
  private stopped = false;

  constructor(opts: BoardEditorOptions) {
    this.opts = opts;
    this.timings = { ...DEFAULT_EDIT_TIMINGS, ...opts.timings };
  }

  /** The tiles pinned when the runner starts were on the hub before, as far as anyone can tell. */
  async start(): Promise<void> {
    const text = (await this.opts.git.files.readFile('board.json').catch(() => null))?.toString('utf8') ?? null;
    for (const name of pinnedNames(text)) this.seen.set(name, 0);
  }

  /** A draft with this board.json reached the hub. */
  noteDraft(boardText: string | undefined): void {
    const names = pinnedNames(boardText);
    const now = Date.now();
    for (const name of names) if (!this.seen.has(name)) this.seen.set(name, now);
    for (const name of [...this.seen.keys()]) if (!names.has(name)) this.seen.delete(name);
  }

  private unseen(widget: string): boolean {
    const since = this.seen.get(widget);
    return since === undefined || Date.now() - since < this.timings.seenMs;
  }

  /** Whether the workspace has the copy of a record. */
  async hasRecord(kind: 'projects'): Promise<boolean> {
    return (await this.opts.git.files.readFile(EDIT_FILE[kind]).catch(() => null)) !== null;
  }

  /**
   * The runner's copy of a record in the repository (projects.json, from the
   * hub's record of projects), written as work when it differs, and committed like a page's edit.
   */
  async record(kind: 'projects', text: string): Promise<void> {
    if (this.stopped) return;
    const rel = EDIT_FILE[kind];
    const changed = await this.opts.withGitLock(async () => {
      const current = await this.opts.git.files.readFile(rel).catch(() => null);
      if (current?.toString('utf8') === text) return false;
      await this.opts.git.files.write(rel, text, groupWritable(0o644));
      await this.opts.runs.adopt(rel);
      return true;
    });
    if (changed) this.schedule(kind);
  }

  /** `board-edit`: writes the edit, uploads the draft, and answers; the commit follows. */
  apply(trigger: Json): Promise<TriggerResult> {
    const edit = parseEdit(trigger);
    if ('error' in edit) return Promise.resolve({ ok: false, message: edit.error });
    if (this.stopped) return Promise.resolve({ ok: false, message: 'the runner is shutting down' });
    const run = this.serial.then(() => this.write(edit));
    this.serial = run.catch(() => {});
    return run;
  }

  private async write(edit: Edit): Promise<TriggerResult> {
    const { log, git } = this.opts;
    const rel = EDIT_FILE[edit.kind];
    const outcome = await this.opts.withGitLock(async (): Promise<{ error: Sentence } | { changed: boolean; merged: Merged | null }> => {
      // Read and written as work, through no link.
      // The file and every tile's folder (top-level and sub-tiles) in one start of the helper.
      const local = edit.kind === 'theme' ? [] : [...new Set(allTileWidgets(edit.pinned ?? []).filter((w) => !w.startsWith('@')))];
      const [head, ...stats] = await git.files.batch([{ op: 'read', path: rel }, ...local.map((w) => ({ op: 'stat', path: path.posix.join('widgets', w) }))]);
      if (!head?.ok) return { error: say('edit.cannot_read', { file: rel, error: String(head?.message ?? 'no answer') }) };
      const found: { type: string; data?: Buffer; mode?: number } = head.type === 'file' ? { type: 'file', data: Buffer.from(String(head.data ?? ''), 'base64'), mode: Number(head.mode) } : { type: String(head.type) };
      if (found.type !== 'file' && found.type !== 'missing') return { error: say('edit.not_a_file', { file: rel }) };
      const current = found.data ? found.data.toString('utf8') : null;
      let next: string;
      /** The file's content as it is, in the same format: an edit that changes nothing writes nothing. */
      let before: string | null = null;
      let merged: Merged | null = null;
      if (edit.kind === 'theme') {
        next = formatJson(edit.theme);
        try {
          before = current === null ? null : formatJson(JSON.parse(current));
        } catch {
          before = null; // not JSON: replaced
        }
      } else {
        const parsed = parseBoard(current);
        if (!parsed.ok) return { error: parsed.error };
        const board = parsed.board;
        const tiles = edit.pinned ?? [];
        const folders = new Set<string>();
        local.forEach((w, i) => {
          if (stats[i]?.ok && stats[i]?.type === 'dir') folders.add(w);
        });
        const exists = (w: string) => folders.has(w);
        let out: Json;
        if (edit.kind === 'layout') {
          merged = mergePinned(board.pinned, tiles, (w) => this.unseen(w), exists);
          out = boardWithLayout(board, merged.pinned);
        } else {
          // The page's arrangement is the user's alone: nothing of the file's is kept in it.
          merged = edit.pinned === null ? null : mergePinned([], tiles, () => false, exists);
          out = boardWithPage(board, merged ? merged.pinned : null);
        }
        next = formatJson(out);
        before = current === null ? null : formatJson(board);
      }
      // Same content, perhaps in another format: left as it is, so that no commit only reformats it.
      const changed = next !== before;
      if (changed) {
        await git.files.write(rel, next, groupWritable(found.mode !== undefined ? found.mode & 0o777 : 0o644));
        await this.opts.runs.adopt(rel);
      }
      return { changed, merged };
    });
    if ('error' in outcome) {
      log.warn('edit.refused', { kind: edit.kind, reason: outcome.error.text });
      return answer(false, outcome.error);
    }
    if (edit.kind === 'layout') for (const name of allTileWidgets(edit.pinned)) this.seen.set(name, 0);
    const tiles = edit.kind === 'theme' ? undefined : (edit.pinned?.length ?? 0);
    // What the page is told besides, each with its code.
    const notes: Sentence[] = [];
    if (outcome.merged?.kept.length) notes.push(say('edit.kept', { widgets: quoted(outcome.merged.kept) }));
    if (outcome.merged?.dropped.length) notes.push(say('edit.left_out', { widgets: quoted(outcome.merged.dropped) }));
    const builder = this.opts.runs.builderGoing();
    if (outcome.changed && builder) notes.push(say('edit.builder_commits'));
    log.info('edit.applied', {
      kind: edit.kind, file: rel, changed: outcome.changed, tiles,
      kept: outcome.merged?.kept.join(',') || undefined, dropped: outcome.merged?.dropped.join(',') || undefined, commit: outcome.changed ? (builder ? 'with the builder run' : 'joined, later') : undefined,
    });
    if (outcome.changed) {
      await Promise.race([this.opts.uploadDraft().catch(() => {}), sleep(UPLOAD_WAIT_MS)]);
      this.schedule(edit.kind);
    }
    return notes.length ? answer(true, sentences(...notes)) : { ok: true, message: '' };
  }

  /** The commit of this kind waits for the next edit for a while, so that edits join. */
  private schedule(kind: EditKind): void {
    if (this.stopped) return;
    const now = Date.now();
    const pending = this.pending.get(kind);
    if (pending) clearTimeout(pending.timer);
    const firstAt = pending?.firstAt ?? now;
    const delay = Math.max(0, Math.min(this.timings.joinMs, firstAt + this.timings.joinMaxMs - now));
    const timer = setTimeout(() => void this.commitWhenIdle(kind), delay);
    this.pending.set(kind, { firstAt, timer });
  }

  /** Commits once no run is going, checked under the git lock. */
  private async commitWhenIdle(kind: EditKind): Promise<void> {
    this.pending.delete(kind);
    this.waiting.add(kind);
    try {
      for (;;) {
        await this.opts.runs.whenIdle();
        if (this.stopped) return; // stop() commits what is left
        const done = await this.opts.withGitLock(async () => {
          if (!this.waiting.has(kind)) return true; // an edit of the same file took it into its commit
          if (this.opts.runs.busy()) return false;
          await this.commit(this.claim(kind));
          return true;
        });
        if (done) return;
      }
    } finally {
      this.waiting.delete(kind);
    }
  }

  /** `kind` and every other kind of the same file that waits for its commit, which this commit takes. */
  private claim(kind: EditKind): EditKind[] {
    const kinds = KINDS.filter((k) => k === kind || (EDIT_FILE[k] === EDIT_FILE[kind] && (this.pending.has(k) || this.waiting.has(k))));
    for (const k of kinds) {
      const pending = this.pending.get(k);
      if (pending) clearTimeout(pending.timer);
      this.pending.delete(k);
      this.waiting.delete(k);
    }
    return kinds;
  }

  /**
   * Commits every edit that waits for its commit, now, unless a run is going (a restore saves them
   * itself then). Before a restore and on shutdown.
   */
  async flush(): Promise<void> {
    const kinds = new Set<EditKind>([...this.pending.keys(), ...this.waiting]);
    if (kinds.size === 0) return;
    await this.serial; // an edit being written is part of it
    await this.opts.withGitLock(async () => {
      if (this.opts.runs.busy()) {
        this.opts.log.info('edit.commit-deferred', { kinds: [...kinds].join(','), reason: 'a run is going; its end or a restore commits the edit' });
        return;
      }
      for (const kind of KINDS) if (kinds.has(kind) && (this.pending.has(kind) || this.waiting.has(kind))) await this.commit(this.claim(kind));
    });
  }

  async stop(): Promise<void> {
    await this.flush();
    this.stopped = true;
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  /** Inside the git lock: commits the edited file alone, when it differs from HEAD. */
  private async commit(kinds: EditKind[]): Promise<string | null> {
    const { git, log } = this.opts;
    const rel = EDIT_FILE[kinds[0]!];
    const message = commitMessage(kinds);
    const kind = kinds.join(',');
    try {
      await git.text(['add', '--all', '--', rel], undefined, LITERAL);
      const staged = (await git.run(['diff', '--cached', '--quiet', '--', rel], undefined, LITERAL)).code === 1;
      if (!staged) return null; // a builder run or a restore committed it already, or it was undone
      await git.text([...(await git.identityArgs()), 'commit', '--quiet', '-m', message, '--', rel], undefined, LITERAL);
      const head = await git.head();
      log.info('edit.committed', { kind, commit: head?.slice(0, 7), message });
      this.opts.afterCommit();
      return head;
    } catch (error) {
      log.warn('edit.commit-failed', { kind, error: errorText(error), left: 'uncommitted; the next commit takes it' });
      return null;
    }
  }
}

/** board.json as it is now; a missing one starts as `{ "version": 1 }` (board-rules.ts, as the hub reads it). */
function parseBoard(text: string | null): { ok: true; board: Json } | { ok: false; error: Sentence } {
  const parsed = parseBoardText(text);
  if (parsed.ok) return parsed;
  return { ok: false, error: parsed.reason === 'invalid_json' ? say('edit.board_invalid_json', { error: parsed.error }) : say('edit.board_not_object') };
}

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');
