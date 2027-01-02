import { t } from '../i18n/index.ts';
import type { ArrangedShown } from '../server/index.ts';
import { backToOwnOrder } from './arrangement.ts';

/**
 * Above the tiles while they stand in today's order: which routine arranged them, and the way back to the person's own
 * order for the rest of the day.
 */
export function ArrangedLine({ arranged }: { arranged: ArrangedShown }) {
  return (
    <p className="arranged-line" data-testid="arranged-line">
      <span className="arranged-line-text">{t('{routine} arranged this for today', { routine: arranged.routine })}</span>
      <button type="button" className="link-button arranged-line-own" onClick={() => void backToOwnOrder().catch(() => {})}>
        {t('Use my own order')}
      </button>
    </p>
  );
}
