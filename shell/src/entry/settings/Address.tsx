// Settings, Signing in, "E-mail address": the address, and adding or changing it with the password, then the code.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { useUnsaved } from '../../parts/settings-foot.tsx';
import { t } from '../../i18n/index.ts';
import { HubError, type CodeStarted } from '../../server/index.ts';
import { resendAddress, startAddress, useAccount, verifyAddress } from '../account.ts';
import { CodeForm } from '../CodeForm.tsx';
import { FormError, PasswordField } from '../forms.tsx';
import { mailMessage } from '../mail-words.ts';
import { confirmationFor, usePasswordAgain } from '../password-again.tsx';
import { useSurroundings } from '../surroundings.ts';

type Step = { kind: 'show' } | { kind: 'form'; message?: string } | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> } | { kind: 'done'; address: string };

/** The new address and the password, sent for a code. */
function useNewAddress(typedBefore: string, onSent: (step: Step) => void) {
  const [typed, setTyped] = useState(typedBefore);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const again = usePasswordAgain('address', () => ({ address: typed }));
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const started = await startAddress(typed, password);
      again.done();
      setPassword('');
      onSent({ kind: 'code', address: started.address, sent: started });
    } catch (error) {
      again.refused(error);
      setFailed(error);
    } finally {
      setBusy(false);
    }
  };
  return { typed, setTyped, password, setPassword, busy, failed, again, send };
}

interface AddressFormProps {
  form: ReturnType<typeof useNewAddress>;
  /** Why the form is there again. */
  message: string | undefined;
  autoFocus: boolean;
  onCancel: () => void;
}

function AddressForm({ form, message, autoFocus, onCancel }: AddressFormProps) {
  const { appName } = useSurroundings();
  const { typed, setTyped, password, setPassword, busy, failed, again } = form;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void form.send();
  };
  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      {message && <p className="form-note">{message}</p>}
      <label className="field">
        <span className="field-label">{t('E-mail address')}</span>
        <input className="input" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} required autoFocus={autoFocus} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      {again.without ? again.field : <PasswordField value={password} onChange={setPassword} label={t('Your password')} />}
      <FormError message={failed ? mailMessage(failed, 'account', appName) : null} />
      <div className="entry-actions">
        <button type="button" className="button" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy || (again.without && !again.ready(''))}>
          {busy && <SpinnerIcon size={13} />}
          {t('Send a code')}
        </button>
      </div>
    </form>
  );
}

/** The address, confirmed, with what can be done or said of it. */
const Current = ({ address, children }: { address: string; children: ReactNode }) => (
  <div>
    <p className="address-current">
      <CheckIcon size={13} /> <strong>{address}</strong>
    </p>
    {children}
  </div>
);

/** `adding`: opened to add one, which an account without an address begins at once. */
export function AddressPanel({ adding }: { adding: boolean }) {
  const { appName } = useSurroundings();
  const address = useAccount()?.address ?? null;
  // Back from confirming through another service: the form again, with the address typed before.
  const [back] = useState(() => confirmationFor<{ address: string }>('address')?.remember ?? null);
  const [step, setStep] = useState<Step>(back || (adding && !address) ? { kind: 'form' } : { kind: 'show' });
  // The field takes the focus when the form comes after a press in the panel, not when the settings open with it.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);
  const form = useNewAddress(back?.address ?? '', setStep);
  useUnsaved(!form.busy && step.kind === 'form' && (form.typed !== '' || form.password !== ''));

  const verify = async (code: string) => {
    try {
      setStep({ kind: 'done', address: await verifyAddress(code) });
    } catch (error) {
      if (!(error instanceof HubError) || error.code !== 'address_taken') throw error;
      setStep({ kind: 'form', message: mailMessage(error, 'account', appName) });
    }
  };

  return (
    <div className="settings-body address-panel">
      {step.kind === 'show' && address && (
        <Current address={address}>
          <div className="entry-actions">
            <button type="button" className="button" onClick={() => setStep({ kind: 'form' })}>
              {t('Change')}
            </button>
          </div>
        </Current>
      )}
      {step.kind === 'show' && !address && (
        <div className="entry-actions">
          <button type="button" className="button" onClick={() => setStep({ kind: 'form' })}>
            {t('Add an e-mail address')}
          </button>
        </div>
      )}
      {step.kind === 'done' && (
        <Current address={step.address}>
          <p className="field-hint" role="status">
            {t('Confirmed. You can sign in with it, and get a new password by e-mail.')}
          </p>
        </Current>
      )}
      {step.kind === 'form' && <AddressForm form={form} message={step.message} autoFocus={!opening.current} onCancel={() => setStep({ kind: 'show' })} />}
      {step.kind === 'code' && (
        <CodeForm
          purpose="address"
          address={step.address}
          sent={step.sent}
          app={appName}
          verify={verify}
          resend={() => resendAddress()}
          again={async () => setStep({ kind: 'form', message: form.again.without ? t('Confirm again for a new code.') : t('Enter your password again for a new code.') })}
          restart={(message) => setStep({ kind: 'form', message })}
        />
      )}
    </div>
  );
}
