// A piece of the pattern a board has from its name (looks/ornament.ts), in a look with `mosaic`: in
// the middle of the top bar, and in the grid's free places. For the eye only; the look's own file
// colours and spaces it.

import { STYLE_LOOKS, type BoardResponse, type ThemeTokens } from '@tilee/hub/shared';
import { memo, useMemo } from 'react';
import { MOTIFS, ornament } from '../looks/ornament.ts';
import { boardTitle } from './Chrome.tsx';

const SPREAD = 1.03;

interface OrnamentProps {
  /** The board's name, which gives the pattern. */
  name: string;
  /** Where the piece begins in the pattern, and how many tiles it has. */
  x: number;
  y: number;
  columns: number;
  rows: number;
  style?: React.CSSProperties;
}

export const Ornament = memo(function Ornament({ name, x, y, columns, rows, style }: OrnamentProps) {
  const at = useMemo(() => ornament(name), [name]);
  return (
    <div className="ornament" aria-hidden="true" style={{ '--columns': columns, '--rows': rows, ...style } as React.CSSProperties}>
      {Array.from({ length: columns * rows }, (_, i) => {
        const tile = at(x + (i % columns), y + Math.floor(i / columns));
        const { second, third } = MOTIFS[tile.motif]!;
        return (
          <svg key={i} viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" focusable="false" data-ground={tile.colours[0]}>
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

/** The piece in the top bar, the row over the board's first; nothing in a look without the pattern. */
export function BarOrnament({ board, tokens }: { board: BoardResponse; tokens: ThemeTokens }) {
  return STYLE_LOOKS[tokens.style].mosaic ? <Ornament name={boardTitle(board.board.title)} x={3} y={-1} columns={BAR_TILES} rows={1} /> : null;
}
