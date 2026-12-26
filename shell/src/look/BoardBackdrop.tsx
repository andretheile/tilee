import { Backdrop } from '../components/Backdrop.tsx';
import type { ThemeFile, ThemeTokens } from '../shared/index.ts';
import { usePicture } from './picture.ts';

/** What is behind the person's own board, their picture too. It is apart from Backdrop.tsx, as a visitor's page has nothing to do with the hub's answers for a person. */
export function BoardBackdrop({ theme, tokens }: { theme: Pick<ThemeFile, 'background' | 'wears'>; tokens: ThemeTokens }) {
  const picture = usePicture();
  return <Backdrop background={theme.background} tokens={tokens} pictureUrl={picture?.url ?? null} ownLook={theme.wears !== undefined} />;
}
