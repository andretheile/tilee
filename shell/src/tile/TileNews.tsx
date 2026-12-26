// What others changed since the person last looked: one quiet line under a tile's title, "Mira added 3
// things", and "New in Shopping list" on the cover of a folder that has such tiles. A press opens the tile
// (or the folder), × puts the line away; either way the person has looked. The hub works it out when a
// visit begins (crates/sharing), and the line stays as it is until the page is left: what changes
// meanwhile shows by itself, and a tile does not move under the hand that uses it. Not on a wall (wall.ts).

import { CloseIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import type { TileSwitch } from '../parts/TileMenuPopover.tsx';
import type { TileNews } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';
import { wall } from '../wall.ts';
import { useAround } from './around.ts';
import { joinAnd } from './names.ts';
import { news, setTileNews, tellsNews, tileOpened } from './news.ts';

/** What a tile's line says, or null. */
function useTileNews(key: string): TileNews | null {
  const lines = useHeld(news);
  return useAround((page) => tellsNews(page.board(), key)) ? (lines[key] ?? null) : null;
}

/** The person's own switch in the tile's menu, where others may change the tile. */
export function newsSwitch(board: BoardResponse, key: string): TileSwitch | undefined {
  const told = wall ? undefined : board.widgets[key]?.news;
  return told && { on: told.on, toggle: () => void setTileNews(key, !told.on).catch(() => {}) };
}

/** "Mira", "Mira and Theo", "Mira, Theo and others", "Someone"; `several` for a language whose verb asks. */
function whoOf({ by, others }: TileNews): { who: string; several: boolean } {
  if (by.length === 0) return { who: t('Someone'), several: false };
  const names = joinAnd(others ? [...by, t('others#news')] : by);
  return { who: names, several: by.length > 1 || others };
}

function newsText(news: TileNews): string {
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
export function TileNewsLine({ dataKey, title, onOpen }: { dataKey: string; title: string; onOpen?: () => void }) {
  const line = useTileNews(dataKey);
  return line && <NewsLine text={newsText(line)} title={title} onOpen={onOpen} onAway={() => tileOpened(dataKey)} />;
}

/** A folder's cover names at most this many tiles; of more, two and how many there are besides. */
const NAMED = 3;

/** On a folder's cover: which of its tiles others changed. Opening the folder shows what at each of them. */
export function FolderNewsLine({ board, tiles, titleOf, title, onOpen }: { board: BoardResponse; tiles: readonly string[]; titleOf: (key: string) => string; title: string; onOpen: () => void }) {
  const lines = useHeld(news);
  const changed = tiles.filter((key) => tellsNews(board, key) && lines[key]);
  if (changed.length === 0) return null;
  const names = changed.slice(0, changed.length > NAMED ? NAMED - 1 : NAMED).map(titleOf);
  const more = changed.length - names.length;
  const text = t('New in {tiles}', { tiles: joinAnd(more > 0 ? [...names, t('{n} more#tiles', { n: more })] : names) });
  return <NewsLine text={text} title={title} onOpen={onOpen} onAway={() => changed.forEach((key) => tileOpened(key))} />;
}
