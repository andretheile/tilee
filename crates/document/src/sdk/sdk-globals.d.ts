// Types for checking widget-sdk.js (tsconfig.json beside it). Nothing is built from it.

type BoardThemeTokens = import('../../../../shell/src/shared/theme.ts').ThemeTokens;

interface BoardSdkConfig {
  name: string;
  shellOrigin: string;
  theme: import('../../../../shell/src/shared/theme.ts').ThemeTokenSet;
  pictures?: Record<string, string>;
  /** The CSS of the board's look for its tiles (shared/looks.ts); absent where the style has none. */
  look?: string;
  /** The page's language, from the frame's address; absent where the address names none. */
  lang?: 'en' | 'de';
}

/** Who changed the data last. */
interface BoardBy {
  readonly id: string;
  readonly name: string;
}

/** A person of a tile that knows its people: only those who said yes. */
interface BoardPerson {
  readonly id: string;
  readonly name: string;
  /** Present on the tile's owner. */
  readonly owner?: true;
}

/** One mark: whose, what and when; the hub vouches for `by`. */
interface BoardMark {
  readonly by: BoardBy;
  readonly value: unknown;
  readonly at: string;
}

/** `ready`; `waiting` for the owner's yes, which the board asks for; switched `off`; or `away`, as the workspace is not there now. */
type BoardActions = import('../../../../shell/src/tile/frame-messages.ts').ActionsState;

/** An open question of the tile to its people: numbers, and names only of those who show theirs in it. */
type BoardAsk = import('../../../../shell/src/rules/ask.ts').TileAsk;

// The base's classes (BASE_CSS): t-figure, t-lead, t-muted, t-label, t-row, t-chip (with t-warn, t-urgent), t-now, t-check, t-meter, t-button,
// t-primary, t-field, t-fade, t-empty, t-blank, t-cover, t-detail; for an opened tile with pages t-app, t-menu, t-tabs, t-switch, t-popup (with t-danger), t-dialog, t-actions; the size --t-top, the body's padding-top; on <body>, is-empty (nothing to show) and t-fill (on a phone the board shows the whole cover, not only the band watchExtent measures).
interface BoardSdk {
  readonly name: string;
  /** The language of the page the tile is on; fixed for the frame's life. */
  readonly lang: 'en' | 'de';
  /** The page's locale, such as `de-AT`, for `Intl.*(board.locale)`. */
  readonly locale: string;
  readonly data: unknown;
  readonly readOnly: boolean;
  readonly by: BoardBy | null;
  readonly byMe: boolean;
  readonly theme: BoardThemeTokens;
  /** The people who said yes; null where the tile does not know its people. */
  readonly people: readonly BoardPerson[] | null;
  /** The person looking, when they are one of `people`; null otherwise. */
  readonly me: BoardPerson | null;
  /** Every key's marks; null where the tile does not know its people. */
  readonly marks: Readonly<Record<string, readonly BoardMark[]>> | null;
  onData(fn: (data: unknown) => void): () => void;
  setData(value: unknown): Promise<void>;
  /**
   * Stores what `fn` makes of the current data. Several at once keep their order. While the hub cannot
   * be reached the promise stays open: the page keeps the change and stores it once the hub is back.
   */
  update(fn: (data: unknown) => unknown): Promise<unknown>;
  onTheme(fn: (theme: BoardThemeTokens) => void): () => void;
  query(name: string, params?: unknown[]): Promise<BoardQueryAnswer>;
  /** How the actions of widget.json stand for the person looking; null where there are none to press: for everyone but the owner, and on a page or a link. */
  readonly actions: BoardActions | null;
  onActions(fn: (actions: BoardActions | null) => void): () => void;
  /**
   * Has an action of widget.json done and resolves with what the tile's script printed. One that changes something goes on
   * only right after the person's own press on this tile; one that reads waits while nobody looks at the tile.
   */
  run(name: string, input?: Record<string, unknown>): Promise<any>;
  /** Whether a button of the tile may start this here: `refresh`, or `job:<name>`. */
  canStart(what: string): boolean;
  /** Runs the tile's refresh, or opens the board's window that starts the job, right after the person's own press on this tile. */
  start(what: string): Promise<void>;
  /** Sealed address of a picture kept for this widget, or null. */
  picture(key: string): string | null;
  /**
   * Fills a list on the cover with as many rows as the tile has room for, at least one, and again when
   * the tile's size changes. Each row is made once, by `row`; `left` hears how many items are left out.
   */
  fitRows<T>(list: Element, items: readonly T[], row: (item: T, index: number) => Element, left?: (n: number) => void): void;
  onPeople(fn: (people: readonly BoardPerson[] | null) => void): () => void;
  onMarks(fn: (marks: Readonly<Record<string, readonly BoardMark[]>> | null, key: string | null) => void): () => void;
  setMark(key: string, value?: unknown): Promise<readonly BoardMark[]>;
  clearMark(key: string | string[]): Promise<readonly BoardMark[] | Readonly<Record<string, readonly BoardMark[]>>>;
  clearMarks(key: string | string[]): Promise<readonly BoardMark[] | Readonly<Record<string, readonly BoardMark[]>>>;
  /** The tile's open questions that concern the person looking; null off a person's own board. */
  readonly asks: readonly BoardAsk[] | null;
  /** Whether the person looking may ask the others about this tile here. */
  readonly canAsk: boolean;
  onAsks(fn: (asks: readonly BoardAsk[] | null) => void): () => void;
  /** Opens the board's window "Ask the others", filled in, right after the person's own press on this tile. */
  ask(request: { text: string; answers?: string[]; need?: number | 'all'; until?: string | Date; change?: unknown }): Promise<unknown>;
  /** Whether the board shows the notes of this tile in its own graph here: the opened tile, on its owner's board. */
  readonly canOpenGraph: boolean;
  /**
   * Shows that graph in the tile's place, right after the person's own press on this tile: the data's
   * `notes` (`[{ id, title, text }]`), linked by `[[Title]]`, with what the person's assistants know.
   */
  openGraph(id?: string | null): Promise<void>;
  /** The person pressed "Open this note" in that graph: the tile is shown again, and goes to the note. */
  onOpenNote(fn: (id: string) => void): () => void;
  /** The tile's lines for Now: at most 3, each shown while its window is open. Replaces the earlier ones. */
  setNow(lines: readonly BoardNowLine[]): Promise<void>;
  // From here to `notice`: only in a document that names a part for pages, menus or windows (PARTS in sdk.rs).
  /** Where the person is in the opened tile: a path such as `body/trends`, as `data-page` says it. Null at rest, and in a tile without a menu or tabs until it goes somewhere. */
  readonly page: string | null;
  /** Goes to a page; one with others below it in the menu or the tabs leads to the one last seen there, else to the first. */
  go(page: string): void;
  /** Calls `fn` with the page now and after every change, once its parts are shown: a chart can measure its box then. */
  onPage(fn: (page: string) => void): () => void;
  /** A short word at the foot of the opened tile for a few seconds, with one thing to do about it. */
  notice(text: string, action?: { label: string; run: () => void }): void;
}

/**
 * One line for Now: plain text of at most 80 characters; `from` left out is "from now on". `due`, the
 * day its matter is due ('2026-12-24', or a Date for the viewer's day), brings it to the top of Today
 * on that day and above that once the day is past. `done` says which change to the tile's own data
 * finishes it, and gives the line a tick in Today.
 */
interface BoardNowLine {
  text: string;
  from?: string | Date;
  until: string | Date;
  due?: string | Date;
  done?: BoardNowDone;
}

/**
 * How a line of Today is done: one item of a list at the top of the tile's data, by its `id`, and the
 * values it gets (`set`), or the entry a list inside it gets (`add`; `once`: the value no other entry
 * has). At most five values: texts, numbers, true, false or null; the text '$today' is the day of
 * whoever presses.
 */
interface BoardNowDone {
  list: string;
  id: string | number;
  set?: Record<string, string | number | boolean | null>;
  add?: Record<string, Record<string, string | number | boolean | null>>;
  once?: string;
}

/** What board.query resolves with. */
interface BoardQueryAnswer {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  more: boolean;
  asOf: string;
  /** Left out for everyone but the owner where the workspace sleeps: read it as false then. */
  stale?: boolean;
}

declare const __BOARD_SDK_CONFIG__: BoardSdkConfig;
