// Shown while the session acts for a page account: whose board this is, and the way back.

import { useState } from 'react';
import { FlagIcon, SpinnerIcon, SwitchIcon } from '../components/icons.tsx';
import { t, tx } from '../i18n/index.ts';
import { useAccount } from './account.ts';
import { actAs } from './session.ts';

export function ActingBanner() {
  const me = useAccount();
  const [busy, setBusy] = useState(false);
  if (!me?.actor) return null;
  return (
    <div className="view-banner acting-banner" role="status">
      <FlagIcon size={15} />
      <p>
        {tx('You are working on {name} {handle}, a page account, as {actor}.', {
          name: <strong>{me.user.name}</strong>,
          handle: <span className="acting-handle">@{me.user.handle}</span>,
          actor: me.actor.name,
        })}
      </p>
      <button
        type="button"
        className="button button-small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void actAs(null).catch(() => setBusy(false));
        }}
      >
        {busy ? <SpinnerIcon size={12} /> : <SwitchIcon size={12} />}
        {t('Back to your own board')}
      </button>
    </div>
  );
}
