import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PeopleState } from '../server/index.ts';
import { MARK_FRAME_BURST, MARK_FRAME_GAP_MS, MARK_FRAME_WINDOW_MS, nowLinesOf, tileLook, type FrameAsks, type QueryAnswer, type ShellToWidgetMessage, type ThemeTokens, type TileAskRequest, type WidgetDataState } from '../shared/index.ts';
import { ChangedError, type DataEntry, type DataSource, type WriteHow } from './data-source.ts';
import { cameInByItself, guardFrame, ownWidgetVerdict, pressedToUse, takeKeyboard, usedAt, type Evidence, type Verdict } from '../focus-guard.ts';
import { useLabelClear } from '../float-clear.ts';
import { frameAddress } from './frame-address.ts';
import { keptSince, useRunsInView } from './frames-in-view.ts';
import { actedIn, keyFrom, openWidgetLink, pressedOn, registerFrame } from './frames.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { lite } from '../lite.ts';
import { sendFonts } from '../looks/fonts.ts';
import { HubError } from '../request.ts';
import { KeyboardIcon } from '../components/icons.tsx';

type TileView = 'cover' | 'open';

interface FrameProps {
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

/** The band of a cover in which something is drawn, in the frame's pixels, and whether more runs below it. */
export interface FrameExtent {
  top: number;
  bottom: number;
  more: boolean;
  /** In a frame of one line: the page has no form that fits it. */
  cut: boolean;
}

// What the shell tells a widget's code is for its developer, the agent, and stays English; what the
// person sees on the tile is the page's own sentence.
// i18n-ignore
const READ_ONLY = 'This widget is read-only here.';

/**
 * What someone else's widget is told when it writes while the person looking at it, who may edit
 * it, has not just acted in it; the person's tile shows it
 * among the widget's errors.
 */
const NO_GESTURE =
  // i18n-ignore
  'The board did not save this change: a widget saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.';

/**
 * What a tile is told when it asks for a mark without the person's own
 * press on its own frame; for its developer, the agent, in English.
 */
// i18n-ignore
const NO_PRESS = 'The board did not set this mark: a mark is set only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.';
// i18n-ignore
const NO_PEOPLE = 'This tile does not know its people here, so it has no marks.';
/** A frame that asks for more than one mark change a second, or three in five seconds. */
// i18n-ignore
const TOO_FAST = 'The board did not set this mark: a tile changes marks at most once a second and three times in five seconds. One press is one change.';

/** What a tile is told when it wants to ask its people without the person's own press on its own frame. */
// i18n-ignore
const NO_PRESS_ASK = 'The board did not open the question: board.ask works only right after the person looking pressed, tapped or typed in this tile. Call it in a click or submit handler.';
// i18n-ignore
const NO_ASK = 'Nobody can be asked from here: only the tile\'s owner and the people who may change it ask, on their own board. board.canAsk says whether.';
// i18n-ignore
const BAD_ASK = 'board.ask takes { text, answers, need, until, change }: a text, 2 to 5 answers of which the first is the yes, need as a number or "all", until as an ISO time, and one small change of the tile\'s data.';

/** What a tile is told when it wants the page's graph without the person's own press on its own frame. */
// i18n-ignore
const NO_PRESS_GRAPH = 'The board did not open the graph: board.openGraph works only right after the person looking pressed, tapped or typed in this tile. Call it in a click handler.';
// i18n-ignore
const NO_GRAPH = 'The board shows no graph here: board.canOpenGraph says whether it does.';

/** The choices of a note that a tile was told: once each, also where its document starts anew. */
const TOLD = new WeakSet<object>();
function tellNote(note: { id: string } | null, frame: Window | null | undefined): void {
  if (!note || !frame || TOLD.has(note)) return;
  TOLD.add(note);
  frame.postMessage({ type: 'board:open-note', note: note.id } satisfies ShellToWidgetMessage, '*');
}

/**
 * A board.update that met newer data tries again on it, after the answer came back: that is still
 * the change the person made, so it needs no new gesture for this long.
 */
const RETRY_GRACE_MS = 10_000;
/**
 * How often in a row it may: board.update gives up after five tries (UPDATE_TRIES, widget-sdk.js),
 * the first of them the person's own. Their next action in the tile starts anew.
 */
const RETRY_MOST = 4;

/**
 * A frame whose last answer to a query was `stale: true`, where the page
 * does not know when its workspace is back (another person's widget, a page, a public link), hears of
 * its data again this often, at most this many times, and then not until something changes (an answer
 * that is not stale, or new data). On the account's own page the same from the runner's reconnect on,
 * while the answer after it is stale again; the reconnect's call is the first of the ten.
 */
const STALE_AGAIN_MS = 2 * 60_000;
const STALE_AGAIN_MOST = 10;

/** What the widget is told about its data: the value, its version, who changed it, and whether that was the viewer. */
function stateOf(entry: DataEntry, viewer: string | null | undefined): WidgetDataState {
  const by = entry.by ?? null;
  return { data: entry.data, updatedAt: entry.updatedAt, by, byMe: Boolean(by && viewer && by.id === viewer) };
}

/**
 * One sandboxed widget document, as below; and when it took the keyboard without the person's own
 * action, the line that says so in its place and "Show it
 * again", which brings it back with no pass: it gets the keyboard only as every frame does. On a slow
 * device and on a wall the document is there only while its tile is in or near view (frames-in-view.ts).
 */
export function WidgetFrame(props: FrameProps) {
  const [stopped, setStopped] = useState(false);
  const [shown, setShown] = useState(0);
  // The tile is told the page's language when it loads (frameAddress): a switch loads it again.
  const language = useLanguage();
  const place = useRef<HTMLDivElement>(null);
  const held = useRef<(() => boolean) | null>(null);
  const { source, dataKey, view } = props;
  const runs = useRunsInView(place, {
    always: view === 'open',
    held,
    heard: () => source.heardUnseen?.(dataKey) === true,
    changes: (changed) => source.subscribeData(dataKey, changed),
  });
  if (!runs) return <div ref={place} className="widget-frame" data-out-of-view={dataKey} />;
  if (stopped) return <FrameStopped onShowAgain={() => (setStopped(false), setShown((n) => n + 1))} />;
  return <WidgetDocument key={`${shown}:${language}`} {...props} held={held} onTookKeyboard={() => setStopped(true)} />;
}

/** In place of a frame that took the keyboard by itself: one line, and the person's way to bring it back. */
export function FrameStopped({ onShowAgain }: { onShowAgain: () => void }) {
  return (
    <div className="frame-stopped" role="status" data-testid="frame-stopped">
      <p>
        <KeyboardIcon size={13} /> {t('It took the keyboard by itself, so the board stopped it.')}
      </p>
      <button type="button" className="button button-small" onClick={onShowAgain}>
        {t('Show it again')}
      </button>
    </div>
  );
}

/**
 * Another account's frame in use: a layer over it takes the first press, which the page
 * sees; then the frame has the pointer and the keyboard until the person presses or types anywhere
 * else in the page, or moves the focus there. The layer says "Press to use" while the pointer or the
 * keyboard is on the tile; a widget only looked at looks unchanged. With the keyboard: the layer is
 * a button before the frame; Enter or Space opens it, and Tab goes on into the frame.
 */
export function useInUse(foreign: boolean, title: string, box: RefObject<HTMLElement | null>, frame: RefObject<HTMLIFrameElement | null>) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  // Nothing of the page that floats over the board lies over "Press to use".
  const coverRef = useRef<HTMLButtonElement>(null);
  useLabelClear(coverRef, foreign && !open);
  useEffect(() => {
    if (!foreign || !open) return;
    const elsewhere = (event: Event) => {
      if (!(event.target instanceof Node && box.current?.contains(event.target))) setOpen(false);
    };
    for (const type of ['pointerdown', 'keydown', 'focusin'] as const) document.addEventListener(type, elsewhere, true);
    return () => {
      for (const type of ['pointerdown', 'keydown', 'focusin'] as const) document.removeEventListener(type, elsewhere, true);
      if (frame.current) takeKeyboard(frame.current);
    };
  }, [foreign, open, box, frame]);
  const cover = foreign ? (
    <button
      ref={coverRef}
      type="button"
      className="frame-cover"
      aria-pressed={open}
      aria-label={t('Press to use: {title}', { title })}
      onClick={() => {
        // A press on this frame's own "Press to use" (focus-guard.ts).
        if (!openRef.current && frame.current) pressedToUse(frame.current);
        setOpen((was) => !was);
      }}
    >
      <span>{t('Press to use')}</span>
    </button>
  ) : null;
  /** What the keyboard arriving in the frame gets: another account's only while in use; one's own when the person's own way led into it. */
  const decide = (): ((evidence: Evidence) => Verdict) => {
    if (!foreign) return ownWidgetVerdict();
    return () => (openRef.current ? 'allow' : 'stop');
  };
  return { open, cover, decide, inert: foreign && !open };
}

/**
 * One sandboxed widget document. Talks to it only through postMessage, and only with the window
 * of the frame created here. Remounted (with a fresh frame) whenever the widget's revision changes.
 */
function WidgetDocument({
  name,
  dataKey,
  url,
  view,
  title,
  tokens,
  source,
  write,
  viewer = null,
  writesNeedGesture,
  onFault,
  onRuntimeError,
  foreign = false,
  people = false,
  asks,
  onAsk,
  onGraph,
  openNote = null,
  covered = false,
  onOpen,
  onEmpty,
  onExtent,
  fit = false,
  onFileDrag,
  held,
  onTookKeyboard,
}: FrameProps & { held: RefObject<(() => boolean) | null>; onTookKeyboard: () => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [isForeign] = useState(foreign);
  const use = useInUse(isForeign, title, box, ref);
  const decideRef = useRef(use.decide);
  // The address is fixed for this frame's life. In server mode the board is fetched again for fresh
  // signed URLs; a new src would reload the widget (and count as navigating away).
  const [src] = useState(() => frameAddress(url, view, lite));
  const [coverView] = useState(view === 'cover');
  const [fits] = useState(fit);
  const tokensRef = useRef(tokens);
  const asksRef = useRef(asks);
  const noteRef = useRef(openNote);
  const callbacks = useRef({ onFault, onRuntimeError, write, viewer, onAsk, onGraph, onOpen, onEmpty, onExtent, onFileDrag, inUse: use.open });
  // Fixed for the frame's life, like the address: a widget never becomes writable after it started.
  const [readOnly] = useState(write === null);
  const [needsGesture] = useState(writesNeedGesture);
  const [knowsPeople] = useState(people);
  const [hasGraph] = useState(onGraph !== undefined);
  /** When this frame's last mark changes were passed on. */
  const markTimes = useRef<number[]>([]);
  const initialized = useRef(false);
  /** The version a refused board.update may try again on without a new gesture, and since when. */
  const retryOn = useRef<{ base: string | null; at: number } | null>(null);
  /** How many writes in a row were let through as such a new try. */
  const retries = useRef(0);
  /** The frame's last write, for the next one that was made of it (`after`). */
  const lastWrite = useRef<{ id: number | string; done: Promise<string> } | null>(null);
  /** How many of its writes have no answer yet. */
  const writing = useRef(0);
  /** board:init is sent once per frame instance; later board:ready messages are ignored. */
  const answeredReady = useRef(false);
  const loads = useRef(0);

  useEffect(() => {
    callbacks.current = { onFault, onRuntimeError, write, viewer, onAsk, onGraph, onOpen, onEmpty, onExtent, onFileDrag, inUse: use.open };
  });

  // Out of view it stays while it may hold what the person began, or waits to hear of a change it sent.
  useLayoutEffect(() => {
    held.current = () => writing.current > 0 || (ref.current !== null && keptSince(usedAt(ref.current)));
    return () => {
      held.current = null;
    };
  }, [held]);

  // The keyboard only after the person's own action in or towards this frame.
  const tookKeyboard = useRef(onTookKeyboard);
  tookKeyboard.current = onTookKeyboard;
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    return guardFrame(frame, { decide: decideRef.current(), onStopped: () => tookKeyboard.current() });
  }, []);

  useLayoutEffect(() => {
    const frame = ref.current?.contentWindow;
    if (!frame) return;
    let active = true;
    /** What this frame was last given of its people. */
    let given: PeopleState | null = null;
    /**
     * Who is looking, to tell `byMe`: in a frame that knows its people, the tile's id for the person,
     * as `by` is told there; elsewhere the person's own id.
     */
    const who = (): string | null | undefined => (knowsPeople ? (given?.me ?? null) : callbacks.current.viewer);
    const post = (message: ShellToWidgetMessage): void => {
      // The document has an opaque origin, so there is no narrower target than '*'.
      if (active) frame.postMessage(message, '*');
    };

    // A frame that was given an answer with `stale: true` hears of its
    // data again (`again`: the SDK calls its onData handlers with what it has) once its workspace may
    // answer anew: on the account's own page when its runner is connected again, and, when the answer
    // after that is stale again (a runner is connected before its database answers), every 2 minutes;
    // elsewhere every 2 minutes from the stale answer on. At most 10 times in all (the reconnect's is
    // the first), and never for an answer without `stale`.
    let stale = false;
    let told = 0;
    let timer: number | undefined;
    /** The account's own page: the runner has been connected again since the frame was told "stale". */
    let afterBack = false;
    const tell = () => {
      void source.ensureData(dataKey).then((entry) => {
        if (initialized.current) post({ type: 'board:data', again: true, ...stateOf(entry, who()) });
      });
    };
    const back = source.whenWorkspaceBack?.(dataKey, (online) => {
      window.clearTimeout(timer);
      timer = undefined;
      // The runner went away again: no more tries until it is back; then they begin anew.
      if (!online) {
        afterBack = false;
        return;
      }
      if (!stale) return;
      afterBack = true;
      told = 1;
      tell();
    }) ?? null;
    const later = () => {
      // The account's own page asks again on its clock only after the runner came back.
      if ((back && !afterBack) || timer !== undefined || !stale || told >= STALE_AGAIN_MOST) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (!stale || told >= STALE_AGAIN_MOST) return;
        told += 1;
        tell();
        later();
      }, STALE_AGAIN_MS);
    };
    /** The frame's last answer: `stale` marks it; one that is not stale, or an error (503, 504…), does not. */
    const answered = (answer: QueryAnswer | null) => {
      if (answer?.stale === true) {
        stale = true;
        later();
        return;
      }
      stale = false;
      afterBack = false;
      if (answer) told = 0;
      window.clearTimeout(timer);
      timer = undefined;
    };

    const unregister = registerFrame(frame, (message) => {
      switch (message.type) {
        case 'board:ready':
          if (answeredReady.current) break;
          answeredReady.current = true;
          // The people too, only where the tile knows them and the person
          // looking is one of them; every other frame's board:init carries no people.
          void Promise.all([source.ensureData(dataKey), knowsPeople && source.ensurePeople ? source.ensurePeople(dataKey) : Promise.resolve(null)]).then(([entry, known]) => {
            given = known;
            const { style } = tokensRef.current;
            post({ type: 'board:init', name, theme: tokensRef.current, look: tileLook(tokensRef.current), readOnly, ...stateOf(entry, who()), ...(known ? { people: known } : {}), ...(asksRef.current ? { asks: asksRef.current } : {}), ...(fits ? { fit: true as const } : {}), ...(hasGraph ? { graph: true as const } : {}) });
            initialized.current = true;
            tellNote(noteRef.current, ref.current?.contentWindow);
            sendFonts(style, post);
          });
          break;
        case 'board:mark': {
          const refuse = (code: string, error: string) => post({ type: 'board:mark-result', id: message.id, ok: false, error, code });
          if (!knowsPeople || !source.mark) {
            refuse('no_people', NO_PEOPLE);
            break;
          }
          // Only while this very frame has the keyboard, shortly after a press or key of
          // the person's (the browser's notion, as a link opens, frames.ts); and, when it got the keyboard
          // other than by a press or key inside it, not until the person's last action elsewhere has run
          // out (5 seconds: a press elsewhere, the page's Tab, a resting pointer), or 1 second after a
          // press on its own "Press to use" (focus-guard.ts).
          const frameElement = ref.current;
          if (!pressedOn(frameElement) || (frameElement && cameInByItself(frameElement))) {
            refuse('no_press', NO_PRESS);
            callbacks.current.onRuntimeError(
              t('A mark was not set. The board sets a mark only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.'),
              '',
            );
            break;
          }
          // At most one change a second and three in five seconds, per frame.
          const at = Date.now();
          const recent = markTimes.current.filter((time) => at - time < MARK_FRAME_WINDOW_MS);
          if ((recent.length > 0 && at - recent[recent.length - 1]! < MARK_FRAME_GAP_MS) || recent.length >= MARK_FRAME_BURST) {
            markTimes.current = recent;
            refuse('too_fast', TOO_FAST);
            break;
          }
          markTimes.current = [...recent, at];
          const change = message.clear ? { key: message.key, ...(message.keys ? { keys: message.keys } : {}), clear: message.clear } : { key: message.key, value: message.value };
          source.mark(dataKey, change).then(
            (answer) => post({ type: 'board:mark-result', id: message.id, ok: true, marks: answer.marks, ...(answer.keys ? { keys: answer.keys } : {}) }),
            (error: unknown) => refuse(error instanceof HubError ? error.code : 'unreachable', error instanceof Error ? error.message : String(error)),
          );
          break;
        }
        case 'board:ask': {
          const refuse = (code: string, error: string) => post({ type: 'board:ask-result', id: message.id, ok: false, error, code });
          const open = callbacks.current.onAsk;
          if (!open || !asksRef.current?.can) {
            refuse('not_here', NO_ASK);
            break;
          }
          // The person's own press in this very frame, judged as for a mark: a tile, also one made by a
          // stranger, cannot bring the window up by itself. What then asks is the window's own button.
          const frameElement = ref.current;
          if (!frameElement || !pressedOn(frameElement)) {
            refuse('no_press', NO_PRESS_ASK);
            callbacks.current.onRuntimeError(
              t('A question was not opened. The board opens one only right after the person looking pressed, tapped or typed in this tile. Ask in answer to what they do, in a click or submit handler.'),
              '',
            );
            break;
          }
          if (message.request === null) {
            refuse('invalid_ask', BAD_ASK);
            break;
          }
          // In the seconds after the person opened the tile, a press in it looks like the one that opened it.
          if (cameInByItself(frameElement)) {
            open(message.request, true);
            post({ type: 'board:ask-result', id: message.id, ok: true });
            break;
          }
          // The keyboard leaves the frame first, for the tile's menu button, which gets it back when the
          // window closes: given back to the frame it would look as if the tile had taken it by itself.
          const back = frameElement.closest('article')?.querySelector<HTMLElement>('.tile-menu-button');
          if (back) back.focus({ preventScroll: true });
          else frameElement.blur();
          open(message.request, false);
          post({ type: 'board:ask-result', id: message.id, ok: true });
          break;
        }
        case 'board:graph': {
          const open = hasGraph ? callbacks.current.onGraph : undefined;
          const code = !open ? 'not_here' : pressedOn(ref.current) ? null : 'no_press';
          if (code !== null) {
            post({ type: 'board:graph-result', id: message.id, ok: false, error: code === 'no_press' ? NO_PRESS_GRAPH : NO_GRAPH, code });
            break;
          }
          post({ type: 'board:graph-result', id: message.id, ok: true });
          open?.(message.note);
          break;
        }
        case 'board:set-data': {
          const store = readOnly ? null : callbacks.current.write;
          if (!store) {
            post({ type: 'board:set-data-result', id: message.id, ok: false, error: READ_ONLY });
            break;
          }
          // Someone else's widget writes only while the person has just acted in this very frame
          // (frames.ts), so that it cannot write by itself, or at their next press anywhere on the
          // board, to learn from `by` who is looking and when. A board.update trying again on the
          // version it was refused with is still that action, a few times. The owner's own widgets
          // need none.
          const acted = !needsGesture || actedIn(ref.current);
          const retry = retryOn.current;
          const again = !acted && 'base' in message && retry !== null && retry.base === (message.base ?? null) && Date.now() - retry.at < RETRY_GRACE_MS;
          retryOn.current = null;
          if (!acted && !again) {
            post({ type: 'board:set-data-result', id: message.id, ok: false, error: NO_GESTURE, code: 'no_gesture' });
            // Also among the widget's runtime errors, where its author (the agent) finds it, even
            // when the widget swallows the refusal.
            callbacks.current.onRuntimeError(
              t(
                'A change was not saved. The board did not save this change: a tile saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.',
              ),
              '',
            );
            break;
          }
          retries.current = again ? retries.current + 1 : 0;
          // A press lets through the writes made with it and no other: each is taken here at once, with
          // its data, also when it then waits for the hub.
          const { id } = message;
          const last = lastWrite.current;
          const written = store(message.data, 'base' in message ? (message.base ?? null) : undefined, {
            ...(last && message.after === last.id ? { after: last.done } : {}),
            waits: (waiting) => post({ type: 'board:set-data-waits', id, waiting }),
          });
          lastWrite.current = { id, done: written };
          writing.current += 1;
          const settled = () => {
            writing.current -= 1;
          };
          written.then(settled, settled);
          written.then(
            (updatedAt) => post({ type: 'board:set-data-result', id: message.id, ok: true, updatedAt }),
            (error: unknown) => {
              // Nobody is there any more to try again, or to say it.
              if (!active) source.changeLost?.(dataKey, error);
              // Someone else changed it meanwhile: board.update tries again on what is stored now.
              if (error instanceof ChangedError && retries.current < RETRY_MOST) retryOn.current = { base: error.current.updatedAt, at: Date.now() };
              post({
                type: 'board:set-data-result',
                id: message.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
                ...(error instanceof ChangedError ? { code: 'changed' as const, ...stateOf(error.current, who()) } : {}),
              });
            },
          );
          break;
        }
        case 'board:query': {
          // One of the widget's named queries, asked of the hub on the path of
          // where it is shown (the source knows it); the hub decides everything else.
          if (!source.query) {
            // i18n-ignore
            post({ type: 'board:query-result', id: message.id, ok: false, error: 'Queries are not available here.', code: 'not_available' });
            break;
          }
          if (message.params === null) {
            // i18n-ignore
            post({ type: 'board:query-result', id: message.id, ok: false, error: 'board.query: params must be text, numbers, true, false or null.', code: 'invalid_params' });
            break;
          }
          source.query(dataKey, message.name, message.params).then(
            (result) => {
              answered(result);
              post({ type: 'board:query-result', id: message.id, ok: true, result });
            },
            (error: unknown) => {
              // An error is never asked again for.
              answered(null);
              post({
                type: 'board:query-result',
                id: message.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
                code: error instanceof HubError ? error.code : 'unreachable',
              });
            },
          );
          break;
        }
        case 'board:now': {
          // The tile's lines for Now: checked here, taken only where the source takes them (a tile on
          // the person's board), and answered alike everywhere else. Under this frame's own widget,
          // whatever the message says. Someone else's tile needs no press for it, unlike a write: the
          // lines stay with the person looking, so they tell its owner nothing of who looks.
          const checked = nowLinesOf(message.lines, Date.now());
          if ('error' in checked) {
            post({ type: 'board:now-result', id: message.id, ok: false, error: checked.error, code: 'invalid_lines' });
            break;
          }
          source.setNowLines?.(dataKey, checked.lines);
          post({ type: 'board:now-result', id: message.id, ok: true });
          break;
        }
        case 'board:error':
          callbacks.current.onRuntimeError(message.message, message.stack ?? '');
          break;
        case 'board:open-link':
          openWidgetLink(message.url, ref.current);
          break;
        case 'board:open': {
          // A press of the person's in this very frame, under their pointer (`:hover` holds for a
          // mouse and after a tap alike, as focus-guard.ts judges it); another account's only in use.
          const frameElement = ref.current;
          const { onOpen: open, inUse } = callbacks.current;
          if (coverView && open && frameElement && pressedOn(frameElement) && frameElement.matches(':hover') && (!isForeign || inUse)) open();
          break;
        }
        case 'board:file-drag':
          callbacks.current.onFileDrag?.();
          break;
        case 'board:key':
          if (!isForeign || callbacks.current.inUse) keyFrom(ref.current, message.key);
          break;
        case 'board:empty':
          // Only from a frame that was answered: its page drew its data.
          if (initialized.current) callbacks.current.onEmpty?.(message.empty);
          break;
        case 'board:extent':
          // Only from a frame that was answered, and only of its cover or where it was asked: the band it drew there.
          if (initialized.current && (coverView || fits)) callbacks.current.onExtent?.({ top: message.top, bottom: message.bottom, more: message.more, cut: message.cut === true });
          break;
      }
    });
    const unsubscribe = source.subscribeData(dataKey, (entry) => {
      // New data is something that changed: the count of STALE_AGAIN_MOST begins anew.
      told = 0;
      if (initialized.current) post({ type: 'board:data', ...stateOf(entry, who()) });
    });
    // The people anew, or one key's marks, to a frame that was given them; only
    // what differs from what this frame has (nothing tells a tile when something it is not
    // given happened).
    const unsubscribePeople =
      knowsPeople && source.subscribePeople
        ? source.subscribePeople(dataKey, (change) => {
            if (!initialized.current) return;
            if (change.kind === 'all') {
              if (JSON.stringify(change.people) === JSON.stringify(given)) return;
              given = change.people;
              post({ type: 'board:people', people: change.people });
              return;
            }
            if (!given) return;
            if (JSON.stringify(change.marks) === JSON.stringify(given.marks[change.key] ?? [])) return;
            const marks = { ...given.marks };
            if (change.marks.length > 0) marks[change.key] = change.marks;
            else delete marks[change.key];
            given = { ...given, marks };
            post({ type: 'board:marks', key: change.key, marks: change.marks });
          })
        : null;

    return () => {
      active = false;
      unregister();
      unsubscribe();
      unsubscribePeople?.();
      back?.();
      window.clearTimeout(timer);
    };
  }, [source, name, dataKey, readOnly, needsGesture, knowsPeople, hasGraph]);

  useEffect(() => {
    if (tokensRef.current === tokens) return;
    const styleBefore = tokensRef.current.style;
    tokensRef.current = tokens;
    const frame = ref.current?.contentWindow;
    if (!frame || !initialized.current) return;
    const post = (message: ShellToWidgetMessage) => frame.postMessage(message, '*');
    post({ type: 'board:theme', theme: tokens, look: tileLook(tokens) });
    if (tokens.style !== styleBefore) sendFonts(tokens.style, post);
  }, [tokens]);

  // Its open questions anew, only when what this frame is told of them changed.
  useEffect(() => {
    const before = asksRef.current;
    asksRef.current = asks;
    const frame = ref.current?.contentWindow;
    if (!before || !asks || before === asks || !frame || !initialized.current || JSON.stringify(before) === JSON.stringify(asks)) return;
    frame.postMessage({ type: 'board:asks', asks } satisfies ShellToWidgetMessage, '*');
  }, [asks]);

  // The note chosen in the graph: at once, or as soon as a document that is still loading has started.
  useEffect(() => {
    noteRef.current = openNote;
    if (initialized.current) tellNote(noteRef.current, ref.current?.contentWindow);
  }, [openNote]);

  const frameElement = (
    <iframe
      ref={ref}
      className="widget-frame"
      src={src}
      title={title}
      // allow-forms only lets submit handlers run; the widget CSP (form-action 'none') blocks sending.
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      // Another account's: out of the person's pointer and Tab until they press it into use.
      inert={use.inert || covered}
      data-covered={covered ? '' : undefined}
      data-widget-frame={dataKey}
      onLoad={() => {
        // A widget document loads exactly once. A second load means it navigated away.
        loads.current += 1;
        if (loads.current > 1) callbacks.current.onFault(t('It tried to open another page, so the board stopped it.'));
      }}
    />
  );
  if (!isForeign) return frameElement;
  return (
    <div ref={box} className="frame-box" data-in-use={use.open ? '' : undefined}>
      {use.cover}
      {frameElement}
    </div>
  );
}
