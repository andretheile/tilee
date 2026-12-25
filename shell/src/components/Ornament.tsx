// A piece of the pattern of a board (looks/ornament.ts), in a look with `mosaic`: in the middle of the
// top bar, and in the grid's free places. For the eye only; the look's own file colours and spaces it.

import type { BoardResponse, StyleLook, ThemeTokens } from '../shared/index.ts';
import { memo, useMemo } from 'react';
import { useLook } from '../look.ts';
import { boardTitle } from '../tile-names.ts';
import { MOTIFS, patternOf } from '../looks/ornament.ts';

const SPREAD = 1.03;

interface OrnamentProps {
  /** Which pattern (looks.ts): the one made of the board's name, another one, or none, which is plain tiles. */
  mosaic: StyleLook['mosaic'];
  /** The board's name. */
  name: string;
  /** Where the piece begins in the pattern, and how many tiles it has. */
  x: number;
  y: number;
  columns: number;
  rows: number;
  style?: React.CSSProperties;
}

export const Ornament = memo(function Ornament({ mosaic, name, x, y, columns, rows, style }: OrnamentProps) {
  const at = useMemo(() => patternOf(mosaic, name), [mosaic, name]);
  // In the bar a tile is wider than high. The name's pattern is cut there; the others, whose lines go on in the next tile, are stretched.
  const fit = mosaic === 'name' ? 'xMidYMid slice' : 'none';
  return (
    <div className="ornament" data-plain={at ? undefined : ''} aria-hidden="true" style={{ '--columns': columns, '--rows': rows, ...style } as React.CSSProperties}>
      {Array.from({ length: columns * rows }, (_, i) => {
        const tile = at?.(x + (i % columns), y + Math.floor(i / columns));
        if (!tile || tile.motif === null) return <span key={i} data-ground={tile?.colours[0]} />;
        const { second, third } = MOTIFS[tile.motif]!;
        return (
          <svg key={i} viewBox="0 0 100 100" preserveAspectRatio={fit} focusable="false" data-ground={tile.colours[0]}>
            {/* A little larger than the tile, so that no hair of the ground shows along its edges. */}
            <g transform={`translate(50 50) scale(${tile.mirrorX ? -SPREAD : SPREAD} ${tile.mirrorY ? -SPREAD : SPREAD}) rotate(${tile.turn}) translate(-50 -50)`}>
              <path d={second} data-glaze={tile.colours[1]} />
              {third && <path d={third} data-glaze={tile.colours[2]} />}
            </g>
          </svg>
        );
      })}
    </div>
  );
});

/** The tiles of the pattern in the top bar: all of them on a phone, the first six on a wide screen, each over a column (the look's file). */
const BAR_TILES = 8;

/** The piece in the top bar, the row over the board's first; nothing in a look without a pattern, or while the person has none. */
export function BarOrnament({ board, tokens }: { board: BoardResponse; tokens: ThemeTokens }) {
  const { mosaic } = useLook(tokens);
  return mosaic && mosaic !== 'none' ? <Ornament mosaic={mosaic} name={boardTitle(board.board.title)} x={3} y={-1} columns={BAR_TILES} rows={1} /> : null;
}
