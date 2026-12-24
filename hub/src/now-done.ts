// Finishing a line of Today, without opening its tile: "Done", its "Undo", and "Tomorrow".
//
//   POST /api/now-lines/done   { widget, text }   makes the change the line's `done` describes
//   POST /api/now-lines/undo   { undo }           takes exactly that change back, for some minutes
//   POST /api/now-lines/later  { widget, text }   puts the line off until the person's next midnight
//
// The page names a line, and nothing else. What is written comes from what the hub stored for that line
// (now.ts), was checked when it came in (nowLinesOf), and goes into the data of the tile that said it,
// whoever made that tile: the form has no room for another tile, a person or a path. The write itself is
// the person's own (item-write.ts), with the right they have at that moment.
//
// What "Undo" needs stays in the hub's memory: a restart, or the time, ends it, and then the tile's own
// history is the way back.

import { randomBytes } from 'node:crypto';
import type { MadeChange } from '@tilee/rules/item-change';
import { localDate } from '@tilee/rules/wall-clock';
import { tileIn } from './account-ids.ts';
import type { HubContext } from './context.ts';
import { changeItem, takeBackItem, type ItemTile, type ItemWriter, type NotChanged } from './item-write.ts';
import { boardNowLines, isShown, timeZoneOf } from './now.ts';
import { sharedWidget } from './shares.ts';
import { type NowLine, type NowLineInput, type PinnedEntry, type ShareAccess } from './shared/types.ts';

/** How long a line finished from Today can be taken back: longer than the page offers it. */
const UNDO_MS = 10 * 60_000;
/** Kept per person, and in all; the oldest go first. */
const UNDO_PER_PERSON = 50;
const UNDO_IN_ALL = 10_000;

interface Finished {
  person: string;
  tile: ItemTile;
  made: MadeChange;
  /** What the tile's page said for the person, by the tile's name on their board, and its place there; null for a script's line. */
  said: { widget: string; line: NowLineInput; at: number } | null;
  until: number;
}

/** What people finished from Today a moment ago. */
export class FinishedLines {
  readonly #kept = new Map<string, Finished>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  keep(person: string, tile: ItemTile, made: MadeChange, said: Finished['said']): string {
    const now = this.#now();
    for (const [id, one] of this.#kept) if (one.until <= now) this.#kept.delete(id);
    const own = [...this.#kept].filter(([, one]) => one.person === person);
    for (const [id] of own.slice(0, Math.max(0, own.length - UNDO_PER_PERSON + 1))) this.#kept.delete(id);
    for (const id of this.#kept.keys()) {
      if (this.#kept.size < UNDO_IN_ALL) break;
      this.#kept.delete(id);
    }
    const id = randomBytes(12).toString('base64url');
    this.#kept.set(id, { person, tile, made, said, until: now + UNDO_MS });
    return id;
  }

  /** What the person finished under this id; null for anybody else, and once its time is over. */
  get(person: string, id: string): Finished | null {
    const one = this.#kept.get(id);
    return one && one.person === person && one.until > this.#now() ? one : null;
  }

  drop(id: string): void {
    this.#kept.delete(id);
  }
}

const tileOf = (ctx: HubContext, user: string, widget: string): ItemTile => {
  const ref = tileIn(ctx.server?.db, widget);
  return ref ? { owner: ref.owner, widget: ref.name } : { owner: user, widget };
};

/** A line as its tile said it, without what the board knows of it. */
const inputOf = ({ text, from, until, due, done }: NowLine): NowLineInput => ({ text, until, ...(from ? { from } : {}), ...(due ? { due } : {}), ...(done ? { done } : {}) });

/** The lines of one tile as its person sees them in Today; none when the tile is not theirs to see. */
async function linesOf(ctx: HubContext, user: string, widget: string): Promise<NowLine[]> {
  const ref = tileIn(ctx.server?.db, widget);
  let access: ShareAccess | null;
  if (ref) access = ref.owner === user ? null : ((await sharedWidget(ctx, user, ref.owner, ref.name))?.access ?? null);
  else access = (await ctx.boards.widgetExists(user, widget)) ? 'edit' : null;
  const lines = await boardNowLines(ctx, user, await ctx.store.today(user), [{ widget } as PinnedEntry], () => access, false);
  const now = ctx.nowLines.time();
  return lines.filter((line) => isShown(line, now));
}

/** Why not, for whoever pressed: whose storage is full makes a difference to them. */
const told = (reason: NotChanged, person: string, tile: ItemTile): NotChanged | 'owner_full' => (reason === 'full' && tile.owner !== person ? 'owner_full' : reason);

export type FinishOutcome = { ok: true; undo: string | null } | { ok: false; reason: NotChanged | 'owner_full' | 'no_line' };

/** The person finishes the line of `widget` that reads `text`. */
export async function finishLine(ctx: HubContext, who: ItemWriter, widget: string, text: string): Promise<FinishOutcome> {
  const lines = (await linesOf(ctx, who.person, widget)).filter((line) => line.text === text);
  // Two lines may read the same (two tasks of one name): the first that is still open.
  const line = lines.find((one) => one.tick === 'open') ?? lines.find((one) => one.done);
  if (!line?.done) return { ok: false, reason: 'no_line' };
  const tile = tileOf(ctx, who.person, widget);
  // As it stands before the change: the tile's page takes the line away as soon as it hears of it.
  const own = ctx.nowLines.list(await ctx.store.today(who.person), [widget]);
  const at = own.findIndex((one) => one.text === text);
  const said = at === -1 ? null : { widget, line: inputOf(own[at]!), at };
  const written = await changeItem(ctx, who, tile, line.done, { words: { $today: localDate(ctx.nowLines.time(), timeZoneOf(ctx, who.person)) } });
  // Somebody else pressed at the same moment: it is done, and theirs to undo.
  if (!written.ok) return written.reason === 'made' ? { ok: true, undo: null } : { ok: false, reason: told(written.reason, who.person, tile) };
  return { ok: true, undo: ctx.finishedLines.keep(who.person, tile, written.made, said) };
}

/** Takes back what the person finished under `id`: only the values it changed. */
export async function unfinishLine(ctx: HubContext, who: ItemWriter, id: string): Promise<{ ok: true } | { ok: false; reason: NotChanged | 'owner_full' | 'not_kept' }> {
  const kept = ctx.finishedLines.get(who.person, id);
  if (!kept) return { ok: false, reason: 'not_kept' };
  const written = await takeBackItem(ctx, who, kept.tile, kept.made);
  if (!written.ok) return { ok: false, reason: told(written.reason, who.person, kept.tile) };
  ctx.finishedLines.drop(id);
  // Its page took the line away when it was done, and says it again when it hears of this: here it is back at once.
  if (kept.said) await ctx.nowLines.putBack(who.person, kept.said.widget, kept.said.line, kept.said.at);
  return { ok: true };
}

/** Puts the line off until the person's next midnight, where something of it is left to show then. */
export async function putLineOff(ctx: HubContext, user: string, widget: string, text: string): Promise<{ until: string } | 'no_line' | 'last_day'> {
  const lines = (await linesOf(ctx, user, widget)).filter((line) => line.text === text);
  if (lines.length === 0) return 'no_line';
  const until = lines.find((line) => line.tomorrow !== undefined)?.tomorrow;
  if (until === undefined) return 'last_day';
  const tile = tileOf(ctx, user, widget);
  // The page's line and the script's with that text alike, as when the person hides one.
  await ctx.nowLines.putOff(user, widget, text, until);
  await ctx.tileLines.putOff(tile.owner, tile.widget, user, text, until);
  if (ctx.server) {
    const own = await ctx.server.accountRecords.of(user);
    ctx.server.fits.putOff(own, widget, text, until);
    await own.saved();
  }
  return { until };
}
