// What others changed since the person last looked: one quiet line under a tile's title, "Mira added 3
// things", and "New in Shopping list" on the cover of a folder that has such tiles. A press opens the tile
// (or the folder), × puts the line away; either way the person has looked. The hub works it out when a
// visit begins (hub/src/tile-news.ts), and the line stays as it is until the page is left: what changes
// meanwhile shows by itself, and a tile does not move under the hand that uses it. Not on a wall (wall.ts).

import { useSyncExternalStore } from 'react';
import type { BoardResponse, TileNews } from '@tilee/hub/shared';
import type { BoardClient } from '../client.ts';
import { t } from '../i18n/index.ts';
import { joinAnd } from '../tile-names.ts';
import { wall } from '../wall.ts';
import { CloseIcon } from './icons.tsx';
import type { TileSwitch } from './PushAddress.tsx';

/** Whether the person is told what others change in a tile: only where others may change it, and never on a wall. */
export const tellsNews = (board: BoardResponse | null, key: string): boolean => !wall && board?.widgets[key]?.news?.on === true;

/** What a tile's line says, or null. */
export function useTileNews(client: BoardClient, key: string): TileNews | null {
  return useSyncExternalStore(client.subscribe, () => {
    const { board, tileNews } = client.getState();
    return tellsNews(board, key) ? (tileNews[key] ?? null) : null;
  });
}

/** The person's own switch in the tile's menu, where others may change the tile. */
export function newsSwitch(board: BoardResponse, key: string, client: BoardClient): TileSwitch | undefined {
  const news = wall ? undefined : board.widgets[key]?.news;
  return news && { on: news.on, toggle: () => void client.setTileNews(key, !news.on).catch(() => {}) };
}

/** "Mira", "Mira and Theo", "Mira, Theo and others", "Someone"; `several` for a language whose verb asks. */
function whoOf({ by, others }: TileNews): { who: string; several: boolean } {
  if (by.length === 0) return { who: t('Someone'), several: false };
  const names = joinAnd(others ? [...by, t('others#news')] : by);
  return { who: names, several: by.length > 1 || others };
}

export function newsText(news: TileNews): string {
  if (news.by.length === 0 && !news.others) return t('Changed since you last looked');
  const { who, several } = whoOf(news);
  const what = news.n === null || news.n === 1 ? t('something#news') : t('{n} things#news', { n: news.n });
  const words = { who, what };
  switch (news.did) {
    case 'added':
      return several ? t('{who} added {what}#several', words) : t('{who} added {what}', words);
    case 'removed':
      return several ? t('{who} removed {what}#several', words) : t('{who} removed {what}', words);
    case 'ticked':
      return several ? t('{who} ticked off {what}#several', words) : t('{who} ticked off {what}', words);
    case 'unticked':
      return several ? t('{who} unticked {what}#several', words) : t('{who} unticked {what}', words);
    case 'changed':
      return several ? t('{who} changed {what}#several', words) : t('{who} changed {what}', words);
  }
}

function NewsLine({ text, title, onOpen, onAway }: { text: string; title: string; onOpen?: () => void; onAway: () => void }) {
  return (
    <div className="tile-news" data-testid="tile-news">
      {onOpen ? (
        <button
          type="button"
          className="tile-news-text"
          aria-label={t('{news}. Open {title}', { news: text, title })}
          onClick={(event) => {
            // The line goes; the title has the keyboard again when what opens is closed.
            event.currentTarget.closest('article')?.querySelector<HTMLElement>('.tile-title-button')?.focus({ preventScroll: true });
            onOpen();
          }}
        >
          <span>{text}</span>
        </button>
      ) : (
        <p className="tile-news-text">
          <span>{text}</span>
        </p>
      )}
      <button type="button" className="icon-button" aria-label={t('Dismiss “{title}”', { title: text })} title={t('Dismiss')} onClick={onAway}>
        <CloseIcon size={11} />
      </button>
    </div>
  );
}

/** Under the title of a tile that others changed. */
export function TileNewsLine({ client, dataKey, title, onOpen }: { client: BoardClient; dataKey: string; title: string; onOpen?: () => void }) {
  const news = useTileNews(client, dataKey);
  return news && <NewsLine text={newsText(news)} title={title} onOpen={onOpen} onAway={() => client.tileOpened(dataKey)} />;
}

/** A folder's cover names at most this many tiles; of more, two and how many there are besides. */
const NAMED = 3;

/** On a folder's cover: which of its tiles others changed. Opening the folder shows what at each of them. */
export function FolderNewsLine({ client, board, tiles, titleOf, title, onOpen }: { client: BoardClient; board: BoardResponse; tiles: readonly string[]; titleOf: (key: string) => string; title: string; onOpen: () => void }) {
  const lines = useSyncExternalStore(client.subscribe, () => client.getState().tileNews);
  const changed = tiles.filter((key) => tellsNews(board, key) && lines[key]);
  if (changed.length === 0) return null;
  const names = changed.slice(0, changed.length > NAMED ? NAMED - 1 : NAMED).map(titleOf);
  const more = changed.length - names.length;
  const text = t('New in {tiles}', { tiles: joinAnd(more > 0 ? [...names, t('{n} more#tiles', { n: more })] : names) });
  return <NewsLine text={text} title={title} onOpen={onOpen} onAway={() => changed.forEach((key) => client.tileOpened(key))} />;
}
