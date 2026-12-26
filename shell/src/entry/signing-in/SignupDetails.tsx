// The last step of signing up: the name, the handle and a password, or the sign-in through another service that the
// account is made with.

import { useState } from 'react';
import { CheckIcon } from '../../components/icons.tsx';
import { navigate } from '../../hooks.ts';
import { t, tx } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import type { IdentityWaiting, SigninOptions } from '../../server/index.ts';
import { settingsPlace } from '../../settings-place.ts';
import { LOGIN_PATH } from '../../words/login-path.ts';
import { FormError, PASSWORD_MIN, PasswordField, SubmitButton } from '../forms.tsx';
import { mailMessage } from '../mail-words.ts';
import { signUp } from '../session.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { chosenTile } from './chosen-tile.ts';
import { PrivacyLink } from './code-flow.tsx';
import { IdentityLine } from './identity.tsx';
import { HandleHint, NameField } from './fields.tsx';
import { useNewHandle, type Checked } from './new-handle.ts';
import { TermsBox, useConsent } from './terms.tsx';

interface SignupDetailsProps {
  address: string;
  fixed: string | null;
  app: string;
  options: SigninOptions | null;
  /** The sign-in through another service the account is made with: then no password is asked. */
  identity: IdentityWaiting | null;
  /** Takes an answer that ends the waiting sign-in (useSignupIdentity). */
  over: (error: unknown) => boolean;
  onExpired: (message: string) => void;
}

interface HandleFieldProps {
  handle: string;
  onChange: (typed: string) => void;
  /** What the hub said of a handle that was looked up; of the one that stands there only when it is the same. */
  checked: Checked | null;
  /** The invitation says which. */
  fixed: boolean;
}

function HandleField({ handle, onChange, checked, fixed }: HandleFieldProps) {
  return (
    <label className="field">
      <span className="field-label">{t('Your handle')}</span>
      <input
        className="input"
        name="handle"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={40}
        required
        readOnly={fixed}
        value={handle}
        onChange={(e) => onChange(e.target.value.toLowerCase().trim())}
        aria-describedby="handle-check"
      />
      <span id="handle-check" className={checked ? (checked.ok ? 'field-hint field-ok' : 'field-hint field-bad') : 'field-hint'} aria-live="polite">
        {checked && checked.handle === handle ? (
          <>
            {checked.ok && <CheckIcon size={11} />} {checked.text}
          </>
        ) : null}
      </span>
      <HandleHint fixed={fixed} />
    </label>
  );
}

function leadOf(address: string, identity: IdentityWaiting | null) {
  // The line of the sign-in names the address the service proved.
  if (identity?.address) return t('Choose how you appear.');
  const shown = { address: <strong>{address}</strong> };
  return identity ? tx('Your address {address} is confirmed. Now choose how you appear.', shown) : tx('Your address {address} is confirmed. Now choose how you appear and how you sign in.', shown);
}

/** Name, handle and password (or the sign-in it is made with), after the right code. */
export function SignupDetails({ address, fixed, app, options, identity, over, onExpired }: SignupDetailsProps) {
  const [name, setName] = useState('');
  const { handle, setHandle, checked } = useNewHandle(name, fixed);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const consent = useConsent(options, failed);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!identity && password.length < PASSWORD_MIN) {
      setFailed(new HubError('invalid_password', 'invalid_password', 400));
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      const terms = await consent.hash();
      await signUp({ handle: fixed ?? handle, name, ...(identity ? {} : { password }), ...(terms ? { terms } : {}) });
      // A tile chosen in the gallery before the sign-up: the gallery shows it (gallery/GalleryPage.tsx).
      navigate(chosenTile() ? '/gallery' : '/', { replace: true });
    } catch (error) {
      if (over(error)) return setBusy(false);
      if (error instanceof HubError && error.code === 'no_challenge') return onExpired(mailMessage(error, 'details', app));
      consent.refused(error);
      setFailed(error);
      setBusy(false);
    }
  };
  const taken = failed instanceof HubError && failed.code === 'address_taken';
  // A sign-in through another service is never tied to a board by its address: the person signs in
  // there and adds it.
  const message =
    taken && identity
      ? t('This address already has a board. Sign in there with your password, and add the sign-in with {name} in {place}.', { name: identity.provider.name, place: settingsPlace('sign-ins') })
      : failed
        ? mailMessage(failed, 'details', app)
        : null;

  return (
    <AuthLayout title={t('Create your board')} lead={leadOf(address, identity)}>
      {identity && <IdentityLine identity={identity} />}
      <form className="auth-form" onSubmit={(e) => void submit(e)} noValidate>
        <input type="email" name="email" autoComplete="username" value={address} readOnly hidden />
        <NameField value={name} onChange={setName} autoFocus />
        <HandleField handle={handle} onChange={setHandle} checked={checked} fixed={fixed !== null} />
        {!identity && <PasswordField value={password} onChange={setPassword} label={t('Choose a password')} hint={t("At least 10 characters. You'll sign in with your e-mail address or your handle, and this password.")} />}
        {consent.asked && (
          <TermsBox
            checked={consent.accepted}
            onChange={(on) => {
              consent.accept(on);
              // The refusal goes once the box is ticked, which is what it asks for.
              if (on && failed instanceof HubError && (failed.code === 'terms_required' || failed.code === 'terms_changed')) setFailed(null);
            }}
          />
        )}
        <FormError message={message} />
        {taken && (
          <a className="button button-block" href={LOGIN_PATH} onClick={(e) => (e.preventDefault(), navigate(LOGIN_PATH, { replace: true }))}>
            {t('Sign in')}
          </a>
        )}
        <SubmitButton busy={busy}>{t('Create my board')}</SubmitButton>
      </form>
      <p className="auth-note">
        {app ? t('{app} keeps your e-mail address so that you can sign in with it and set a new password yourself, and to write to you about your account. Nothing else.', { app }) : null} <PrivacyLink options={options} />
      </p>
    </AuthLayout>
  );
}
