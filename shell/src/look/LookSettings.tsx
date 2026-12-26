// The settings of the board's look: light or dark, the looks and the person's own ones, the background, the size of the
// text, and what else may be changed of a look.

import { useEffect, useId, useRef, useState } from 'react';
import type { BoardResponse } from '../server/index.ts';
import { DEFAULT_THEME, presetOf, themeScheme, type OwnLook, type ThemeFile, type ThemeFontSize } from '../shared/index.ts';
import { LookCards, lookText, ownLookTitle } from './StylePicker.tsx';
import { WithHint } from '../components/Hint.tsx';
import { PlugIcon } from '../components/icons.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { prefersDark, revealNextLook } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { waitsForWake } from '../parts/edits.ts';
import { leavesOpen, tidyTheme, withLook, withoutLook, withStyle } from './theme-file.ts';
import { Adjustments } from './Adjustments.tsx';
import { Background } from './Background.tsx';
import { OwnLooks } from './OwnLooks.tsx';
import { chosenTheme, previewTheme, removeLook, saveTheme, tryLook, useThemeOnItsWay, type HasLook } from './theme.ts';

/** The look is sent this long after the last change. */
const SEND_AFTER_MS = 600;

/** `shown`: the size of the letter that stands for the choice, a step of the page's type scale. */
const SIZES: { value: ThemeFontSize; label: string; shown: string; name: () => string }[] = [
  { value: 'small', label: 'A', shown: 'var(--fs-xs)', name: () => t('Small') },
  { value: 'medium', label: 'A', shown: 'var(--fs-l)', name: () => t('Medium') },
  { value: 'large', label: 'A', shown: 'var(--fs-xl)', name: () => t('Large') },
  { value: 'xlarge', label: 'A', shown: 'var(--fs-2xl)', name: () => t('Extra large') },
];

interface LookSettingsProps {
  /** As the hub has it, without a look that the person only tries. */
  board: HasLook & Pick<BoardResponse, 'workspace'>;
  /** What the person sees the board called, for the name of a look they save as a file. */
  boardName: string;
  /** A change reaches the board: it wakes a sleeping workspace, or is made on the hub. */
  online: boolean;
  /** Hands the beginning of a request to the builder; undefined for a person without one. */
  onBuilder?: (text: string) => void;
}

/**
 * Every change shows on the board at once and goes to it a moment after the last one, where it is part of the history. A
 * change that still waits as the settings close is sent then.
 */
export function LookSettings({ board, boardName, online, onBuilder }: LookSettingsProps) {
  // A look is chosen here, so one that the person is only trying (TryLook.tsx) goes back as the settings
  // open, and what they show and send is the look the board has.
  const [draft, setDraft] = useState<ThemeFile>(() => tidyTheme(chosenTheme(board) ?? DEFAULT_THEME));
  useEffect(() => tryLook(null), []);
  const onItsWay = useThemeOnItsWay();
  const latest = useRef(draft);
  const timer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  const save = (theme: ThemeFile): Promise<boolean> => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    return saveTheme(theme);
  };

  /** Shows the change at once (the person's own: the only one that plays the reveal); sends it a moment after the last one. */
  const change = (next: ThemeFile) => {
    const theme = tidyTheme(next);
    latest.current = theme;
    setDraft(theme);
    revealNextLook();
    previewTheme(theme);
    dirty.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(theme), SEND_AFTER_MS);
  };
  const set = (patch: Partial<ThemeFile>) => change({ ...latest.current, ...patch });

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

  const scheme = themeScheme(draft, prefersDark());
  const looks = board.looks ?? [];
  const worn = looks.find(({ name }) => name === draft.look);
  const group = useId();

  return (
    <fieldset className="settings-body" disabled={!online}>
      {!online && (
        <p className="dialog-notice" role="status">
          <PlugIcon size={13} /> {t('Your AI is offline, so the look cannot be changed now. Try again once it is back.')}
        </p>
      )}
      {online && waitsForWake(onItsWay, board.workspace) && <WaitingForWorkspace />}

      <section className="settings-section">
        <WithHint about={t('Light or dark')} hint={draft.mode === 'auto' && presetOf(draft).darkFirst && t('Neon is made for the dark, so Automatic shows it dark.')}>
          <h3 className="settings-heading">{t('Light or dark')}</h3>
        </WithHint>
        <div className="segmented" role="radiogroup" aria-label={t('Light or dark')}>
          {(['auto', 'light', 'dark'] as const).map((mode) => (
            <label key={mode}>
              <input type="radio" name={group} checked={draft.mode === mode} onChange={() => set({ mode })} />
              <span>{mode === 'auto' ? t('Automatic') : mode === 'light' ? t('Light') : t('Dark')}</span>
            </label>
          ))}
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Choose a look')}</h3>
        <LookCards theme={draft} label={t('Choose a look')} onPick={(style) => change(withStyle(latest.current, style))} />
      </section>

      {(looks.length > 0 || onBuilder) && (
        <OwnLooks looks={looks} theme={draft} onPick={(look) => change(withLook(latest.current, look))} onRemove={remove} onBuilder={onBuilder && (() => onBuilder(t('Make me a look for my board: ')))} />
      )}

      {leavesOpen(draft, 'background') && <Background theme={draft} scheme={scheme} onChange={set} />}

      <section className="settings-section settings-pair">
        <div>
          <h3 className="settings-heading">{t('Text size')}</h3>
          <div className="segmented" role="radiogroup" aria-label={t('Text size')}>
            {SIZES.map((size) => (
              <label key={size.value} title={size.name()}>
                <input type="radio" name="font-size" aria-label={size.name()} checked={draft.fontSize === size.value} onChange={() => set({ fontSize: size.value })} />
                <span className="size-label" style={{ fontSize: size.shown }}>
                  {size.label}
                </span>
              </label>
            ))}
          </div>
        </div>
        {leavesOpen(draft, 'density') && (
          <div>
            <h3 className="settings-heading">{t('Spacing')}</h3>
            <div className="segmented" role="radiogroup" aria-label={t('Spacing')}>
              {(['comfortable', 'compact'] as const).map((density) => (
                <label key={density}>
                  <input type="radio" name="density" checked={draft.density === density} onChange={() => set({ density })} />
                  <span>{density === 'comfortable' ? t('Comfortable') : t('Compact')}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </section>

      <Adjustments theme={draft} title={worn ? ownLookTitle(worn) : lookText(draft).name()} boardName={boardName} change={(to) => change(to(latest.current))} />

      <footer className="settings-reset">
        <button type="button" className="button" onClick={() => change({ ...DEFAULT_THEME })}>
          {t('Back to the defaults')}
        </button>
      </footer>
    </fieldset>
  );
}
