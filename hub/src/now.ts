// The Now zone as data, in both modes: at most 4 entries per user, each with
// an end, kept in the user's data.sqlite next to the widget data, so a change needs no commit; and
// the assistant's note at the top of Today, kept in the same list as an item of its own shape.
//
// `by` and `at` are set here from who made the request, never taken from it. Replacing the list
// keeps `by` and `at` of every entry that stays as it was, so an agent that reads the list, adds
// one entry and writes it back does not take credit for the others.
//
// All of it stands as texts in the store (TodayTexts). Whoever shows Today reads them once and asks each
// class here for its part of them; what is over is passed over there, and goes with the next change of
// its text. A change is made from the text that is there and written only over that one (changeToday).

import { itemState } from '@tilee/rules/item-change';
import { tileIn } from './account-ids.ts';
import type { HubContext } from './context.ts';
import { allPinnedWidgets, isDueDay, isFarOwner, lineDoneOf, NOW_BY, NOW_LINES_MAX, NOW_NOTE_BY, nowLinesOf, nowNoteOf, type NowBy, type NowEntry, type NowItem, type NowLine, type NowLineInput, type NowNote, type PinnedEntry, type ShareAccess } from './shared/types.ts';
import type { DataStore, TodayPlace, TodayTexts } from './store.ts';
import { nextDaily } from './timezones.ts';

/**
 * Changes one text of the user's Today: `change` gets the one that is there and says what takes its place
 * and what to answer. It is asked again, with the newer text, when another change came between.
 */
export async function changeToday<T>(store: DataStore, user: string, place: TodayPlace, change: (was: string | null) => { is: string | null; answer: T }): Promise<T> {
  for (;;) {
    const texts = await store.today(user);
    const was = place.kind === 'page' || place.kind === 'script' ? (texts[place.kind].get(place.widget) ?? null) : texts[place.kind];
    const { is, answer } = change(was);
    if (is === was || (await store.swapToday(user, place, was, is))) return answer;
  }
}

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

function storedIn(text: string | null): Stored {
  try {
    const parsed = JSON.parse(text ?? '[]') as unknown;
    if (Array.isArray(parsed)) return { entries: parsed.filter(isItem), note: parsed.find(isStoredNote) ?? null };
  } catch {
    // Not what this module writes: as if nothing was there.
  }
  return { entries: [], note: null };
}

/** A list as it is stored: no text when it is empty. */
const textOf = (list: readonly unknown[]): string | null => (list.length > 0 ? JSON.stringify(list) : null);

export class NowZone {
  readonly #store: DataStore;
  readonly #now: () => number;

  constructor(store: DataStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  #live<T extends { until: string }>(entries: readonly T[]): T[] {
    const now = this.#now();
    return entries.filter((e) => Date.parse(e.until) > now);
  }

  /** The entries whose end has not come. */
  list(today: TodayTexts): NowItem[] {
    return this.#live(storedIn(today.entries).entries);
  }

  /** The assistant's note while its end has not come, or null. */
  note(today: TodayTexts): NowNote | null {
    const { note } = storedIn(today.entries);
    const [live] = note ? this.#live([note]) : [];
    return live ? { text: live.note, until: live.until, by: live.by, at: live.at } : null;
  }

  /** Makes the change in the entries and the note whose ends have not come. */
  #change<T>(user: string, change: (stored: Stored) => Stored & { answer: T }): Promise<T> {
    return changeToday(this.#store, user, { kind: 'entries', widget: '' }, (was) => {
      const stored = storedIn(was);
      const { entries, note, answer } = change({ entries: this.#live(stored.entries), note: (stored.note && this.#live([stored.note])[0]) ?? null });
      return { is: textOf(note ? [...entries, note] : entries), answer };
    });
  }

  /** Replaces the list. Entries that stay exactly as they were keep who set them, and when. */
  replace(user: string, entries: readonly NowInput[], by: NowBy): Promise<NowItem[]> {
    const at = new Date(this.#now()).toISOString();
    return this.#change(user, ({ entries: before, note }) => {
      const next = this.#live(
        entries.map((entry) => {
          const until = new Date(entry.until).toISOString();
          const same = before.find((b) => b.widget === entry.widget && b.reason === entry.reason && b.until === until);
          return same ?? { widget: entry.widget, reason: entry.reason, until, by, at };
        }),
      );
      return { entries: next, note, answer: next };
    });
  }

  /** Removes the entry of one widget. */
  remove(user: string, widget: string): Promise<{ entries: NowItem[]; removed: boolean }> {
    return this.#change(user, ({ entries: before, note }) => {
      const entries = before.filter((e) => e.widget !== widget);
      return { entries, note, answer: { entries, removed: entries.length !== before.length } };
    });
  }

  /** Writes the note in place of the one before, once it passes nowNoteOf; or says why not. */
  async setNote(user: string, value: unknown, by: NowNote['by']): Promise<NowNote | { error: string }> {
    const note = nowNoteOf(value, this.#now());
    if ('error' in note) return note;
    const at = new Date(this.#now()).toISOString();
    return this.#change(user, ({ entries }) => ({ entries, note: { note: note.text, until: note.until, by, at }, answer: { ...note, by, at } }));
  }

  /** Takes the note away. Returns whether there was one. */
  removeNote(user: string): Promise<boolean> {
    return this.#change(user, ({ entries, note }) => ({ entries, note: null, answer: note !== null }));
  }
}

/** The user's Now zone as `board.now` of the board's answer, with `by`. */
export function boardNow(ctx: HubContext, today: TodayTexts): NowEntry[] {
  return ctx.nowZone.list(today).map(({ widget, reason, until, by }) => (reason ? { widget, reason, until, by } : { widget, until, by }));
}

const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

/** What a tile said, as stored. */
function isSaid(v: Record<string, unknown>): boolean {
  return typeof v.text === 'string' && isTime(v.until) && (v.from === undefined || isTime(v.from)) && (v.due === undefined || isDueDay(v.due)) && (v.done === undefined || !('error' in lineDoneOf(v.done)));
}

/** A tile's line as stored: what it said, whether the person dismissed it, and until when they put it off. */
type StoredLine = NowLineInput & { dismissed?: true; later?: string };

function isStoredLine(value: unknown): value is StoredLine {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return isSaid(v) && (v.dismissed === undefined || v.dismissed === true) && (v.later === undefined || isTime(v.later));
}

const sameLine = (a: NowLineInput, b: NowLineInput) => a.text === b.text && a.from === b.from && a.until === b.until && a.due === b.due && JSON.stringify(a.done) === JSON.stringify(b.done);

/** The lines in a tile's text that `is` admits. */
function linesIn<T>(text: string | null | undefined, is: (value: unknown) => value is T): T[] {
  try {
    const parsed = JSON.parse(text ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter(is).slice(0, NOW_LINES_MAX) : [];
  } catch {
    return [];
  }
}

/**
 * The lines the tiles on a person's board say for Now (`board.setNow`), their own and those shared
 * with them (`@owner/name`), kept for the person, per tile: what a shared tile says on Bob's board is
 * Bob's, and its owner never sees it. An own tile's lines go with the tile (DataStore.keepOnly), a
 * shared one's when the share ends or it leaves the board (dropOthers); either shows only while it is on
 * the board.
 */
export class NowLines {
  readonly #store: DataStore;
  readonly #now: () => number;

  constructor(store: DataStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  #change<T>(user: string, widget: string, change: (lines: StoredLine[]) => { lines: StoredLine[]; answer: T } | { answer: T }): Promise<T> {
    return changeToday(this.#store, user, { kind: 'page', widget }, (was) => {
      const next = change(this.#live(linesIn(was, isStoredLine)));
      return { is: 'lines' in next ? textOf(next.lines) : was, answer: next.answer };
    });
  }

  #live(lines: readonly StoredLine[]): StoredLine[] {
    const now = this.#now();
    return lines.filter((line) => Date.parse(line.until) > now);
  }

  /** The lines of the tiles named, those whose time is not over, in the tiles' order and each tile's own. */
  list(today: TodayTexts, widgets: readonly string[]): NowLine[] {
    return widgets.flatMap((widget) => this.#live(linesIn(today.page.get(widget), isStoredLine)).map((line) => ({ widget, ...line })));
  }

  /** Drops the lines of other people's tiles (`@owner/name`) that are not among `widgets`: the share ended, or the tile left the board. */
  async dropOthers(user: string, today: TodayTexts, widgets: readonly string[]): Promise<void> {
    const gone = [...today.page].filter(([widget]) => widget.startsWith('@') && !widgets.includes(widget));
    await Promise.all(gone.map(([widget, was]) => this.#store.swapToday(user, { kind: 'page', widget }, was, null)));
  }

  /**
   * Replaces a tile's lines with those it says now, once they pass nowLinesOf (a browser's clock may
   * run up to `graceMs` ahead). A line with a text the person dismissed stays dismissed, and one they put
   * off stays so until its time; one with another text shows. Returns the lines as kept and whether
   * anything changed, or why they are refused.
   */
  async set(user: string, widget: string, said: unknown, graceMs: number): Promise<{ lines: NowLineInput[]; changed: boolean } | { error: string }> {
    const checked = nowLinesOf(said, this.#now(), graceMs);
    if ('error' in checked) return checked;
    const now = this.#now();
    return this.#change(user, widget, (before) => {
      const next: StoredLine[] = checked.lines.map((line) => {
        const were = before.filter((b) => b.text === line.text);
        const later = were.find((b) => b.later !== undefined && Date.parse(b.later) > now)?.later;
        return { ...line, ...(were.some((b) => b.dismissed) ? { dismissed: true as const } : {}), ...(later === undefined ? {} : { later }) };
      });
      const same = next.length === before.length && next.every((line, i) => sameLine(line, before[i]!) && line.dismissed === before[i]!.dismissed && line.later === before[i]!.later);
      return { ...(same ? {} : { lines: next }), answer: { lines: checked.lines, changed: !same } };
    });
  }

  /** The person dismissed a tile's line with this text. Returns whether there was one to dismiss. */
  dismiss(user: string, widget: string, text: string): Promise<boolean> {
    return this.#change(user, widget, (lines) => {
      if (!lines.some((line) => line.text === text && !line.dismissed)) return { answer: false };
      return { lines: lines.map((line) => (line.text === text ? { ...line, dismissed: true as const } : line)), answer: true };
    });
  }

  /** The person put a tile's line with this text off until `until`. Returns whether there was one. */
  putOff(user: string, widget: string, text: string, until: string): Promise<boolean> {
    return this.#change(user, widget, (lines) => {
      if (!lines.some((line) => line.text === text)) return { answer: false };
      return { lines: lines.map((line) => (line.text === text ? { ...line, later: until } : line)), answer: true };
    });
  }

  /**
   * A line the tile's page took away when the person finished it, once they took that back: at its place
   * again, so that it can be pressed at once and not only when the page says it anew.
   */
  putBack(user: string, widget: string, line: NowLineInput, at: number): Promise<void> {
    return this.#change(user, widget, (lines) => {
      if (Date.parse(line.until) <= this.#now() || lines.some((one) => one.text === line.text)) return { answer: undefined };
      return { lines: lines.toSpliced(at, 0, line).slice(0, NOW_LINES_MAX), answer: undefined };
    });
  }

  /** The time by the hub's clock. */
  time(): number {
    return this.#now();
  }
}

/** A line a tile's script or job said, as stored: with the viewers who dismissed it, and those who put it off, until when. */
type StoredTileLine = NowLineInput & { dismissedBy?: string[]; laterBy?: Record<string, string> };

function isStoredTileLine(value: unknown): value is StoredTileLine {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    isSaid(v) &&
    (v.dismissedBy === undefined || (Array.isArray(v.dismissedBy) && v.dismissedBy.every((u) => typeof u === 'string'))) &&
    (v.laterBy === undefined || (typeof v.laterBy === 'object' && v.laterBy !== null && Object.values(v.laterBy).every(isTime)))
  );
}

/**
 * The lines a person's own tiles say from a refresh or connect script or a job (bin/board now say),
 * kept for the owner, per tile: the tile's, shown to its owner and to everyone it is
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

  #change<T>(owner: string, widget: string, change: (lines: StoredTileLine[]) => { lines: StoredTileLine[]; answer: T } | { answer: T }): Promise<T> {
    return changeToday(this.#store, owner, { kind: 'script', widget }, (was) => {
      const next = change(linesIn(was, isStoredTileLine));
      return { is: 'lines' in next ? textOf(next.lines) : was, answer: next.answer };
    });
  }

  /** The lines of the owner's tile whose time is not over. */
  of(ownersToday: TodayTexts, widget: string): StoredTileLine[] {
    const now = this.#now();
    return linesIn(ownersToday.script.get(widget), isStoredTileLine).filter((line) => Date.parse(line.until) > now);
  }

  /**
   * Replaces the lines of the owner's tile `widget` with those its script says now, once they pass
   * nowLinesOf, as a page's do. A line keeps who dismissed it, and who put it off, while its text stays.
   * Returns the lines as kept and whether anything changed, or why they are refused.
   */
  async set(owner: string, widget: string, said: unknown, graceMs: number): Promise<{ lines: NowLineInput[]; changed: boolean } | { error: string }> {
    const checked = nowLinesOf(said, this.#now(), graceMs);
    if ('error' in checked) return checked;
    return this.#change(owner, widget, (before) => {
      const next: StoredTileLine[] = checked.lines.map((line) => {
        const was = before.find((b) => b.text === line.text);
        const by = was?.dismissedBy;
        const laterBy = this.#stillOff(was?.laterBy);
        return { ...line, ...(by && by.length > 0 ? { dismissedBy: by } : {}), ...(laterBy ? { laterBy } : {}) };
      });
      // Who put a line off and until when is no news to anybody: it is kept, not told.
      const same = next.length === before.length && next.every((line, i) => sameLine(line, before[i]!) && (line.dismissedBy ?? []).join() === (before[i]!.dismissedBy ?? []).join());
      return { ...(same ? {} : { lines: next }), answer: { lines: checked.lines, changed: !same } };
    });
  }

  /** The viewer dismissed the line of the owner's tile with this text. Returns whether there was one to dismiss. */
  dismiss(owner: string, widget: string, viewer: string, text: string): Promise<boolean> {
    return this.#change(owner, widget, (lines) => {
      if (!lines.some((line) => line.text === text && !line.dismissedBy?.includes(viewer))) return { answer: false };
      return { lines: lines.map((line) => (line.text === text && !line.dismissedBy?.includes(viewer) ? { ...line, dismissedBy: [...(line.dismissedBy ?? []), viewer] } : line)), answer: true };
    });
  }

  /** Those who put a line off and whose time has not come yet, or undefined. */
  #stillOff(laterBy: Record<string, string> | undefined): Record<string, string> | undefined {
    const now = this.#now();
    const left = Object.entries(laterBy ?? {}).filter(([, until]) => Date.parse(until) > now);
    return left.length > 0 ? Object.fromEntries(left) : undefined;
  }

  /** The viewer put the line of the owner's tile with this text off until `until`. Returns whether there was one. */
  putOff(owner: string, widget: string, viewer: string, text: string, until: string): Promise<boolean> {
    return this.#change(owner, widget, (lines) => {
      if (!lines.some((line) => line.text === text)) return { answer: false };
      return { lines: lines.map((line) => (line.text === text ? { ...line, laterBy: { ...this.#stillOff(line.laterBy), [viewer]: until } } : line)), answer: true };
    });
  }

  /** Takes away the lines of these tiles of the owner. Returns the tiles that had any. */
  async forget(owner: string, widgets: readonly string[]): Promise<string[]> {
    const had = await Promise.all(widgets.map((widget) => this.#change(owner, widget, (lines) => ({ lines: [], answer: lines.length > 0 }))));
    return widgets.filter((_, i) => had[i]);
  }
}

/** The time zone the person's days are counted in; in local mode, that of the computer. */
export function timeZoneOf(ctx: HubContext, user: string): string {
  return ctx.server ? ctx.server.routines.timezone(user) : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The lines of the tiles on the user's board that it shows (`access`: what the user may do with a
 * tile's data, null for one that is not shown), as `nowLines` of the board's answer: for each tile,
 * what its page said for this person (in `today`, the user's own), then what its script said (the tile's
 * own, read from its owner's Today), a text both said once. Read from the working board (`draft`), it
 * also forgets the page's lines of shared tiles that are no longer there.
 *
 * Each line is held against what the tile holds at this moment (`tick`), so one whose matter somebody
 * finished elsewhere goes, whether or not the tile's page ran since. After a tile's own lines come those
 * of the person's rules about it (fits.ts), which only they ever get.
 */
export async function boardNowLines(ctx: HubContext, user: string, today: TodayTexts, pinned: readonly PinnedEntry[], access: (widget: string) => ShareAccess | null, draft: boolean): Promise<NowLine[]> {
  const widgets = allPinnedWidgets(pinned).filter((widget) => access(widget) !== null);
  if (draft) await ctx.nowLines.dropOthers(user, today, widgets);
  const said = ctx.nowLines.list(today, widgets);
  // What a tile's script says stays on its server.
  const others = new Set(widgets.flatMap((widget) => tileIn(ctx.server?.db, widget)?.owner ?? []).filter((owner) => !isFarOwner(owner)));
  const todays = new Map([[user, today], ...(await Promise.all([...others].map(async (owner) => [owner, await ctx.store.today(owner)] as const)))]);
  const now = ctx.nowLines.time();
  const midnight = nextDaily(now, '00:00', undefined, timeZoneOf(ctx, user));
  // What does not fit by the person's own rules, at the tile each rule is about.
  const ruled = ctx.server ? ctx.server.fits.lines(await ctx.server.accountRecords.of(user), access, midnight) : [];
  const out: NowLine[] = [];
  for (const widget of widgets) {
    const ref = tileIn(ctx.server?.db, widget);
    const [owner, name] = ref ? [ref.owner, ref.name] : [user, widget];
    const lines = said.filter((line) => line.widget === widget);
    const texts = todays.get(owner);
    for (const { dismissedBy, laterBy, ...line } of texts ? ctx.tileLines.of(texts, name) : []) {
      const dismissed = dismissedBy?.includes(user) ?? false;
      const later = laterBy && Object.hasOwn(laterBy, user) ? laterBy[user] : undefined;
      const same = lines.find((l) => l.text === line.text);
      if (same) {
        if (dismissed) same.dismissed = true;
        if (later !== undefined) same.later = later;
        continue;
      }
      lines.push({ widget, ...line, ...(dismissed ? { dismissed: true } : {}), ...(later === undefined ? {} : { later }), script: true });
    }
    if (lines.some((line) => line.done) && !isFarOwner(owner)) {
      const stored = await ctx.store.get(owner, name);
      const data = stored ? (JSON.parse(stored.json) as unknown) : null;
      for (const line of lines) {
        const state = line.done ? itemState(data, line.done) : 'gone';
        if (state === 'made' || (state === 'open' && access(widget) === 'edit')) line.tick = state;
      }
    }
    for (const line of lines) {
      if (line.later !== undefined && Date.parse(line.later) <= now) delete line.later;
      if (hasTomorrow(line, lines, midnight)) line.tomorrow = new Date(midnight).toISOString();
    }
    out.push(...lines, ...ruled.filter((line) => line.widget === widget));
  }
  return out;
}

/**
 * Whether something of the line is left to show after `midnight`: its own time goes on, or the tile
 * says another line about the same thing that has begun by then. Without it, putting the line off would
 * be missing it.
 */
function hasTomorrow(line: NowLine, lines: readonly NowLine[], midnight: number): boolean {
  if (Date.parse(line.until) > midnight) return true;
  return lines.some(
    (other) =>
      other.text !== line.text &&
      other.done !== undefined &&
      other.done.list === line.done?.list &&
      other.done.id === line.done.id &&
      !other.dismissed &&
      Date.parse(other.until) > midnight &&
      (other.from === undefined || Date.parse(other.from) <= midnight),
  );
}

/** Whether the person sees the line in Today now, by the hub's clock: its window is open, and it is not hidden, done or put off. */
export function isShown(line: NowLine, now: number): boolean {
  return !line.dismissed && line.tick !== 'made' && !(line.later !== undefined && Date.parse(line.later) > now) && (line.from === undefined || Date.parse(line.from) <= now) && Date.parse(line.until) > now;
}
