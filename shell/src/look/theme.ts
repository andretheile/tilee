// The theme that the page shows: the board's own, one that is on its way there, one that the Look settings show before
// anything is sent, or the board's with a look that the person only tries.

import { t } from '../i18n/index.ts';
import { holdReload } from '../parts/page-build.ts';
import { boardAgain, edits, type Pending } from '../parts/edits.ts';
import { madeOf, store, type Read } from '../parts/store.ts';
import { askOnce, outcomeOf, RefusedError, whenSignedOut, type BoardResponse, type OwnLook } from '../server/index.ts';
import type { LookCss, ThemeFile, ThemeStyle } from '../shared/index.ts';
import { lookStyle, sentTheme, withLook, withStyle, type OfferedLook } from './theme-file.ts';

/** What the board has of it: its theme, and the looks of the person's own. */
export interface HasLook {
  theme: ThemeFile;
  looks?: readonly OwnLook[];
  /** What it had before the server gave every board the standard look. */
  lookBefore?: ThemeFile;
}

const onItsWay = edits<ThemeFile>({
  name: 'theme',
  put: (theme) => askOnce('PUT /api/theme', { body: sentTheme(theme) }),
  of: (board) => board.theme,
  notMade: (reason) => t('The new look wasn’t saved. {reason}', { reason }),
});
const previewed = store<ThemeFile | null>(null);
/** What the settings let the person try: one of their own looks by its name, one of those that every board has, or CSS over the look they have. */
export type FromSettings = string | { style: ThemeStyle } | { css: LookCss };
/** A look to try: one of these, or one that the gallery offers. */
type Tried = FromSettings | OfferedLook;
type Shown = Exclude<FromSettings, string> | OwnLook;

/** The look that is tried. Nothing of it is stored: the page opened again shows the board's own look. */
export const triedLook = store<Tried | null>(null);

/** It is tried from the settings: going back leads there. */
const triedFromSettings = store(false);
export const useTriedFromSettings = triedFromSettings.use;

/** CSS that the person wrote and tried last. They find it again in the settings when they come back to them without having kept it. */
export const writtenCss = store<LookCss | null>(null);

// Nobody has it but this page.
holdReload(() => previewed.get() !== null);
whenSignedOut(() => {
  previewed.set(null);
  triedLook.set(null);
  writtenCss.set(null);
});

/** Shows a theme at once, before anything is sent; null goes back to the board's own. */
export function previewTheme(theme: ThemeFile | null): void {
  previewed.set(theme);
  if (theme) triedLook.set(null);
}

/** Shows a look on the person's board, on this page only; null goes back to the one it has. `keepLook` takes the one that shows. */
export function tryLook(look: Tried | null, from?: 'settings'): void {
  triedFromSettings.set(look !== null && from === 'settings');
  triedLook.set(look);
}

/** The look that the person is trying, in a component; null while they try none. */
export const useTriedLook = (board: HasLook | null): Shown | null => lookTried(board, triedLook.use());

function lookTried(board: HasLook | null, tried: Tried | null): Shown | null {
  if (tried !== null && typeof tried === 'object') return 'look' in tried ? tried.look : tried;
  return board?.looks?.find((look) => look.name === tried) ?? null;
}

/** Whether a board with this theme has the look already. */
export function wears(theme: ThemeFile, look: Shown): boolean {
  if ('css' in look) return JSON.stringify(theme.css) === JSON.stringify(look.css);
  return 'style' in look ? !theme.look && lookStyle(theme) === look.style : theme.look === look.name;
}

/** The look that is tried is the board's from now on; `theme` is the one that shows. Rejects when a look of the gallery did not come. */
export async function keepLook(theme: ThemeFile): Promise<void> {
  const tried = triedLook.get();
  if (tried === null || typeof tried === 'string' || !('look' in tried)) return void (await saveTheme(theme));
  await tried.take(theme);
  if (triedLook.get() === tried) triedLook.set(null);
}

/** Sends a theme. It shows until the board has it, and goes back when it was not saved: then the answer is false. */
export function saveTheme(theme: ThemeFile): Promise<boolean> {
  previewed.set(null);
  triedLook.set(null);
  return onItsWay.send(theme);
}

/** The change of the theme that is on its way, in a component. */
export const useThemeOnItsWay: () => Pending<ThemeFile> | null = onItsWay.use;

/** Removes a look of the person's own: a board that wears it shows the look below it. Rejects with the reason when it was not done. */
export async function removeLook(name: string): Promise<void> {
  const { trigger, outcome: done } = await askOnce('DELETE /api/looks/{name}', { name });
  const outcome = done ?? (await outcomeOf(trigger));
  // i18n-ignore: the workspace's sentence is shown as it says it
  if (!outcome?.ok) throw new RefusedError(outcome?.message || t('Couldn’t remove it.'), (outcome?.message && outcome.messageSaid) || null);
  await boardAgain();
}

/** The theme as the person chose it: without a look that they are only trying. */
export const chosenTheme = (board: HasLook | null): ThemeFile | undefined => previewed.get() ?? onItsWay.get()?.value ?? board?.theme;

/** The same in a component. */
export function useChosenTheme(board: HasLook | null): ThemeFile | undefined {
  const [chosen, sent] = [previewed.use(), onItsWay.use()];
  return chosen ?? sent?.value ?? board?.theme;
}

/** The hub's next board is here: a theme that it has is no longer on its way, and a look that it wears by now, or no longer has, is not tried any more. */
export function themeSeen(board: BoardResponse): void {
  onItsWay.seen(board);
  const look = lookTried(board, triedLook.get());
  if (!look || wears(board.theme, look)) triedLook.set(null);
}

/** The theme that shows for a board: the same object as long as nothing of it changes, however often the page is drawn. */
export const shownTheme = (board: Read<HasLook | null>): Read<ThemeFile | null> =>
  madeOf([board, previewed, onItsWay, triedLook], (has, chosen, sent, tried) => {
    const theme = chosen ?? sent?.value ?? has?.theme ?? null;
    const look = lookTried(has, tried);
    if (!theme || !look || wears(theme, look)) return theme;
    if ('css' in look) return { ...theme, css: look.css };
    return 'style' in look ? withStyle(theme, look.style) : withLook(theme, look);
  });
