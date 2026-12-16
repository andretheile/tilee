// A board that lives on the hub: an account whose board the hub keeps and
// edits itself, because it has no workspace. The hub writes such a board only while the account is
// in that mode and holds no workspace token of any kind (isHubNativeBoard); a workspace that is
// merely offline is never edited here.
//
// - One writer at a time: every edit of an account's board on the hub (its layout, its page,
//   its look, a take, a removal, a restore, the first board) runs in a queue of its own for that
//   account, from the read to the last write, and so do the hand-over's read and its end.
// - Each view on its own: the draft and the published view are read, changed and written
//   apart, so that nothing of the draft ever reaches the published view by an edit; on the hub they
//   are the same files, and are then changed once and written twice.
// - The same rules as the runner's: rules/board-rules.ts, the one text the runner imports too.
// - Bounds: the snapshot check runs in a worker, an edit that changes nothing
//   writes nothing, and each account has 60 edits a minute.
// - Its history: the last 20 states (hub-history.ts), shown and restored as a workspace's
//   commits are.

import { randomBytes, randomUUID } from 'node:crypto';
import type { WorkspaceMove } from './accounts.ts';
import type { HubContext, ServerParts } from './context.ts';
import { errorScope, workspaceStatus } from './context.ts';
import { NO_SNAPSHOT_MESSAGE } from './boards.ts';
import { HANDOVER_TRIES, HandoverState, sameText, type Left, type LeftFile, type NotHeld } from './handover-state.ts';
import { HubHistory, REVISION_ID_PATTERN, textHash, type HubRevision } from './hub-history.ts';
import { noteTaken, zoneOrNull } from './library.ts';
import { RateLimiter } from './limiter.ts';
import { megabytes } from './runner-uploads.ts';
import { say, sentences, type Sentence } from './said.ts';
import { noteTake } from './people.ts';
import { afterPublishedUpload, dataChanged } from './shares.ts';
import { SNAPSHOT_RECORD, storedBytes, type CheckedUpload, type LoadedSnapshot, type SnapshotStore, type UploadCheck } from './snapshots.ts';
import {
  BOARD_MAX_WIDGETS,
  type BoardView,
  type HistoryResponse,
  type Language,
  type LibraryFile,
  type PinnedEntry,
  type PinnedTile,
  type RemovedWidget,
  type ThemeFile,
  type TriggerOutcome,
  type WidgetHistoryCommit,
  type WidgetHistoryResponse,
} from './shared/types.ts';
import {
  boardWithLayout,
  boardWithPage,
  candidate,
  formatJson,
  handoverFiles,
  manifestSize,
  mergePinned,
  parseBoardText,
  TAKE_MAX_TRIES,
  withoutTile,
  withTile,
  FOLDERS_MESSAGE,
  foldersFromTopics,
  type Entry,
  type Tile,
} from '@tilee/rules/board-rules';
import { DEFAULT_THEME } from './shared/theme.ts';
import { diffSnapshots } from './watcher.ts';
import { transferOf } from './workers.ts';
import { emptySnapshot } from './workspace.ts';

/** What HubBoards keeps of the boards it wrote last, in characters (about twice as many bytes). */
const RECENT_MAX_CHARS = 32 * 1024 * 1024;

/** How long a tile a take or "Bring back" placed counts as not shown yet (3 s, as the runner keeps it). */
const PLACED_UNSEEN_MS = 3000;

/** Edits of a board on the hub an account may make in a minute, all paths together. */
export const HUB_EDITS_PER_MINUTE = 60;
/** Fetches of the hand-over a workspace may make in a minute, as its uploads. */
const HANDOVER_FETCHES_PER_MINUTE = 60;

const WIDGET_FILES = ['index.html', 'widget.json'] as const;
const BOARD_FILES = ['board.json', 'theme.json'];
function defaultBoard(lang: Language): Record<string, string> {
  return {
    'board.json': formatJson({ version: 1, title: lang === 'de' ? 'Mein Board' : 'My board', pinned: [] }),
    // The standard look written out, as the workspace template's theme.json has it.
    'theme.json': formatJson(DEFAULT_THEME),
  };
}

/** The account's queue, its limits and its history: one per hub. */
export class HubBoards {
  readonly history: HubHistory;
  /** The refusals of a hand-over, and what a workspace did not take of it. */
  readonly handover: HandoverState;
  /** The limit of the hub's edit paths together, per account. */
  readonly edits: RateLimiter;
  /** The limit of `GET /api/workspace/handover`, per account, as the runner's uploads. */
  readonly handovers: RateLimiter;
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #taking = new Set<string>();

  constructor(dataDir: string, now: () => number = Date.now) {
    this.history = new HubHistory(dataDir, now);
    this.handover = new HandoverState(dataDir, now);
    this.edits = new RateLimiter(HUB_EDITS_PER_MINUTE, 60_000, now, 10_000, 'forget');
    this.handovers = new RateLimiter(HANDOVER_FETCHES_PER_MINUTE, 60_000, now, 10_000, 'forget');
  }

  /** Runs `fn` after every earlier piece of work of the account's queue: one writer at a time. */
  serial<T>(user: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(user) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.then(
      () => {},
      () => {},
    );
    this.#queues.set(user, settled);
    void settled.then(() => {
      if (this.#queues.get(user) === settled) this.#queues.delete(user);
    });
    return next;
  }

  #cameToHub: (user: string, move: WorkspaceMove) => Promise<void> = async () => {};
  /** When a take or a "Bring back" placed each tile, by account: a page cannot have shown it for a moment. */
  readonly #placed = new Map<string, Map<string, number>>();

  /**
   * The files of the board this hub wrote last for each account, with the digest of the published view
   * they make, at most RECENT_MAX_CHARS characters in all, the oldest forgotten first: the next edit of
   * a board nobody else writes reads them here instead of its folder.
   */
  readonly #recent = new Map<string, { digest: string; files: Readonly<Record<string, string>>; chars: number }>();
  #recentChars = 0;

  recall(user: string, digest: string | undefined): Readonly<Record<string, string>> | null {
    const kept = this.#recent.get(user);
    if (!kept || digest === undefined || kept.digest !== digest) return null;
    this.#recent.delete(user);
    this.#recent.set(user, kept);
    return kept.files;
  }

  remember(user: string, digest: string, files: Readonly<Record<string, string>>): void {
    this.forget(user);
    const chars = Object.entries(files).reduce((sum, [rel, text]) => sum + rel.length + text.length, 0);
    if (chars > RECENT_MAX_CHARS / 2) return;
    this.#recent.set(user, { digest, files, chars });
    this.#recentChars += chars;
    for (const [key, kept] of this.#recent) {
      if (this.#recentChars <= RECENT_MAX_CHARS) break;
      this.#recent.delete(key);
      this.#recentChars -= kept.chars;
    }
  }

  /** How many boards are kept in memory, and their characters (read at a scrape, from memory). */
  stats(): { boards: number; chars: number } {
    return { boards: this.#recent.size, chars: this.#recentChars };
  }

  /** Everything this keeps in memory of a deleted account. */
  forgetAccount(user: string): void {
    this.#placed.delete(user);
    this.#taking.delete(user);
    this.forget(user);
  }

  forget(user: string): void {
    const kept = this.#recent.get(user);
    if (!kept) return;
    this.#recent.delete(user);
    this.#recentChars -= kept.chars;
  }

  /** A take or a "Bring back" placed widget `name`'s tile now. */
  notePlaced(user: string, name: string): void {
    const placed = this.#placed.get(user) ?? new Map<string, number>();
    const now = Date.now();
    for (const [widget, at] of placed) if (now - at > PLACED_UNSEEN_MS) placed.delete(widget);
    placed.set(name, now);
    this.#placed.set(user, placed);
  }

  /**
   * Whether widget `name`'s tile was placed so recently that the page that sends an arrangement cannot
   * have shown it yet (3 seconds, as the runner keeps a tile the builder pinned): an
   * arrangement that leaves it out keeps it.
   */
  unseen(user: string, name: string): boolean {
    const at = this.#placed.get(user)?.get(name);
    return at !== undefined && Date.now() - at < PLACED_UNSEEN_MS;
  }


  /** Set by the hub once its context exists: what `cameToHub` runs (boardCameToHub). */
  whenBoardComesToHub(fn: (user: string, move: WorkspaceMove) => Promise<void>): void {
    this.#cameToHub = fn;
  }

  /** For callers without the hub's context (the provisioner): the board came to the hub by `move`. */
  cameToHub(user: string, move: WorkspaceMove): void {
    void this.#cameToHub(user, move).catch(() => {});
  }

  /** Takes into a board on the hub go one at a time. False while one is going. */
  startTake(user: string): boolean {
    if (this.#taking.has(user)) return false;
    this.#taking.add(user);
    return true;
  }

  endTake(user: string): void {
    this.#taking.delete(user);
  }
}

/**
 * The hub edits the board itself only for an account whose board lives on the hub and that
 * holds no workspace token of any kind. A runner on its trigger stream counts too, whatever the mode.
 */
export function isHubNativeBoard(server: ServerParts, userId: string): boolean {
  if (server.triggers.isOnline(userId)) return false;
  if (server.accounts.user(userId)?.workspaceMode !== 'hub') return false;
  return !server.accounts.workspaceTokenInfo(userId).hasToken;
}

/**
 * Reads all files currently stored in `user`'s snapshot view as a mutable plain map, each checked
 * against its recorded SHA-256: a file damaged on disk is left out.
 */
export function readSnapshotFiles(snapshots: SnapshotStore, userId: string, view: BoardView): Promise<Record<string, string>> {
  return snapshots.readFiles(userId, view);
}

/**
 * The view's files of a board on the hub, checked; a file that was damaged on disk comes back from a
 * copy that is what its SHA-256 says: the board's own history (which keeps every state's files), the other view (`other`, when its copy is another file), or the store's. `lost` names what
 * could not come back; `.snapshot.json` for a view without a record of its files, which no copy brings back.
 */
async function readBoardFiles(server: ServerParts, user: string, view: BoardView, other?: Readonly<Record<string, string>>): Promise<{ files: Record<string, string>; lost: string[] }> {
  const { files, damaged } = await server.snapshots.readChecked(user, view);
  // The playbooks a workspace's draft had are no board's: a board on the hub has no assistant.
  for (const rel of Object.keys(files)) if (rel.startsWith('playbooks/')) delete files[rel];
  const lost: string[] = [];
  for (const { path: rel, sha256 } of damaged) {
    if (sha256 === null) {
      lost.push(rel);
      continue;
    }
    const fromOther = other && Object.hasOwn(other, rel) && textHash(other[rel]!) === sha256 ? other[rel]! : null;
    const text = fromOther ?? (await server.hubBoards.history.blob(user, sha256)) ?? (await server.snapshots.storedCopy(sha256));
    if (text === null) lost.push(rel);
    else setFile(files, rel, text);
  }
  if (damaged.length > 0) {
    console.error(`hubboard.damaged @${user} ${view}: ${damaged.length - lost.length} file(s) brought back from a copy that checks out, ${lost.length} not (${lost.slice(0, 5).join(', ')})`);
  }
  return { files, lost };
}

function setFile(files: Record<string, string>, rel: string, text: string): void {
  Object.defineProperty(files, rel, { value: text, enumerable: true, writable: true, configurable: true });
}

function copyFiles(files: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rel, text] of Object.entries(files)) setFile(out, rel, text);
  return out;
}

function sameFiles(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

function widgetDirsOf(files: Readonly<Record<string, string>>): Set<string> {
  const dirs = new Set<string>();
  for (const rel of Object.keys(files)) {
    const m = /^widgets\/([^/]+)\//.exec(rel);
    if (m?.[1]) dirs.add(m[1]);
  }
  return dirs;
}

function differs(a: LoadedSnapshot | null, b: LoadedSnapshot | null): boolean {
  if (!a && !b) return false;
  return a?.digest !== b?.digest;
}

/**
 * What follows a new snapshot of a view, the runner's upload and the hub's own edit alike:
 * `widget` and `board` events for what changed, a changed widget's errors dropped, shares and
 * the index told of the published view, routines whose widget left the draft switched off, data of a
 * widget in neither view kept 7 days, the pictures given to a widget in neither
 * view removed, the last answers of queries and the requests for jobs that
 * changed dropped.
 */
async function afterViewPut(ctx: HubContext, user: string, kind: BoardView, previous: LoadedSnapshot | null, current: LoadedSnapshot, other: LoadedSnapshot | null): Promise<void> {
  const server = ctx.server!;
  const before = previous?.snapshot ?? emptySnapshot([{ level: 'warning', file: '.', message: NO_SNAPSHOT_MESSAGE }]);
  const diff = diffSnapshots(before, current.snapshot);
  for (const { name, revision } of diff.widgets) {
    // A changed widget starts clean, in the view that changed.
    ctx.runtimeErrors.dropWidget(errorScope(user, kind), name);
    ctx.bus.publish(user, { event: 'widget', data: { name, revision, view: kind } });
  }
  const pairBefore = kind === 'draft' ? differs(previous, other) : differs(other, previous);
  const pairAfter = kind === 'draft' ? differs(current, other) : differs(other, current);
  if (diff.board || pairBefore !== pairAfter) ctx.bus.publish(user, { event: 'board', data: { view: kind } });
  // Viewers only ever see the published snapshot; a widget that left it stops being shared.
  if (kind === 'published') afterPublishedUpload(ctx, user, previous?.snapshot ?? null, current.snapshot);
  // Its widgets are embedded in the background; vectors of widgets that left go now.
  if (kind === 'published') server.embed?.published(user, current);
  // A routine whose widget left the draft is switched off and waits for the user.
  if (kind === 'draft') server.routines.orphan(user, new Set(current.snapshot.widgetDirs));
  // The refresh status keeps the draft's widgets only.
  if (kind === 'draft') server.records.keepRefreshStatus(user, current.snapshot.widgetDirs);
  // The data of a widget in neither snapshot is deleted 7 days after it left.
  const keepWidgets = [...current.snapshot.widgetDirs, ...(other?.snapshot.widgetDirs ?? [])];
  ctx.store.keepOnly(user, keepWidgets);
  // Widget pictures leave with their widget, from a workspace's board and
  // from one on the hub alike; the page's list says so.
  if (server.givenFiles.pruneRemovedWidgets(user, keepWidgets).length > 0) ctx.bus.publish(user, { event: 'given-files', data: {} });
  // Loaded when used: db-api.ts and jobs-api.ts reach the account's routes, which reach this file.
  const [{ afterUploadQueries }, { afterUploadJobs }] = await Promise.all([import('./db-api.ts'), import('./jobs-api.ts')]);
  // The last answers of a query in neither snapshot go at once.
  await afterUploadQueries(ctx, user);
  // A builder's request for a job that changed ends at once.
  await afterUploadJobs(ctx, user);
}

// ---------------------------------------------------------------- one edit, in the account's queue

interface Views {
  draft: Record<string, string>;
  published: Record<string, string>;
  /** The published view came from the hub's own copy in memory, written by it (not read from disk). */
  recalled: boolean;
  /** Both views hold the same files (always, on the hub): one is changed, both are written. */
  same: boolean;
  /** Neither view has a snapshot: the edit starts from an empty board. */
  none: boolean;
  /** Files damaged on disk that no copy brought back, by view: no edit may lose them for good. */
  lost: Record<BoardView, string[]>;
}

interface Refusal {
  status: 400 | 404 | 409 | 413 | 422;
  code: string;
  message: string;
}

type Built = { files: Record<string, string>; notes?: Sentence[] } | { fail: Sentence };

type Plan =
  | { refuse: Refusal }
  | {
      build: (files: Record<string, string>, view: BoardView) => Built;
      outcome: Omit<TriggerOutcome, 'id' | 'ok' | 'message' | 'messageSaid'>;
      /** The history's message for the new state, as a commit's. */
      message: string;
      author?: string;
      /** In the queue, after the new state is written: what the board keeps besides (the tiles it took). */
      after?: () => Promise<void>;
      /** The new state is one of the history's, every file from there (a restore of the board). */
      restores?: true;
      /**
       * In the queue, right before the new state is written and can be seen: the hub's record of where
       * a taken tile's page came from, so that no board shows the copy without it.
       */
      before?: () => void;
    };

/** What an edit of a board on the hub comes to. */
export type HubAnswer =
  /** Written, or refused as the runner refuses it (`outcome.ok` false), answered at once with a 202 as the runner's would be. `revision` null when nothing changed. */
  | { kind: 'done'; trigger: string; outcome: TriggerOutcome; revision: string | null }
  | ({ kind: 'refused' } & Refusal)
  /** The account's board is not the hub's (any more): the edit goes to the workspace instead. */
  | { kind: 'not_hub' }
  /** The session's right ended while the edit waited. */
  | { kind: 'ended' };

async function readViews(server: ServerParts, user: string): Promise<Views> {
  const [draft, published] = await Promise.all([server.snapshots.get(user, 'draft'), server.snapshots.get(user, 'published')]);
  // The files of the board this hub wrote last are not read from disk again.
  const recalled = server.hubBoards.recall(user, published?.digest);
  const lost: Record<BoardView, string[]> = { draft: [], published: [] };
  let pub: Record<string, string> = {};
  if (recalled) pub = copyFiles(recalled);
  else if (published) ({ files: pub, lost: lost.published } = await readBoardFiles(server, user, 'published'));
  const same = (draft?.digest ?? null) === (published?.digest ?? null);
  let dr = pub;
  if (same) lost.draft = lost.published;
  else if (draft) ({ files: dr, lost: lost.draft } = await readBoardFiles(server, user, 'draft', pub));
  else dr = {};
  return { draft: dr, published: pub, same, none: !draft && !published, recalled: recalled !== null, lost };
}

/**
 * Whether the new files of an edit would lose for good a file that was damaged on disk
 * and that no copy brought back. Such a file of a widget the edit keeps, or `board.json` and
 * `theme.json` (and a view's record of its files, without which none of them was read) unless the
 * edit restores the board from its history, refuse the edit; a widget the edit removes, or brings
 * back itself, loses nothing. Returns the files, or null.
 */
function wouldLose(views: Views, next: Partial<Record<BoardView, Record<string, string>>>, restores: boolean): string[] | null {
  const lost = new Set<string>();
  for (const view of ['published', 'draft'] as const) {
    const files = next[view] ?? {};
    for (const rel of views.lost[view]) {
      if (BOARD_FILES.includes(rel) || rel === SNAPSHOT_RECORD) {
        if (!restores) lost.add(rel);
        continue;
      }
      if (Object.hasOwn(files, rel)) continue;
      const widget = /^widgets\/([^/]+)\//.exec(rel)?.[1];
      if (widget && Object.keys(files).some((f) => f.startsWith(`widgets/${widget}/`))) lost.add(rel);
    }
  }
  return lost.size > 0 ? [...lost].sort() : null;
}

function authorOf(server: ServerParts, user: string): string {
  return server.accounts.user(user)?.name ?? user;
}

/**
 * Runs one edit of `user`'s board on the hub in the account's queue: reads both views, builds the new
 * files of each with `plan`, and when anything changed checks them in a worker, writes both views,
 * keeps the new state in the history and tells the page. Nothing is written when nothing changed, or
 * when the plan refuses or fails.
 */
async function runEdit(ctx: HubContext, user: string, plan: (views: Views, lang: Language) => Plan | Promise<Plan>, may: () => boolean = () => true): Promise<HubAnswer> {
  const server = ctx.server!;
  const boards = server.hubBoards;
  return boards.serial(user, async (): Promise<HubAnswer> => {
    if (!isHubNativeBoard(server, user)) return { kind: 'not_hub' };
    // A board that came back and was not brought back yet is brought back
    // first, also after a restart.
    const back = server.accounts.boardBack(user);
    if (back) await cameToHub(ctx, user, back === 'taken');
    const lang = server.accounts.language(user) ?? 'en';
    const views = await readViews(server, user);
    if (views.none) {
      // A board that was never written (its first board could not be made): an empty one.
      views.draft = defaultBoard(lang);
      views.published = views.draft;
    }
    const planned = await plan(views, lang);
    if ('refuse' in planned) return { kind: 'refused', ...planned.refuse };
    const next: Partial<Record<BoardView, Record<string, string>>> = {};
    const notes: Sentence[] = [];
    for (const view of ['published', 'draft'] as const) {
      if (view === 'draft' && views.same) {
        next.draft = next.published;
        continue;
      }
      const built = planned.build(copyFiles(views[view]), view);
      if ('fail' in built) return finish(ctx, user, { ...planned.outcome, ok: false, message: built.fail.text, ...(built.fail.said ? { messageSaid: built.fail.said } : {}) }, null);
      next[view] = built.files;
      for (const note of built.notes ?? []) if (!notes.some((n) => n.text === note.text)) notes.push(note);
    }
    // An edit never loses a file that was damaged on disk and that no copy brought back.
    const losing = wouldLose(views, next, planned.restores === true);
    if (losing) {
      const said = say('hubboard.damaged', { files: losing.slice(0, 10).join(', ') });
      return { kind: 'refused', status: 409, code: 'board_damaged', message: said.text };
    }
    const note = notes.length ? sentences(...notes) : null;
    const outcome = { ...planned.outcome, ok: true, message: note?.text ?? '', ...(note?.said ? { messageSaid: note.said } : {}) };
    const published = next.published!;
    const draft = next.draft!;
    // An edit that changes nothing writes nothing (also no state in the history).
    if (!views.none && sameFiles(published, views.published) && sameFiles(draft, views.draft)) return finish(ctx, user, outcome, null);

    // The check of what is written runs beside the main loop, as an upload's.
    const id = randomBytes(20).toString('hex');
    const check = async (files: Record<string, string>): Promise<CheckedUpload | Refusal> => {
      const body = new TextEncoder().encode(JSON.stringify({ commit: id, files }));
      // A board on the hub has no assistant: it holds no playbook in either view.
      const checked = await ctx.workers.run<UploadCheck>('snapshot', { body, view: 'published' }, transferOf(body));
      return checked.ok ? checked.upload : { status: checked.status, code: checked.code, message: checked.message };
    };
    const forPublished = await check(published);
    if (!('files' in forPublished)) return { kind: 'refused', ...forPublished };
    const forDraft = draft === published ? forPublished : await check(draft);
    if (!('files' in forDraft)) return { kind: 'refused', ...forDraft };
    // The files this edit left as they were: not written again, and their blobs kept.
    const unchanged = new Set(Object.keys(published).filter((rel) => Object.hasOwn(views.published, rel) && views.published[rel] === published[rel]));
    const draftAsPublished = new Set(Object.keys(draft).filter((rel) => Object.hasOwn(published, rel) && published[rel] === draft[rel]));
    // What the board keeps on the hub (both views and its history) counts toward the account's
    // UPLOADS_LIMIT_MB, as a workspace's uploads do; an edit that does not raise
    // it is always taken.
    const bytesOf = (files: Record<string, string>) => Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);
    const added = Object.entries(published).reduce((sum, [rel, text]) => sum + (unchanged.has(rel) ? 0 : Buffer.byteLength(text, 'utf8')), 0);
    // For a board on the hub the account's UPLOADS_LIMIT_MB counts its two
    // views and its history, nothing a former workspace left (its sites, its repository's history),
    // which the person cannot remove without one. The views are in memory and the history's bytes are
    // kept, so nothing is read from disk here. An edit that does not raise what the board keeps is
    // always taken; one that does makes room first by the history's oldest states, and is refused only
    // when the board itself does not fit.
    // Each view counts with its record (`.snapshot.json`), as it lies on the disk.
    const limit = server.runnerUploads.limitBytes;
    const viewsBefore = views.none
      ? 0
      : bytesOf(views.published) + bytesOf(views.draft) + (await server.snapshots.recordBytes(user, 'published')) + (await server.snapshots.recordBytes(user, 'draft'));
    const viewsAfter = storedBytes(forPublished) + storedBytes(forDraft);
    let history = await boards.history.bytes(user);
    if (viewsAfter + history + added > limit && viewsAfter + added > viewsBefore) {
      // The history yields only when that makes the change fit; its newest state always stays.
      if (viewsAfter + added <= limit) {
        await boards.history.trim(user, limit - viewsAfter - added);
        history = await boards.history.bytes(user);
      }
      if (viewsAfter + history + added > limit) {
        return {
          kind: 'refused',
          status: 413,
          code: 'board_full',
          message: `a board on the hub (its tiles and its history) may keep at most ${megabytes(limit)}, and this change would make it ${megabytes(viewsAfter + history + added)}; remove a tile to make room`,
        };
      }
    }
    // The session's right, at the moment of the write.
    if (!may()) return { kind: 'ended' };

    // Each view gets only the files this edit wrote or removed in it.
    const changesOf = (before: Record<string, string>, after: Record<string, string>) => ({
      write: Object.keys(after).filter((rel) => !Object.hasOwn(before, rel) || before[rel] !== after[rel]),
      remove: Object.keys(before).filter((rel) => !Object.hasOwn(after, rel)),
    });
    const otherBefore = await server.snapshots.get(user, 'draft');
    // A write that fails midway (a full disk) leaves no copy in memory that claims the board before it.
    boards.forget(user);
    // `before` runs once the published view's new folder is on the disk, right
    // before it is swapped in, and not at all when writing it fails.
    const pub = views.none
      ? await server.snapshots.put(user, 'published', forPublished, { beforeSwap: planned.before })
      : await server.snapshots.patch(user, 'published', forPublished, changesOf(views.published, published), { beforeSwap: planned.before });
    await afterViewPut(ctx, user, 'published', pub.previous, pub.current, otherBefore);
    const dr = views.none
      ? await server.snapshots.put(user, 'draft', forDraft, { linkFrom: { view: 'published', paths: draftAsPublished } })
      : await server.snapshots.patch(user, 'draft', forDraft, changesOf(views.draft, draft));
    await afterViewPut(ctx, user, 'draft', dr.previous, dr.current, pub.current);
    boards.remember(user, pub.current.digest, published);
    try {
      // The blobs of unchanged files are taken from the newest state only when the board came from
      // the hub's own copy in memory: a view read from disk may be one an interrupted edit left part
      // new, whose record still names the state before; then every file is hashed.
      await boards.history.record(user, published, planned.message, planned.author ?? authorOf(server, user), id, views.recalled ? { from: pub.previous?.commit ?? null, paths: unchanged } : undefined);
      await planned.after?.();
      ctx.bus.publish(user, { event: 'history', data: {} });
    } catch (error) {
      // The board is written; only its state in the history is missing, which the log says.
      console.error(`hubboard.history ${user}: ${(error as Error).message.slice(0, 200)}`);
    }
    return finish(ctx, user, outcome, id);
  });
}

function finish(ctx: HubContext, user: string, partial: Omit<TriggerOutcome, 'id'>, revision: string | null): HubAnswer {
  const trigger = randomUUID();
  const outcome: TriggerOutcome = { id: trigger, ...partial };
  // The page hears of it as of a runner's answer, also when the 202 tells it first.
  ctx.bus.publish(user, { event: 'trigger', data: outcome });
  return { kind: 'done', trigger, outcome, revision };
}

/** board.json that could not be read: the edit is not saved, as the runner refuses it. */
function unreadable(parsed: { ok: false; reason: 'invalid_json'; error: string } | { ok: false; reason: 'not_object' }): { fail: Sentence } {
  return { fail: parsed.reason === 'invalid_json' ? say('hubboard.unreadable', { error: parsed.error }) : say('hubboard.not_object') };
}

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');

// ---------------------------------------------------------------- the page's edits, on the hub

export function applyHubLayout(ctx: HubContext, userId: string, pinned: PinnedEntry[], may?: () => boolean): Promise<HubAnswer> {
  return runEdit(
    ctx,
    userId,
    () => ({
      outcome: { type: 'board-edit', edit: 'layout' },
      message: 'Rearrange the board',
      build: (files) => {
        const current = Object.hasOwn(files, 'board.json') ? files['board.json']! : null;
        const parsed = parseBoardText(current);
        if (!parsed.ok) return unreadable(parsed);
        const dirs = widgetDirsOf(files);
        const merged = mergePinned(parsed.board.pinned, pinned as Entry[], (w) => ctx.server!.hubBoards.unseen(userId, w), (w) => dirs.has(w));
        const next = formatJson(boardWithLayout(parsed.board, merged.pinned));
        // Same content, perhaps in another format: left as it is.
        if (current === null || next !== formatJson(parsed.board)) setFile(files, 'board.json', next);
        const notes: Sentence[] = [];
        if (merged.kept.length) notes.push(say('hubboard.kept', { widgets: quoted(merged.kept) }));
        if (merged.dropped.length) notes.push(say('hubboard.left_out', { widgets: quoted(merged.dropped) }));
        return { files, notes };
      },
    }),
    may,
  );
}

export function applyHubPageLayout(ctx: HubContext, userId: string, page: PinnedTile[] | null, may?: () => boolean): Promise<HubAnswer> {
  return runEdit(
    ctx,
    userId,
    () => ({
      outcome: { type: 'board-edit', edit: 'page' },
      message: 'Rearrange the page',
      build: (files) => {
        const current = Object.hasOwn(files, 'board.json') ? files['board.json']! : null;
        const parsed = parseBoardText(current);
        if (!parsed.ok) return unreadable(parsed);
        const dirs = widgetDirsOf(files);
        const merged = page === null ? null : mergePinned([], page as Tile[], () => false, (w) => dirs.has(w));
        const next = formatJson(boardWithPage(parsed.board, merged ? merged.pinned : null));
        if (current === null || next !== formatJson(parsed.board)) setFile(files, 'board.json', next);
        return { files, notes: merged?.dropped.length ? [say('hubboard.left_out', { widgets: quoted(merged.dropped) })] : [] };
      },
    }),
    may,
  );
}

export function applyHubTheme(ctx: HubContext, userId: string, theme: ThemeFile, may?: () => boolean): Promise<HubAnswer> {
  return runEdit(
    ctx,
    userId,
    () => ({
      outcome: { type: 'board-edit', edit: 'theme' },
      message: 'Change the look of the board',
      build: (files) => {
        const next = formatJson(theme);
        let before: string | null = null;
        try {
          before = Object.hasOwn(files, 'theme.json') ? formatJson(JSON.parse(files['theme.json']!)) : null;
        } catch {
          before = null; // not JSON: replaced
        }
        if (next !== before) setFile(files, 'theme.json', next);
        return { files };
      },
    }),
    may,
  );
}

// ---------------------------------------------------------------- the first board

/**
 * The board a new account whose board lives on the hub starts with: an empty one in its language and
 * the gallery's `todo`, when the administrator has not hidden it, with its example as its first data.
 * The caller goes on whatever happens here: an account without it gets an empty board at its first edit.
 */
export async function seedHubBoard(ctx: HubContext, userId: string, lang: Language, timeZone: string | null): Promise<void> {
  // Whoever made the account goes on; the failure is logged.
  await makeFirstBoard(ctx, userId, lang, timeZone).catch((error: Error) => {
    console.error(`hubboard.seed-failed ${userId}: ${error.name} ${String(error.message).slice(0, 200)}`);
  });
}

async function makeFirstBoard(ctx: HubContext, userId: string, lang: Language, timeZone: string | null): Promise<void> {
  const server = ctx.server;
  if (!server) return;
  const starter = server.library.visibleStarter('st_todo');
  const taken = starter && !starter.hasScript ? server.library.gallery.take(starter, lang, zoneOrNull(timeZone)) : null;
  const answer = await runEdit(ctx, userId, () => ({
    outcome: { type: 'board-edit', edit: 'layout' },
    message: 'Initial board',
    author: ctx.config.appName,
    before: () => {
      if (taken) noteTake(ctx, userId, 'todo', 'st_todo');
    },
    after: async () => {
      if (!taken) return;
      const html = taken.files.find((f) => f.path === 'index.html')?.content;
      const manifest = taken.files.find((f) => f.path === 'widget.json')?.content;
      if (html !== undefined && manifest !== undefined) await server.hubBoards.history.noteTaken(userId, 'todo', { entry: 'st_todo', html, manifest });
    },
    build: () => {
      const files = defaultBoard(lang);
      if (taken) {
        for (const file of taken.files) if (file.path === 'index.html' || file.path === 'widget.json') setFile(files, `widgets/todo/${file.path}`, file.content);
        const placed = withTile(files['board.json']!, 'todo', manifestSize(files['widgets/todo/widget.json']));
        if (typeof placed === 'string') setFile(files, 'board.json', placed);
      }
      return { files };
    },
  }));
  if (answer.kind === 'done' && answer.revision && taken && taken.data !== null && taken.data !== undefined) {
    try {
      ctx.store.write(userId, 'todo', JSON.stringify(taken.data), { allowed: () => true, base: null });
    } catch {
      // Non-fatal: the tile opens with its own empty state.
    }
  }
}

// ---------------------------------------------------------------- a take, on the hub

interface HubTakeOptions {
  entry: string;
  /** The name the copy should get; the first free of it, `-2` … `-50`. */
  name: string;
  /** index.html and widget.json, checked before (library-api.ts). */
  files: LibraryFile[];
  place: boolean;
  example: unknown;
  title: string;
  may?: () => boolean;
}

/**
 * Puts a copy of a script-free starter or entry into a board on the hub: a free name (not one the
 * board has, not one the hub keeps data for), its two files, and its tile in the first free spot.
 */
export async function takeIntoHubBoard(ctx: HubContext, userId: string, options: HubTakeOptions): Promise<HubAnswer> {
  const server = ctx.server!;
  let chosen = '';
  const answer = await runEdit(
    ctx,
    userId,
    (views) => {
      const dirs = new Set([...widgetDirsOf(views.published), ...widgetDirsOf(views.draft)]);
      if (Math.max(widgetDirsOf(views.published).size, widgetDirsOf(views.draft).size) >= BOARD_MAX_WIDGETS) {
        return { refuse: { status: 413, code: 'too_many_widgets', message: `the board already has ${BOARD_MAX_WIDGETS} tiles; remove one first` } };
      }
      const avoid = new Set([...dirs, ...ctx.store.widgetsWithData(userId)]);
      for (let n = 1; n <= TAKE_MAX_TRIES && !chosen; n++) {
        const name = candidate(options.name, n);
        if (name && !avoid.has(name)) chosen = name;
      }
      if (!chosen) return { refuse: { status: 409, code: 'name_taken', message: `there are already ${TAKE_MAX_TRIES} copies named "${options.name}"` } };
      const widgetJson = options.files.find((f) => f.path === 'widget.json')?.content;
      return {
        outcome: { type: 'library-take', entry: options.entry, widget: chosen },
        message: `Add widgets/${chosen}/ from the library`,
        // The record of where the copy came from, before the board that holds the copy.
        before: () => noteTake(ctx, userId, chosen, options.entry),
        // A tile the board took is someone else's while its files are as taken.
        after: async () => {
          if (options.place) server.hubBoards.notePlaced(userId, chosen);
          await server.hubBoards.history.noteTaken(userId, chosen, { entry: options.entry, html: options.files.find((f) => f.path === 'index.html')?.content ?? '', manifest: widgetJson ?? '' });
        },
        build: (files) => {
          for (const file of options.files) if (file.path === 'index.html' || file.path === 'widget.json') setFile(files, `widgets/${chosen}/${file.path}`, file.content);
          if (!options.place) return { files };
          const board = Object.hasOwn(files, 'board.json') ? files['board.json']! : null;
          const placed = board === null ? null : withTile(board, chosen, manifestSize(widgetJson));
          if (placed === null) return { files, notes: [say('hubboard.unplaced', { title: options.title })] };
          if (placed !== 'pinned') setFile(files, 'board.json', placed);
          return { files };
        },
      };
    },
    options.may,
  );
  if (answer.kind === 'done' && answer.revision && options.example !== null && options.example !== undefined) {
    try {
      const written = ctx.store.write(userId, chosen, JSON.stringify(options.example), { allowed: () => true, base: null });
      if (written.ok) await dataChanged(ctx, userId, chosen, options.example, written.updatedAt, null);
    } catch {
      // Non-fatal: the tile opens cleanly even if its example is not written.
    }
  }
  if (answer.kind === 'done' && answer.revision) noteTaken(server, options.entry, userId);
  return answer;
}

// ---------------------------------------------------------------- removing a tile

/**
 * Removes widget `name` from a board on the hub: its folder in both views, its tiles on the board and
 * on the page. Its data stays 7 days, as a widget's that left a workspace's board:
 * brought back from the history within them, it has its data again.
 */
export function removeFromHubBoard(ctx: HubContext, userId: string, name: string, may?: () => boolean): Promise<HubAnswer> {
  return runEdit(
    ctx,
    userId,
    (views) => {
      if (!widgetDirsOf(views.published).has(name) && !widgetDirsOf(views.draft).has(name)) {
        return { refuse: { status: 404, code: 'unknown_widget', message: `there is no widget "${name}" on the board` } };
      }
      return {
        outcome: { type: 'board-edit', edit: 'remove', widget: name },
        message: `Remove widgets/${name}/`,

        build: (files) => {
          for (const leaf of WIDGET_FILES) delete files[`widgets/${name}/${leaf}`];
          const board = Object.hasOwn(files, 'board.json') ? withoutTile(files['board.json']!, name) : null;
          if (board !== null) setFile(files, 'board.json', board);
          return { files };
        },
      };
    },
    may,
  );
}

// ---------------------------------------------------------------- its history

/** "2026-11-25 14:03 UTC", as a restore's commit names its time. */
function timeOf(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** The kept state `id` names: the whole id, or 7 or more of its first characters naming exactly one. */
function stateOf(revisions: readonly HubRevision[], id: string): HubRevision | undefined {
  const matches = revisions.filter((r) => r.id === id || (id.length >= 7 && r.id.startsWith(id)));
  return matches.find((r) => r.id === id) ?? (matches.length === 1 ? matches[0] : undefined);
}

interface WidgetVersion {
  revision: HubRevision;
  /** The state removed the widget. */
  gone: boolean;
}

/** The states that changed widget `name`'s files, newest first, as a workspace's widget history counts a commit that changed its folder. */
function versionsOf(revisions: readonly HubRevision[], name: string): WidgetVersion[] {
  const html = `widgets/${name}/index.html`;
  const json = `widgets/${name}/widget.json`;
  const versions: WidgetVersion[] = [];
  for (let i = 0; i < revisions.length; i++) {
    const r = revisions[i]!;
    const older = revisions[i + 1] ?? null;
    const has = Object.hasOwn(r.files, html) || Object.hasOwn(r.files, json);
    const changed = !older ? has : r.files[html] !== older.files[html] || r.files[json] !== older.files[json];
    if (changed) versions.push({ revision: r, gone: !has });
  }
  return versions;
}

/** The history view of a board on the hub: its kept states as a workspace's commits are shown, newest first. */
export async function hubBoardHistory(ctx: HubContext, user: string): Promise<HistoryResponse> {
  const server = ctx.server!;
  const revisions = await server.hubBoards.history.list(user);
  const removedWidgets: Record<string, RemovedWidget> = {};
  const newest = revisions[0];
  const names = new Set(revisions.flatMap((r) => Object.keys(r.files).map((rel) => /^widgets\/([^/]+)\//.exec(rel)?.[1] ?? '').filter(Boolean)));
  for (const name of [...names].sort()) {
    if (!newest || Object.hasOwn(newest.files, `widgets/${name}/index.html`) || Object.hasOwn(newest.files, `widgets/${name}/widget.json`)) continue;
    const versions = versionsOf(revisions, name);
    const removal = versions[0];
    const last = versions.find((v) => !v.gone);
    if (!removal?.gone || !last) continue;
    const manifest = await manifestOf(server, user, last.revision, name);
    Object.defineProperty(removedWidgets, name, { value: { removed: removal.revision.id, title: titleOf(manifest, name) }, enumerable: true, writable: true, configurable: true });
  }
  return {
    head: newest?.id ?? null,
    commits: revisions.map((r) => ({ sha: r.id, message: r.message, at: r.at, author: r.author, widgets: r.widgets })),
    workspace: workspaceStatus(server, user),
    removedWidgets,
  };
}

async function manifestOf(server: ServerParts, user: string, revision: HubRevision, name: string): Promise<Record<string, unknown> | null> {
  const rel = `widgets/${name}/widget.json`;
  if (!Object.hasOwn(revision.files, rel)) return null;
  const files = await server.hubBoards.history.files(user, { ...revision, files: { [rel]: revision.files[rel]! } });
  try {
    const parsed: unknown = JSON.parse(files?.[rel] ?? '');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const titleOf = (manifest: Record<string, unknown> | null, name: string) => (typeof manifest?.title === 'string' && manifest.title.trim() ? manifest.title.slice(0, 120) : name);
const dataVersionOf = (manifest: Record<string, unknown> | null) =>
  manifest === null ? null : Number.isInteger(manifest.dataVersion) && (manifest.dataVersion as number) >= 1 ? (manifest.dataVersion as number) : 1;

/** One widget's history on the hub, or null when no kept state changed it. */
export async function hubWidgetHistory(ctx: HubContext, user: string, name: string): Promise<WidgetHistoryResponse | null> {
  const server = ctx.server!;
  const revisions = await server.hubBoards.history.list(user);
  const versions = versionsOf(revisions, name);
  if (versions.length === 0) return null;
  const commits: WidgetHistoryCommit[] = [];
  let title: string | null = null;
  for (const v of versions) {
    const manifest = v.gone ? null : await manifestOf(server, user, v.revision, name);
    if (title === null && manifest) title = titleOf(manifest, name);
    commits.push({ sha: v.revision.id, message: v.revision.message, at: v.revision.at, author: v.revision.author, dataVersion: dataVersionOf(manifest) });
  }
  const removed = versions[0]!.gone;
  return { widget: name, title: title ?? name, onBoard: !removed, dataVersion: removed ? null : (commits[0]?.dataVersion ?? null), commits };
}

/**
 * Puts the board back as it was in kept state `id`, as one new state: a restore, which
 * never rewrites the history. Widget data is not touched.
 */
export function restoreHubBoard(ctx: HubContext, user: string, id: string, may?: () => boolean): Promise<HubAnswer> {
  const server = ctx.server!;
  return runEdit(
    ctx,
    user,
    async () => {
      const revisions = await server.hubBoards.history.list(user);
      const state = REVISION_ID_PATTERN.test(id) || /^[0-9a-f]{7,40}$/.test(id) ? stateOf(revisions, id) : undefined;
      if (!state) return { refuse: { status: 404, code: 'unknown_commit', message: `the history has no state ${id.slice(0, 64)}` } };
      const files = await server.hubBoards.history.files(user, state);
      if (!files) return { refuse: { status: 409, code: 'history_unreadable', message: 'that state of the board cannot be read any more' } };
      return {
        outcome: { type: 'restore', sha: state.id },
        message: `Restore the board from ${timeOf(state.at)} (${state.id.slice(0, 7)})`,
        // A state from before folders comes back with folders (foldersFromTopics).
        build: () => {
          const out = copyFiles(files);
          const folders = Object.hasOwn(out, 'board.json') ? foldersFromTopics(out['board.json']!) : null;
          if (folders !== null) setFile(out, 'board.json', folders);
          return { files: out };
        },
        restores: true,
      };
    },
    may,
  );
}

/**
 * Puts widget `name` back as it was in kept state `id`, one of its versions;
 * for a removed widget the state that removed it stands for the last one before it ("Bring back"),
 * and its tile goes into the first free spot. Nothing else changes.
 */
export function restoreHubWidget(ctx: HubContext, user: string, name: string, id: string, may?: () => boolean): Promise<HubAnswer> {
  const server = ctx.server!;
  return runEdit(
    ctx,
    user,
    async () => {
      const revisions = await server.hubBoards.history.list(user);
      const versions = versionsOf(revisions, name);
      const at = versions.findIndex((v) => v.revision.id === id || (id.length >= 7 && v.revision.id.startsWith(id)));
      if (at < 0) return { refuse: { status: 404, code: 'unknown_commit', message: `the history of widget "${name}" has no state ${id.slice(0, 64)}` } };
      const version = versions.slice(at).find((v) => !v.gone);
      if (!version) return { refuse: { status: 404, code: 'unknown_commit', message: `widget "${name}" has no version at or before that state` } };
      const files = await server.hubBoards.history.files(user, version.revision);
      if (!files) return { refuse: { status: 409, code: 'history_unreadable', message: 'that state of the board cannot be read any more' } };
      return {
        outcome: { type: 'restore', sha: versions[at]!.revision.id, widget: name },
        after: async () => server.hubBoards.notePlaced(user, name),
        message: `Restore widgets/${name}/ from ${timeOf(version.revision.at)} (${version.revision.id.slice(0, 7)})`,
        build: (current) => {
          const wasThere = widgetDirsOf(current).has(name);
          for (const leaf of WIDGET_FILES) {
            const rel = `widgets/${name}/${leaf}`;
            delete current[rel];
            if (Object.hasOwn(files, rel)) setFile(current, rel, files[rel]!);
          }
          if (wasThere) return { files: current };
          const board = Object.hasOwn(current, 'board.json') ? current['board.json']! : null;
          const placed = board === null ? null : withTile(board, name, manifestSize(files[`widgets/${name}/widget.json`]));
          if (placed === null) return { files: current, notes: [say('hubboard.back_unplaced', { name })] };
          if (placed !== 'pinned') setFile(current, 'board.json', placed);
          return { files: current };
        },
      };
    },
    may,
  );
}

// ---------------------------------------------------------------- the hand-over, both ways

interface HandedOver {
  files: Record<string, string>;
  left: Record<string, string>;
  /** The tiles the hand-over names as someone else's: the runner judges them again. */
  fromOthers: string[];
}

/** What the hub hands over now, and the files of the tiles it does not hand over (kept for the person at the end). */
type CurrentHandover = HandedOver & { notHanded: LeftFile[] };

/** What the hub hands over now: its published view (the draft's when there is none), with the tiles that are someone else's named. */
async function currentHandover(server: ServerParts, user: string): Promise<CurrentHandover | null> {
  const view: BoardView = (await server.snapshots.get(user, 'published')) ? 'published' : 'draft';
  // A damaged file comes back from a copy that checks out; what none brings back is left out (logged).
  const { files } = await readBoardFiles(server, user, view);
  if (Object.keys(files).length === 0) return null;
  // A tile whose two files are as the board took them, whatever happened
  // between (a removal and "Bring back", a restore of a state, another name), is someone else's.
  const taken = new Set(Object.values(await server.hubBoards.history.taken(user)).map((t) => `${t.html} ${t.manifest}`));
  const names = new Set(Object.keys(files).map((rel) => /^widgets\/([^/]+)\//.exec(rel)?.[1]).filter((n): n is string => Boolean(n)));
  const fromOthers = [...names]
    .filter((name) => {
      const html = files[`widgets/${name}/index.html`];
      const manifest = files[`widgets/${name}/widget.json`];
      return html !== undefined && manifest !== undefined && taken.has(`${textHash(html)} ${textHash(manifest)}`);
    })
    .sort();
  const handed = handoverFiles(files, fromOthers);
  const notHanded: LeftFile[] = [];
  for (const [name, reason] of Object.entries(handed.left)) {
    for (const leaf of WIDGET_FILES) {
      const rel = `widgets/${name}/${leaf}`;
      if (Object.hasOwn(files, rel)) notHanded.push({ path: rel, reason, text: files[rel]! });
    }
  }
  return { ...handed, fromOthers, notHanded };
}

/**
 * The board the hub hands a workspace while the account's mark is set. Null when the hub has
 * no board, in which case the mark is taken away: there is nothing to hand over.
 */
export async function handoverOf(ctx: HubContext, user: string, id: string): Promise<HandedOver | null> {
  const server = ctx.server!;
  return server.hubBoards.serial(user, async () => {
    const handover = await currentHandover(server, user);
    if (!handover) server.accounts.boardHandedOver(user, id);
    return handover;
  });
}

/**
 * What a published upload that names the hand-over does with each file the hub handed over.
 * A file is held when the upload has it with the same text, line endings read alike (a repository's git
 * may store a CRLF text with LF); `named`, when the workspace says it did not take it and why
 * (`notTaken`); `notHeld`, otherwise.
 */
function judgeUpload(handover: HandedOver, upload: CheckedUpload): { named: LeftFile[]; notHeld: NotHeld[] } {
  const got = new Map(upload.files);
  const said = new Map(upload.notTaken.map((n) => [n.path, n.reason]));
  const named: LeftFile[] = [];
  const notHeld: NotHeld[] = [];
  for (const [rel, text] of Object.entries(handover.files)) {
    const there = got.get(rel);
    if (there !== undefined && sameText(there, text)) continue;
    const reason = said.get(rel);
    if (reason !== undefined) named.push({ path: rel, reason, text });
    else notHeld.push({ path: rel, why: there === undefined ? 'missing' : 'different' });
  }
  return { named, notHeld };
}

const NOT_HELD_REASON = { missing: 'the workspace did not upload it', different: 'the workspace uploaded another text of it' } as const;

type UploadAnswer = { ok: true } | { ok: false; status: 401 | 409 | 413; code: string; message: string; ended?: true; notHeld?: NotHeld[] };

/**
 * A runner's snapshot upload, checked, stored in the account's queue: the right of its
 * token is looked at again right before the write, and so is the mark, so that
 * an upload on its way when the person disconnected, or when the mark was set, is not written.
 * While the mark is set the upload must name the hand-over; a draft that names it is
 * taken (it is the workspace's folder).
 *
 * The hand-over's end: a published view that names it ends the mark when each file the hub
 * handed over is held or named as not taken (judgeUpload). One that leaves a file neither is refused
 * (409 `handover_not_held`, each such file with why), at most HANDOVER_TRIES times for the same
 * hand-over; the next is taken and ends it all the same. What the workspace did not take (the files it
 * named, those its uploads did not hold, and the tiles the hub did not hand over) is kept for the person
 * for 30 days (HandoverState) and named on the board; the hub's history of the board goes.
 */
export function storeUpload(
  ctx: HubContext,
  user: string,
  kind: BoardView,
  upload: CheckedUpload,
  named: string | undefined,
  may: () => boolean,
): Promise<UploadAnswer> {
  const server = ctx.server!;
  const boards = server.hubBoards;
  return boards.serial(user, async (): Promise<UploadAnswer> => {
    if (!may()) return { ok: false, status: 401, code: 'invalid_token', message: 'the workspace token is not valid (it may have been replaced or revoked)', ended: true };
    const mark = server.accounts.boardHandover(user);
    let ending: { by: Left['by']; files: LeftFile[] } | null = null;
    if (mark !== null) {
      if (named !== mark) return { ok: false, ...HANDOVER_PENDING };
      if (kind === 'published') {
        const handover = await currentHandover(server, user);
        if (handover) {
          const judged = judgeUpload(handover, upload);
          let by: Left['by'] = 'workspace';
          if (judged.notHeld.length > 0) {
            const before = (await boards.handover.tries(user, mark))?.tries ?? 0;
            if (before < HANDOVER_TRIES) {
              const tries = await boards.handover.refused(user, mark, judged.notHeld);
              if (tries === 1) server.pairing.handoverWaits(user, judged.notHeld.map((n) => n.path));
              ctx.bus.publish(user, { event: 'workspace', data: workspaceStatus(server, user) });
              const first = judged.notHeld[0]!;
              return {
                ok: false,
                status: 409,
                code: 'handover_not_held',
                message: `this upload does not hold the board the hub handed over (${first.path}: ${NOT_HELD_REASON[first.why]}${judged.notHeld.length > 1 ? `, and ${judged.notHeld.length - 1} more` : ''}), and does not say why (notTaken); after ${HANDOVER_TRIES - tries} more such uploads the hand-over ends without these files`,
                notHeld: judged.notHeld,
              };
            }
            by = 'tries';
          }
          const unheld = judged.notHeld.map((n) => ({ path: n.path, reason: NOT_HELD_REASON[n.why], text: handover.files[n.path]! }));
          ending = { by, files: [...judged.named, ...unheld, ...handover.notHanded] };
        }
      }
    }
    // The view's files and its record (`.snapshot.json`), as the account's limit counts the view on disk.
    const full = await server.runnerUploads.refusal(user, { kind: 'snapshot', view: kind }, storedBytes(upload));
    if (full) return { ok: false, status: 413, code: 'workspace_uploads_full', message: full };
    const other = kind === 'draft' ? 'published' : 'draft';
    const otherSnapshot = await server.snapshots.get(user, other);
    const { previous, current } = await server.snapshots.put(user, kind, upload);
    await afterViewPut(ctx, user, kind, previous, current, otherSnapshot);
    if (mark !== null && kind === 'published' && server.accounts.boardHandedOver(user, mark)) {
      // The workspace holds the hub's board now: the mark goes, and the hub's history of it. What it
      // did not take is kept for the person, and the board says so.
      await boards.history.clear(user).catch(() => {});
      await boards.handover.clearTries(user).catch(() => {});
      if (ending && ending.files.length > 0) {
        const left = await boards.handover.keepLeft(user, { id: mark, by: ending.by, files: ending.files }).catch((error: Error) => {
          console.error(`hubboard.handover-left ${user}: ${error.message.slice(0, 200)}`);
          return null;
        });
        server.pairing.handoverLeft(user, ending.files.map((f) => f.path), left?.until ?? null);
      }
      ctx.bus.publish(user, { event: 'history', data: {} });
      ctx.bus.publish(user, { event: 'workspace', data: workspaceStatus(server, user) });
    }
    return { ok: true };
  });
}

/** The answer to an upload while the hand-over waits and the upload does not name it. */
export const HANDOVER_PENDING = {
  status: 409 as const,
  code: 'handover_pending',
  message:
    'the board this account had on the hub must first be taken into the workspace: the runner takes it at its start (GET /api/workspace/handover) and names it in its uploads (X-Board-Handover); start the runner again, or update it',
};

/**
 * At the hub's start, every board that came back to the hub and was not
 * brought back yet (the process ended before, or the step failed) is brought back, each in its queue.
 */
export function bringBackBoards(ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  for (const { user, back } of server.accounts.boardsBack()) {
    void boardCameToHub(ctx, user, { from: 'byo', to: 'hub', toHub: { handedOver: back === 'taken' } });
  }
}

/**
 * At the hub's start, every board on the hub that is due to get folders (schema step 55) gets them,
 * each in its queue: both views with board.json written by foldersFromTopics, as one new state of its
 * history. A board without the shape from before folders is left as it is. The account is due no more
 * once that is done, or once its board is not the hub's; an edit that fails leaves it due, for the
 * next start.
 */
export function foldersOnHub(ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  for (const user of server.accounts.foldersDue()) {
    // A board that was never written is none to give folders, and none is made for it here.
    void runEdit(ctx, user, (views) => views.none ? { refuse: { status: 404, code: 'no_board', message: 'there is no board on the hub' } } : {
      outcome: { type: 'board-edit', edit: 'layout' },
      message: FOLDERS_MESSAGE,
      build: (files) => {
        const folders = Object.hasOwn(files, 'board.json') ? foldersFromTopics(files['board.json']!) : null;
        if (folders !== null) setFile(files, 'board.json', folders);
        return { files };
      },
    }).then(
      (answer) => {
        if (answer.kind === 'not_hub' || (answer.kind === 'refused' && answer.code === 'no_board') || (answer.kind === 'done' && answer.outcome.ok)) server.accounts.foldersDone(user);
        else console.error(`hubboard.folders ${user}: ${answer.kind === 'refused' ? answer.code : answer.kind}`);
      },
      (error: Error) => console.error(`hubboard.folders ${user}: ${error.name} ${String(error.message).slice(0, 200)}`),
    );
  }
}

/**
 * The board came (back) to the hub, by any of its ways (the person removing
 * their token, a new password, a request for a managed workspace that ended). `move` is what
 * `AccountStore.moveWorkspace` reported. When a workspace had taken the board over, the hub goes on
 * from its published view (the last commit), and the draft view is set to it: what the builder had
 * not committed is never published by a hub edit. The hub's history starts with that state. When the
 * hand-over still waited, the board and its history are the hub's as they were. It joins the
 * account's queue at once (synchronously), before any edit that comes after the move.
 */
export function boardCameToHub(ctx: HubContext, user: string, move: WorkspaceMove | null): Promise<void> {
  const server = ctx.server;
  if (!server || !move?.toHub) return Promise.resolve();
  const handedOver = move.toHub.handedOver;
  // The token is gone and the mode is `hub` already: what fails here is logged, and the board stays
  // safe anyway, since every hub edit changes the two views apart.
  return server.hubBoards.serial(user, () => cameToHub(ctx, user, handedOver)).catch((error: Error) => {
    console.error(`hubboard.came-to-hub ${user}: ${error.name} ${String(error.message).slice(0, 200)}`);
  });
}

async function cameToHub(ctx: HubContext, user: string, handedOver: boolean): Promise<void> {
  const server = ctx.server!;
  if (!handedOver) {
    // The hand-over still waited: the published view and the history are the hub's as they were. A
    // draft the workspace uploaded meanwhile (one that named the hand-over) goes: the draft is the
    // published view again.
    const [published, draft] = await Promise.all([server.snapshots.get(user, 'published'), server.snapshots.get(user, 'draft')]);
    if (published && draft?.digest !== published.digest) {
      const { files } = await readBoardFiles(server, user, 'published');
      const body = new TextEncoder().encode(JSON.stringify({ commit: published.commit, files }));
      const checked = await ctx.workers.run<UploadCheck>('snapshot', { body, view: 'published' }, transferOf(body));
      if (checked.ok) {
        const dr = await server.snapshots.put(user, 'draft', checked.upload, { linkFrom: { view: 'published', paths: new Set(Object.keys(files)) } });
        await afterViewPut(ctx, user, 'draft', dr.previous, dr.current, published);
      }
    }
    server.accounts.boardBrought(user, 'waited');
    ctx.bus.publish(user, { event: 'history', data: {} });
    return;
  }
  const lang = server.accounts.language(user) ?? 'en';
  const published = await server.snapshots.get(user, 'published');
  if (!published && !(await server.snapshots.get(user, 'draft'))) {
    // No board came from a workspace, and the hub held none: the first edit makes it.
    await server.hubBoards.history.clear(user);
    server.accounts.boardBrought(user, 'taken');
    return;
  }
  const files = published ? (await readBoardFiles(server, user, 'published')).files : defaultBoard(lang);
  const id = randomBytes(20).toString('hex');
  const body = new TextEncoder().encode(JSON.stringify({ commit: id, files }));
  const checked = await ctx.workers.run<UploadCheck>('snapshot', { body, view: 'published' }, transferOf(body));
  if (!checked.ok) {
    // What the view holds is no board the hub can write: logged, and tried again at the next edit or start.
    console.error(`hubboard.came-to-hub ${user}: ${checked.code}`);
    return;
  }
  const draftBefore = await server.snapshots.get(user, 'draft');
  if (!published) {
    const pub = await server.snapshots.put(user, 'published', checked.upload);
    await afterViewPut(ctx, user, 'published', pub.previous, pub.current, draftBefore);
  }
  const currentPublished = await server.snapshots.get(user, 'published');
  if (!draftBefore || draftBefore.digest !== currentPublished?.digest) {
    const dr = await server.snapshots.put(user, 'draft', checked.upload, { linkFrom: { view: 'published', paths: new Set(Object.keys(files)) } });
    await afterViewPut(ctx, user, 'draft', dr.previous, dr.current, currentPublished);
  }
  await server.hubBoards.history.clear(user).catch(() => {});
  await server.hubBoards.history.record(user, files, published ? 'The board as it was published by the workspace' : 'Initial board', ctx.config.appName, id).catch((error: Error) => {
    console.error(`hubboard.history ${user}: ${error.message.slice(0, 200)}`);
  });
  server.accounts.boardBrought(user, 'taken');
  ctx.bus.publish(user, { event: 'history', data: {} });
}

