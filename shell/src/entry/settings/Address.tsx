// Settings, "E-mail address": the address, and adding or changing it with the password, then the code.

import { useEffect, useRef, useState } from 'react';
import { CheckIcon, SpinnerIcon } from '../../components/icons.tsx';
import { useUnsaved } from '../../components/settings-foot.tsx';
import { t } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import type { CodeStarted } from '../../server/index.ts';
import { resendAddress, startAddress, useAccount, verifyAddress } from '../account.ts';
import { CodeForm } from '../CodeForm.tsx';
import { FormError, PasswordField } from '../forms.tsx';
import { mailMessage } from '../mail-words.ts';
import { confirmationFor, usePasswordAgain } from '../password-again.tsx';
import { useSurroundings } from '../surroundings.ts';

type Step = { kind: 'show' } | { kind: 'form'; message?: string } | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> } | { kind: 'done'; address: string };

export function AddressPanel() {
  const { appName } = useSurroundings();
  const address = useAccount()?.address ?? null;
  // Back from confirming through another service: the form again, with the address typed before.
  const [back] = useState(() => confirmationFor<{ address: string }>('address')?.remember ?? null);
  const [step, setStep] = useState<Step>(address && !back ? { kind: 'show' } : { kind: 'form' });
  // The field takes the focus when the form comes after a press in the panel, not when the entry opens with it.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);
  const [typed, setTyped] = useState(back?.address ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const asked = usePasswordAgain('address', () => ({ address: typed }));
  useUnsaved(!busy && step.kind === 'form' && (typed !== '' || password !== ''));

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const started = await startAddress(typed, password);
      asked.done();
      setPassword('');
      setStep({ kind: 'code', address: started.address, sent: started });
    } catch (error) {
      asked.refused(error);
      setFailed(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-body address-panel">
      {step.kind === 'show' && address && (
        <div>
          <p className="address-current">
            <CheckIcon size={13} /> <strong>{address}</strong>
          </p>
          <div className="entry-actions">
            <button type="button" className="button" onClick={() => setStep({ kind: 'form' })}>
              {t('Change')}
            </button>
          </div>
        </div>
      )}
      {step.kind === 'done' && (
        <div>
          <p className="address-current">
            <CheckIcon size={13} /> <strong>{step.address}</strong>
          </p>
          <p className="field-hint" role="status">
            {t('Confirmed. You can sign in with it, and get a new password by e-mail.')}
          </p>
        </div>
      )}
      {step.kind === 'form' && (
        <form className="auth-form" onSubmit={(e) => void start(e)} noValidate>
          {step.message && <p className="form-note">{step.message}</p>}
          <label className="field">
            <span className="field-label">{t('E-mail address')}</span>
            <input className="input" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} required autoFocus={!opening.current} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          {asked.without ? asked.field : <PasswordField value={password} onChange={setPassword} label={t('Your password')} />}
          <FormError message={failed ? mailMessage(failed, 'account', appName) : null} />
          <div className="entry-actions">
            {address && (
              <button type="button" className="button" onClick={() => setStep({ kind: 'show' })}>
                {t('Cancel')}
              </button>
            )}
            <button type="submit" className="button button-primary" disabled={busy || (asked.without && !asked.ready(''))}>
              {busy && <SpinnerIcon size={13} />}
              {t('Send a code')}
            </button>
          </div>
        </form>
      )}
      {step.kind === 'code' && (
        <CodeForm
          purpose="address"
          address={step.address}
          sent={step.sent}
          app={appName}
          verify={async (code) => {
            try {
              const confirmed = await verifyAddress(code);
              setStep({ kind: 'done', address: confirmed });
            } catch (error) {
              if (error instanceof HubError && error.code === 'address_taken') {
                setStep({ kind: 'form', message: mailMessage(error, 'account', appName) });
                return;
              }
              throw error;
            }
          }}
          resend={() => resendAddress()}
          again={async () => setStep({ kind: 'form', message: asked.without ? t('Confirm again for a new code.') : t('Enter your password again for a new code.') })}
          restart={(message) => setStep({ kind: 'form', message })}
        />
      )}
    </div>
  );
}
