// The frame of a preview of the library: the widget origin's sealed
// address, in the sandbox of every widget frame, answered by preview.ts and by nothing else. A document that
// navigates away is stopped as on the board; one that never says it is ready (an address that ran
// out, an entry withdrawn meanwhile: the hub answers those with a page of its own) tells the page
// that its list is stale.
//
// A preview gets neither focus nor input until the person presses "Try it" on it (on a card of the gallery, the card), and
// loses both again when they press anywhere else, move the focus elsewhere, or it leaves the
// visible part; one at a time in the page. `inert` keeps the person's own pointer and Tab out of a
// preview not tried; what keeps the preview itself from taking the keyboard is the page's watch
// (focus-guard.ts): it takes the keyboard back at once, and a preview that took it is stopped.
//
// A tile the person has already, drawn with contents that are only proposed (Proposed.tsx, `live`), takes
// input at once and shows its open view, as it does opened on the board: it is no stranger's code there.
// Escape pressed in it is told to whoever shows it, which closes, as an opened tile does.

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { ThemeStyle, ThemeTokens } from '../shared/index.ts';
import { guardFrame, ownWidgetVerdict, takeKeyboard } from '../parts/focus-guard.ts';
import { dataDrawn, PAGE_COMING, pageCame } from './coming.ts';
import { frameAddress } from './frame-address.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { sendFonts } from '../parts/fonts.ts';
import { previewAnswerer, type PreviewAnswerer } from './preview.ts';
import { CheckIcon, ExpandIcon, KeyboardIcon, TryIcon } from '../parts/icons.tsx';
import type { ShellToWidgetMessage } from './frame-messages.ts';

// --- the frames: a listener of their own, apart from frames.ts ---------------------------------

/** The preview frames of this page, by their window; never a frame of the person's own widgets. */
const previews = new Map<MessageEventSource, (raw: unknown) => void>();
let listening = false;

function onMessage(event: MessageEvent): void {
  // A sandboxed frame without allow-same-origin always has the opaque origin "null".
  if (event.origin !== 'null' || !event.source) return;
  previews.get(event.source)?.(event.data);
}

/** Whether its tile is empty: a page says so for the first time once it has drawn its data. */
const hasDrawn = (raw: unknown): boolean => typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'board:empty';

const isEscape = (raw: unknown): boolean => typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'board:key' && 'key' in raw && raw.key === 'Escape';

/**
 * Answers the messages of one preview frame, and only those whose source is its window: keyed by
 * the frame, never by the name its SDK reports (an entry's widget may be named as one of the
 * viewer's own). `style` is the look the page shows, whose fonts the frame gets once it is ready.
 * `onDrew`: its page has drawn its data. `onEscape`: Escape was pressed in it and its tile did not
 * use the key. Returns what tells it a new theme, and what ends it when the frame goes.
 */
function connectPreview(frame: Window, answerer: PreviewAnswerer, style: () => ThemeStyle, onReady: () => void, onDrew: () => void, onEscape: () => void): { setTheme: (tokens: ThemeTokens) => void; stop: () => void } {
  if (!listening) {
    window.addEventListener('message', onMessage);
    listening = true;
  }
  let active = true;
  const post = (messages: ShellToWidgetMessage[]) => {
    // The document has an opaque origin, so there is no narrower target than '*'.
    for (const message of messages) if (active) frame.postMessage(message, '*');
  };
  const fonts = () => sendFonts(style(), (message) => post([message]));
  const handler = (raw: unknown) => {
    const wasReady = answerer.ready;
    post(answerer.receive(raw));
    if (isEscape(raw)) onEscape();
    if (wasReady && hasDrawn(raw)) onDrew();
    if (wasReady || !answerer.ready) return;
    onReady();
    fonts();
  };
  previews.set(frame, handler);
  return {
    setTheme: (tokens) => {
      post(answerer.theme(tokens));
      if (answerer.ready) fonts();
    },
    stop: () => {
      active = false;
      if (previews.get(frame) === handler) previews.delete(frame);
    },
  };
}

/** How long a loaded document may take to say it is ready before the page counts its address as stale. */
const READY_WITHIN_MS = 4000;

interface Props {
  url: string;
  /** The entry's own widget name, as its SDK reports it. */
  name: string;
  example: unknown;
  /** What a screen reader says the frame is: the widget's title, as a preview. */
  title: string;
  tokens: ThemeTokens;
  /** The document did not start: its address is no longer good, and the list should load again. */
  onStale?: () => void;
  /**
   * Where "Try it" goes: an element of the card that stands before the frame in the page, so that Tab
   * from the button goes into the frame: beside the name on a card of the gallery, among the buttons
   * elsewhere. Nothing of the preview is covered by it.
   */
  tryIn: HTMLElement | null;
  /** The small button, where the card's other buttons are small (an offer card in the chat). */
  small?: boolean;
  /**
   * "Try it" opens the tile whole, as a press on it does on a board: the document loads once more in its
   * open view, with the fields its cover leaves out, and stays open until the frame goes. The button is
   * then a small mark that takes a press anywhere on its card (tile.css). Without it the cover is what
   * is tried, by a button in words.
   */
  opens?: boolean;
  /** Whether the tile stands open here; false again when its frame goes. */
  onOpen?: (open: boolean) => void;
  /** A tile the person has already: open and to be used at once, without "Try it". What it is told and may ask stays a preview's. */
  live?: boolean;
  /** Escape was pressed in it, and its tile did not use the key: the page itself does not see the keys pressed in a frame. */
  onEscape?: () => void;
}

/** The one preview of the page that is being tried, by the key of its frame. */
let tried: string | null = null;
const triedListeners = new Set<() => void>();

function setTried(key: string | null): void {
  if (tried === key) return;
  tried = key;
  for (const listener of [...triedListeners]) listener();
}

function subscribeTried(listener: () => void): () => void {
  triedListeners.add(listener);
  return () => triedListeners.delete(listener);
}

/** A preview's frame; it loads again when the page's language changes, as the tile is told it when it loads (frameAddress). */
export function PreviewFrame(props: Props) {
  return <PreviewDocument key={useLanguage()} {...props} />;
}

/** The keyboard and the pointer go into a preview only while it is tried: a press or the focus anywhere else, or the card out of sight, ends it. */
function useTryEnds(frame: RefObject<HTMLIFrameElement | null>, box: RefObject<HTMLElement | null>, tryIn: HTMLElement | null, trying: boolean): void {
  // What is tried is brought into sight, once it has the height it is tried in: "Try it" stands outside the
  // frame, and with the frame scrolled out of sight (under the pinned bar or above the window) the watch
  // below would end the try the moment it began.
  useLayoutEffect(() => {
    if (trying) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [trying, box]);

  useEffect(() => {
    const tried = frame.current;
    if (!trying || !tried) return;
    // The frame's own box and its "Try it" button are inside; everything else is not.
    const outside = (target: EventTarget | null) => !(target instanceof Node && (box.current?.contains(target) || tryIn?.contains(target)));
    const onPress = (event: Event) => outside(event.target) && setTried(null);
    const onFocus = (event: FocusEvent) => event.target !== tried && outside(event.target) && setTried(null);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('focusin', onFocus, true);
    const seen = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((records) => records.some((r) => !r.isIntersecting) && setTried(null));
    if (box.current) seen?.observe(box.current);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('focusin', onFocus, true);
      seen?.disconnect();
      takeKeyboard(tried);
    };
  }, [trying, tryIn, frame, box]);
}

/**
 * Answers the frame that stands in the page now; `life` says which one that is. Gives what ends that, how often its
 * document loaded, and whether it said that it is ready.
 */
function usePreviewAnswers(ref: RefObject<HTMLIFrameElement | null>, life: string, { name, example, tokens }: Pick<Props, 'name' | 'example' | 'tokens'>, onEscape: () => void) {
  const answers = useRef({ ready: false, loads: 0, setTheme: (_: ThemeTokens) => {}, stop: () => {} });
  const tokensRef = useRef(tokens);
  const [initial] = useState(() => ({ name, example }));
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useLayoutEffect(() => {
    const frame = ref.current?.contentWindow;
    if (!frame) return;
    const answerer = previewAnswerer({ ...initial, theme: () => tokensRef.current });
    // Only from the frame that has the keyboard.
    const escaped = () => {
      if (document.activeElement === ref.current) escapeRef.current();
    };
    const onReady = () => {
      answers.current.ready = true;
      pageCame(ref.current);
    };
    const connection = connectPreview(frame, answerer, () => tokensRef.current.style, onReady, () => dataDrawn(ref.current), escaped);
    answers.current = { ready: false, loads: 0, ...connection };
    return () => {
      answers.current = { ...answers.current, setTheme: () => {}, stop: () => {} };
      connection.stop();
    };
  }, [initial, ref, life]);

  useEffect(() => {
    if (tokensRef.current === tokens) return;
    tokensRef.current = tokens;
    answers.current.setTheme(tokens);
  }, [tokens]);
  return answers;
}

/** In place of a document that was dropped: its title, and for one that took the keyboard by itself the line, and the way to show it again. */
function StoppedPreview({ why, title, onShowAgain }: { why: 'navigated' | 'keyboard'; title: string; onShowAgain: () => void }) {
  if (why === 'navigated') {
    return (
      <div className="gallery-plain" data-stopped="" aria-hidden="true">
        <span>{title}</span>
      </div>
    );
  }
  return (
    <div className="gallery-plain preview-stopped" data-stopped="keyboard">
      <span>{title}</span>
      <p className="preview-stopped-line" role="status" data-testid="frame-stopped">
        <KeyboardIcon size={13} /> {t('It took the keyboard by itself, so the board stopped it.')}
      </p>
      <button type="button" className="button button-small" onClick={onShowAgain}>
        {t('Show it again')}
      </button>
    </div>
  );
}

/** "Try it", where the card has its place; a small mark on a card whose tile opens whole. */
function TryButton({ title, trying, small, opens, onPress }: { title: string; trying: boolean; small: boolean; opens: boolean; onPress: () => void }) {
  const mark = opens && !trying;
  return (
    <button
      type="button"
      className={mark ? 'icon-button preview-try preview-try-card' : small ? 'button button-small preview-try' : 'button preview-try'}
      title={mark ? t('Try it') : undefined}
      aria-pressed={trying}
      aria-label={trying ? t('Done trying: {title}', { title }) : t('Try it: {title}', { title })}
      onClick={onPress}
    >
      {trying ? <CheckIcon size={12} /> : mark ? <ExpandIcon size={13} /> : <TryIcon size={13} />}
      {!mark && (trying ? t('Done#trying') : t('Try it'))}
    </button>
  );
}

function PreviewDocument({ url, name, example, title, tokens, onStale, tryIn, small = false, opens = false, onOpen, live = false, onEscape }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const key = useId();
  const trying = useSyncExternalStore(subscribeTried, () => tried === key) || live;
  // Fixed for the frame's life: a new address is a new frame (the caller keys it). A preview shows the
  // tile as it rests on a board: its cover (the tile base reads the view from the address, once, so that
  // the open view is a document of its own).
  const [cover] = useState(() => frameAddress(url, 'cover'));
  const [whole] = useState(() => frameAddress(url, 'open'));
  const [open, setOpen] = useState(live);
  /** Dropped: it navigated away (a second load), or it took the keyboard by itself. */
  const [stopped, setStopped] = useState<'navigated' | 'keyboard' | null>(null);
  const [shown, setShown] = useState(0);
  const latest = useRef({ trying, onStale, onOpen });
  latest.current = { trying, onStale, onOpen };
  const answers = usePreviewAnswers(ref, `${shown}:${open}:${stopped}`, { name, example, tokens }, () => onEscape?.());

  /** It is dropped, and shown no more. */
  const stop = (why: 'navigated' | 'keyboard') => {
    setTried(null);
    answers.current.stop();
    setStopped(why);
  };

  // The keyboard arriving in the frame: the person's, while it is tried; never the frame's own doing.
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    // Tried: as a widget of one's own, it has the keyboard after the person's own action. Not tried: nothing may have it (the person's
    // pointer and Tab cannot reach it, it is inert to them).
    const own = ownWidgetVerdict();
    return guardFrame(frame, { decide: (evidence) => (latest.current.trying ? own(evidence) : 'stop'), onStopped: () => stop('keyboard') });
  }, [shown, stopped, open]);

  useTryEnds(ref, box, tryIn, trying && !live);

  useEffect(() => {
    if (!open) return;
    latest.current.onOpen?.(true);
    return () => latest.current.onOpen?.(false);
  }, [open]);

  // Gone from the page while tried: nothing is tried any more.
  useEffect(() => () => (tried === key ? setTried(null) : undefined), [key]);

  if (stopped) return <StoppedPreview why={stopped} title={title} onShowAgain={() => (setStopped(null), setShown((n) => n + 1))} />;
  const press = () => {
    if (opens && !trying) setOpen(true);
    setTried(trying ? null : key);
  };
  const loaded = () => {
    pageCame(ref.current);
    answers.current.loads += 1;
    // A document loads once; a second load means it navigated away.
    if (answers.current.loads > 1) {
      stop('navigated');
      return;
    }
    const frame = ref.current;
    window.setTimeout(() => {
      if (!answers.current.ready && answers.current.loads === 1 && ref.current === frame) latest.current.onStale?.();
    }, READY_WITHIN_MS);
  };
  return (
    <div ref={box} className="preview" data-trying={trying && !live ? '' : undefined} data-open={open ? '' : undefined}>
      {tryIn && createPortal(<TryButton title={title} trying={trying} small={small} opens={opens} onPress={press} />, tryIn)}
      <iframe
        key={`${shown}:${open}`}
        ref={ref}
        className="widget-frame preview-frame"
        src={open ? whole : cover}
        title={t('Preview of {title}', { title })}
        // As every widget: allow-forms only lets submit handlers run.
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        // Out of the person's pointer and Tab until it is tried.
        inert={!trying}
        // Until its page has drawn.
        data-coming={PAGE_COMING}
        data-preview-frame={name}
        onLoad={loaded}
      />
    </div>
  );
}
