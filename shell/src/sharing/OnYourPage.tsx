// The part of a tile's Share dialog about the person's page.

import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { kept, useKept } from '../server/index.ts';
import type { Steps } from './share-steps.ts';

export const pageSettings = kept('GET /api/me/page');

interface Props {
  /** The tile is on the page. */
  on: boolean;
  steps: Steps;
  onChange: (on: boolean) => void;
  /** Where a site is shown then, at an address of its own. */
  address: string | null;
  /** Opens the settings of the page. */
  onSettings?: () => void;
}

export function OnYourPage({ on, steps, onChange, address, onSettings }: Props) {
  const page = useKept(pageSettings).value;
  return (
    <section className="share-section" aria-labelledby="share-page">
      <h3 id="share-page" className="share-heading">
        {t('Your page')}
      </h3>
      <ul className="share-options">
        <li>
          <label className="share-option">
            <input type="checkbox" checked={on} disabled={steps.still} onChange={() => onChange(!on)} />
            <span className="share-option-text">
              <span className="share-option-name">{t('On my page')}</span>
              <span className="share-option-meta">
                {page?.enabled
                  ? t('Anyone who opens {address}, signed in or not. View only', { address: page.url.replace(/^https?:\/\//, '') })
                  : t('For everyone who opens your page, once it is on. View only')}
              </span>
            </span>
          </label>
        </li>
      </ul>
      {page && !page.enabled && (
        <p className="share-hint">
          {page.unavailable ? t('Your handle is a path of this board, so your account cannot have a page.') : `${t('Your page is off, so nobody sees it there yet.')} `}
          {!page.unavailable && onSettings && (
            <button type="button" className="link-button" onClick={onSettings}>
              {t('Switch your page on')}
            </button>
          )}
        </p>
      )}
      {address && on && (
        <p className="share-hint" data-testid="site-address">
          {t('Its address: {address}', { address })}
        </p>
      )}
      {steps.busy === 'page' && (
        <p className="share-status" role="status">
          <SpinnerIcon size={12} /> {t('Saving…')}
        </p>
      )}
    </section>
  );
}
