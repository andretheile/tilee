// The question itself: what the app says of itself, the rights it asks for, and the person's yes, with their password
// again (an account without one confirms through its sign-in, as everywhere the password is asked again), or no.

import { useEffect, useId, useState } from 'react';
import { CheckIcon, SpinnerIcon, WarningIcon } from '../../components/icons.tsx';
import { errorSentence } from '../../error-sentence.ts';
import { t, tx } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import { askOnce, type AppScope, type AuthorizationView } from '../../server/index.ts';
import { settingsPlace } from '../../settings-place.ts';
import { APP_SCOPES } from '../../shared/index.ts';
import { confirmationFor, usePasswordAgain } from '../password-again.tsx';
import { AuthLayout } from '../signing-in/AuthLayout.tsx';
import { useLeave } from './leave.ts';

const SCOPE_TEXT: Record<AppScope, () => string> = {
  'board:read': () => t('Read your tiles and their data, the tiles shared with you, Today and your routines'),
  'board:write': () => t('Change the data of your tiles and Today, and propose routines'),
  'board:assistant': () => t('Send messages to your assistant and read its answers'),
};

const isScope = (value: unknown): value is AppScope => typeof value === 'string' && (APP_SCOPES as readonly string[]).includes(value);

/** What the page keeps of its form across a confirmation through a sign-in: the rights ticked. */
interface AuthorizeKept {
  scopes: AppScope[];
}

interface ConsentProps {
  query: string;
  view: Extract<AuthorizationView, { ok: true }>;
  onBoard: () => void;
  /** Asks the hub about the request again, after an answer that says it changed. */
  onAgain: () => void;
}

/** The codes after which the request itself is in question: the page asks the hub about it again. */
const ASK_AGAIN = new Set(['unknown_app', 'app_unreadable', 'return_address', 'page_account', 'too_many_apps', 'invalid_request']);

export function Consent({ query, view, onBoard, onAgain }: ConsentProps) {
  const ids = { rights: useId(), warning: useId(), password: useId(), name: useId() };
  const [scopes, setScopes] = useState<Set<AppScope>>(() => {
    const kept = confirmationFor<AuthorizeKept>('apps')?.remember.scopes;
    const from = (Array.isArray(kept) ? kept.filter(isScope) : view.asked).filter((scope) => view.asked.includes(scope));
    return new Set<AppScope>(['board:read', ...from]);
  });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, refused, leave] = useLeave();
  const asked = usePasswordAgain('apps', () => ({ scopes: [...scopes] }) satisfies AuthorizeKept);
  const host = view.returnsTo.host;
  const app = view.app.name;
  /** The rights the page offers: those the app asked for, reading always among them. */
  const offered = APP_SCOPES.filter((scope) => scope === 'board:read' || view.asked.includes(scope));
  useEffect(() => {
    // Back from the app with the browser's Back: the buttons work again.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);

  const toggle = (scope: AppScope, on: boolean) => {
    setScopes((now) => {
      const next = new Set(now);
      if (on) next.add(scope);
      else next.delete(scope);
      next.add('board:read');
      return next;
    });
  };

  const decide = async (allow: boolean) => {
    if (busy || leaving) return;
    setBusy(allow ? 'allow' : 'deny');
    setError(null);
    try {
      const chosen = offered.filter((scope) => scopes.has(scope));
      const answer = await askOnce('POST /api/oauth/authorization', { body: allow ? { query, allow, scopes: chosen, ...(asked.without ? {} : { password }) } : { query, allow } });
      if (allow) asked.done();
      setPassword('');
      // The button stays busy while the browser leaves for the app.
      if (!leave(answer.back, host)) setBusy(null);
    } catch (failure) {
      setBusy(null);
      if (allow) asked.refused(failure);
      if (failure instanceof HubError && failure.code === 'bad_credentials') setError(t('The password is wrong.'));
      else setError(errorSentence(failure));
      if (failure instanceof HubError && ASK_AGAIN.has(failure.code)) onAgain();
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!asked.ready(password)) {
      setError(asked.without ? errorSentence(new HubError('confirmation_required', 'confirmation_required', 401)) : t('Enter your password: letting an app in asks for it every time.'));
      return;
    }
    void decide(true);
  };

  const working = busy !== null || leaving;
  return (
    <AuthLayout title={t('Let {app} use your board?', { app })}>
      <div className="authorize" data-testid="authorize">
        <dl className="authorize-facts">
          <div className="authorize-fact" data-testid="authorize-name" data-confirmed={view.app.confirmedHost !== null ? '' : undefined}>
            <dt>{t('The app')}</dt>
            <dd>
              <strong className="authorize-app" id={ids.name}>
                {app}
              </strong>
              <span className="authorize-fact-note">
                {view.app.confirmedHost !== null ? (
                  <>
                    <CheckIcon size={12} /> {tx('Confirmed by its address at {host}', { host: <strong>{view.app.confirmedHost}</strong> })}
                  </>
                ) : (
                  <>
                    <WarningIcon size={12} /> {t('It gave this name itself: nothing confirms it.')}
                  </>
                )}
              </span>
            </dd>
          </div>
          <div className="authorize-fact" data-testid="authorize-returns">
            <dt>{t('Afterwards you go to')}</dt>
            <dd>
              {view.returnsTo.loopback ? (
                <>
                  <strong>{host}</strong>
                  <span className="authorize-fact-note">{t('A program on this computer')}</span>
                </>
              ) : (
                <strong>{host}</strong>
              )}
            </dd>
          </div>
        </dl>

        <form className="auth-form" onSubmit={submit} noValidate>
          <fieldset className="authorize-rights" aria-describedby={ids.warning}>
            <legend className="field-label" id={ids.rights}>
              {t('What it may do')}
            </legend>
            {offered.map((scope) => (
              <label key={scope} className="authorize-right" data-scope={scope}>
                <input
                  type="checkbox"
                  checked={scopes.has(scope)}
                  // Reading is always among an app's rights: without it, it can do nothing.
                  disabled={scope === 'board:read' || working}
                  onChange={(event) => toggle(scope, event.target.checked)}
                />
                <span>
                  {SCOPE_TEXT[scope]()}
                  {scope === 'board:read' && <span className="authorize-right-note">{t('Always, for every app')}</span>}
                  {scope === 'board:assistant' && <span className="authorize-right-note">{t('Your assistant takes a message from the app as yours, and can do more than the app itself.')}</span>}
                </span>
              </label>
            ))}
          </fieldset>

          <div className="dialog-notice authorize-warning" role="note" id={ids.warning} data-testid="authorize-warning">
            <WarningIcon size={14} />
            <p>
              {t('Go on only if you started this yourself, just now, in this app. It keeps what you allow here until you remove it in {place}, and what it reads, the tiles others share with you too, goes to the company behind the app.', {
                place: settingsPlace('apps'),
              })}
            </p>
          </div>

          {asked.without ? (
            asked.field
          ) : (
            <label className="field" htmlFor={ids.password}>
              <span className="field-label">{t('Current password')}</span>
              <input
                id={ids.password}
                className="input"
                type="password"
                name="password"
                autoComplete="current-password"
                required
                value={password}
                disabled={working}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
              />
            </label>
          )}

          {(error ?? refused) && (
            <p className="form-error" role="alert" data-testid="authorize-error">
              {error ?? refused}
            </p>
          )}

          <div className="authorize-actions">
            <button type="submit" className="button button-primary" disabled={working} aria-busy={busy === 'allow'}>
              {busy === 'allow' && <SpinnerIcon size={14} />}
              {t('Allow')}
            </button>
            <button type="button" className="button" disabled={working} aria-busy={busy === 'deny'} onClick={() => void decide(false)}>
              {busy === 'deny' && <SpinnerIcon size={14} />}
              {t('Don’t allow')}
            </button>
            <button type="button" className="button" disabled={working} onClick={onBoard}>
              {t('Not now')}
            </button>
          </div>
          <p className="field-hint">{t('Don’t allow tells the app that you said no. Not now tells it nothing and leads to your board.')}</p>
        </form>
      </div>
    </AuthLayout>
  );
}
