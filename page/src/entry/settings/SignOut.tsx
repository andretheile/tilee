// Settings, Your account, "Sign out": the same act as the account menu's, where a search for "log out" finds it.

import { useState } from 'react';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { signOut } from '../session.ts';

export function SignOutPanel() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="secret-form">
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void signOut().catch(() => undefined).finally(() => setBusy(false));
        }}
      >
        {busy && <SpinnerIcon size={13} />}
        {t('Sign out')}
      </button>
    </div>
  );
}
