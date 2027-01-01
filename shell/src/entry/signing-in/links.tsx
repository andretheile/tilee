// The links an administrator sends: an invitation, and one to set a new password.

import { useEffect, useRef, useState } from 'react';
import { useServerOptions } from '../../parts/Foot.tsx';
import { hasBoards } from '../../parts/has-boards.ts';
import { handlesFromName } from '../../rules/handle-from-name.ts';
import { navigate } from '../../parts/hooks.ts';
import { t, tx } from '../../i18n/index.ts';
import { ask, HubError } from '../../server/index.ts';
import { LOGIN_PATH } from '../../words/login-path.ts';
import { FormError, messageFor, PASSWORD_MIN, PASSWORD_TOO_SHORT, PasswordField, SubmitButton, useSubmit } from '../forms.tsx';
import { acceptInvite, resetPassword } from '../session.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { createMine, HandleHint, NameField } from './fields.tsx';
import { IdentityAbove, useSignupIdentity } from './identity.tsx';
import { ProviderButtons } from './providers.tsx';
import { InviteWithAddress } from './Signup.tsx';
import { TermsBox, useConsent } from './terms.tsx';

const HANDLE_PATTERN = '[a-z0-9][a-z0-9_\\-]{0,39}';

type LinkState<Info> = { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; info: Info };

function useLinkInfo<Info>(load: () => Promise<Info>, code: string): LinkState<Info> {
  const [state, setState] = useState<LinkState<Info>>({ kind: 'loading' });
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

/** What an invitation without mail asks for. */
function chooses(withIdentity: boolean): string {
  if (!hasBoards) return withIdentity ? t('Choose your name and your handle.') : t('Choose your name, your handle and a password.');
  return withIdentity
    ? t('Choose your name and your handle. Your board is yours alone until you share something.')
    : t('Choose your name, your handle and a password. Your board is yours alone until you share something.');
}

export function InvitePage({ code }: { code: string }) {
  const link = useLinkInfo(() => ask('GET /api/invites/{code}', { code }), code);
  // Back from another service (`?with=`): the account is made with that sign-in, without a password.
  const { identity: waiting, over } = useSignupIdentity();
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  // The handle the person typed; until then the one suggested from their name.
  const [typedHandle, setHandle] = useState<string | null>(null);
  const [name, setName] = useState('');
  const handle = typedHandle ?? handlesFromName(name)[0] ?? '';
  const [password, setPassword] = useState('');
  const options = useServerOptions();
  const fixed = link.kind === 'ready' ? link.info.handle : null;
  const { busy, error, failure, onSubmit, clear } = useSubmit(async () => {
    if (!identity && password.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    const terms = await consent.hash();
    try {
      await acceptInvite(code, { handle: fixed ?? handle, name, ...(identity ? {} : { password }), ...(terms ? { terms } : {}) });
    } catch (failure) {
      // The waiting sign-in is over: the ordinary page says to start again; what was typed stays.
      if (over(failure)) return false;
      consent.refused(failure);
      throw failure;
    }
    navigate('/', { replace: true });
  });
  const consent = useConsent(options, failure);
  useEffect(() => clear(), [handle, name, password, clear]);
  // The refusal stays until the box is ticked, which is what it asks for.
  useEffect(() => {
    if (consent.accepted) clear();
  }, [consent.accepted, clear]);

  if (link.kind === 'loading' || waiting.kind === 'loading') return <AuthLayout title={t('Checking your invitation…')}>{null}</AuthLayout>;
  if (link.kind === 'error') return <LinkUnusable title={t('Something went wrong')} text={messageFor(link.error)} />;
  if (!link.info.valid) {
    return <LinkUnusable title={t("This invitation doesn't work")} text={t('It may have been used already, withdrawn, or it ran out. Ask the person who sent it for a new one.')} />;
  }
  // While mail is set up, the address and its code come first.
  if (link.info.address) return <InviteWithAddress code={code} fixed={fixed} identity={waiting} over={over} />;

  // Without mail: the name, the handle and a password (or the sign-in it is made with) on one screen.
  return (
    <AuthLayout
      picture
      title={t("You're invited")}
      lead={chooses(identity !== null)}
    >
      <IdentityAbove waiting={waiting} />
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        <NameField value={name} onChange={setName} />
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
          <HandleHint fixed={fixed !== null} />
        </label>
        {!identity && <PasswordField value={password} onChange={setPassword} hint={t("At least 10 characters. You'll sign in with your handle and this password.")} />}
        {consent.asked && <TermsBox checked={consent.accepted} onChange={consent.accept} />}
        <FormError message={error} />
        <SubmitButton busy={busy}>{createMine()}</SubmitButton>
      </form>
      {!identity && <ProviderButtons providers={options?.providers} invite={code} />}
    </AuthLayout>
  );
}

export function ResetPage({ code }: { code: string }) {
  const link = useLinkInfo(() => ask('GET /api/password-resets/{code}', { code }), code);
  const [password, setPassword] = useState('');
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (password.length < PASSWORD_MIN) throw new HubError(PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT, 400);
    await resetPassword(code, password);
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
