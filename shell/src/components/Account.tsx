// Server mode only: signing in, accepting an invite, and setting a new password from a reset link. A
// local hub never shows any of this. Signing in takes an address or a handle; the screens of addresses
// and codes are in Mail.tsx, and what a signed-in person does with the account is in AccountMenu.tsx.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { LinkInfo, SigninOptions } from '../shared/index.ts';
import { errorSentence, HubError, justDeleted, UnreachableError, type BoardClient } from '../client.ts';
import { handlesFromName } from '../handle-from-name.ts';
import { linkTo, navigate } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { LOGIN_PATH } from '../login-path.ts';
import { toldText } from '../i18n/said.ts';
import { boardNotice } from '../parts/board-notice.ts';
import { SpinnerIcon } from './icons.tsx';
import { useServerOptions } from './Foot.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { boardsLeft, InviteWithAddress, noBoardLeft, useSigninAnswer } from './Mail.tsx';
import { PasskeySignIn } from './Passkeys.tsx';
import { IdentityGone, IdentityLine, ProviderButtons, signinFailureText, useSigninFailure, useSignupIdentity } from './SignIns.tsx';
import { TermsBox, termsChanged, termsRefused, useAsksTerms, useTermsHash } from './Terms.tsx';

const HANDLE_PATTERN = '[a-z0-9][a-z0-9_\\-]{0,39}';
const PASSWORD_MIN = 10;

/** A password shorter than the hub takes, found before anything is sent. */
const PASSWORD_TOO_SHORT = 'password_too_short';

export function messageFor(error: unknown): string {
  if (error instanceof UnreachableError) return t('The server is restarting. Try again in a moment.');
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_credentials':
        return t("That handle and password don't match.");
      case 'too_many_attempts':
        // Two limits: per address, and per handle and address.
        return t('Too many attempts from here. Wait 15 minutes, then try again.');
      case 'busy':
        // At most two passwords are checked at once; a moment later there is room again.
        return t('The server is busy checking other sign-ins. Try again in a moment.');
      case 'handle_taken':
        return t('That handle is taken. Pick another one.');
      case 'handle_mismatch':
        return t('This invite is for a different handle.');
      // The server takes no new accounts, or has no room for one.
      case 'registration_closed':
        return t("New boards can't be made on this server right now. Ask the person who sent you the link.");
      case 'no_places_left':
        return t("There's no room for a new board on this server right now. Ask the person who sent you the link.");
      case PASSWORD_TOO_SHORT:
        return t('The password must have at least {n} characters.', { n: PASSWORD_MIN });
    }
  }
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

export function SubmitButton({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" className="button button-primary button-block" disabled={busy} aria-busy={busy}>
      {busy && <SpinnerIcon size={14} />}
      {children}
    </button>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="form-error" role="alert">
      {message}
    </p>
  );
}

/**
 * Runs a form submission with a busy state and an error message, in the page's language as it is
 * now. An action that answers `false` went nowhere: the form is there again, without an error.
 */
function useSubmit(action: () => Promise<void | false>, message: (error: unknown) => string = messageFor) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const clear = useCallback(() => setFailed(null), []);
  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      if ((await action()) === false) setBusy(false);
    } catch (failure) {
      setFailed({ error: failure });
      setBusy(false);
    }
  };
  return { busy, error: failed ? message(failed.error) : null, failure: failed?.error ?? null, onSubmit, clear };
}

// --- sign in -------------------------------------------------------------------------------

/**
 * `front` is what a stranger sees here first (FrontPage.tsx), in place of the form, where anyone may
 * register; the page that shows this one gives it where no task waits for the sign-in.
 */
export function SignInPage({ client, front }: { client: BoardClient; front?: (options: SigninOptions) => React.ReactNode }) {
  const answer = useSigninAnswer(client);
  // An address or a handle once some account has an address.
  const options = answer === 'failed' ? null : answer;
  const addresses = options?.addresses ?? false;
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  // Where the server has passkeys on, they are always offered.
  const passkeys = options?.passkeys === true;
  const { busy, error, onSubmit } = useSubmit(
    () => client.signIn(handle, password, passkeys),
    (failure) => (addresses && failure instanceof HubError && failure.code === 'bad_credentials' ? t("That address or handle and that password don't match.") : messageFor(failure)),
  );

  // Right after this page deleted the account, the sign-in page says so, once.
  const [deleted] = useState(justDeleted);
  // A sign-in through another service that failed there, once.
  const [failure] = useSigninFailure();
  // Changes of a tile that still waited for the hub when the session ended.
  const [unsaved] = useState(boardNotice);
  // Whoever is to be told something about their account came to sign in.
  if (front && !deleted && !unsaved && !failure) {
    // Nothing for the moment until it is known: a form that goes away again would be in the way.
    if (answer === null) return null;
    if (options?.registration === 'open' && options.codes) return front(options);
  }
  return (
    <AuthLayout title={t('Sign in')} lead={t('to your board')} picture>
      {deleted && (
        <p className="dialog-notice" role="status" data-testid="account-deleted">
          {t('Your account @{handle} was deleted.', { handle: deleted })}
        </p>
      )}
      {unsaved && (
        <p className="dialog-notice" role="alert" data-testid="changes-lost">
          {toldText(unsaved.message)}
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
      {passkeys && <PasskeySignIn client={client} disabled={busy} />}
      <ProviderButtons client={client} providers={options?.providers} divider={!passkeys} disabled={busy} />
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
      {options?.registration === 'open' && options.codes ? (
        // How many boards are left, under "Create a board", when few are; with none left, only that.
        options.accountsLeft === 0 ? (
          <p className="auth-note" data-testid="accounts-left">
            {noBoardLeft()}
          </p>
        ) : (
          <div className="auth-join">
            <p className="auth-note">{t('New here? Your board starts with ready-made tiles, which need no AI.')}</p>
            <a className="button button-block" href="/signup" onClick={linkTo('/signup')}>
              {t('Create a board')}
            </a>
            {boardsLeft(options.accountsLeft) && (
              <p className="auth-note" data-testid="accounts-left">
                {boardsLeft(options.accountsLeft)}
              </p>
            )}
          </div>
        )
      ) : (
        <p className="auth-note">{t('There is no sign-up here. To join, ask the person who runs this board for an invite.')}</p>
      )}
      {/* Where anyone may register, the gallery shows a visitor what they can build. */}
      {options?.registration === 'open' && (
        <p className="auth-note">
          <a className="auth-link" href="/gallery" onClick={linkTo('/gallery')}>
            {t('See what you can build')}
          </a>
        </p>
      )}
    </AuthLayout>
  );
}

// --- invite and reset links ----------------------------------------------------------------

type LinkState = { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; info: LinkInfo };

function useLinkInfo(load: () => Promise<LinkInfo>, code: string): LinkState {
  const [state, setState] = useState<LinkState>({ kind: 'loading' });
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let active = true;
    setState({ kind: 'loading' });
    loadRef.current().then(
      (info) => active && setState({ kind: 'ready', info }),
      (error: unknown) => active && setState({ kind: 'error', error }),
    );
    return () => {
      active = false;
    };
  }, [code]);
  return state;
}

function LinkUnusable({ title, text }: { title: string; text: string }) {
  return (
    <AuthLayout title={title} lead={text}>
      <a className="button button-block" href={LOGIN_PATH} onClick={(e) => (e.preventDefault(), navigate(LOGIN_PATH, { replace: true }))}>
        {t('Go to sign in')}
      </a>
    </AuthLayout>
  );
}

export function PasswordField({ value, onChange, label = t('Password'), hint = t('At least {n} characters.', { n: PASSWORD_MIN }), autoFocus = false }: { value: string; onChange: (v: string) => void; label?: string; hint?: string; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="input"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN}
        required
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="field-hint">{hint}</span>
    </label>
  );
}

export function InvitePage({ code, client }: { code: string; client: BoardClient }) {
  const link = useLinkInfo(() => client.inviteInfo(code), code);
  // Back from another service (`?with=`): the account is made with that sign-in, without a password.
  const { identity: waiting, over } = useSignupIdentity(client);
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  // The handle the person typed; until then the one suggested from their name.
  const [typedHandle, setHandle] = useState<string | null>(null);
  const [name, setName] = useState('');
  const handle = typedHandle ?? handlesFromName(name)[0] ?? '';
  const [password, setPassword] = useState('');
  // The box, where the server has terms of use; never ticked beforehand.
  const [accepted, setAccepted] = useState(false);
  const options = useServerOptions();
  const fixed = link.kind === 'ready' ? link.info.handle : null;
  const { busy, error, failure, onSubmit, clear } = useSubmit(async () => {
    if (!identity && password.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    if (terms && !accepted) throw termsRefused();
    const hash = terms ? await shownTerms.current() : undefined;
    try {
      await client.acceptInvite(code, { handle: fixed ?? handle, name, ...(identity ? {} : { password }), ...(hash ? { terms: hash } : {}) });
    } catch (failure) {
      // The waiting sign-in is over: the ordinary page says to start again; what was typed stays.
      if (over(failure)) return false;
      // The server has another text of the terms now: the page takes it, the box is to be ticked
      // again for it, and the sentence says why; everything typed stays.
      if (termsChanged(failure)) {
        shownTerms.reload();
        setAccepted(false);
      }
      throw failure;
    }
    navigate('/', { replace: true });
  });
  const terms = useAsksTerms(options, failure);
  const shownTerms = useTermsHash(client, terms);
  useEffect(() => clear(), [handle, name, password, clear]);
  // The refusal stays until the box is ticked, which is what it asks for.
  useEffect(() => {
    if (accepted) clear();
  }, [accepted, clear]);

  if (link.kind === 'loading' || waiting.kind === 'loading') return <AuthLayout title={t('Checking your invitation…')}>{null}</AuthLayout>;
  if (link.kind === 'error') return <LinkUnusable title={t('Something went wrong')} text={messageFor(link.error)} />;
  if (!link.info.valid) {
    return <LinkUnusable title={t("This invitation doesn't work")} text={t('It may have been used already, withdrawn, or it ran out. Ask the person who sent it for a new one.')} />;
  }
  // While mail is set up, the address and its code come first.
  if (link.info.address) return <InviteWithAddress code={code} fixed={fixed} client={client} identity={waiting} over={over} />;

  // Without mail: the name, the handle and a password (or the sign-in it is made with) on one screen.
  return (
    <AuthLayout
      picture
      title={t("You're invited")}
      lead={identity ? t('Choose your name and your handle. Your board is yours alone until you share something.') : t('Choose your name, your handle and a password. Your board is yours alone until you share something.')}
    >
      {waiting.kind === 'gone' && <IdentityGone message={waiting.message} />}
      {identity && <IdentityLine identity={identity} />}
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <label className="field">
          <span className="field-label">{t('Your name')}</span>
          <input className="input" name="name" autoComplete="name" maxLength={40} required value={name} onChange={(e) => setName(e.target.value)} />
          <span className="field-hint">{t('People you share with see it. Up to 40 characters, without “@” or brackets.')}</span>
        </label>
        <label className="field">
          <span className="field-label">{t('Your handle')}</span>
          <input
            className="input"
            name="handle"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            pattern={HANDLE_PATTERN}
            maxLength={40}
            required
            readOnly={fixed !== null}
            value={fixed ?? handle}
            onChange={(e) => setHandle(e.target.value.toLowerCase())}
          />
          <span className="field-hint">
            {fixed !== null
              ? t('Set by your invitation. Your public name here, in the address of your page and next to everything you share.')
              : t("Your public name here, in the address of your page and next to everything you share. Lowercase letters, digits, - and _. It can't be changed later.")}
          </span>
        </label>
        {!identity && <PasswordField value={password} onChange={setPassword} hint={t("At least 10 characters. You'll sign in with your handle and this password.")} />}
        {terms && <TermsBox checked={accepted} onChange={setAccepted} />}
        <FormError message={error} />
        <SubmitButton busy={busy}>{t('Create my board')}</SubmitButton>
      </form>
      {!identity && <ProviderButtons client={client} providers={options?.providers} invite={code} />}
    </AuthLayout>
  );
}

export function ResetPage({ code, client }: { code: string; client: BoardClient }) {
  const link = useLinkInfo(() => client.resetInfo(code), code);
  const [password, setPassword] = useState('');
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (password.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    await client.resetPassword(code, password);
    navigate('/', { replace: true });
  });

  if (link.kind === 'loading') return <AuthLayout title={t('Checking your link…')}>{null}</AuthLayout>;
  if (link.kind === 'error') return <LinkUnusable title={t('Something went wrong')} text={messageFor(link.error)} />;
  if (!link.info.valid) {
    return <LinkUnusable title={t("This link doesn't work")} text={t('It may have been used already, or it expired. Ask for a new one.')} />;
  }

  return (
    <AuthLayout title={t('Set a new password')} lead={tx('for {handle}. You will be signed out everywhere else.', { handle: <strong>@{link.info.handle}</strong> })}>
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <input type="text" name="username" autoComplete="username" value={link.info.handle ?? ''} readOnly hidden />
        <PasswordField value={password} onChange={setPassword} label={t('New password')} />
        <FormError message={error} />
        <SubmitButton busy={busy}>{t('Set password and sign in')}</SubmitButton>
      </form>
    </AuthLayout>
  );
}
