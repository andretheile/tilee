import { Fragment, type MouseEventHandler, type ReactNode } from 'react';
import { AlertIcon, FolderIcon } from '../parts/icons.tsx';
import { useNarrow } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { entryKey, folderTiles, GRID_GAP, GRID_ROW_HEIGHT, phoneOrder, STYLE_LOOKS, type PinnedFolder, type PinnedTile, type ThemeTokens } from '../shared/index.ts';
import { usePaint } from '../parts/paint.ts';
import { openFolder } from '../parts/sheet.ts';
import { FolderNewsLine, LineWords, Tile, TileLine, tileWrong } from '../tile/index.ts';
import { tileProps, type Drawn } from './drawn.ts';

/** What a cover of the page's making needs besides its lines: its bar, its padding and the line "Also: …". */
const COVER_ROOM = 66;
/** One line of such a cover: the tile's title above, and the tile itself in its form of one line. */
const LINE = 56;
/** The most lines such a cover shows. */
const LINES_MOST = 4;

/** How many of its tiles a cover of the page's making shows as lines at a height of `h` rows, `gap` pixels between two (looks.ts): four at 3, two at 2. */
function linesAt(h: number, gap: number = GRID_GAP): number {
  const height = h * GRID_ROW_HEIGHT + (h - 1) * gap;
  return Math.max(0, Math.min(LINES_MOST, Math.floor((height - COVER_ROOM) / LINE)));
}

/** A folder's tiles as its cover names them on a narrow screen: its cover tile first, then the rest in the phone's order. */
export function phoneCover(folder: PinnedFolder): PinnedTile[] {
  const order = phoneOrder(folder.subTiles);
  const cover = order.find((tile) => tile.widget === folder.cover);
  return cover ? [cover, ...order.filter((tile) => tile !== cover)] : order;
}

interface FolderCoverProps {
  folder: PinnedFolder;
  name: string;
  drawn: Drawn;
  tokens: ThemeTokens;
  /** The folder's own menu. */
  menu: ReactNode;
  /** As one line of a list: the names of its tiles. */
  line?: string;
}

/**
 * A folder on the board: its bar names it and opens its page. With a cover tile, that tile's cover
 * and a line at its foot that names the folder's tiles, the cover tile first and in bold. Without one,
 * the page makes the cover: a line per tile (its title, then the tile itself in its form of one line),
 * as many as fit and at most four, and the rest named in one line. A press on the lines opens the
 * folder; the tiles in them take no pointer and no keyboard. Either way its menu is the folder's: what
 * there is to do with one of its tiles, the cover tile too, is in the folder. As one `line` of a list the
 * folder shows its cover tile's form of one line, or the names of its tiles (`line`).
 */
export function FolderCover({ folder, name, drawn, tokens, menu, line }: FolderCoverProps) {
  const { board, tasks, trouble, titleOf } = drawn;
  // On a narrow screen the folder's tiles in its column's order, its cover tile still first.
  const narrow = useNarrow();
  const tiles = (narrow ? phoneCover(folder) : folderTiles(folder)).map(({ widget }) => widget);
  const open = () => openFolder(folder.folder);
  const key = entryKey(folder);
  const { paint } = usePaint(tokens, key);
  // The one mark of a tile, when any tile of the folder has something wrong; what waits for an answer is only among the notices.
  const isWrong = (tile: string) => tileWrong(board, tile, tasks, trouble[tile] !== undefined);
  const wrong = tiles.some(isWrong);
  const news = <FolderNewsLine board={board} tiles={tiles} titleOf={titleOf} title={name} onOpen={open} />;
  // It has its cover tile's colour, until the person chose one for the folder itself.
  const paintAs = tokens.paints?.of?.[key] === undefined ? undefined : key;
  if (folder.cover !== undefined)
    return <Tile {...tileProps(drawn, folder.cover)} tokens={tokens} paintAs={paintAs} zone="pinned" folderCover={{ name, open, foot: <Foot titles={tiles.map(titleOf)} onClick={open} />, news, menu, wrong }} line={line} />;
  const count = linesAt(folder.h, STYLE_LOOKS[tokens.style].gap);
  const lines = tiles.slice(0, count);
  const rest = tiles.slice(count).map(titleOf).join(', ');
  return (
    <article className="tile folder-cover" style={paint} data-zone="pinned" data-line={line === undefined ? undefined : ''} aria-label={name}>
      <header className="tile-bar">
        <button type="button" className="tile-title tile-title-button" aria-label={t('Open {title}', { title: name })} onClick={open}>
          <FolderIcon size={14} />
          {name}
        </button>
        {wrong && <WrongMark title={name} className="tile-mark" size={14} />}
        {menu && <span className="tile-actions">{menu}</span>}
      </header>
      {news}
      <div className="folder-lines" onClick={open}>
        {lines.map((tile) => (
          <div className="folder-line" key={tile} data-line={tile}>
            <div className="folder-line-head">
              <span className="folder-line-title">{titleOf(tile)}</span>
              {/* A tile of the folder that has something wrong, a broken one too (whose line has nothing else): the bar's sign. */}
              {isWrong(tile) && <WrongMark title={titleOf(tile)} className="folder-line-mark" size={12} />}
            </div>
            <TileLine name={tile} board={board} tokens={tokens} folder={key} />
          </div>
        ))}
        {rest && <p className="folder-also">{lines.length > 0 ? t('Also: {names}', { names: rest }) : rest}</p>}
      </div>
      <LineWords line={line} />
    </article>
  );
}

/** Below a cover tile: the folder's tiles, the cover tile first. */
function Foot({ titles, onClick }: { titles: readonly string[]; onClick: MouseEventHandler }) {
  return (
    <p className="folder-foot" onClick={onClick}>
      {titles.map((title, index) => (
        <Fragment key={index}>
          {index > 0 && ', '}
          {index === 0 ? <strong>{title}</strong> : title}
        </Fragment>
      ))}
    </p>
  );
}

function WrongMark({ title, className, size }: { title: string; className: string; size: number }) {
  return (
    <span className={`tile-alert ${className}`} role="img" aria-label={t('Something is wrong with {title}. Look in the notifications.', { title })} title={t('Something is wrong. Look in the notifications.')}>
      <AlertIcon size={size} />
    </span>
  );
}
