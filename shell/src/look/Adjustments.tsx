// What may be changed of a look, in the settings: its version, where Today and the chat stand, its pattern, colours, letters
// and corners, each only where the look leaves it open.

import { useId } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { prefersDark } from '../parts/hooks.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { Segmented } from '../parts/Segmented.tsx';
import { FONT_STACKS, presetOf, STYLE_LOOKS, themeScheme, variantsOf, type ThemeFile, type ThemeFont } from '../shared/index.ts';
import { AccentChoice, PaletteChoice } from './color-choices.tsx';
import { PatternCards, VariantCards } from './StylePicker.tsx';
import { isAdjusted, layoutOf, leavesOpen, lookStyle, unadjusted, withLayout, withVariant } from './theme-file.ts';
import type { ChangeLook } from './use-draft.ts';

const FONTS: { value: ThemeFont; label: () => string }[] = [
  { value: 'atelier', label: () => t('Atelier') },
  { value: 'system', label: () => t('System') },
  { value: 'plain', label: () => t('Plain#font') },
  { value: 'serif', label: () => t('Serif') },
  { value: 'mono', label: () => t('Mono') },
  { value: 'rounded', label: () => t('Rounded') },
];

interface AdjustmentsProps {
  theme: ThemeFile;
  /** The name of the look that is changed. */
  title: string;
  boardName: string;
  change: ChangeLook;
}

export function Adjustments({ theme, title, boardName, change }: AdjustmentsProps) {
  const set = (patch: Partial<ThemeFile>) => change((now) => ({ ...now, ...patch }));
  const scheme = themeScheme(theme, prefersDark());
  const look = STYLE_LOOKS[theme.style];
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
        {look.adjusts && <TodayAndChat theme={theme} change={change} />}
        {look.mosaic && (
          <section className="settings-section">
            <h4 className="settings-heading">{t('Pattern')}</h4>
            <PatternCards theme={theme} boardName={boardName} onPick={(pattern) => set({ pattern })} />
          </section>
        )}
        {leavesOpen(theme, 'palette') && <PaletteChoice theme={theme} scheme={scheme} onPick={(palette) => set({ palette })} />}
        {leavesOpen(theme, 'accent') && <AccentChoice theme={theme} scheme={scheme} onPick={(accent) => set({ accent })} />}
        {leavesOpen(theme, 'font') && <FontChoice font={theme.font} onPick={(font) => set({ font })} />}
        {leavesOpen(theme, 'radius') && <Corners theme={theme} onPick={(radius) => set({ radius })} />}
        <div>
          <button type="button" className="button button-small" disabled={!isAdjusted(theme)} onClick={() => change(unadjusted)}>
            {t('Undo the adjustments')}
          </button>
        </div>
      </div>
    </details>
  );
}

function TodayAndChat({ theme, change }: Pick<AdjustmentsProps, 'theme' | 'change'>) {
  const layout = layoutOf(theme);
  return (
    <section className="settings-section settings-pair">
      <div>
        <h4 className="settings-heading">{t('Today')}</h4>
        <Segmented
          label={t('Today')}
          value={layout.today}
          choices={[
            { value: 'headline', label: t('As a headline') },
            { value: 'card', label: t('On a card') },
          ]}
          onChoose={(today) => change((now) => withLayout(now, { today }))}
        />
      </div>
      <div>
        <WithHint about={t('Chat button')} hint={t('On a phone it is at the foot of the screen either way.')}>
          <h4 className="settings-heading">{t('Chat button')}</h4>
        </WithHint>
        <Segmented
          label={t('Chat button')}
          value={layout.chat}
          choices={[
            { value: 'bar', label: t('At the top') },
            { value: 'float', label: t('Floating') },
          ]}
          onChoose={(chat) => change((now) => withLayout(now, { chat }))}
        />
      </div>
    </section>
  );
}

function FontChoice({ font, onPick }: { font: ThemeFont | undefined; onPick: (font: ThemeFont | undefined) => void }) {
  return (
    <section className="settings-section">
      <h4 className="settings-heading">{t('Font')}</h4>
      <Segmented
        label={t('Font')}
        className="segmented-wrap"
        value={font}
        choices={[{ value: undefined, label: t('From the look') }, ...FONTS.map(({ value, label }) => ({ value, label: label(), style: { fontFamily: FONT_STACKS[value] } }))]}
        onChoose={onPick}
      />
    </section>
  );
}

function Corners({ theme, onPick }: { theme: ThemeFile; onPick: (radius: number | undefined) => void }) {
  const id = useId();
  const radius = theme.radius ?? presetOf(theme).radius;
  return (
    <section className="settings-section">
      <div>
        <h4 className="settings-heading">
          <label htmlFor={id}>{t('Corners')}</label>
          {/* i18n-ignore: a unit, the same in both languages. */}
          <span className="settings-value">{formatNumber(radius)} px</span>
        </h4>
        <div className="range-row">
          <input id={id} type="range" min={0} max={24} step={1} value={radius} onChange={(event) => onPick(Number(event.target.value))} />
          <button type="button" className="button button-small" disabled={theme.radius === undefined} onClick={() => onPick(undefined)}>
            {t('From the look')}
          </button>
        </div>
      </div>
    </section>
  );
}
