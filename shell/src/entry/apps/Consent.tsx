// The question itself: what the app says of itself, the rights it asks for, and the person's yes, with their password
// again (an account without one confirms through its sign-in, as everywhere the password is asked again), or no.

import { useEffect, useId, useState } from 'react';
import { SpinnerIcon, WarningIcon } from '../../components/icons.tsx';
import { errorSentence } from '../../error-sentence.ts';
import { t } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import { askOnce, type AuthorizationView } from '../../server/index.ts';
import { settingsPlace } from '../../settings-place.ts';
import { usePasswordAgain } from '../password-again.tsx';
import { AuthLayout } from '../signing-in/AuthLayout.tsx';
import { AppFacts } from './AppFacts.tsx';
import { useLeave } from './leave.ts';
import { RightsField, useRights, type AuthorizeKept } from './Rights.tsx';

interface ConsentProps {
  query: string;
  view: Extract<AuthorizationView, { ok: true }>;
  onBoard: () => void;
  /** Asks the hub about the request again, after an answer that says it changed. */
  onAgain: () => void;
}

/** The codes after which the request itself is in question: the page asks the hub about it again. */
const ASK_AGAIN = new Set(['unknown_app', 'app_unreadable', 'return_address', 'page_account', 'too_many_apps', 'invalid_request']);

type Answer = 'allow' | 'deny';

/** The person's answer: which rights, with which password, and how far it is on its way to the app. */
function useAnswer({ query, view, onAgain }: ConsentProps) {
  const rights = useRights(view.asked);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, refused, leave] = useLeave();
  const again = usePasswordAgain('apps', () => ({ scopes: [...rights.ticked] }) satisfies AuthorizeKept);
  useEffect(() => {
    // Back from the app with the browser's Back: the buttons work again.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);

  const decide = async (allow: boolean) => {
    if (busy || leaving) return;
    setBusy(allow ? 'allow' : 'deny');
    setError(null);
    try {
      const scopes = rights.offered.filter((scope) => rights.ticked.has(scope));
      const answer = await askOnce('POST /api/oauth/authorization', { body: allow ? { query, allow, scopes, ...(again.without ? {} : { password }) } : { query, allow } });
      if (allow) again.done();
      setPassword('');
      // The button stays busy while the browser leaves for the app.
      if (!leave(answer.back, view.returnsTo.host)) setBusy(null);
    } catch (failure) {
      setBusy(null);
      if (allow) again.refused(failure);
      if (failure instanceof HubError && failure.code === 'bad_credentials') setError(t('The password is wrong.'));
      else setError(errorSentence(failure));
      if (failure instanceof HubError && ASK_AGAIN.has(failure.code)) onAgain();
    }
  };

  return {
    rights,
    password,
    type: (typed: string) => {
      setPassword(typed);
      setError(null);
    },
    again,
    busy,
    /** One of the answers is on its way, or the browser is. */
    working: busy !== null || leaving,
    error: error ?? refused,
    allow: () => {
      if (again.ready(password)) return void decide(true);
      setError(again.without ? errorSentence(new HubError('confirmation_required', 'confirmation_required', 401)) : t('Enter your password: letting an app in asks for it every time.'));
    },
    deny: () => void decide(false),
  };
}

/** The three ways on: yes, no, and nothing for now. */
function Answers({ busy, working, onDeny, onBoard }: { busy: Answer | null; working: boolean; onDeny: () => void; onBoard: () => void }) {
  return (
    <>
      <div className="authorize-actions">
        <button type="submit" className="button button-primary" disabled={working} aria-busy={busy === 'allow'}>
          {busy === 'allow' && <SpinnerIcon size={14} />}
          {t('Allow')}
        </button>
        <button type="button" className="button" disabled={working} aria-busy={busy === 'deny'} onClick={onDeny}>
          {busy === 'deny' && <SpinnerIcon size={14} />}
          {t('Don’t allow')}
        </button>
        <button type="button" className="button" disabled={working} onClick={onBoard}>
          {t('Not now')}
        </button>
      </div>
      <p className="field-hint">{t('Don’t allow tells the app that you said no. Not now tells it nothing and leads to your board.')}</p>
    </>
  );
}

export function Consent(props: ConsentProps) {
  const { view, onBoard } = props;
  const ids = { warning: useId(), password: useId() };
  const { rights, password, type, again, busy, working, error, allow, deny } = useAnswer(props);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    allow();
  };
  return (
    <AuthLayout title={t('Let {app} use your board?', { app: view.app.name })}>
      <div className="authorize" data-testid="authorize">
        <AppFacts view={view} />
        <form className="auth-form" onSubmit={submit} noValidate>
          <RightsField rights={rights} warning={ids.warning} disabled={working} />

          <div className="dialog-notice authorize-warning" role="note" id={ids.warning} data-testid="authorize-warning">
            <WarningIcon size={14} />
            <p>
              {t('Go on only if you started this yourself, just now, in this app. It keeps what you allow here until you remove it in {place}, and what it reads, the tiles others share with you too, goes to the company behind the app.', {
                place: settingsPlace('apps'),
              })}
            </p>
          </div>

          {again.without ? (
            again.field
          ) : (
            <label className="field" htmlFor={ids.password}>
              <span className="field-label">{t('Current password')}</span>
              <input id={ids.password} className="input" type="password" name="password" autoComplete="current-password" required value={password} disabled={working} onChange={(event) => type(event.target.value)} />
            </label>
          )}

          {error && (
            <p className="form-error" role="alert" data-testid="authorize-error">
              {error}
            </p>
          )}

          <Answers busy={busy} working={working} onDeny={deny} onBoard={onBoard} />
        </form>
      </div>
    </AuthLayout>
  );
}
