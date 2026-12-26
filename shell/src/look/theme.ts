// The theme that the page shows: the board's own, one that is on its way there, one that the Look settings show before
// anything is sent, or the board's with a look of the person's own that they only try.

import { useMemo } from 'react';
import { RefusedError } from '../request.ts';
import { t } from '../i18n/index.ts';
import { edits, type Pending } from '../parts/edits.ts';
import { store } from '../parts/store.ts';
import { askOnce, outcomeOf, whenSignedOut } from '../server/index.ts';
import type { BoardResponse, OwnLook, ThemeFile } from '../shared/index.ts';
import { sentTheme, withLook } from '../theme-file.ts';

/** What the board has of it: its theme, and the looks of the person's own. */
type Has = Pick<BoardResponse, 'theme' | 'looks'>;

const onItsWay = edits<ThemeFile>({
  name: 'theme',
  put: (theme) => askOnce('PUT /api/theme', { body: sentTheme(theme) }),
  of: (board) => board.theme,
  notMade: (reason) => t('The new look was not saved. {reason}', { reason }),
});
const previewed = store<ThemeFile | null>(null);
/** The name of the look that is tried. Nothing of it is stored: the page opened again shows the board's own look. */
const tried = store<string | null>(null);

whenSignedOut(() => {
  previewed.set(null);
  tried.set(null);
});

/** Shows a theme at once, before anything is sent; null goes back to the board's own. */
export function previewTheme(theme: ThemeFile | null): void {
  previewed.set(theme);
  if (theme) tried.set(null);
}

/** Shows a look of the person's own on their board, on this page only; null goes back to the one it has. `saveTheme` with the theme that shows takes it. */
export const tryLook = (name: string | null): void => tried.set(name);

/** The look that the person is trying, in a component; null while they try none. */
export const useTriedLook = (board: Has | null): OwnLook | null => lookTried(board, tried.use());

const lookTried = (board: Has | null, name: string | null): OwnLook | null => board?.looks?.find((look) => look.name === name) ?? null;

/** Sends a theme. It shows until the board has it, and goes back when it was not saved: then the answer is false. */
export function saveTheme(theme: ThemeFile): Promise<boolean> {
  previewed.set(null);
  tried.set(null);
  return onItsWay.send(theme);
}

/** The change of the theme that is on its way, in a component. */
export const useThemeOnItsWay: () => Pending<ThemeFile> | null = onItsWay.use;

/** Removes a look of the person's own: a board that wears it shows the look below it, once it is loaded again. Rejects with the reason when it was not done. */
export async function removeLook(name: string): Promise<void> {
  const { trigger, outcome: done } = await askOnce('DELETE /api/looks/{name}', { name });
  const outcome = done ?? (await outcomeOf(trigger));
  // i18n-ignore: the workspace's sentence is shown as it says it
  if (!outcome?.ok) throw new RefusedError(outcome?.message || t('It could not be removed.'), (outcome?.message && outcome.messageSaid) || null);
}

/** The theme as the person chose it: without a look that they are only trying. */
export const chosenTheme = (board: Has | null): ThemeFile | undefined => previewed.get() ?? onItsWay.get()?.value ?? board?.theme;

/** The hub's next board is here: a theme that it has is no longer on its way, and a look that it wears by now, or no longer has, is not tried any more. */
export function themeSeen(board: BoardResponse): void {
  onItsWay.seen(board);
  const look = lookTried(board, tried.get());
  if (!look || look.name === board.theme.look) tried.set(null);
}

/** The theme to show for a board: the same object as long as nothing of it changes, however often the page is drawn. */
export function useShownTheme(board: Has | null): ThemeFile | undefined {
  const chosen = previewed.use();
  const sent = onItsWay.use();
  const look = useTriedLook(board);
  const theme = chosen ?? sent?.value ?? board?.theme;
  return useMemo(() => (theme && look && theme.look !== look.name ? withLook(theme, look) : theme), [theme, look]);
}
