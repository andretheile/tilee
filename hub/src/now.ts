// The Now zone as data, in both modes: at most 4 entries per user, each with
// an end, kept in the user's data.sqlite next to the widget data, so a change needs no commit; and
// the assistant's note at the top of Today, kept in the same list as an item of its own shape.
//
// `by` and `at` are set here from who made the request, never taken from it. Replacing the list
// keeps `by` and `at` of every entry that stays as it was, so an agent that reads the list, adds
// one entry and writes it back does not take credit for the others.

import type { HubContext } from './context.ts';
import { allPinnedWidgets, isDueDay, NOW_BY, NOW_LINES_MAX, NOW_NOTE_BY, nowLinesOf, nowNoteOf, parseWidgetRef, type NowBy, type NowEntry, type NowItem, type NowLine, type NowLineInput, type NowNote, type PinnedEntry } from './shared/types.ts';
import type { DataStore } from './store.ts';

interface NowInput {
  widget: string;
  reason: string;
  until: string;
}

function isItem(value: unknown): value is NowItem {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.widget === 'string' &&
    typeof v.reason === 'string' &&
    typeof v.until === 'string' &&
    Number.isFinite(Date.parse(v.until)) &&
    typeof v.at === 'string' &&
    (NOW_BY as readonly unknown[]).includes(v.by)
  );
}

/** The note as stored among the entries: `note` for its text, so that it is no entry (isItem). */
interface StoredNote {
  note: string;
  until: string;
  by: NowNote['by'];
  at: string;
}

function isStoredNote(value: unknown): value is StoredNote {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.note === 'string' && typeof v.until === 'string' && Number.isFinite(Date.parse(v.until)) && typeof v.at === 'string' && (NOW_NOTE_BY as readonly unknown[]).includes(v.by);
}

interface Stored {
  entries: NowItem[];
  note: StoredNote | null;
}

export class NowZone {
  readonly #store: DataStore;
  readonly #now: () => number;

  constructor(store: DataStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  /** The stored entries and note, or null when the user never had Now data. */
  #read(user: string): Stored | null {
    const raw = this.#store.getNow(user);
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? { entries: parsed.filter(isItem), note: parsed.find(isStoredNote) ?? null } : { entries: [], note: null };
    } catch {
      return { entries: [], note: null };
    }
  }

  #write(user: string, entries: readonly NowItem[], note: StoredNote | null): void {
    this.#store.setNow(user, JSON.stringify(note ? [...entries, note] : entries));
  }

  /** The stored note while its end has not come; one whose end passed is dropped for good. */
  #liveNote(user: string, stored: Stored): StoredNote | null {
    if (!stored.note || Date.parse(stored.note.until) > this.#now()) return stored.note;
    this.#write(user, stored.entries, null);
    return null;
  }

  #live(entries: readonly NowItem[]): NowItem[] {
    const now = this.#now();
    return entries.filter((e) => Date.parse(e.until) > now);
  }

  /** The user's entries without the ones whose `until` has passed (which are dropped for good). */
  list(user: string): NowItem[] {
    const stored = this.#read(user);
    if (stored === null) return [];
    const live = this.#live(stored.entries);
    if (live.length !== stored.entries.length) this.#write(user, live, stored.note);
    return live;
  }

  /** Replaces the list. Entries that stay exactly as they were keep who set them, and when. */
  replace(user: string, entries: readonly NowInput[], by: NowBy): NowItem[] {
    const stored = this.#read(user);
    const before = stored?.entries ?? [];
    const at = this.#iso();
    const next = this.#live(
      entries.map((entry) => {
        const until = new Date(entry.until).toISOString();
        const same = before.find((b) => b.widget === entry.widget && b.reason === entry.reason && b.until === until);
        return same ?? { widget: entry.widget, reason: entry.reason, until, by, at };
      }),
    );
    this.#write(user, next, stored?.note ?? null);
    return next;
  }

  /** Removes the entry of one widget. */
  remove(user: string, widget: string): { entries: NowItem[]; removed: boolean } {
    const stored = this.#read(user);
    const before = this.#live(stored?.entries ?? []);
    const entries = before.filter((e) => e.widget !== widget);
    this.#write(user, entries, stored?.note ?? null);
    return { entries, removed: entries.length !== before.length };
  }

  /** The assistant's note while its end has not come, or null. */
  note(user: string): NowNote | null {
    const stored = this.#read(user);
    const note = stored && this.#liveNote(user, stored);
    return note ? { text: note.note, until: note.until, by: note.by, at: note.at } : null;
  }

  /** Writes the note in place of the one before, once it passes nowNoteOf; or says why not. */
  setNote(user: string, value: unknown, by: NowNote['by']): NowNote | { error: string } {
    const note = nowNoteOf(value, this.#now());
    if ('error' in note) return note;
    const stored = this.#read(user);
    const at = this.#iso();
    this.#write(user, stored?.entries ?? [], { note: note.text, until: note.until, by, at });
    return { ...note, by, at };
  }

  /** Takes the note away. Returns whether there was one. */
  removeNote(user: string): boolean {
    const stored = this.#read(user);
    if (!stored || !this.#liveNote(user, stored)) return false;
    this.#write(user, stored.entries, null);
    return true;
  }
}

/** The user's Now zone as `board.now` of the board's answer, with `by`. */
export function boardNow(ctx: HubContext, user: string): NowEntry[] {
  const entries = ctx.nowZone.list(user);
  return entries.map(({ widget, reason, until, by }) => (reason ? { widget, reason, until, by } : { widget, until, by }));
}

/** A tile's line as stored: what it said, and whether the person dismissed it. */
type StoredLine = NowLineInput & { dismissed?: true };

function isStoredLine(value: unknown): value is StoredLine {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.text === 'string' &&
    typeof v.until === 'string' &&
    Number.isFinite(Date.parse(v.until)) &&
    (v.from === undefined || (typeof v.from === 'string' && Number.isFinite(Date.parse(v.from)))) &&
    (v.due === undefined || isDueDay(v.due)) &&
    (v.dismissed === undefined || v.dismissed === true)
  );
}

const sameLine = (a: NowLineInput, b: NowLineInput) => a.text === b.text && a.from === b.from && a.until === b.until && a.due === b.due;

/**
 * The lines the tiles on a person's board say for Now (`board.setNow`), their own and those shared
 * with them (`@owner/name`), kept in the person's data.sqlite beside the Now zone, per tile: what a
 * shared tile says on Bob's board is Bob's, and its owner never sees it. A line whose time is over is
 * dropped when the lines are read; an own tile's lines go with the tile (DataStore.keepOnly), a shared
 * one's when the share ends or it leaves the board (list); either shows only while it is on the board.
 */
export class NowLines {
  readonly #store: DataStore;
  readonly #now: () => number;

  constructor(store: DataStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  #parse(raw: string): StoredLine[] {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isStoredLine).slice(0, NOW_LINES_MAX) : [];
    } catch {
      return [];
    }
  }

  /**
   * The lines of the tiles named, those whose time is not over, in the tiles' order and each tile's
   * own. Lines that are over are dropped for good; with `dropOthers`, so are those of other people's
   * tiles (`@owner/name`) that are not named: the share ended, or the tile left the board.
   */
  list(user: string, widgets: readonly string[], dropOthers: boolean): NowLine[] {
    const stored = this.#store.getNowLines(user);
    if (stored.size === 0) return [];
    const now = this.#now();
    const named = new Set(widgets);
    for (const [widget, raw] of stored) {
      if (dropOthers && widget.startsWith('@') && !named.has(widget)) {
        this.#store.setNowLines(user, widget, null);
        continue;
      }
      const lines = this.#parse(raw);
      const live = lines.filter((line) => Date.parse(line.until) > now);
      if (live.length !== lines.length) this.#store.setNowLines(user, widget, live.length > 0 ? JSON.stringify(live) : null);
    }
    const out: NowLine[] = [];
    for (const widget of widgets) {
      const raw = stored.get(widget);
      if (raw === undefined) continue;
      for (const line of this.#parse(raw)) if (Date.parse(line.until) > now) out.push({ widget, ...line });
    }
    return out;
  }

  /**
   * Replaces a tile's lines with those it says now, once they pass nowLinesOf (a browser's clock may
   * run up to `graceMs` ahead). A line with a text the person dismissed stays dismissed; one with
   * another text shows. Returns the lines as kept and whether anything changed, or why they are refused.
   */
  set(user: string, widget: string, said: unknown, graceMs: number): { lines: NowLineInput[]; changed: boolean } | { error: string } {
    const checked = nowLinesOf(said, this.#now(), graceMs);
    if ('error' in checked) return checked;
    const raw = this.#store.getNowLines(user).get(widget);
    const before = raw === undefined ? [] : this.#parse(raw);
    const dismissed = new Set(before.filter((line) => line.dismissed).map((line) => line.text));
    const next: StoredLine[] = checked.lines.map((line) => (dismissed.has(line.text) ? { ...line, dismissed: true } : { ...line }));
    const same = next.length === before.length && next.every((line, i) => sameLine(line, before[i]!) && line.dismissed === before[i]!.dismissed);
    if (!same) this.#store.setNowLines(user, widget, next.length > 0 ? JSON.stringify(next) : null);
    return { lines: checked.lines, changed: !same };
  }

  /** The person dismissed a tile's line with this text. Returns whether there was one to dismiss. */
  dismiss(user: string, widget: string, text: string): boolean {
    const raw = this.#store.getNowLines(user).get(widget);
    if (raw === undefined) return false;
    const lines = this.#parse(raw);
    if (!lines.some((line) => line.text === text && !line.dismissed)) return false;
    this.#store.setNowLines(user, widget, JSON.stringify(lines.map((line) => (line.text === text ? { ...line, dismissed: true as const } : line))));
    return true;
  }
}

/** A line a tile's script or job said, as stored: with the viewers who dismissed it. */
type StoredTileLine = NowLineInput & { dismissedBy?: string[] };

function isStoredTileLine(value: unknown): value is StoredTileLine {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.text === 'string' &&
    typeof v.until === 'string' &&
    Number.isFinite(Date.parse(v.until)) &&
    (v.from === undefined || (typeof v.from === 'string' && Number.isFinite(Date.parse(v.from)))) &&
    (v.due === undefined || isDueDay(v.due)) &&
    (v.dismissedBy === undefined || (Array.isArray(v.dismissedBy) && v.dismissedBy.every((u) => typeof u === 'string')))
  );
}

/**
 * The lines a person's own tiles say from a refresh or connect script or a job (bin/board now say),
 * kept in the owner's data.sqlite, per tile: the tile's, shown to its owner and to everyone it is
 * shared with, apart from the lines its page says. A dismissal is the viewer's: the line keeps who
 * dismissed it. They go with the tile (DataStore.keepOnly), and when its refresh fails (forget).
 */
export class TileLines {
  readonly #store: DataStore;
  readonly #now: () => number;

  constructor(store: DataStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  #parse(raw: string): StoredTileLine[] {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isStoredTileLine).slice(0, NOW_LINES_MAX) : [];
    } catch {
      return [];
    }
  }

  /** The lines of the owner's tiles whose time is not over, by tile. */
  of(owner: string): Map<string, StoredTileLine[]> {
    const now = this.#now();
    const out = new Map<string, StoredTileLine[]>();
    for (const [widget, raw] of this.#store.getTileLines(owner)) {
      const live = this.#parse(raw).filter((line) => Date.parse(line.until) > now);
      if (live.length > 0) out.set(widget, live);
    }
    return out;
  }

  /**
   * Replaces the lines of the owner's tile `widget` with those its script says now, once they pass
   * nowLinesOf, as a page's do. A line keeps who dismissed it while its text stays. Returns the lines
   * as kept and whether anything changed, or why they are refused.
   */
  set(owner: string, widget: string, said: unknown, graceMs: number): { lines: NowLineInput[]; changed: boolean } | { error: string } {
    const checked = nowLinesOf(said, this.#now(), graceMs);
    if ('error' in checked) return checked;
    const raw = this.#store.getTileLines(owner).get(widget);
    const before = raw === undefined ? [] : this.#parse(raw);
    const next: StoredTileLine[] = checked.lines.map((line) => {
      const by = before.find((b) => b.text === line.text)?.dismissedBy;
      return by && by.length > 0 ? { ...line, dismissedBy: by } : { ...line };
    });
    const same = next.length === before.length && next.every((line, i) => sameLine(line, before[i]!) && (line.dismissedBy ?? []).join() === (before[i]!.dismissedBy ?? []).join());
    if (!same) this.#store.setTileLines(owner, widget, next.length > 0 ? JSON.stringify(next) : null);
    return { lines: checked.lines, changed: !same };
  }

  /** The viewer dismissed the line of the owner's tile with this text. Returns whether there was one to dismiss. */
  dismiss(owner: string, widget: string, viewer: string, text: string): boolean {
    const raw = this.#store.getTileLines(owner).get(widget);
    if (raw === undefined) return false;
    const lines = this.#parse(raw);
    if (!lines.some((line) => line.text === text && !line.dismissedBy?.includes(viewer))) return false;
    const next = lines.map((line) => (line.text === text && !line.dismissedBy?.includes(viewer) ? { ...line, dismissedBy: [...(line.dismissedBy ?? []), viewer] } : line));
    this.#store.setTileLines(owner, widget, JSON.stringify(next));
    return true;
  }

  /** Takes away the lines of these tiles of the owner. Returns the tiles that had any. */
  forget(owner: string, widgets: Iterable<string>): string[] {
    const stored = this.#store.getTileLines(owner);
    const gone = [...new Set(widgets)].filter((widget) => stored.has(widget));
    for (const widget of gone) this.#store.setTileLines(owner, widget, null);
    return gone;
  }
}

/**
 * The lines of the tiles on the user's board that it shows (`shown`: its own widgets and the shared
 * ones it may see), as `nowLines` of the board's answer: for each tile, what its page said for this
 * person, then what its script said (the tile's own, read from its owner's file), a text both said
 * once. Read from the working board (`draft`), it also forgets the page's lines of shared tiles that
 * are no longer there.
 */
export function boardNowLines(ctx: HubContext, user: string, pinned: readonly PinnedEntry[], shown: Readonly<Record<string, unknown>>, draft: boolean): NowLine[] {
  const widgets = allPinnedWidgets(pinned).filter((widget) => Object.hasOwn(shown, widget));
  const said = ctx.nowLines.list(user, widgets, draft);
  const owners = new Map<string, Map<string, StoredTileLine[]>>();
  const scriptLines = (widget: string): StoredTileLine[] => {
    const ref = parseWidgetRef(widget);
    const owner = ref ? ref.owner : user;
    let lines = owners.get(owner);
    if (!lines) {
      lines = ctx.tileLines.of(owner);
      owners.set(owner, lines);
    }
    return lines.get(ref ? ref.name : widget) ?? [];
  };
  const out: NowLine[] = [];
  for (const widget of widgets) {
    const lines = said.filter((line) => line.widget === widget);
    for (const { dismissedBy, ...line } of scriptLines(widget)) {
      const dismissed = dismissedBy?.includes(user) ?? false;
      const same = lines.find((l) => l.text === line.text);
      if (same) {
        if (dismissed) same.dismissed = true;
        continue;
      }
      lines.push(dismissed ? { widget, ...line, dismissed: true, script: true } : { widget, ...line, script: true });
    }
    out.push(...lines);
  }
  return out;
}
