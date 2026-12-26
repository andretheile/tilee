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

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ShellToWidgetMessage, ThemeStyle, ThemeTokens } from '../shared/index.ts';
import { guardFrame, ownWidgetVerdict, takeKeyboard } from '../focus-guard.ts';
import { frameAddress } from './frame-address.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { sendFonts } from '../looks/fonts.ts';
import { previewAnswerer, type PreviewAnswerer } from './preview.ts';
import { CheckIcon, ExpandIcon, KeyboardIcon, TryIcon } from '../components/icons.tsx';

// --- the frames: a listener of their own, apart from frames.ts ---------------------------------

/** The preview frames of this page, by their window; never a frame of the person's own widgets. */
const previews = new Map<MessageEventSource, (raw: unknown) => void>();
let listening = false;

function onMessage(event: MessageEvent): void {
  // A sandboxed frame without allow-same-origin always has the opaque origin "null".
  if (event.origin !== 'null' || !event.source) return;
  previews.get(event.source)?.(event.data);
}

const isEscape = (raw: unknown): boolean => typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'board:key' && 'key' in raw && raw.key === 'Escape';

/**
 * Answers the messages of one preview frame, and only those whose source is its window: keyed by
 * the frame, never by the name its SDK reports (an entry's widget may be named as one of the
 * viewer's own). `style` is the look the page shows, whose fonts the frame gets once it is ready.
 * `onEscape`: Escape was pressed in it and its tile did not use the key. Returns what tells it a new
 * theme, and what ends it when the frame goes.
 */
function connectPreview(frame: Window, answerer: PreviewAnswerer, style: () => ThemeStyle, onReady: () => void, onEscape: () => void): { setTheme: (tokens: ThemeTokens) => void; stop: () => void } {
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
   * then a small mark that takes a press anywhere on its card (styles.css). Without it the cover is what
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

function PreviewDocument({ url, name, example, title, tokens, onStale, tryIn, small = false, opens = false, onOpen, live = false, onEscape }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const key = useId();
  const trying = useSyncExternalStore(subscribeTried, () => tried === key) || live;
  const tryingRef = useRef(trying);
  tryingRef.current = trying;
  // Fixed for the frame's life: a new address is a new frame (the caller keys it). A preview shows the
  // tile as it rests on a board: its cover (the tile base reads the view from the address, once, so that
  // the open view is a document of its own).
  const [cover] = useState(() => frameAddress(url, 'cover'));
  const [whole] = useState(() => frameAddress(url, 'open'));
  const [open, setOpen] = useState(live);
  /** Dropped: it navigated away (a second load), or it took the keyboard by itself. */
  const [stopped, setStopped] = useState<'navigated' | 'keyboard' | null>(null);
  const [shown, setShown] = useState(0);
  const tokensRef = useRef(tokens);
  const connectionRef = useRef<{ setTheme: (tokens: ThemeTokens) => void; stop: () => void } | null>(null);
  const ready = useRef(false);
  const loads = useRef(0);
  const staleRef = useRef(onStale);
  staleRef.current = onStale;
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  const [initial] = useState(() => ({ name, example }));

  useLayoutEffect(() => {
    const frame = ref.current?.contentWindow;
    if (!frame) return;
    ready.current = false;
    loads.current = 0;
    const answerer = previewAnswerer({ name: initial.name, example: initial.example, theme: () => tokensRef.current });
    // Only from the frame that has the keyboard.
    const escaped = () => {
      if (document.activeElement === ref.current) escapeRef.current?.();
    };
    const connection = connectPreview(frame, answerer, () => tokensRef.current.style, () => (ready.current = true), escaped);
    connectionRef.current = connection;
    return () => {
      connectionRef.current = null;
      connection.stop();
    };
  }, [initial, shown, stopped, open]);

  // The keyboard arriving in the frame: the person's, while it is tried; never the frame's own doing.
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    // Tried: as a widget of one's own, it has the keyboard after the person's own action. Not tried: nothing may have it (the person's
    // pointer and Tab cannot reach it, it is inert to them).
    const own = ownWidgetVerdict();
    return guardFrame(frame, {
      decide: (evidence) => (tryingRef.current ? own(evidence) : 'stop'),
      onStopped: () => {
        setTried(null);
        connectionRef.current?.stop();
        setStopped('keyboard');
      },
    });
  }, [shown, stopped, open]);

  // What is tried is brought into sight, once it has the height it is tried in: "Try it" stands outside the
  // frame, and with the frame scrolled out of sight (under the pinned bar or above the window) the watch
  // below would end the try the moment it began.
  useLayoutEffect(() => {
    if (trying && !live) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [trying, live]);

  // While tried: a press or the focus anywhere else, or the card out of sight, ends it.
  useEffect(() => {
    const frame = ref.current;
    if (!trying || live || !frame) return;
    // The frame's own box and its "Try it" button are inside; everything else is not.
    const outside = (target: EventTarget | null) => !(target instanceof Node && (box.current?.contains(target) || tryIn?.contains(target)));
    const onPress = (event: Event) => outside(event.target) && setTried(null);
    const onFocus = (event: FocusEvent) => event.target !== frame && outside(event.target) && setTried(null);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('focusin', onFocus, true);
    const seen = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((records) => records.some((r) => !r.isIntersecting) && setTried(null));
    if (box.current) seen?.observe(box.current);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('focusin', onFocus, true);
      seen?.disconnect();
      takeKeyboard(frame);
    };
  }, [trying, live, tryIn]);

  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  useEffect(() => {
    if (!open) return;
    openRef.current?.(true);
    return () => openRef.current?.(false);
  }, [open]);

  // Gone from the page while tried: nothing is tried any more.
  useEffect(() => () => (tried === key ? setTried(null) : undefined), [key]);

  useEffect(() => {
    if (tokensRef.current === tokens) return;
    tokensRef.current = tokens;
    connectionRef.current?.setTheme(tokens);
  }, [tokens]);

  // A document that loaded a second time navigated away: dropped, and the plain tile in its place.
  if (stopped === 'navigated') {
    return (
      <div className="gallery-plain" data-stopped="" aria-hidden="true">
        <span>{title}</span>
      </div>
    );
  }
  // One that took the keyboard by itself: its title, the line, and the way to show it again.
  if (stopped === 'keyboard') {
    return (
      <div className="gallery-plain preview-stopped" data-stopped="keyboard">
        <span>{title}</span>
        <p className="preview-stopped-line" role="status" data-testid="frame-stopped">
          <KeyboardIcon size={13} /> {t('It took the keyboard by itself, so the board stopped it.')}
        </p>
        <button type="button" className="button button-small" onClick={() => (setStopped(null), setShown((n) => n + 1))}>
          {t('Show it again')}
        </button>
      </div>
    );
  }
  // "Try it", where the card has its place.
  const mark = opens && !trying;
  const tryButton = (
    <button
      type="button"
      className={mark ? 'icon-button preview-try preview-try-card' : small ? 'button button-small preview-try' : 'button preview-try'}
      title={mark ? t('Try it') : undefined}
      aria-pressed={trying}
      aria-label={trying ? t('Done trying: {title}', { title }) : t('Try it: {title}', { title })}
      onClick={() => {
        if (opens && !trying) setOpen(true);
        setTried(trying ? null : key);
      }}
    >
      {trying ? <CheckIcon size={12} /> : mark ? <ExpandIcon size={13} /> : <TryIcon size={13} />}
      {!mark && (trying ? t('Done#trying') : t('Try it'))}
    </button>
  );
  return (
    <div ref={box} className="preview" data-trying={trying && !live ? '' : undefined} data-open={open ? '' : undefined}>
      {tryIn && createPortal(tryButton, tryIn)}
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
        data-preview-frame={name}
        onLoad={() => {
          loads.current += 1;
          // A document loads once; a second load means it navigated away.
          if (loads.current > 1) {
            connectionRef.current?.stop();
            setTried(null);
            setStopped('navigated');
            return;
          }
          const loaded = ref.current;
          window.setTimeout(() => {
            if (!ready.current && loads.current === 1 && ref.current === loaded) staleRef.current?.();
          }, READY_WITHIN_MS);
        }}
      />
    </div>
  );
}
