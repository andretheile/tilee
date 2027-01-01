import { WithHint } from '../parts/Hint.tsx';
import { t } from '../i18n/index.ts';
import { chooseLite, lite } from '../parts/lite.ts';
import { Segmented } from '../parts/Segmented.tsx';

/** "Drawing": full, or lite for slow devices (lite.ts), in this browser only. Choosing loads the page again. */
export function DrawingChoice() {
  return (
    <section className="settings-section" data-testid="drawing-choice">
      <WithHint
        about={t('Drawing')}
        hint={t('Lite leaves out the background, blur, shadows and animations, and loads a tile only when it comes into view. It is for slow devices. This browser remembers it.')}
      >
        <h3 className="settings-heading">{t('Drawing')}</h3>
      </WithHint>
      <Segmented
        label={t('Drawing')}
        value={lite}
        choices={[
          { value: false, label: t('Full') },
          { value: true, label: t('Lite') },
        ]}
        onChoose={chooseLite}
      />
    </section>
  );
}
