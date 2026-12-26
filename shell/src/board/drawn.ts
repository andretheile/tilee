import type { ComponentProps } from 'react';
import type { Tile } from '../components/Tile.tsx';
import type { ThemeTokens } from '../shared/index.ts';
import type { TileTrouble } from '../tile/index.ts';

type TileProps = ComponentProps<typeof Tile>;

/** What the tiles and the folders of the board are drawn with, wherever they stand. */
export interface Drawn {
  every: Pick<TileProps, 'board' | 'client' | 'tasks' | 'onSecrets' | 'onProjects' | 'onHub'>;
  /** What is a tile's own of it. */
  one: (tile: string) => Partial<TileProps>;
  tokens: ThemeTokens;
  /** What went wrong in the frames of the person's tiles, for the marks of folders' covers. */
  trouble: Readonly<Record<string, TileTrouble>>;
  /** A tile's title, or the name it has on the board. */
  titleOf: (tile: string) => string;
}

export const tileProps = ({ every, one, tokens }: Drawn, tile: string) => ({ ...every, tokens, ...one(tile), name: tile });
