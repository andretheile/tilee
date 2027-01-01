// Signing in: with an address or a handle and the password, with a passkey, or through another service. A local hub never
// shows this.

import { useState } from 'react';
import { hasBoards } from '../../parts/has-boards.ts';
import { linkTo } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { toldText, type Told } from '../../i18n/said.ts';
import { HubError, type SigninOptions } from '../../server/index.ts';
import { FormError, messageFor, SubmitButton, useSigninAnswer, useSubmit } from '../forms.tsx';
import { boardsLeft, noBoardLeft } from '../mail-words.ts';
import { justDeleted, signIn } from '../session.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { PasskeySignIn } from './PasskeySignIn.tsx';
import { ProviderButtons, signinFailureText, useSigninFailure } from './providers.tsx';

/**
 * `front` is what a stranger sees here first (FrontPage.tsx), in place of the form, where anyone may
 * register; the page that shows this one gives it where no task waits for the sign-in. `lost` says which changes of
 * tiles still waited for the hub when the session ended, and `lead` what somebody signs in to, unless it is their board or,
 * where nobody has one, the chat.
 */
export function SignInPage({ lost, lead, front }: { lost: Told | null; lead?: string; front?: (options: SigninOptions) => React.ReactNode }) {
  const answer = useSigninAnswer();
  // An address or a handle once some account has an address.
  const options = answer === 'failed' ? null : answer;
  const addresses = options?.addresses ?? false;
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  // Where the server has passkeys on, they are always offered.
  const passkeys = options?.passkeys === true;
  const { busy, error, onSubmit } = useSubmit(
    () => signIn(handle, password, passkeys),
    (failure) => (addresses && failure instanceof HubError && failure.code === 'bad_credentials' ? t("That address or handle and that password don't match.") : messageFor(failure)),
  );

  // Right after this page deleted the account, the sign-in page says so, once.
  const [deleted] = useState(justDeleted);
  // A sign-in through another service that failed there, once.
  const [failure] = useSigninFailure();
  const [unsaved] = useState(() => lost);
  // Whoever is to be told something about their account came to sign in.
  if (front && !deleted && !unsaved && !failure) {
    // Nothing for the moment until it is known: a form that goes away again would be in the way.
    if (answer === null) return null;
    if (options?.registration === 'open' && options.codes) return front(options);
  }
  return (
    <AuthLayout title={t('Sign in')} lead={lead ?? (hasBoards ? t('to your board') : t('to your chat'))} picture>
      {deleted && (
        <p className="dialog-notice" role="status" data-testid="account-deleted">
          {t('Your account @{handle} was deleted.', { handle: deleted })}
        </p>
      )}
      {unsaved && (
        <p className="dialog-notice" role="alert" data-testid="changes-lost">
          {toldText(unsaved)}
        </p>
      )}
      {failure && options && (
        <p className="dialog-notice" role="alert" data-testid="signin-failure">
          {signinFailureText(failure, options.registration)}
        </p>
      )}
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <label className="field">
          <span className="field-label">{addresses ? t('E-mail address or handle') : t('Handle')}</span>
          <input
            className="input"
            name="handle"
            // The browser's passkeys in this field's autofill, only where the server has them on.
            autoComplete={passkeys ? 'username webauthn' : 'username'}
            autoCapitalize="none"
            spellCheck={false}
            required
            autoFocus
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t('Password')}</span>
          <input
            className="input"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <FormError message={error} />
        <SubmitButton busy={busy}>{t('Sign in')}</SubmitButton>
      </form>
      {passkeys && <PasskeySignIn disabled={busy} />}
      <ProviderButtons providers={options?.providers} divider={!passkeys} disabled={busy} />
      {options && (
        <div className="auth-links">
          {options.codes ? (
            <a className="auth-link" href="/forgot" onClick={linkTo('/forgot')}>
              {t('Forgot your password?')}
            </a>
          ) : (
            <button type="button" className="link-button" aria-expanded={forgot} onClick={() => setForgot(true)}>
              {t('Forgot your password?')}
            </button>
          )}
        </div>
      )}
      {forgot && options && (
        <p className="auth-note" role="status">
          {t('To set a new password, ask the person who runs {app} for a link.', { app: options.appName })}
        </p>
      )}
      <Joining options={options} />
    </AuthLayout>
  );
}

/** What the page says to whoever has no board yet. */
const Joining = ({ options }: { options: SigninOptions | null }) => (
  <>
    {options?.registration === 'open' && options.codes ? (
      // How many boards are left, under "Create a board", when few are; with none left, only that.
      options.accountsLeft === 0 ? (
        <p className="auth-note" data-testid="accounts-left">
          {noBoardLeft()}
        </p>
      ) : (
        <div className="auth-join">
          {hasBoards && <p className="auth-note">{t('New here? Your board starts with ready-made tiles. You don’t need an AI for them.')}</p>}
          <a className="button button-block" href="/signup" onClick={linkTo('/signup')}>
            {hasBoards ? t('Create a board') : t('Create an account')}
          </a>
          {boardsLeft(options.accountsLeft) && (
            <p className="auth-note" data-testid="accounts-left">
              {boardsLeft(options.accountsLeft)}
            </p>
          )}
        </div>
      )
    ) : (
      <p className="auth-note">{t('There is no sign-up here. To join, ask the person who runs this server for an invite.')}</p>
    )}
    {/* Where anyone may register, the gallery shows a visitor what they can build. */}
    {hasBoards && options?.registration === 'open' && (
      <p className="auth-note">
        <a className="auth-link" href="/gallery" onClick={linkTo('/gallery')}>
          {t('See what you can build')}
        </a>
      </p>
    )}
  </>
);
