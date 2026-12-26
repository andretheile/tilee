import { useId } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { t } from '../i18n/index.ts';
import { chooseLite, lite } from '../lite.ts';

/** "Drawing": full, or lite for slow devices (lite.ts), in this browser only. Choosing loads the page again. */
export function DrawingChoice() {
  const name = useId();
  return (
    <section className="settings-section" data-testid="drawing-choice">
      <WithHint
        about={t('Drawing')}
        hint={t('Lite leaves out the background, blur, shadows and animations, and loads a tile only when it comes into view, for slow devices. Kept in this browser.')}
      >
        <h3 className="settings-heading">{t('Drawing')}</h3>
      </WithHint>
      <div className="segmented" role="radiogroup" aria-label={t('Drawing')}>
        {([false, true] as const).map((on) => (
          <label key={String(on)}>
            <input type="radio" name={name} checked={lite === on} onChange={() => chooseLite(on)} />
            <span>{on ? t('Lite') : t('Full')}</span>
          </label>
        ))}
      </div>
    </section>
  );
}
