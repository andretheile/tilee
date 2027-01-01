// What the page tells one tile's frame, and what it answers it. Talks to the frame only through postMessage, and only with
// the window of the frame that the page made for it (frames.ts).
//
// Needs no React: WidgetFrame.tsx draws the frame, connects this to it, and says each time it was drawn. What a tile writes
// is in frame-writes.ts, what it gets only after a press in it in frame-presses.ts, when it asks a sleeping workspace again
// in stale.ts. What its buttons do outside of the tile is in frame-actions.ts.

import { HubError, type PeopleState } from '../server/index.ts';
import { nowLinesOf, tileLook, type ThemeTokens } from '../shared/index.ts';
import { sendFonts } from '../parts/fonts.ts';
import { dataDrawn, pageCame } from './coming.ts';
import type { DataSource, PeopleChange } from './data-source.ts';
import { frameActions, startOwn, type FrameActions } from './frame-actions.ts';
import type { ShellToWidgetMessage, WidgetToShellMessage } from './frame-messages.ts';
import { askOthers, frameMarks, openGraph } from './frame-presses.ts';
import { stateOf, type FrameNow, type FrameTalk, type FrameTerms, type Said } from './frame-talk.ts';
import { frameWrites, type FrameWrites } from './frame-writes.ts';
import { keyFrom, openWidgetLink, pressedOn, registerFrame } from './frames.ts';
import { staleClock, type StaleClock } from './stale.ts';

/** The choices of a note that a tile was told: once each, also where its document starts anew. */
const TOLD = new WeakSet<object>();
function tellNote(note: { id: string } | null | undefined, frame: Window | null | undefined): void {
  if (!note || !frame || TOLD.has(note)) return;
  TOLD.add(note);
  frame.postMessage({ type: 'board:open-note', note: note.id } satisfies ShellToWidgetMessage, '*');
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What a frame was given of its people, and what it hears when they change: only what differs from what it has. */
function framePeople() {
  let given: PeopleState | null = null;
  return {
    me: (): string | null => given?.me ?? null,
    give: (people: PeopleState | null) => {
      given = people;
    },
    /** The message for a change; null when this frame has it already, as nothing tells a tile when something it is not given happened. */
    change: (change: PeopleChange): ShellToWidgetMessage | null => {
      if (change.kind === 'all') {
        if (same(change.people, given)) return null;
        given = change.people;
        return { type: 'board:people', people: change.people };
      }
      if (!given || same(change.marks, given.marks[change.key] ?? [])) return null;
      const marks = { ...given.marks };
      if (change.marks.length > 0) marks[change.key] = change.marks;
      else delete marks[change.key];
      given = { ...given, marks };
      return { type: 'board:marks', key: change.key, marks: change.marks };
    },
  };
}

/**
 * One of the widget's named queries, asked of the hub on the path of where it is shown (the source knows it); the hub
 * decides everything else. `answered` hears the answer, and null for an error, which is never asked again for.
 */
function askQuery({ source, dataKey, post }: FrameTalk, { id, name, params }: Said<'board:query'>, answered: StaleClock['answered']): void {
  const refuse = (code: string, error: string) => post({ type: 'board:query-result', id, ok: false, error, code });
  if (!source.query) {
    // i18n-ignore
    refuse('not_available', 'Queries are not available here.');
    return;
  }
  if (params === null) {
    // i18n-ignore
    refuse('invalid_params', 'board.query: params must be text, numbers, true, false or null.');
    return;
  }
  source.query(dataKey, name, params).then(
    (result) => {
      answered(result);
      post({ type: 'board:query-result', id, ok: true, result });
    },
    (error: unknown) => {
      answered(null);
      refuse(error instanceof HubError ? error.code : 'unreachable', error instanceof Error ? error.message : String(error));
    },
  );
}

/**
 * The tile's lines for Now: checked here, taken only where the source takes them (a tile on
 * the person's board), and answered alike everywhere else. Under this frame's own widget,
 * whatever the message says. Someone else's tile needs no press for it, unlike a write: the
 * lines stay with the person looking, so they tell its owner nothing of who looks.
 */
function takeNowLines({ source, dataKey, post }: FrameTalk, { id, lines }: Said<'board:now'>): void {
  const checked = nowLinesOf(lines, Date.now());
  if ('error' in checked) {
    post({ type: 'board:now-result', id, ok: false, error: checked.error, code: 'invalid_lines' });
    return;
  }
  source.setNowLines?.(dataKey, checked.lines);
  post({ type: 'board:now-result', id, ok: true });
}

/**
 * A press of the person's in this very frame, under their pointer (`:hover` holds for a
 * mouse and after a tap alike, as focus-guard.ts judges it); another account's only in use.
 */
function openTile({ terms, element, now }: FrameTalk): void {
  const frame = element();
  const { onOpen: open, inUse } = now();
  if (terms.cover && open && frame && pressedOn(frame) && frame.matches(':hover') && (!terms.foreign || inUse)) open();
}

/** What answers a frame besides what it says and what the page shows it with: what this frame did before. */
interface Before {
  /** Its first answer. */
  start: () => Promise<void>;
  /** It was given that: its page drew its data. */
  started: boolean;
  writes: FrameWrites;
  mark: ReturnType<typeof frameMarks>;
  actions: FrameActions;
  /** Hears of each answer to a query. */
  answered: StaleClock['answered'];
}

/** Answers one message of a frame. */
function answer(talk: FrameTalk, message: WidgetToShellMessage, { start, started, writes, mark, actions, answered }: Before): void {
  const { terms, element } = talk;
  const now = talk.now();
  switch (message.type) {
    case 'board:ready':
      pageCame(element());
      return void start();
    case 'board:set-data':
      return writes.take(talk, message);
    case 'board:query':
      return askQuery(talk, message, answered);
    case 'board:run':
      return actions.run(talk, message);
    case 'board:start':
      return startOwn(talk, message);
    case 'board:mark':
      return mark(talk, message);
    case 'board:ask':
      return askOthers(talk, message);
    case 'board:graph':
      return openGraph(talk, message);
    case 'board:now':
      return takeNowLines(talk, message);
    case 'board:open':
      return openTile(talk);
    case 'board:open-link':
      return void openWidgetLink(message.url, element());
    case 'board:key':
      if (!terms.foreign || now.inUse) keyFrom(element(), message.key);
      return;
    case 'board:error':
      return now.onRuntimeError(message.message, message.stack ?? '');
    case 'board:file-drag':
      return now.onFileDrag?.();
    case 'board:empty':
      if (!started) return;
      // It says so for the first time once it has drawn its data.
      dataDrawn(element());
      return now.onEmpty?.(message.empty);
    // Only of its cover or where it was asked: the band it drew there.
    case 'board:extent':
      if (started && (terms.cover || terms.fits)) now.onExtent?.({ top: message.top, bottom: message.bottom, more: message.more, cut: message.cut === true });
  }
}

/** A page shows nothing until it hears from the board. Where its data takes longer than this, it is told how it looks and shows itself without. */
const LATE_MS = 1000;

const look = (tokens: ThemeTokens) => ({ theme: tokens, look: tileLook(tokens) });

/** What is new for a frame that started, since the page was last drawn. */
function tellNew(frame: Window, before: FrameNow, { tokens, asks, openNote, does }: FrameNow): void {
  const post = (message: ShellToWidgetMessage) => frame.postMessage(message, '*');
  if (tokens !== before.tokens) {
    post({ type: 'board:theme', ...look(tokens) });
    if (tokens.style !== before.tokens.style) sendFonts(tokens.style, post);
  }
  // Its open questions, only when what this frame is told of them changed.
  if (before.asks && asks && !same(before.asks, asks)) post({ type: 'board:asks', asks });
  const state = does?.actions?.state;
  if (state && before.does?.actions && state !== before.does.actions.state) post({ type: 'board:actions', actions: state });
  // The note chosen in the graph: at once here, or as soon as a document that is still loading has started (start).
  tellNote(openNote, frame);
}

/** Which widget the frame shows, and where its data comes from. */
interface Shown {
  name: string;
  dataKey: string;
  source: DataSource;
}

export interface FrameAnswers {
  /** Listens to the frame that stands in the page now, and tells it what changes; what it returns ends that. */
  connect: (shown: Shown) => () => void;
  /** The page was drawn anew: the frame hears what is new for it. */
  drawn: (next: FrameNow) => void;
  /** Whether it waits to hear of a change that it sent. */
  waits: () => boolean;
}

/** The page's side of one frame, for as long as its document lives. */
export function frameAnswers(terms: FrameTerms, element: () => HTMLIFrameElement | null, first: FrameNow): FrameAnswers {
  let now = first;
  /** board:init is sent once per frame instance; later board:ready messages are ignored. */
  let asked = false;
  /** The frame was given its board:init: only then does it hear of anything else. */
  let started = false;
  const writes = frameWrites();
  const mark = frameMarks();
  const actions = frameActions();

  const connect = ({ name, dataKey, source }: Shown): (() => void) => {
    const frame = element();
    if (!frame) return () => {};
    let active = true;
    const people = framePeople();
    const post = (message: ShellToWidgetMessage): void => {
      // The document has an opaque origin, so there is no narrower target than '*'.
      if (active) frame.contentWindow?.postMessage(message, '*');
    };
    const who = () => (terms.knowsPeople ? people.me() : now.viewer);
    const talk: FrameTalk = { terms, dataKey, source, element, now: () => now, post, there: () => active, who };
    const stale = staleClock(
      (changed) => source.whenWorkspaceBack?.(dataKey, changed) ?? null,
      () =>
        void source.ensureData(dataKey).then((entry) => {
          if (started) post({ type: 'board:data', again: true, ...stateOf(entry, who()) });
        }),
    );

    /** Its first answer: its data and how it looks; the people too, only where the tile knows them and the person looking is one of them. */
    const start = async () => {
      if (asked) return;
      asked = true;
      const late = window.setTimeout(() => post({ type: 'board:theme', ...look(now.tokens) }), LATE_MS);
      const [entry, known] = await Promise.all([source.ensureData(dataKey), terms.knowsPeople && source.ensurePeople ? source.ensurePeople(dataKey) : null]);
      window.clearTimeout(late);
      people.give(known);
      const { tokens, asks, openNote, does } = now;
      post({
        type: 'board:init',
        name,
        ...look(tokens),
        readOnly: terms.readOnly,
        ...stateOf(entry, who()),
        ...(known ? { people: known } : {}),
        ...(asks ? { asks } : {}),
        ...(terms.fits ? { fit: true as const } : {}),
        ...(terms.hasGraph ? { graph: true as const } : {}),
        ...(does?.actions ? { actions: does.actions.state } : {}),
        ...(does && does.starts.length > 0 ? { starts: does.starts } : {}),
      });
      started = true;
      actions.begins();
      tellNote(openNote, element()?.contentWindow);
      sendFonts(tokens.style, post);
    };

    source.expectData?.(dataKey);
    const ends = [
      registerFrame(frame, (message) => answer(talk, message, { start, started, writes, mark, actions, answered: stale.answered })),
      source.subscribeData(dataKey, (entry) => {
        stale.changed();
        if (started) post({ type: 'board:data', ...stateOf(entry, who()) });
      }),
      // The people anew, or one key's marks, to a frame that was given them.
      terms.knowsPeople
        ? source.subscribePeople?.(dataKey, (change) => {
            const message = started ? people.change(change) : null;
            if (message) post(message);
          })
        : undefined,
      stale.stop,
      actions.stop,
    ];
    return () => {
      active = false;
      for (const end of ends) end?.();
    };
  };

  const drawn = (next: FrameNow): void => {
    const before = now;
    now = next;
    const frame = started ? element()?.contentWindow : null;
    if (frame) tellNew(frame, before, next);
  };

  return { connect, drawn, waits: writes.waits };
}
