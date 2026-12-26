// What others changed in a tile since the person last looked (crates/sharing): the hub says it when a visit begins, and is
// told when the person looked.

import { held } from '../parts/held.ts';
import { hubFetch } from '../reach.ts';
import { ask, type TileNews } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';
import { wall } from '../wall.ts';
import { around } from './around.ts';

/** What the tiles' lines say, by data key. A line stays for the whole visit unless the person opens its tile or puts it away. */
export const news = held<Readonly<Record<string, TileNews>>>({});

/** A visit begins: `board` is the answer that was asked what others changed. */
export function visitBegins(board: BoardResponse): void {
  news.set(Object.fromEntries(Object.entries(board.widgets).flatMap(([key, { news: said }]) => (said?.line ? [[key, said.line]] : []))));
}

/** Whether the person is told what others change in a tile, and the hub when they looked: only where others may change it, and never on a wall. */
export const tellsNews = (board: BoardResponse | null, key: string): boolean => !wall && board?.widgets[key]?.news?.on === true;

/** The tiles that the hub is about to be told the person looked at. */
let looked: string[] = [];

/** The person had the tile in view: what others changed up to now is no news at the next visit. Its line stays for this one. */
export function tileSeen(key: string): void {
  if (!tellsNews(around().board(), key)) return;
  looked.push(key);
  if (looked.length > 1) return;
  // Those of one moment go together. If it does not arrive, the next visit says once more what it said now.
  queueMicrotask(() => {
    const tiles = looked;
    looked = [];
    void hubFetch('/api/tile-news/looked', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tiles }) }).catch(() => {});
  });
}

/** The person opened the tile, or put its line away. */
export function tileOpened(key: string): void {
  tileSeen(key);
  drop(key);
}

function drop(key: string): void {
  if (!Object.hasOwn(news.get(), key)) return;
  const { [key]: _, ...others } = news.get();
  news.set(others);
}

/** The person's own switch in the tile's menu: whether they are told what others change in it. The board shows it at once. */
export async function setTileNews(key: string, on: boolean): Promise<void> {
  const { board, show, refresh } = around();
  const now = board();
  const info = now?.widgets[key];
  if (now && info) show({ ...now, widgets: { ...now.widgets, [key]: { ...info, news: { on } } } });
  drop(key);
  try {
    await ask('PUT /api/tile-news/switch', { body: { tile: key, on } });
  } finally {
    void refresh();
  }
}
