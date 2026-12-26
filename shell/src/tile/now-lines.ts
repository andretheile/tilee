// What a tile says for Today while its page is open (`board.now`), on the way to the hub, and whether it goes to the
// person's phone too.

import type { TilePhone } from '../parts/TileMenuPopover.tsx';
import { ask, whenSignedOut, type BoardResponse } from '../server/index.ts';
import type { NowLineInput } from '../shared/index.ts';
import { wall } from '../parts/wall.ts';
import { around } from './around.ts';

/** A tile's lines go to the hub at most this often. */
const GAP_MS = 2000;

/** The lines last sent (as JSON), when, and what waits to be sent after them. */
interface Said {
  sent: string | null;
  at: number;
  waiting: readonly NowLineInput[] | null;
  timer: number | undefined;
}

const said = new Map<string, Said>();
// What waits is the person's who was here, and what the hub has of it is not what it has of the next one's.
whenSignedOut(() => {
  for (const one of said.values()) window.clearTimeout(one.timer);
  said.clear();
});

/** A tile's lines as text to compare, without whether the person dismissed one. */
const linesJson = (lines: readonly NowLineInput[]) => JSON.stringify(lines.map(({ text, from, until, due, done }) => ({ text, from, until, due, done })));

/**
 * A tile's lines for Now, from its frame: of a tile on the person's board, their own or one someone shares with them (kept
 * for the person alone). Lines the hub has already from the page (not those its script said, nor those of a rule of the
 * person's) are not sent again, and a tile's lines go at most once every GAP_MS (the latest wins), so that a tile that says
 * something new at every turn costs the hub little.
 */
export function setNowLines(key: string, lines: readonly NowLineInput[]): void {
  const board = around().board();
  if (!board || !Object.hasOwn(board.widgets, key)) return;
  const one: Said = said.get(key) ?? { sent: linesJson(board.nowLines.filter((line) => line.widget === key && !line.script && !line.rule)), at: 0, waiting: null, timer: undefined };
  said.set(key, one);
  if (one.timer === undefined && linesJson(lines) === one.sent) return;
  one.waiting = lines;
  one.timer ??= window.setTimeout(() => sendNow(key, one), Math.max(0, one.at + GAP_MS - Date.now()));
}

function sendNow(key: string, one: Said): void {
  const lines = one.waiting;
  one.timer = undefined;
  one.waiting = null;
  if (!lines) return;
  const json = linesJson(lines);
  if (json === one.sent) return;
  one.sent = json;
  one.at = Date.now();
  ask('PUT /api/now-lines', { body: { widget: key, lines: [...lines] } }).catch(() => {
    // Not taken (the hub cannot be reached): said again at the tile's next turn.
    one.sent = null;
  });
}

/** A tile's lines show in this page's Today, which a wall does not have, or go to the person's phone. */
export const heardUnseen = (key: string): boolean => !wall || around().board()?.phone?.on.includes(key) === true;

/** A tile's lines in Today also to the person's phone (Telegram), or not; the board shows the switch at once. */
async function setPhone(tile: string, on: boolean): Promise<void> {
  const { board, show, refresh } = around();
  const now = board();
  if (now?.phone) {
    const others = now.phone.on.filter((other) => other !== tile);
    show({ ...now, phone: { ...now.phone, on: on ? [...others, tile] : others } });
  }
  try {
    await (on ? ask('PUT /api/tile-phone/{tile}', { tile }) : ask('DELETE /api/tile-phone/{tile}', { tile }));
  } finally {
    void refresh();
  }
}

/**
 * The switch that sends a tile's lines in Today to the person's phone too: on their own board, while
 * Telegram is paired (the board says which tiles are on), for a tile that can say lines (not an embed
 * or a site).
 */
export function phoneSwitch({ phone, view = 'draft' }: BoardResponse, key: string, noLines: boolean): TilePhone | undefined {
  if (!phone || noLines || view !== 'draft') return undefined;
  const on = phone.on.includes(key);
  return { on, held: phone.held.includes(key), toggle: () => void setPhone(key, !on).catch(() => {}) };
}
