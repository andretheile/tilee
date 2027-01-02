import type { BoardResponse } from '../../server/index.ts';
import { hasOwnPage, parseWidgetRef, type ThemeTokens } from '../../shared/index.ts';
import { usePaint } from '../../parts/paint.ts';
import { shownTitle } from '../names.ts';
import { phoneSwitch } from '../now-lines.ts';
import { newsSwitch } from '../TileNews.tsx';
import { OwnTile } from './OwnTile.tsx';
import { MemoryTile, MissingTile, NotSharedTile } from './PlainTiles.tsx';
import { SharedTile } from './SharedTile.tsx';
import { onBoard, type Standing } from './standing.ts';

export interface TileProps extends Omit<Standing, 'onOpen' | 'onFull'> {
  /** The tile as the board names it. */
  name: string;
  board: BoardResponse;
  tokens: ThemeTokens;
  /** The key of the folder it is in, on that folder's page: it opens there, over the folder. */
  folder?: string | null;
  /** Opens the settings at Secrets, for a widget whose script misses one. */
  onSecrets?: () => void;
  /** Opens the settings at Projects, for a tile whose project is not there or failed, or at its project's card. */
  onProjects?: (project?: string) => void;
}

/**
 * One entry of the board: the person's own tile, one that someone shares with them (`@owner/name`), or a reference to one
 * that is not, or no longer, shared with them.
 */
export function Tile({ name, board, tokens, folder = null, onSecrets, onProjects, ...standing }: TileProps) {
  const at = onBoard(name, folder, standing);
  const info = board.widgets[name];
  const ref = parseWidgetRef(name);
  const { paint } = usePaint(tokens, at.paintAs ?? name);
  if (!ref) {
    if (!info) return <MissingTile name={name} board={board} at={at} paint={paint} />;
    if (info.manifest.kind === 'memory') return <MemoryTile name={name} board={board} at={at} paint={paint} />;
    return <OwnTile name={name} board={board} info={info} tokens={tokens} at={at} folder={folder} onSecrets={onSecrets} onProjects={onProjects} />;
  }
  if (!info?.shared) return <NotSharedTile name={name} board={board} at={at} paint={paint} />;
  const { manifest, revision, url, embed, site, people, shared } = info;
  return (
    <SharedTile
      tile={{ ref: name, name: ref.name, title: shownTitle(manifest), owner: shared.owner, server: shared.server, revision, url, embed, site, access: shared.access, people }}
      tokens={tokens}
      at={at}
      phone={phoneSwitch(board, name, !hasOwnPage(manifest))}
      news={newsSwitch(board, name)}
    />
  );
}
