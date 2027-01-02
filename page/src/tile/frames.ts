// One message listener for all widget frames. A message is accepted only when its source is the
// contentWindow of the frame the shell created for that widget.

import type { TileAskRequest } from '../shared/index.ts';
import { keyboardSeenAt } from '../parts/focus-guard.ts';
import type { QueryParam } from '../server/index.ts';
import type { WidgetToShellMessage } from './frame-messages.ts';

/** A plain value, as a query or an action takes it. */
const isPlainValue = (v: unknown): v is QueryParam =>
  v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 4000);

type Handler = (message: WidgetToShellMessage) => void;

const handlers = new Map<HTMLIFrameElement, Handler>();
let listening = false;

/** The lowest a tile's report of its drawn band may reach, in the frame's pixels: far below any tile's frame. */
const MAX_EXTENT = 4000;

function parse(data: unknown): WidgetToShellMessage | null {
  if (!data || typeof data !== 'object') return null;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case 'board:ready':
      return { type: 'board:ready' };
    case 'board:set-data': {
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      // board.update says which version it wrote on; setData says nothing.
      if (!('base' in message)) return { type: 'board:set-data', id: message.id, data: message.data };
      const base = message.base;
      if (base !== null && (typeof base !== 'string' || base.length > 64)) return null;
      const after = typeof message.after === 'number' || typeof message.after === 'string' ? { after: message.after } : {};
      return { type: 'board:set-data', id: message.id, data: message.data, base, ...after };
    }
    case 'board:error':
      return {
        type: 'board:error',
        // i18n-ignore: the widget's own message, or a word for its developer when it gave none.
        message: String(message.message ?? 'Error').slice(0, 2000),
        stack: typeof message.stack === 'string' ? message.stack.slice(0, 8000) : '',
      };
    case 'board:open-link':
      if (typeof message.url !== 'string' || message.url.length > 8192) return null;
      return { type: 'board:open-link', url: message.url };
    case 'board:open':
      return { type: 'board:open' };
    case 'board:file-drag':
      return { type: 'board:file-drag' };
    // The page's own keys, by name; any other is nobody's business here.
    case 'board:key':
      if (message.key !== 'Escape' && message.key !== 'Meta+K') return null;
      return { type: 'board:key', key: message.key };
    case 'board:empty':
      if (typeof message.empty !== 'boolean') return null;
      return { type: 'board:empty', empty: message.empty };
    case 'board:extent': {
      // A band of the tile's own frame, no more: finite, in order, and at most 4000 pixels down.
      const { top, bottom, more } = message;
      if (typeof top !== 'number' || typeof bottom !== 'number' || typeof more !== 'boolean') return null;
      if (!Number.isFinite(top) || !Number.isFinite(bottom) || top < 0 || top > bottom || bottom > MAX_EXTENT) return null;
      return { type: 'board:extent', top, bottom, more, cut: message.cut === true };
    }
    case 'board:query': {
      // A name and plain values. The hub checks the values against their kinds;
      // here only what cannot be one is turned away, and answered so (params: null).
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      if (typeof message.name !== 'string' || message.name.length > 64) return null;
      const raw = message.params;
      const plain = Array.isArray(raw) && raw.length <= 32 && raw.every(isPlainValue);
      return { type: 'board:query', id: message.id, name: message.name, params: plain ? (raw as QueryParam[]) : null };
    }
    case 'board:run': {
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      if (typeof message.name !== 'string' || message.name.length > 64) return null;
      const input = message.input;
      const plain = input !== null && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length <= 32 && Object.values(input).every(isPlainValue);
      return { type: 'board:run', id: message.id, name: message.name, input: plain ? (input as Record<string, QueryParam>) : null };
    }
    case 'board:start':
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      if (typeof message.what !== 'string' || message.what.length > 80) return null;
      return { type: 'board:start', id: message.id, what: message.what };
    case 'board:mark': {
      // A key, and a value or what to clear; nothing else of the message
      // goes on, a person's name least of all: the hub sets the mark of the person looking.
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      if (typeof message.key !== 'string' || message.key.length === 0 || message.key.length > 512) return null;
      // Several keys to clear at once, as one change.
      const keys = message.keys;
      if (keys !== undefined) {
        if (message.clear !== 'mine' && message.clear !== 'all') return null;
        if (!Array.isArray(keys) || keys.length === 0 || keys.length > 500 || !keys.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 512)) return null;
        return { type: 'board:mark', id: message.id, key: message.key, keys: keys as string[], clear: message.clear };
      }
      if (message.clear === 'mine' || message.clear === 'all') return { type: 'board:mark', id: message.id, key: message.key, clear: message.clear };
      if (message.clear !== undefined) return null;
      return { type: 'board:mark', id: message.id, key: message.key, value: message.value === undefined ? true : message.value };
    }
    // The tile's lines for Now, checked where they are taken (nowLinesOf).
    case 'board:now':
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      return { type: 'board:now', id: message.id, lines: message.lines };
    case 'board:graph': {
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      const { note } = message;
      return { type: 'board:graph', id: message.id, note: typeof note === 'string' && note.length <= 200 ? note : null };
    }
    case 'board:ask':
      if (typeof message.id !== 'number' && typeof message.id !== 'string') return null;
      return { type: 'board:ask', id: message.id, request: askRequest(message.request) };
    default:
      return null;
  }
}

const shortText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;

/**
 * What a tile wants to ask, with its known parts only and each within its bounds; null when one is
 * something else. It fills the page's window, where the person sees and changes all of it; its change
 * is checked there (rules/item-change.ts), and the hub checks everything again.
 */
function askRequest(value: unknown): TileAskRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { text, answers, need, until, change } = value as Record<string, unknown>;
  if (!shortText(text, 1000)) return null;
  if (answers !== undefined && !(Array.isArray(answers) && answers.length <= 5 && answers.every((answer) => shortText(answer, 200)))) return null;
  if (need !== undefined && need !== 'all' && !(typeof need === 'number' && Number.isInteger(need) && need >= 1 && need <= 30)) return null;
  if (until !== undefined && until !== null && !shortText(until, 64)) return null;
  if (change !== undefined && change !== null && (typeof change !== 'object' || Array.isArray(change))) return null;
  return {
    text,
    ...(answers ? { answers: answers as string[] } : {}),
    ...(need === undefined ? {} : { need: need as number | 'all' }),
    ...(until ? { until: until as string } : {}),
    ...(change ? { change } : {}),
  };
}

function onMessage(event: MessageEvent): void {
  // Sandboxed frames without allow-same-origin always have the opaque origin "null".
  if (event.origin !== 'null' || !event.source) return;
  const handler = handlerOf(event.source);
  if (!handler) return;
  const message = parse(event.data);
  if (message) handler(message);
}

function handlerOf(source: MessageEventSource): Handler | undefined {
  for (const [frame, handler] of handlers) if (frame.contentWindow === source) return handler;
  return undefined;
}

/** Its window is asked for only as messages come: a browser makes the window of a frame that has nothing in it yet only for whoever asks, and that takes long. */
export function registerFrame(frame: HTMLIFrameElement, handler: Handler): () => void {
  if (!listening) {
    window.addEventListener('message', onMessage);
    listening = true;
  }
  handlers.set(frame, handler);
  return () => {
    if (handlers.get(frame) === handler) handlers.delete(frame);
  };
}

/**
 * Opens a widget's link in a new tab: http and https only, without opener
 * or referrer, and only while the browser still counts the user's click as active. A widget can
 * therefore link out, but cannot open tabs on its own.
 *
 * The activation also counts after a click anywhere in the shell, so the frame must in addition
 * be the focused element: a click inside a frame focuses it. That keeps one widget from using a
 * click on another tile, or on the page around it.
 */
export function openWidgetLink(raw: string, frame: HTMLIFrameElement | null): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!pressedOn(frame)) return false;
  window.open(url.href, '_blank', 'noopener,noreferrer');
  return true;
}

/**
 * Whether the person has just pressed, tapped or typed in this frame: the browser still counts their
 * action as active, and the frame is the focused element, which a press inside a frame makes it. A
 * press on another tile, on the page around it or in a second frame of the same tile is not one.
 * Opening a link (above), setting a mark and what a tile's buttons do outside of it ask this, and a write of another account's tile (below).
 */
export function pressedOn(frame: HTMLIFrameElement | null): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  if (!activation?.isActive) return false;
  return frame !== null && document.activeElement === frame;
}

/**
 * A key of the page's own that was pressed in `frame` and that its tile did not use ('board:key'):
 * the page gets it as if it had been pressed on the frame's element, so that whatever takes it
 * elsewhere (the open chat, a folder's page, an opened tile's window) takes it here, in the same
 * order. Only from the frame that has the keyboard. Escape goes on to the dialog the frame is in,
 * whose own Escape the browser gives only to keys the page sees. The browser counts Escape as no
 * action of the person's, any other key it does (pressedOn).
 */
export function keyFrom(frame: HTMLIFrameElement | null, key: 'Escape' | 'Meta+K'): void {
  if (!frame || document.activeElement !== frame || !document.hasFocus()) return;
  const escape = key === 'Escape';
  if (!escape && !pressedOn(frame)) return;
  const taken = !frame.dispatchEvent(new KeyboardEvent('keydown', { ...(escape ? { key } : { key: 'k', metaKey: true }), bubbles: true, cancelable: true }));
  const dialog = frame.closest<HTMLDialogElement>('dialog[open]');
  if (escape && !taken && dialog && dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
}

/**
 * How long after the keyboard left a frame a write of its still comes from the person's action in it:
 * a field that saves when it is left (a `change` or `blur` handler) sends its write only after the
 * press elsewhere that took the keyboard out of the frame, a few milliseconds later.
 */
const LEFT_MS = 1000;

/**
 * Whether a write of another account's tile comes from the person's own action in this very frame:
 * they just pressed, tapped or typed in it (pressedOn), or the browser counts an action of theirs and
 * the frame had the keyboard until a moment ago, as when they leave a field that saves on leaving. A
 * press on another tile or on the page around it is not one, so that such a tile cannot wait for the
 * person's next press anywhere on the board to save, which would tell its owner when they look.
 */
export function actedIn(frame: HTMLIFrameElement | null, at: number = performance.now()): boolean {
  if (pressedOn(frame)) return true;
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return frame !== null && activation?.isActive === true && at - keyboardSeenAt(frame) <= LEFT_MS;
}
