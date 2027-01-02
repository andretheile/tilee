// The look the board shows, with what the person chose of its layout (looks.ts, lookOf). The tokens
// carry only what tiles need; Today's and the chat's place are the page's own.

import { createContext, useContext } from 'react';
import { STYLE_LOOKS, type StyleLook, type ThemeTokens } from '../shared/index.ts';

/** Set by the board's page (SignedIn.tsx); null on the pages around it, which show a look as it is. */
export const LookInUse = createContext<StyleLook | null>(null);

export function useLook(tokens: ThemeTokens): StyleLook {
  return useContext(LookInUse) ?? STYLE_LOOKS[tokens.style];
}
