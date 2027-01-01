// A preview of the library: another person's widget, or a starter, or
// the owner's prepared copy, running in a sandboxed frame of this page. It is code that someone else
// wrote, so the page answers it here and nowhere else, apart from the code that answers the
// person's own widgets (frames.ts and WidgetFrame.tsx), so that no path of that code can be reached
// from a preview by mistake.
//
// What a preview gets: its `board:init` once, in answer to its first `board:ready`, with the
// example as its data and the viewer's theme; `board:set-data` answered as the board would answer
// it, kept in this frame's memory alone; a theme that changes. What it never gets: anything of the
// viewer (no widget's name or data, no token, no `by`), an answer to a query (`board:query` is
// refused) or an action (`board:run`, too), a tab (`board:open-link` is ignored), or a request to the hub on its behalf (its
// `board:error` is ignored too, never reported). This module imports nothing that talks to the hub,
// and needs no DOM: Preview.tsx listens to the frames and posts what this answers.

import { lookForTile, type ThemeTokens } from '../shared/index.ts';
import type { ShellToWidgetMessage } from './frame-messages.ts';

/**
 * The `updatedAt` a preview frame is told with its example data in `board:init`, so that
 * `board.update` can base a write on it. A preview's writes stay in the page's memory.
 */
export const PREVIEW_UPDATED_AT = '1970-01-01T00:00:00.000Z';

/** As the SDK limits a write: what a preview may keep at most, as JSON. */
export const PREVIEW_DATA_MAX_BYTES = 1024 * 1024;

// What a preview's code is told is for its developer, and stays English.
// i18n-ignore
const NO_QUERIES = 'Queries are not available in a preview: it has no data of anyone.';
// i18n-ignore
const NO_ACTIONS = 'A preview does nothing outside of itself: board.run and board.start work only on the board of the tile\'s owner.';
// i18n-ignore
const NOT_JSON = 'board.setData: the value is not JSON, or larger than 1 MB.';

interface PreviewOptions {
  /** The name the SDK reports: the entry's own widget name, never one of the viewer's. */
  name: string;
  /** The example the preview shows: copied, so that a write changes this frame's copy only. */
  example: unknown;
  /** The viewer's theme tokens, as they are when the frame asks. */
  theme: () => ThemeTokens;
}

/**
 * What the page answers a preview, without a DOM: `receive` takes one message as it came (anything
 * at all) and gives the messages to post back, none for one it ignores. Tested in shell/test/preview.test.ts.
 */
export interface PreviewAnswerer {
  receive(raw: unknown): ShellToWidgetMessage[];
  /** The message for a new theme; none before the frame was given its init. */
  theme(tokens: ThemeTokens): ShellToWidgetMessage[];
  /** Whether the frame has asked for its init (it is a widget that started). */
  readonly ready: boolean;
}

/** A JSON value as a copy of its own, or undefined when it is none or too large. */
function jsonCopy(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    if (json === undefined || json.length > PREVIEW_DATA_MAX_BYTES) return undefined;
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

const isId = (id: unknown): id is number | string => (typeof id === 'number' && Number.isFinite(id)) || (typeof id === 'string' && id.length <= 64);

/** Somebody else's tile may be shown here: CSS of the person's own is for their own. */
const look = ({ tileCss: _own, ...tokens }: ThemeTokens) => lookForTile(tokens);

export function previewAnswerer(options: PreviewOptions): PreviewAnswerer {
  const name = options.name;
  let data: unknown = jsonCopy(options.example) ?? null;
  let updatedAt = PREVIEW_UPDATED_AT;
  let writes = 0;
  let answered = false;
  /** Never anybody: a preview's data was changed by nobody the page would name. */
  const state = () => ({ data: jsonCopy(data) ?? null, updatedAt, by: null, byMe: false });

  return {
    get ready() {
      return answered;
    },
    theme(tokens) {
      return answered ? [{ type: 'board:theme', ...look(tokens) }] : [];
    },
    receive(raw) {
      if (!raw || typeof raw !== 'object') return [];
      const message = raw as Record<string, unknown>;
      switch (message.type) {
        case 'board:ready':
          // Once per frame, as for every widget.
          if (answered) return [];
          answered = true;
          return [{ type: 'board:init', name, ...look(options.theme()), readOnly: false, ...state() }];
        case 'board:set-data': {
          const id = message.id;
          if (!isId(id)) return [];
          const hasBase = 'base' in message;
          const base = message.base;
          if (hasBase && base !== null && (typeof base !== 'string' || base.length > 64)) return [];
          const next = jsonCopy(message.data);
          if (next === undefined) return [{ type: 'board:set-data-result', id, ok: false, error: NOT_JSON }];
          // board.update wrote on a version that is not this frame's any more: as the board answers it.
          if (hasBase && base !== updatedAt) return [{ type: 'board:set-data-result', id, ok: false, error: 'changed', code: 'changed', ...state() }];
          data = next;
          writes += 1;
          // A version of its own for every write, counted from the example's; no clock of the viewer's.
          updatedAt = new Date(Date.parse(PREVIEW_UPDATED_AT) + writes * 1000).toISOString();
          return [
            { type: 'board:set-data-result', id, ok: true, updatedAt },
            { type: 'board:data', ...state() },
          ];
        }
        case 'board:query': {
          const id = message.id;
          if (!isId(id)) return [];
          return [{ type: 'board:query-result', id, ok: false, error: NO_QUERIES, code: 'not_available' }];
        }
        case 'board:run':
        case 'board:start': {
          const id = message.id;
          if (!isId(id)) return [];
          return [{ type: message.type === 'board:run' ? 'board:run-result' : 'board:start-result', id, ok: false, error: NO_ACTIONS, code: 'not_here' }];
        }
        // A link opens no tab, and an error goes nowhere: neither is anybody's business here.
        case 'board:open-link':
        case 'board:error':
        default:
          return [];
      }
    },
  };
}
