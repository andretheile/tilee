// Which app asks, and where the person goes afterwards: what they can check before they say yes.

import { CheckIcon, WarningIcon } from '../../components/icons.tsx';
import { t, tx } from '../../i18n/index.ts';
import type { AuthorizationView } from '../../server/index.ts';

type Asking = Extract<AuthorizationView, { ok: true }>;

/** The app's name, and whether anything but the app itself vouches for it. */
function Name({ name, confirmedHost }: Asking['app']) {
  return (
    <div className="authorize-fact" data-testid="authorize-name" data-confirmed={confirmedHost !== null ? '' : undefined}>
      <dt>{t('The app')}</dt>
      <dd>
        <strong className="authorize-app">{name}</strong>
        <span className="authorize-fact-note">
          {confirmedHost !== null ? (
            <>
              <CheckIcon size={12} /> {tx('Confirmed by its address at {host}', { host: <strong>{confirmedHost}</strong> })}
            </>
          ) : (
            <>
              <WarningIcon size={12} /> {t('It gave this name itself: nothing confirms it.')}
            </>
          )}
        </span>
      </dd>
    </div>
  );
}

export function AppFacts({ view: { app, returnsTo } }: { view: Asking }) {
  return (
    <dl className="authorize-facts">
      <Name {...app} />
      <div className="authorize-fact" data-testid="authorize-returns">
        <dt>{t('Afterwards you go to')}</dt>
        <dd>
          <strong>{returnsTo.host}</strong>
          {returnsTo.loopback && <span className="authorize-fact-note">{t('A program on this computer')}</span>}
        </dd>
      </div>
    </dl>
  );
}
