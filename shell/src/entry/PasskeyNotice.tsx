// After a sign-in with the password: the passkeys that no longer sign in here, and why.

import { useRef } from 'react';
import { WarningIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { kept, useKept, type PasskeyInfo } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { useWindow } from '../parts/windows.ts';
import { passkeyProblemText } from './passkeys.ts';
import { passkeyNotice } from './session.ts';

/** Nothing where every passkey fits, or none was looked at. */
export function PasskeyNotice({ onSettings }: { onSettings: () => void }) {
  const passkeys = useHeld(passkeyNotice);
  // Where this board is now.
  const address = useKept(kept('GET /api/passkeys')).value?.address ?? '';
  const close = () => passkeyNotice.set(null);
  const settings = () => {
    close();
    onSettings();
  };
  return passkeys && <Notice passkeys={passkeys} address={address} onSettings={settings} onClose={close} />;
}

function Notice({ passkeys, address, onSettings, onClose }: { passkeys: PasskeyInfo[]; address: string; onSettings: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useWindow(ref);
  return (
    <dialog ref={ref} className="dialog passkey-notice" aria-labelledby="passkey-notice-title" onClose={onClose} data-testid="passkey-notice">
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id="passkey-notice-title">{passkeys.length === 1 ? t('A passkey of yours no longer works here') : t('Passkeys of yours no longer work here')}</h2>
        </header>
        <ul className="passkey-list">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="passkey-item">
              <span className="passkey-name">{passkey.name}</span>
              <p className="passkey-problem">
                <WarningIcon size={14} />
                {passkeyProblemText(passkey, address)}
              </p>
            </li>
          ))}
        </ul>
        <p>{t('You signed in with your password, which works as before. In {place}, you can add a new passkey and remove the old one.', { place: settingsPlace('passkeys') })}</p>
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Not now')}
          </button>
          <button type="button" className="button button-primary" onClick={onSettings}>
            {t('Open Passkeys')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
