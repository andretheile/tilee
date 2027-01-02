// What the page and one tile's frame talk about: what the page shows the frame with (FrameProps), and what each of the
// page's answers works with (FrameTalk). The answers are in frame-answers.ts.

import type { FrameAsks, ThemeTokens, TileAskRequest } from '../shared/index.ts';
import type { WidgetManifest } from '../server/index.ts';
import type { DataEntry, DataSource, WriteHow } from './data-source.ts';
import type { ActionsState, ShellToWidgetMessage, WidgetDataState, WidgetToShellMessage } from './frame-messages.ts';

type TileView = 'cover' | 'open';

/** What the page shows a tile's frame with. */
export interface FrameProps {
  /** The widget's name, as the SDK reports it in `board.name`. */
  name: string;
  /** Where its data lives in `source`: the name, or `@owner/name` for someone else's widget. */
  dataKey: string;
  url: string;
  /**
   * The view the tile is shown in: `cover` at rest among other tiles, `open` when it is the one tile
   * shown. Told in the address (`#view=`, frameAddress), which the tile base reads before the first
   * paint. Fixed for the frame's life.
   */
  view: TileView;
  title: string;
  tokens: ThemeTokens;
  source: DataSource;
  /**
   * Stores new data, on top of `base` when board.update sent one; `how` says which earlier write of
   * this frame it holds too, and hears whether it waits for the hub. Null when the widget is
   * read-only here.
   */
  write: ((data: unknown, base?: string | null, how?: WriteHow) => Promise<string>) | null;
  /**
   * Who is looking, to tell the widget whether the last change was theirs (`byMe`). The widget is
   * never told who it is, unless the tile knows its people (`people`). Null for
   * somebody who is not signed in.
   */
  viewer?: string | null;
  /**
   * The tile knows its people here and the person looking has answered the step that asks them, so
   * the frame is given its people and who is looking, and may ask for marks. Only the board's own
   * tiles, references and "Shared with me" ever set it; a page, a public link and a preview never do.
   * Fixed for the frame's life.
   */
  people?: boolean;
  /**
   * The tile's open questions to its people, as its page is told them. Only the board's own tiles,
   * references and "Shared with me" ever have them; a page, a public link and a preview never do.
   */
  asks?: FrameAsks;
  /**
   * Opens the page's window "Ask the others" with what the tile filled in; it asks nobody by itself.
   * `offered`: the page could not tell the person's press in the tile from the one that opened it, so
   * the tile only gets a line above it, and the person's press on that line opens the window.
   */
  onAsk?: (request: TileAskRequest, offered: boolean) => void;
  /**
   * Shows the notes in the tile's data in the page's graph, in the tile's place, with this note in the
   * middle or all of them. Only the opened tile of the board's owner has it. Whether there is one is fixed
   * for the frame's life.
   */
  onGraph?: (note: string | null) => void;
  /** What its page may do outside of the tile: only of a tile of the person's own, on their board. */
  does?: FrameDoes;
  /** The note the person chose there: told to the tile once for each such object. */
  openNote?: { id: string } | null;
  /** The page stands in the tile's place: its document stays as it is, out of sight, and nobody gets into it. */
  covered?: boolean;
  /**
   * Whether a write needs the person to have just acted on the page:
   * for someone else's widget that the person may edit, which could otherwise write by itself
   * and learn from `by` who is looking. Never for the owner's own widgets, on their board or in
   * local mode. Fixed for the frame's life.
   */
  writesNeedGesture: boolean;
  onFault: (message: string) => void;
  onRuntimeError: (message: string, stack: string) => void;
  /**
   * Another account's widget: a shared one, one placed on the board with "Put on my board", one on a
   * page or a public link. It has the pointer and the keyboard only after a press on its tile that the
   * page itself sees ("Press to use").
   */
  foreign?: boolean;
  /**
   * A cover that a press on a free spot opens (the tile base's `board:open`): the tile's own opener,
   * the same its title has. Taken only from this frame in its cover view, right after a press in it
   * while the pointer is on it (or a tap just was), and for another account's frame only while it is
   * in use: a tile cannot open itself.
   */
  onOpen?: () => void;
  /** What the tile's page says of itself: whether it has nothing to show (`board:empty`), for its collapse. */
  onEmpty?: (empty: boolean) => void;
  /**
   * Where its cover draws something (`board:extent`), for the band a phone shows: only from a frame
   * that was answered, in its cover view, or with `fit`.
   */
  onExtent?: (extent: FrameExtent) => void;
  /** An open tile shown as high as what it draws: its page says that too (`onExtent`). Fixed for the frame's life. */
  fit?: boolean;
  /** A file is dragged over the frame, and the tile takes none itself (`board:file-drag`). */
  onFileDrag?: () => void;
}

/** What the page of a tile of the person's own does at services on the internet (`board.run`) and starts (`board.start`). */
export interface FrameDoes {
  /** The actions of its `widget.json` and how they stand; none without such. */
  actions?: { state: ActionsState; can: NonNullable<WidgetManifest['actions']>['can'] };
  /** Opens the page's window in which the person allows them. */
  onAllow?: () => void;
  /** What a button of the tile may start: `refresh`, and `job:<name>` for each of its jobs. */
  starts: readonly string[];
  /** Runs its refresh, or opens the page's window in which the person starts its jobs. Why it cannot now, else null. */
  onStart: (what: string) => string | null;
}

/** The band of a cover in which something is drawn, in the frame's pixels, and whether more runs below it. */
export interface FrameExtent {
  top: number;
  bottom: number;
  more: boolean;
  /** In a frame of one line: the page has no form that fits it. */
  cut: boolean;
}

/** What the frame is shown with now; the page may change it while the frame lives, unless the field says it is fixed. */
export type FrameNow = FrameProps & {
  /** The person pressed another account's frame into use. */
  inUse: boolean;
};

/** What was fixed when the frame's document was made: a widget never becomes writable after it started, for one. */
export interface FrameTerms {
  readOnly: boolean;
  needsGesture: boolean;
  knowsPeople: boolean;
  hasGraph: boolean;
  foreign: boolean;
  cover: boolean;
  fits: boolean;
}

/** A message of the frame's, by its name. */
export type Said<T extends WidgetToShellMessage['type']> = Extract<WidgetToShellMessage, { type: T }>;

/** One frame, as the page's answers see it. */
export interface FrameTalk {
  terms: FrameTerms;
  /** Its widget and where its data comes from. */
  dataKey: string;
  source: DataSource;
  element: () => HTMLIFrameElement | null;
  now: () => FrameNow;
  /** Sends the frame a message, while it is there. */
  post: (message: ShellToWidgetMessage) => void;
  /** Whether the frame is still there to hear an answer. */
  there: () => boolean;
  /**
   * Who is looking, to tell `byMe`: in a frame that knows its people, the tile's id for the person,
   * as `by` is told there; elsewhere the person's own id.
   */
  who: () => string | null | undefined;
}

/** What the widget is told about its data: the value, its version, who changed it, and whether that was the viewer. */
export function stateOf(entry: DataEntry, viewer: string | null | undefined): WidgetDataState {
  const by = entry.by ?? null;
  return { data: entry.data, updatedAt: entry.updatedAt, by, byMe: Boolean(by && viewer && by.id === viewer) };
}
