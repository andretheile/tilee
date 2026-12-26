// The colours that may be changed of a look, in the settings: its colour plate and its accent.

import type { CSSProperties } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { t } from '../i18n/index.ts';
import { COLOR_PLATES, presetAccent, presetOf, STYLE_LOOKS, THEME_PALETTES, type themeScheme, type ThemeFile, type ThemePalette } from '../shared/index.ts';
import { lookText } from './StylePicker.tsx';

const PALETTE_NAMES: Record<ThemePalette, () => string> = {
  travertine: () => t('Travertine'),
  alabaster: () => t('Alabaster'),
  linen: () => t('Linen'),
  sage: () => t('Sage'),
  slate: () => t('Slate'),
  clay: () => t('Clay'),
};

const ACCENTS = ['#c44628', '#b4532a', '#1d5a3b', '#2b59c3', '#4f7cff', '#d9468f', '#b7791f', '#0f766e', '#57534e'];

interface ChoiceProps<T> {
  theme: ThemeFile;
  /** Light or dark, as the look shows now. */
  scheme: ReturnType<typeof themeScheme>;
  /** Undefined is the look's own. */
  onPick: (value: T | undefined) => void;
}

export function PaletteChoice({ theme, scheme, onPick }: ChoiceProps<ThemePalette>) {
  const plates = [{ palette: undefined, plate: presetOf(theme)[scheme] }, ...THEME_PALETTES.map((palette) => ({ palette, plate: COLOR_PLATES[palette][scheme] }))];
  return (
    <section className="settings-section">
      <h4 className="settings-heading">{t('Colour plate')}</h4>
      <div className="palette-options" role="radiogroup" aria-label={t('Colour plate')}>
        {plates.map(({ palette, plate }) => (
          <button key={palette ?? ''} type="button" role="radio" aria-checked={theme.palette === palette} className="palette-option" onClick={() => onPick(palette)}>
            <span
              className="palette-swatch"
              aria-hidden="true"
              style={{ '--plate-bg': plate.bg, '--plate-surface': plate.surface, '--plate-border': plate.border } as CSSProperties}
            />
            <span>{palette ? PALETTE_NAMES[palette]() : t('From the look')}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function AccentChoice({ theme, scheme, onPick }: ChoiceProps<string>) {
  // In a look whose accent is the second colour of its print, its own is the red it prints today in.
  const own = STYLE_LOOKS[theme.style].print ? presetOf(theme)[scheme].danger : presetAccent(theme, scheme);
  const { accent: text } = lookText(theme);
  return (
    <section className="settings-section">
      <WithHint about={text?.name() ?? t('Accent')} hint={text?.hint()}>
        <h4 className="settings-heading">{text?.name() ?? t('Accent')}</h4>
      </WithHint>
      <div className="accent-row" role="radiogroup" aria-label={t('Accent colour')}>
        <button
          type="button"
          role="radio"
          aria-checked={theme.accent === undefined}
          className="accent-swatch accent-own"
          title={t("The look's own: {color}", { color: own })}
          aria-label={t("The look's own accent")}
          style={{ '--swatch': own } as CSSProperties}
          onClick={() => onPick(undefined)}
        >
          <span>{t('Choose a look')}</span>
        </button>
        {ACCENTS.map((accent) => (
          <button
            key={accent}
            type="button"
            role="radio"
            aria-checked={theme.accent === accent}
            className="accent-swatch"
            aria-label={t('Accent {color}', { color: accent })}
            title={accent}
            style={{ '--swatch': accent } as CSSProperties}
            onClick={() => onPick(accent)}
          />
        ))}
        <label className="accent-custom" title={t('Any colour')}>
          <input type="color" aria-label={t('Custom accent colour')} value={theme.accent ?? own} onChange={(event) => onPick(event.target.value.toLowerCase())} />
        </label>
      </div>
    </section>
  );
}
