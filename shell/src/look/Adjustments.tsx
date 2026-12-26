// What may be changed of a look, in the settings: its version, where Today and the chat stand, its pattern, colours, letters
// and corners, each only where the look leaves it open.

import { useId } from 'react';
import { PatternCards, lookText, VariantCards } from '../components/StylePicker.tsx';
import { WithHint } from '../components/Hint.tsx';
import { prefersDark } from '../hooks.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { COLOR_PLATES, FONT_STACKS, presetAccent, presetOf, STYLE_LOOKS, THEME_PALETTES, themeScheme, variantsOf, type ThemeFile, type ThemeFont, type ThemePalette } from '../shared/index.ts';
import { isAdjusted, layoutOf, leavesOpen, lookStyle, unadjusted, withLayout, withVariant } from '../theme-file.ts';

const PALETTE_NAMES: Record<ThemePalette, () => string> = {
  travertine: () => t('Travertine'),
  alabaster: () => t('Alabaster'),
  linen: () => t('Linen'),
  sage: () => t('Sage'),
  slate: () => t('Slate'),
  clay: () => t('Clay'),
};

const ACCENTS = ['#c44628', '#b4532a', '#1d5a3b', '#2b59c3', '#4f7cff', '#d9468f', '#b7791f', '#0f766e', '#57534e'];

const FONTS: { value: ThemeFont; label: () => string }[] = [
  { value: 'atelier', label: () => t('Atelier') },
  { value: 'system', label: () => t('System') },
  { value: 'serif', label: () => t('Serif') },
  { value: 'mono', label: () => t('Mono') },
  { value: 'rounded', label: () => t('Rounded') },
];

interface AdjustmentsProps {
  theme: ThemeFile;
  /** The name of the look that is changed. */
  title: string;
  boardName: string;
  change: (to: (theme: ThemeFile) => ThemeFile) => void;
}

export function Adjustments({ theme, title, boardName, change }: AdjustmentsProps) {
  const set = (patch: Partial<ThemeFile>) => change((now) => ({ ...now, ...patch }));
  const scheme = themeScheme(theme, prefersDark());
  const preset = presetOf(theme);
  const look = STYLE_LOOKS[theme.style];
  const text = lookText(theme);
  // In a look whose accent is the second colour of its print, its own is the red it prints today in.
  const ownAccent = look.print ? preset[scheme].danger : presetAccent(theme, scheme);
  const layout = layoutOf(theme);
  const ids = { accent: useId(), radius: useId(), today: useId(), chat: useId() };
  return (
    <details className="fold fold-plain look-adjust">
      <summary>{t('Adjust “{look}”', { look: title })}</summary>
      <div className="fold-body">
        {!theme.look && variantsOf(lookStyle(theme)).length > 0 && (
          <section className="settings-section">
            <h4 className="settings-heading">{t('Version')}</h4>
            <VariantCards theme={theme} onPick={(variant) => change((now) => withVariant(now, variant))} />
          </section>
        )}

        {look.adjusts && (
          <section className="settings-section settings-pair">
            <div>
              <h4 className="settings-heading">{t('Today')}</h4>
              <div className="segmented" role="radiogroup" aria-label={t('Today')}>
                {(['headline', 'card'] as const).map((today) => (
                  <label key={today}>
                    <input type="radio" name={ids.today} checked={layout.today === today} onChange={() => change((now) => withLayout(now, { today }))} />
                    <span>{today === 'headline' ? t('As a headline') : t('On a card')}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <WithHint about={t('Chat button')} hint={t('On a phone it is at the foot of the screen either way.')}>
                <h4 className="settings-heading">{t('Chat button')}</h4>
              </WithHint>
              <div className="segmented" role="radiogroup" aria-label={t('Chat button')}>
                {(['bar', 'float'] as const).map((chat) => (
                  <label key={chat}>
                    <input type="radio" name={ids.chat} checked={layout.chat === chat} onChange={() => change((now) => withLayout(now, { chat }))} />
                    <span>{chat === 'bar' ? t('At the top') : t('Floating')}</span>
                  </label>
                ))}
              </div>
            </div>
          </section>
        )}

        {look.mosaic && (
          <section className="settings-section">
            <h4 className="settings-heading">{t('Pattern')}</h4>
            <PatternCards theme={theme} boardName={boardName} onPick={(pattern) => set({ pattern })} />
          </section>
        )}

        {leavesOpen(theme, 'palette') && (
          <section className="settings-section">
            <h4 className="settings-heading">{t('Colour plate')}</h4>
            <div className="palette-options" role="radiogroup" aria-label={t('Colour plate')}>
              <button
                type="button"
                role="radio"
                aria-checked={theme.palette === undefined}
                className="palette-option"
                onClick={() => set({ palette: undefined })}
              >
                <span
                  className="palette-swatch"
                  aria-hidden="true"
                  style={{ '--plate-bg': preset[scheme].bg, '--plate-surface': preset[scheme].surface, '--plate-border': preset[scheme].border } as React.CSSProperties}
                />
                <span>{t("From the look")}</span>
              </button>
              {THEME_PALETTES.map((palette) => {
                const sample = COLOR_PLATES[palette][scheme];
                return (
                  <button
                    key={palette}
                    type="button"
                    role="radio"
                    aria-checked={theme.palette === palette}
                    className="palette-option"
                    onClick={() => set({ palette })}
                  >
                    <span
                      className="palette-swatch"
                      aria-hidden="true"
                      style={{ '--plate-bg': sample.bg, '--plate-surface': sample.surface, '--plate-border': sample.border } as React.CSSProperties}
                    />
                    <span>{PALETTE_NAMES[palette]()}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {leavesOpen(theme, 'accent') && (
          <section className="settings-section">
            <WithHint about={text.accent?.name() ?? t('Accent')} hint={text.accent?.hint()}>
              <h4 className="settings-heading">{text.accent?.name() ?? t('Accent')}</h4>
            </WithHint>
            <div className="accent-row" role="radiogroup" aria-label={t('Accent colour')}>
              <button
                type="button"
                role="radio"
                aria-checked={theme.accent === undefined}
                className="accent-swatch accent-own"
                title={t("The look's own: {color}", { color: ownAccent })}
                aria-label={t("The look's own accent")}
                style={{ '--swatch': ownAccent } as React.CSSProperties}
                onClick={() => set({ accent: undefined })}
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
                  style={{ '--swatch': accent } as React.CSSProperties}
                  onClick={() => set({ accent })}
                />
              ))}
              <label className="accent-custom" title={t('Any colour')}>
                <input
                  id={ids.accent}
                  type="color"
                  aria-label={t('Custom accent colour')}
                  value={theme.accent ?? ownAccent}
                  onChange={(event) => set({ accent: event.target.value.toLowerCase() })}
                />
              </label>
            </div>
          </section>
        )}

        {leavesOpen(theme, 'font') && (
          <section className="settings-section">
            <h4 className="settings-heading">{t('Font')}</h4>
            <div className="segmented segmented-wrap" role="radiogroup" aria-label={t('Font')}>
                <label>
                  <input type="radio" name="font" checked={theme.font === undefined} onChange={() => set({ font: undefined })} />
                  <span>{t("From the look")}</span>
                </label>
                {FONTS.map((font) => (
                  <label key={font.value}>
                    <input type="radio" name="font" checked={theme.font === font.value} onChange={() => set({ font: font.value })} />
                    <span style={{ fontFamily: FONT_STACKS[font.value] }}>{font.label()}</span>
                  </label>
                ))}
            </div>
          </section>
        )}

        {leavesOpen(theme, 'radius') && (
          <section className="settings-section">
            <div>
              <h4 className="settings-heading">
                <label htmlFor={ids.radius}>{t('Corners')}</label>
                {/* i18n-ignore: a unit, the same in both languages. */}
                <span className="settings-value">{formatNumber(theme.radius ?? preset.radius)} px</span>
              </h4>
              <div className="range-row">
                <input
                  id={ids.radius}
                  type="range"
                  min={0}
                  max={24}
                  step={1}
                  value={theme.radius ?? preset.radius}
                  onChange={(event) => set({ radius: Number(event.target.value) })}
                />
                <button type="button" className="button button-small" disabled={theme.radius === undefined} onClick={() => set({ radius: undefined })}>
                  {t("From the look")}
                </button>
              </div>
            </div>
          </section>
        )}

        <div>
          <button type="button" className="button button-small" disabled={!isAdjusted(theme)} onClick={() => change(unadjusted)}>
            {t('Undo the adjustments')}
          </button>
        </div>
      </div>
    </details>
  );
}
