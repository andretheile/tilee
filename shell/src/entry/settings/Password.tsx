// Settings, Signing in, "Password": a new one with the one there is, or the first one of an account that signs in with another
// service, which confirms there. It signs the person out everywhere else, and says so before.

import { useState } from 'react';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { useUnsaved } from '../../parts/settings-foot.tsx';
import { t } from '../../i18n/index.ts';
import { HubError } from '../../server/index.ts';
import { changePassword, useAccount } from '../account.ts';
import { FormError, messageFor, PASSWORD_MIN, PASSWORD_TOO_SHORT, PasswordField, useSubmit } from '../forms.tsx';
import { confirmationFor, usePasswordAgain } from '../password-again.tsx';

const problem = (error: unknown): string => (error instanceof HubError && error.code === 'bad_credentials' ? t("That password isn't right.") : messageFor(error));

/** `deviceOf`: this device among those that show an account's notifications, if it is one. */
export function PasswordSettings({ deviceOf }: { deviceOf: (account: string) => string | null }) {
  const without = useAccount()?.noPassword === true;
  // Back from confirming through a sign-in: the form is open again.
  const [open, setOpen] = useState(() => confirmationFor('password') !== null);
  const [done, setDone] = useState(false);
  if (open) {
    return (
      <PasswordForm
        deviceOf={deviceOf}
        onClose={(changed) => {
          setDone(changed);
          setOpen(false);
        }}
      />
    );
  }
  return (
    <div className="settings-section">
      {done && (
        <p className="field-hint" role="status">
          {t('Your new password is set. Everywhere else you are signed out.')}
        </p>
      )}
      <button type="button" className="button" onClick={() => setOpen(true)}>
        {without ? t('Set a password') : t('Change password')}
      </button>
    </div>
  );
}

function PasswordForm({ deviceOf, onClose }: { deviceOf: (account: string) => string | null; onClose: (changed: boolean) => void }) {
  const me = useAccount();
  const person = me?.actor ?? me?.user;
  const [now, setNow] = useState('');
  const [next, setNext] = useState('');
  const again = usePasswordAgain('password');
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (next.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    try {
      await changePassword(now, next, person ? deviceOf(person.handle) : null);
    } catch (failure) {
      again.refused(failure);
      throw failure;
    }
    again.done();
    onClose(true);
  }, problem);
  useUnsaved(!busy && (now !== '' || next !== ''));
  return (
    <form className="auth-form" onSubmit={(event) => void onSubmit(event)} noValidate>
      {/* For a password manager: whose password this is. */}
      <input type="text" name="username" autoComplete="username" value={person?.handle ?? ''} readOnly hidden />
      {again.without ? (
        again.field
      ) : (
        <label className="field">
          <span className="field-label">{t('Current password')}</span>
          <input className="input" name="current-password" type="password" autoComplete="current-password" required autoFocus value={now} onChange={(event) => setNow(event.target.value)} />
        </label>
      )}
      <PasswordField value={next} onChange={setNext} label={t('New password')} />
      <p className="field-hint">{t('You are signed out everywhere else, and your other devices show no notifications until you switch them on there again.')}</p>
      <FormError message={error} />
      <div className="entry-actions">
        <button type="button" className="button" disabled={busy} onClick={() => onClose(false)}>
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy || next === '' || !again.ready(now)} aria-busy={busy}>
          {busy && <SpinnerIcon size={13} />}
          {again.without ? t('Set the password') : t('Change password')}
        </button>
      </div>
    </form>
  );
}
