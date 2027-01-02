import { t } from '../i18n/index.ts';

const FIRST = '.grid > .cell .tile-title-button';

/** The page's first stop for the keyboard, in sight only while it has the focus: past the bar and Today to the first tile. */
export function SkipToTiles() {
  return (
    <button type="button" className="button skip-to-tiles" onClick={() => document.querySelector<HTMLElement>(FIRST)?.focus()}>
      {t('Skip to the tiles')}
    </button>
  );
}
