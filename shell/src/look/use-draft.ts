// The look as the person changes it in the settings: every change shows on the board at once and goes to it a moment after the
// last one, where it is part of the history. A change that still waits as the settings close is sent then.

import { useEffect, useRef, useState } from 'react';
import { revealNextLook } from '../parts/hooks.ts';
import type { OwnLook } from '../server/index.ts';
import { DEFAULT_THEME, type ThemeFile, type ThemeStyle } from '../shared/index.ts';
import { tidyTheme, withoutLook } from './theme-file.ts';
import { closeSettings } from '../parts/settings-window.ts';
import { chosenTheme, previewTheme, removeLook, saveTheme, tryLook, type HasLook } from './theme.ts';

/** The look is sent this long after the last change. */
const SEND_AFTER_MS = 600;

/** Makes another look of the one that is there. */
export type ChangeLook = (to: (now: ThemeFile) => ThemeFile) => void;

/** `board`: as the hub has it, without a look that the person only tries. */
export function useDraftLook(board: HasLook) {
  // A look is chosen here, so one that the person is only trying (TryLook.tsx) goes back as the settings
  // open, and what they show and send is the look the board has.
  const [draft, setDraft] = useState<ThemeFile>(() => tidyTheme(chosenTheme(board) ?? DEFAULT_THEME));
  useEffect(() => tryLook(null), []);
  const latest = useRef(draft);
  const timer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  const save = (theme: ThemeFile): Promise<boolean> => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    return saveTheme(theme);
  };

  /** Shows the change at once (the person's own: the only one that plays the reveal); sends it a moment after the last one. */
  const change: ChangeLook = (to) => {
    const theme = tidyTheme(to(latest.current));
    latest.current = theme;
    setDraft(theme);
    revealNextLook();
    previewTheme(theme);
    dirty.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(theme), SEND_AFTER_MS);
  };

  /** Shows a look on the board itself, out of the settings. It is kept there, or the way back leads here again. */
  const tryOut = (look: string | { style: ThemeStyle }) => {
    // A change that still waits goes first: the look comes over it.
    if (dirty.current) void save(latest.current);
    revealNextLook();
    tryLook(look, 'settings');
    closeSettings();
  };

  /** Removes a look of the person's own. The hub takes it off a board that wears it, so nothing is sent for that here. */
  const remove = async ({ name }: OwnLook) => {
    // A change that still waits goes first: it may name this look.
    if (dirty.current) await save(latest.current);
    await removeLook(name);
    if (latest.current.look !== name) return;
    latest.current = withoutLook(latest.current);
    setDraft(latest.current);
  };

  // Closing sends what is still waiting, or drops a preview that was never changed.
  useEffect(
    () => () => {
      if (dirty.current) void save(latest.current);
      else previewTheme(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return { draft, change, tryOut, remove };
}
