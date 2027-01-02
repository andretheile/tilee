// What a tile's page and the board say to each other: the messages of the tile base (crates/document/src/sdk/widget-sdk.js).

import type { FrameFont } from '../parts/font-store.ts';
import type { PeopleState, QueryAnswer, QueryParam, TileMark, TileWriter } from '../server/index.ts';
import type { FrameAsks, ThemeTokens, TileAskRequest } from '../shared/index.ts';

/**
 * How the actions of a tile stand for the person looking: they work (`ready`); wait for their yes (`waiting`); are switched
 * off (`off`); or cannot be done now, as the workspace is not there (`away`).
 */
export type ActionsState = 'ready' | 'waiting' | 'off' | 'away';

/**
 * Messages from a widget frame to the shell. `base` is the
 * `updatedAt` a write of `board.update` was based on, null for "nothing stored"; `board.setData`
 * sends none and replaces whatever is there. `after` names the write (its `id`) whose data this one
 * was made of while that had no answer yet: this one goes on top of it, or in its place while it waits.
 */
export type WidgetToShellMessage =
  | { type: 'board:ready' }
  | { type: 'board:set-data'; id: number | string; data: unknown; base?: string | null; after?: number | string }
  | { type: 'board:error'; message: string; stack?: string }
  | { type: 'board:open-link'; url: string }
  /** A press on a free spot of the tile's cover: the board opens the tile, when a person pressed it. */
  | { type: 'board:open' }
  /** A file is dragged over the tile, which takes none itself: the board lays its own drop field over the tile. */
  | { type: 'board:file-drag' }
  /**
   * Whether the tile's page says it has nothing to show (`is-empty` on its body): once after its first
   * data was handled, then at every change. The board shows such a tile collapsed, unless the person chose.
   */
  | { type: 'board:empty'; empty: boolean }
  /**
   * Where on its cover the tile's page draws something, in the frame's CSS pixels (`0 ≤ top ≤ bottom ≤
   * 4000`), and whether drawn content runs below the frame (`more`): the SDK's measure, sent at every
   * change from a cover, and from an open tile whose `board:init` said `fit` (the page of a public
   * link). On a phone the board shows only that band of the frame, whose size never
   * depends on it; a page that lies shows less of itself, or blank parts of itself, nothing else. `cut`:
   * in a frame of one line the page has no form that fits it, and the board says words of its own there.
   */
  | { type: 'board:extent'; top: number; bottom: number; more: boolean; cut?: boolean }
  /** One of the widget's named queries; `params` is null when they were not plain values. */
  | { type: 'board:query'; id: number | string; name: string; params: QueryParam[] | null }
  /** `board.run`: one of the tile's actions, with its values by name; `input` is null when they were not plain values. */
  | { type: 'board:run'; id: number | string; name: string; input: Record<string, QueryParam> | null }
  /** `board.start`: the tile's own refresh (`refresh`) or one of its jobs (`job:<name>`), right after the person's press in it. */
  | { type: 'board:start'; id: number | string; what: string }
  /**
   * The person's own mark under `key`, set to `value` or cleared; or,
   * `all`, every mark of the key (its owner only). `keys` clears several at once, as one change. Taken
   * only shortly after the person's own press or key while this frame has the keyboard.
   */
  | { type: 'board:mark'; id: number | string; key: string; keys?: string[]; value?: unknown; clear?: 'mine' | 'all' }
  /**
   * One of the board's own keys, pressed while the keyboard was in the tile and not used by the tile:
   * these two names and no other, never a key of what is typed there.
   */
  | { type: 'board:key'; key: 'Escape' | 'Meta+K' }
  /** The tile's lines for Now (`board.setNow`), as it sent them; the page checks them (nowLinesOf). */
  | { type: 'board:now'; id: number | string; lines: unknown }
  /**
   * `board.ask`: the tile wants to ask its people something. The page opens its own window with it, filled
   * in, only shortly after the person's own press or key while this frame has the keyboard; `request` is
   * null when it was none. Nobody is asked by this.
   */
  | { type: 'board:ask'; id: number | string; request: TileAskRequest | null }
  /**
   * `board.openGraph`: the page shows the notes in the tile's data in its own graph, in the tile's place,
   * with `note` in the middle or all of them; only where its `board:init` said `graph`, and shortly after
   * the person's own press or key while this frame has the keyboard.
   */
  | { type: 'board:graph'; id: number | string; note: string | null };

/**
 * What the widget is told about who changed its data last: `by`, and `byMe`,
 * whether that was the person looking. Never who is looking.
 */
export interface WidgetDataState {
  data: unknown;
  updatedAt: string | null;
  by: TileWriter | null;
  byMe: boolean;
}

/**
 * Messages from the shell to a widget frame. A write refused because the data
 * changed meanwhile comes back with `code: 'changed'` and the current data, for `board.update` to
 * try again on.
 */
export type ShellToWidgetMessage =
  /**
   * `people` only where the tile knows its people and the person
   * looking is one of them; every other frame's `board:init` has none. `asks` only on a board of the
   * person's: a page, a public link and a preview have none. `look`: the CSS of the board's look for its
   * tiles (looks.ts), empty for a style without one; apart from `theme`, which the tile's own code
   * reads. `fit`: the page shows this open tile as high as what it draws, so the SDK says that
   * (`board:extent`) as it does of a cover. `graph`: the page shows the tile's notes in its own graph
   * when the tile asks for it (`board:graph`). `actions` and `starts` (what `board.start` takes) only on
   * the board of the tile's owner, where it has such.
   */
  | ({ type: 'board:init'; name: string; theme: ThemeTokens; look: string; readOnly: boolean; people?: PeopleState; asks?: FrameAsks; fit?: true; graph?: true; actions?: ActionsState; starts?: readonly string[] } & WidgetDataState)
  /**
   * `again`: the same data once more, sent to a frame that was given an
   * answer with `stale: true` once its workspace may answer anew, so that its `onData` handlers run and
   * it asks again; the SDK changes nothing of what it holds for it.
   */
  | ({ type: 'board:data'; again?: true } & WidgetDataState)
  | { type: 'board:theme'; theme: ThemeTokens; look: string }
  /**
   * The font files of the board's look as bytes. A tile's policy lets it load none
   * (`font-src data:`); a font made of bytes needs no address. Only for a look that brings fonts.
   */
  | { type: 'board:fonts'; fonts: readonly FrameFont[] }
  // `no_gesture`: the write came while the user had not just acted in the widget's frame.
  | ({ type: 'board:set-data-result'; id: number | string; ok: boolean; error?: string; code?: 'changed' | 'no_gesture' } & Partial<WidgetDataState>)
  /**
   * The write `id` waits because the hub cannot be reached (`waiting`), or is sent again now: the SDK
   * gives up on an answer only while it does not wait. A hub that is only slow is never "waiting".
   */
  | { type: 'board:set-data-waits'; id: number | string; waiting: boolean }
  /** The answer to board:query, or why there is none. */
  | { type: 'board:query-result'; id: number | string; ok: true; result: QueryAnswer }
  | { type: 'board:query-result'; id: number | string; ok: false; error: string; code: string }
  /** How its actions stand now, to a frame that was given `actions` in its `board:init`. */
  | { type: 'board:actions'; actions: ActionsState }
  /** The action `id` only looks something up, and waits until the person looks at the tile (`waiting`), or is done now. */
  | { type: 'board:run-waits'; id: number | string; waiting: boolean }
  /** The answer to board:run: what the tile's script printed, or why nothing was done or came of it. */
  | { type: 'board:run-result'; id: number | string; ok: true; answer: unknown }
  | { type: 'board:run-result'; id: number | string; ok: false; error: string; code: string }
  /** The answer to board:start: it goes on, or the page's window that starts it is open; or why not. */
  | { type: 'board:start-result'; id: number | string; ok: true }
  | { type: 'board:start-result'; id: number | string; ok: false; error: string; code: string }
  /**
   * The people and marks anew, to a frame that was given `people` in its
   * `board:init`; null once the tile no longer knows its people here.
   */
  | { type: 'board:people'; people: PeopleState | null }
  /** One key's marks as they are now, to a frame that was given `people`. */
  | { type: 'board:marks'; key: string; marks: TileMark[] }
  /**
   * The answer to board:mark: `marks` are the key's marks after it, and for a clear of several keys
   * `keys` holds each one's; `code` says why not (`no_press`, `too_fast`, `unnamed`, …).
   */
  | { type: 'board:mark-result'; id: number | string; ok: true; marks: TileMark[]; keys?: Record<string, TileMark[]> }
  | { type: 'board:mark-result'; id: number | string; ok: false; error: string; code: string }
  /**
   * The answer to board:now: taken, or left where the board takes no lines (a page, a public link,
   * a preview); refused only when they are not lines (`invalid_lines`).
   */
  | { type: 'board:now-result'; id: number | string; ok: true }
  | { type: 'board:now-result'; id: number | string; ok: false; error: string; code: string }
  /** The tile's open questions as they are now, to a frame that was given `asks` in its `board:init`. */
  | { type: 'board:asks'; asks: FrameAsks }
  /** The person pressed "Open note" in the page's graph: the tile is shown again, and goes to that note. */
  | { type: 'board:open-note'; note: string }
  /** The answer to board:graph: it is open, or why it is not (`no_press`, `not_here`). */
  | { type: 'board:graph-result'; id: number | string; ok: true }
  | { type: 'board:graph-result'; id: number | string; ok: false; error: string; code: string }
  /** The answer to board:ask: the window is open, or why it is not (`no_press`, `not_here`, `invalid_ask`). */
  | { type: 'board:ask-result'; id: number | string; ok: true }
  | { type: 'board:ask-result'; id: number | string; ok: false; error: string; code: string };
