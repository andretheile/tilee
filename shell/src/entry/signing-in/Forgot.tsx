// A forgotten password: the address, the code, a new password.

import { useState } from 'react';
import { navigate } from '../../hooks.ts';
import { t, tx } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import type { CodeVerified } from '../../server/index.ts';
import { FormError, PASSWORD_MIN, PasswordField, SubmitButton, useSigninOptions } from '../forms.tsx';
import { mailMessage } from '../mail-words.ts';
import { setNewPassword } from '../session.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { AddressForm, BackToSignIn, CodeStepPage, useCodeFlow } from './code-flow.tsx';

type ForgotDone = { kind: 'password'; handle: string | null };

const forgotDone = ({ handle }: Pick<CodeVerified, 'address' | 'handle'>): ForgotDone => ({ kind: 'password', handle });

/** /forgot: the address, the code, a new password. */
export function ForgotPage() {
  const options = useSigninOptions();
  const app = options?.appName ?? '';
  const flow = useCodeFlow('reset', forgotDone);
  const { step, setStep, start } = flow;
  const back = <BackToSignIn />;

  if (step.kind === 'loading' || !options) return <AuthLayout title={t('Forgot your password?')}>{null}</AuthLayout>;
  if (!options.codes) {
    return (
      <AuthLayout title={t('Forgot your password?')} lead={t('To set a new password, ask the person who runs {app} for a link.', { app })}>
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'address') {
    return (
      <AuthLayout title={t('Forgot your password?')} lead={t("Enter the e-mail address of your board. We'll send you a code, and then you choose a new password.")}>
        <AddressForm start={start} app={app} options={options} initial={step.address} message={step.message} />
        <div className="auth-links">{back}</div>
        <p className="auth-note">{t('Your board has no e-mail address? Ask the person who runs {app} for a link to set a new password.', { app })}</p>
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return <CodeStepPage flow={flow} step={step} app={app} lead={tx("If {address} belongs to a board here, we've sent a code to it.", { address: <strong>{step.address}</strong> })} />;
  }
  return <NewPassword handle={step.handle} app={app} onExpired={(message) => setStep({ kind: 'address', message })} />;
}

/** "Choose a new password", after the right code. */
function NewPassword({ handle, app, onExpired }: { handle: string | null; app: string; onExpired: (message: string) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < PASSWORD_MIN) {
      setFailed(new HubError('invalid_password', 'invalid_password', 400));
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await setNewPassword(password);
      navigate('/', { replace: true });
    } catch (error) {
      if (error instanceof HubError && error.code === 'no_challenge') return onExpired(mailMessage(error, 'password', app));
      setFailed(error);
      setBusy(false);
    }
  };
  return (
    <AuthLayout title={t('Choose a new password')} lead={tx("for {handle}. You'll be signed out on your other devices.", { handle: <strong>@{handle}</strong> })}>
      <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
        <input type="text" name="username" autoComplete="username" value={handle ?? ''} readOnly hidden />
        <PasswordField value={password} onChange={setPassword} label={t('New password')} autoFocus />
        <FormError message={failed ? mailMessage(failed, 'password', app) : null} />
        <SubmitButton busy={busy}>{t('Save and sign in')}</SubmitButton>
      </form>
    </AuthLayout>
  );
}
