// An address and its code, for signing up and for a forgotten password. Every answer about an address is the same whether
// it has a board or not, so the page says the same too.

import { useEffect, useState } from 'react';
import { linkTo } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import { LOGIN_PATH } from '../../words/login-path.ts';
import { HubError } from '../../request.ts';
import { ask, type CodeCurrent, type CodeStarted, type CodeVerified, type SigninOptions } from '../../server/index.ts';
import { languageMeant } from '../../i18n/index.ts';
import { CodeForm } from '../CodeForm.tsx';
import { FormError, SubmitButton } from '../forms.tsx';
import { mailMessage } from '../mail-words.ts';
import { AuthLayout } from './AuthLayout.tsx';

/** "How we use your address": the privacy notice, on every page that asks for an address. */
export function PrivacyLink({ options }: { options: SigninOptions | null }) {
  if (!options?.privacy) return null;
  return (
    <a className="auth-link" href="/privacy" target="_blank" rel="noopener">
      {t('How we use your address')}
    </a>
  );
}

interface AddressFormProps {
  /** The button's words and what happens: "Send me a code". */
  start(address: string): Promise<void>;
  app: string;
  options: SigninOptions | null;
  hint?: string;
  initial?: string;
  /** A sentence from a step that sent the person back here. */
  message?: string;
}

/** "Your e-mail address" with "Send me a code". */
export function AddressForm({ start, app, options, hint, initial = '', message }: AddressFormProps) {
  const [address, setAddress] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await start(address);
    } catch (error) {
      setFailed(error);
      setBusy(false);
    }
  };
  return (
    <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
      {message && !failed && (
        <p className="form-note" role="status">
          {message}
        </p>
      )}
      <label className="field">
        <span className="field-label">{t('Your e-mail address')}</span>
        <input
          className="input"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          autoFocus
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setFailed(null);
          }}
        />
        {hint && <span className="field-hint">{hint}</span>}
      </label>
      <FormError message={failed ? mailMessage(failed, 'address', app) : null} />
      <SubmitButton busy={busy}>{t('Send me a code')}</SubmitButton>
      <PrivacyLink options={options} />
    </form>
  );
}

/** The steps every code flow shares: loading, the address, the code. */
type CodeStep =
  | { kind: 'loading' }
  | { kind: 'address'; message?: string; address?: string }
  | { kind: 'code'; address: string; sent: Pick<CodeStarted, 'resendAt' | 'sendsLeft'> };

interface CodeFlow<S> {
  purpose: 'signup' | 'reset';
  step: CodeStep | S;
  setStep(step: CodeStep | S): void;
  /** Sends a code to the address and shows the code's step. */
  start(address: string): Promise<void>;
  /** The step after the right code. */
  verified(code: Pick<CodeVerified, 'address' | 'handle'>): S;
}

/** The code this browser holds, so that a reloaded page goes on; null when it holds none. */
async function currentCode(): Promise<CodeCurrent | null> {
  try {
    return await ask('GET /api/codes/current');
  } catch (error) {
    if (error instanceof HubError && error.status === 404) return null;
    throw error;
  }
}

/**
 * A flow of an address and its code, for signing up or a forgotten password. A reloaded page goes on
 * where it was (GET /api/codes/current): at the code, or after it, while a code of this purpose is
 * open.
 */
export function useCodeFlow<S>(purpose: 'signup' | 'reset', verified: CodeFlow<S>['verified'], invite?: string): CodeFlow<S> {
  const [step, setStep] = useState<CodeStep | S>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    const show = (current: CodeCurrent | null) => {
      if (!active) return;
      if (current?.purpose !== purpose) setStep({ kind: 'address' });
      else if (current.state === 'verified') setStep(verified(current));
      else setStep({ kind: 'code', address: current.address, sent: current });
    };
    currentCode().then(show, () => show(null));
    return () => {
      active = false;
    };
    // Once: the purpose and the step after the code are the page's own and do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async (address: string) => {
    // The mail is in the page's language.
    const started = await ask('POST /api/codes', { body: { purpose, ...(invite !== undefined ? { invite } : {}), address, language: languageMeant() } });
    setStep({ kind: 'code', address: started.address, sent: started });
  };
  return { purpose, step, setStep, start, verified };
}

/** "Check your e-mail" with the code's form, the code step of a flow. */
export function CodeStepPage<S>({ flow, step, app, lead, above = null }: { flow: CodeFlow<S>; step: Extract<CodeStep, { kind: 'code' }>; app: string; lead: React.ReactNode; above?: React.ReactNode }) {
  return (
    <AuthLayout title={t('Check your e-mail')} lead={lead}>
      {above}
      <CodeForm
        purpose={flow.purpose}
        address={step.address}
        sent={step.sent}
        app={app}
        verify={async (typed) => {
          const verified = await ask('POST /api/codes/current/verify', { body: { code: typed } });
          flow.setStep(flow.verified(verified));
        }}
        resend={() => ask('POST /api/codes/current/resend')}
        again={() => flow.start(step.address)}
        restart={(message) => {
          void ask('DELETE /api/codes/current').catch(() => {});
          flow.setStep({ kind: 'address', message, address: step.address });
        }}
      />
    </AuthLayout>
  );
}

/** The link back to the sign-in page. */
export function BackToSignIn() {
  return (
    <a className="auth-link" href={LOGIN_PATH} onClick={linkTo(LOGIN_PATH)}>
      {t('Back to sign in')}
    </a>
  );
}
