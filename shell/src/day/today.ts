// What the person did in Today a moment ago, which the hub does not know yet or which can still be taken back: the
// line they hid, and those they finished. The lines themselves come with the board (`GET /api/board`).

import { useMemo, useSyncExternalStore } from 'react';
import { sameLine, type LineName } from '../rules/now-lines.ts';
import { ask, askLeaving, hear, whenSignedOut, type BoardResponse } from '../server/index.ts';
import type { NowLine } from '../shared/index.ts';

/** How long a line hidden from Today, or finished there, can be brought back. */
const UNDO_MS = 8000;
/** After a tile's data changed, the board is asked once more which of its lines are done. */
const LINES_FOLLOW_MS = 200;

/** A line of Today the person just hid, for as long as it can be undone: a placed entry, a tile's own line, or the assistant's note. */
export type TodayHidden =
  | { kind: 'placed'; widget: string }
  | { kind: 'line'; widget: string; text: string }
  /** Put off: it is back at `until`, the person's next midnight. */
  | { kind: 'later'; widget: string; text: string; until: string }
  | { kind: 'note'; at: string };

/** A line of Today the person just finished there, as it stood: it stays, struck through, for as long as it can be undone. */
export interface TodayDone {
  line: NowLine;
  /** Where it stood among the lines: the tile says it no more, and it keeps its place. */
  at: number;
  /** `sending` until the hub has it, then `done`; `back` once it is undone, until the board says the line again. */
  state: 'sending' | 'done' | 'undoing' | 'back';
  /** What undoes it; null when somebody else had just done it. */
  undo: string | null;
}

export interface TodayNow {
  /** The line hidden last, while "Undo" stands: the hub does not know of it yet. */
  hidden: TodayHidden | null;
  /** The lines finished there a moment ago. */
  done: readonly TodayDone[];
  /** Why the last press on a line changed nothing, for some seconds. */
  error: unknown;
}

/** The board that Today stands on, whoever has it. */
export interface BoardBehind {
  get(): BoardResponse | null;
  /** Shows the board so from here on, until the hub's next answer. */
  show(board: BoardResponse): void;
  refresh(): Promise<void>;
}

/** Whether the line is the one that was hidden last. */
export const isHidden = (hidden: TodayHidden | null, line: LineName): boolean => (hidden?.kind === 'line' || hidden?.kind === 'later') && sameLine(hidden, line);

/** The board's lines, with each finished one as it stood and where it stood, whatever its tile says since. */
export function withFinished(lines: readonly NowLine[], finished: readonly TodayDone[]): NowLine[] {
  const all = lines.map((line) => finished.find((one) => sameLine(one.line, line))?.line ?? line);
  for (const { line, at } of [...finished].sort((a, b) => a.at - b.at)) if (!all.includes(line)) all.splice(at, 0, line);
  // A tile that says one thing twice says it once.
  return all.filter((line, i) => all.findIndex((other) => sameLine(other, line)) === i);
}

const NOTHING: TodayNow = { hidden: null, done: [], error: null };

/** The board without the line that is hidden, as the hub has it once it knows. */
function without(board: BoardResponse, hidden: TodayHidden): BoardResponse {
  switch (hidden.kind) {
    case 'note':
      return { ...board, nowNote: null };
    case 'placed':
      return { ...board, board: { ...board.board, now: board.board.now.filter((entry) => entry.widget !== hidden.widget) } };
    case 'line':
    case 'later': {
      const put = hidden.kind === 'later' ? { later: hidden.until } : { dismissed: true as const };
      return { ...board, nowLines: board.nowLines.map((line) => (sameLine(line, hidden) ? { ...line, ...put } : line)) };
    }
  }
}

/** Tells the hub, with `by`: as every call goes, or as the page goes away. */
function tell(hidden: TodayHidden, by: typeof askLeaving): Promise<unknown> {
  switch (hidden.kind) {
    case 'note':
      return by('DELETE /api/now-note');
    case 'placed':
      return by('DELETE /api/now/{tile}', { tile: hidden.widget });
    case 'line':
      return by('POST /api/now-lines/dismiss', { body: { widget: hidden.widget, text: hidden.text } });
    case 'later':
      return by('POST /api/now-lines/later', { body: { widget: hidden.widget, text: hidden.text } });
  }
}

export class Today {
  #now: TodayNow = NOTHING;
  readonly #hearers = new Set<() => void>();
  readonly #board: BoardBehind;
  #hideTimer: number | undefined;
  #errorTimer: number | undefined;
  #linesSoon: number | undefined;
  /** When each finished line leaves Today. */
  readonly #doneTimers = new Map<string, number>();
  /** The person is on "Undo", or at the keyboard in Today. */
  #held = false;

  constructor(board: BoardBehind) {
    this.#board = board;
    hear<{ name: string }>('data', ({ name }) => this.#linesFollow(name));
    hear<{ ref: string }>('shared-data', ({ ref }) => this.#linesFollow(ref));
    whenSignedOut(() => {
      window.clearTimeout(this.#hideTimer);
      this.#forget();
      this.#set(NOTHING);
    });
  }

  readonly get = (): TodayNow => this.#now;

  readonly subscribe = (hearer: () => void): (() => void) => {
    this.#hearers.add(hearer);
    return () => this.#hearers.delete(hearer);
  };

  #set(change: Partial<TodayNow>): void {
    this.#now = { ...this.#now, ...change };
    for (const hearer of [...this.#hearers]) hearer();
  }

  /** From here on the hub also learns of a hidden line when the page goes out of sight. */
  start(): void {
    document.addEventListener('visibilitychange', this.#onVisibility);
  }

  stop(): void {
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#settle(true);
    this.#forget();
    this.#set(NOTHING);
  }

  readonly #onVisibility = (): void => {
    if (document.visibilityState !== 'visible') this.#settle(true);
  };

  /** The person's next midnight is past: until when "Tomorrow" would put a line off is the hub's to say anew. */
  anew(): void {
    void this.#board.refresh();
  }

  // --- hiding a line ---------------------------------------------------------------------

  /**
   * Hides a line. The board leaves it out at once and offers "Undo" for UNDO_MS; only then is the hub told, as
   * neither a placed entry nor the assistant's note could be put back there as it was. One hidden before it is told
   * now, and so is this one when the page goes out of sight.
   */
  hide(hidden: TodayHidden): void {
    this.#settle();
    this.#set({ hidden, error: null });
    this.#hideTimer = window.setTimeout(() => this.#settle(), UNDO_MS);
  }

  /** The line hidden last stands in Today again. */
  undoHide(): void {
    window.clearTimeout(this.#hideTimer);
    this.#set({ hidden: null });
  }

  /** "Undo" waits while the person is on it (`true`), and goes a while after they left it. */
  hold(held: boolean): void {
    this.#held = held;
    for (const { line } of this.#now.done) this.#leaveLater(line);
    if (!this.#now.hidden) return;
    window.clearTimeout(this.#hideTimer);
    if (!held) this.#hideTimer = window.setTimeout(() => this.#settle(), UNDO_MS);
  }

  /** The hub learns of the line hidden last; `leaving`: in a request that outlives the page. */
  #settle(leaving = false): void {
    window.clearTimeout(this.#hideTimer);
    const { hidden } = this.#now;
    if (!hidden) return;
    this.#set({ hidden: null });
    const board = this.#board.get();
    // The assistant wrote another note meanwhile: that one stays.
    if (hidden.kind === 'note' && board?.nowNote && board.nowNote.at !== hidden.at) return;
    // The board leaves the line out by itself from here on, until the hub's answer does.
    if (board) this.#board.show(without(board, hidden));
    if (leaving) return void tell(hidden, askLeaving);
    void tell(hidden, ask)
      .catch(() => {})
      .finally(() => void this.#board.refresh());
  }

  // --- finishing a line ------------------------------------------------------------------
  // The hub makes the change at once, so that everyone who sees the tile sees it; "Undo" asks it to take the change
  // back.

  #setDone(line: NowLine, change: Partial<Pick<TodayDone, 'state' | 'undo'>> | null): void {
    const others = (one: TodayDone) => !sameLine(one.line, line);
    const { done } = this.#now;
    this.#set({ done: change ? done.map((one) => (others(one) ? one : { ...one, ...change })) : done.filter(others) });
  }

  /** The finished line leaves in a while; not while the person is on "Undo", nor before the hub answered. */
  #leaveLater(line: NowLine): void {
    const key = `${line.widget} ${line.text}`;
    window.clearTimeout(this.#doneTimers.get(key));
    this.#doneTimers.delete(key);
    const one = this.#now.done.find((each) => sameLine(each.line, line));
    if (!one || one.state === 'sending' || one.state === 'undoing' || (this.#held && one.state === 'done')) return;
    this.#doneTimers.set(
      key,
      window.setTimeout(() => {
        this.#doneTimers.delete(key);
        this.#setDone(line, null);
      }, UNDO_MS),
    );
  }

  #forget(): void {
    for (const timer of this.#doneTimers.values()) window.clearTimeout(timer);
    this.#doneTimers.clear();
    window.clearTimeout(this.#errorTimer);
    window.clearTimeout(this.#linesSoon);
  }

  #failed(error: unknown): void {
    window.clearTimeout(this.#errorTimer);
    this.#set({ error });
    this.#errorTimer = window.setTimeout(() => this.#set({ error: null }), UNDO_MS);
  }

  /** The person finishes a line: the hub changes the tile as the tile's line says. */
  async finish(line: NowLine): Promise<void> {
    const { done } = this.#now;
    if (done.some((one) => sameLine(one.line, line) && one.state !== 'back')) return;
    const at = withFinished(this.#board.get()?.nowLines ?? [], done).findIndex((one) => sameLine(one, line));
    this.#set({ error: null, done: [...done.filter((one) => !sameLine(one.line, line)), { line, at: Math.max(0, at), state: 'sending', undo: null }] });
    try {
      const { undo } = await ask('POST /api/now-lines/done', { body: { widget: line.widget, text: line.text } });
      this.#setDone(line, { state: 'done', undo });
      this.#leaveLater(line);
    } catch (error) {
      this.#setDone(line, null);
      this.#failed(error);
      void this.#board.refresh();
    }
  }

  /** Takes back what finishing the line changed in its tile, and nothing else. */
  async unfinish(line: NowLine): Promise<void> {
    const one = this.#now.done.find((each) => sameLine(each.line, line));
    if (one?.state !== 'done' || one.undo === null) return;
    this.#setDone(line, { state: 'undoing' });
    this.#leaveLater(line);
    try {
      await ask('POST /api/now-lines/undo', { body: { undo: one.undo } });
      // The tile says the line again by itself, a moment later where its page runs: until then it stands here.
      this.#setDone(line, { state: 'back', undo: null });
      this.#leaveLater(line);
    } catch (error) {
      this.#setDone(line, null);
      this.#failed(error);
    }
    void this.#board.refresh();
  }

  /** The tile's data changed: which of its lines are done is the hub's to say. */
  #linesFollow(tile: string): void {
    if (!this.#board.get()?.nowLines.some((line) => line.widget === tile && line.done)) return;
    window.clearTimeout(this.#linesSoon);
    this.#linesSoon = window.setTimeout(() => void this.#board.refresh(), LINES_FOLLOW_MS);
  }
}

export const useTodayNow = ({ subscribe, get }: Today): TodayNow => useSyncExternalStore(subscribe, get);

/** The lines the person hid or finished there a moment ago, which the board still says: the rest of the page leaves them out too. */
export function useLinesAway(today: Today): readonly { line: LineName }[] {
  const { hidden, done } = useTodayNow(today);
  return useMemo(() => [...done, ...(hidden?.kind === 'line' || hidden?.kind === 'later' ? [{ line: hidden }] : [])], [hidden, done]);
}
