// The colour of a tile or a folder, in a look that gives each of them one of its own (shared/theme/paints.ts).

import { useMemo, type CSSProperties } from 'react';
import { painted, paintOf, themeCssVariables, tileTokens, type ThemeTokens } from '../shared/index.ts';

/** What an entry is drawn with. */
interface InPaint {
  /** The board's variables once more, for all that is in its element; undefined in a look whose tiles all have the board's colours. */
  paint?: CSSProperties;
  /** What its page is given. */
  tokens: ThemeTokens;
}

/** `ref`: a tile as the board names it, or `folder:<key>`. */
export function usePaint(board: ThemeTokens, ref: string): InPaint {
  return useMemo(() => {
    const tokens = tileTokens(board, ref);
    return tokens === board ? { tokens } : { paint: { ...themeCssVariables(tokens), colorScheme: tokens.mode } as CSSProperties, tokens };
  }, [board, ref]);
}

/** For a thing that shows which tile it is of: the tile's colour as `--paint`. Nothing in a look whose tiles all have the board's colours. */
export function paintMark({ paints, mode }: ThemeTokens, ref: string): { 'data-paint'?: string; style?: CSSProperties } {
  return paints ? { 'data-paint': '', style: { '--paint': painted(paints.mix, paintOf(ref, paints), mode).surface } as CSSProperties } : {};
}
