// Server mode, MCP: the consent page at /oauth/authorize, where a person lets an AI app of their own
// (Claude, ChatGPT, Gemini…) use their board through MCP (hub/src/oauth-api.ts, flow C).
//
// The app opens this page with its OAuth request in the query. The page hands that query unchanged to
// the hub (`GET /api/oauth/authorization?<query>`), which checks it and says what to show: the app's
// name and whether its address confirms it, where the person goes back to, and the rights it asks for.
// What the hub cannot ask about it says too, with an address back to the app only where it may send
// the person there. The person ticks the rights, of those the app asked for only (reading is always
// among them; the hub refuses any other), gives their password again (an account without one
// confirms through its sign-in, as everywhere the password is asked again) and allows; or does not
// allow, which the app learns; or leaves it for now, which tells the app nothing and leads to the
// board.
//
// The page's only writes are `POST /api/oauth/authorization` and, after it, the navigation to the
// `back` address the hub answered: it never goes anywhere else on its own, and goes there only when
// that address is https (or a program on this computer) at the host it showed.
//
// The request waits in this browser's session storage: a sign-in through another service, which lands
// on `/`, comes back here once (resumeAuthorization, BoardApp.tsx), and a confirmation through a sign-in,
// which comes back to this page without its query, finds it again. BoardApp.tsx routes the page, keeps the
// request and brings it back only where the server lets apps in (`apps` of the sign-in options).

import { useEffect, useId, useState } from 'react';
import { APP_SCOPES, type AppScope, type AuthorizationView } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { navigate, replaceSearch } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { errorText } from '../i18n/errors.ts';
import { settingsPlace } from '../settings-place.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { CheckIcon, SpinnerIcon, WarningIcon } from './icons.tsx';
import { confirmationFor, usePasswordAgain } from './SignIns.tsx';

/** The page's address; BoardApp.tsx routes it. */
export const AUTHORIZE_ROUTE = /^\/oauth\/authorize\/?$/;

// --- the request that waits in this browser -------------------------------------------------------

/** Where the page keeps an app's request across a sign-in or a confirmation through another service. */
const PENDING_KEY = 'board-authorization';
/** A sign-in that lands on `/` comes back to the request within this time, once. */
const RESUME_MS = 10 * 60_000;
/** A confirmation through a sign-in comes back within its own 15 minutes (SignIns.tsx). */
const KEEP_MS = 15 * 60_000;

interface Pending {
  query: string;
  at: number;
  /** It led the person back here from `/` once already. */
  resumed: boolean;
}

function readPending(): Pending | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<Pending>;
    if (typeof kept.query !== 'string' || !kept.query || typeof kept.at !== 'number') return null;
    return { query: kept.query, at: kept.at, resumed: kept.resumed === true };
  } catch {
    return null;
  }
}

function writePending(pending: Pending): void {
  try {
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // Storage may be blocked: a sign-in through another service then does not come back here.
  }
}

/** The request is answered or put aside: nothing waits any more. */
export function forgetAuthorization(): void {
  try {
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing was kept then.
  }
}

/** Keeps the request this page was opened with; the same request again keeps its time. */
export function keepAuthorization(query: string): void {
  const kept = readPending();
  if (kept?.query === query) return;
  writePending({ query, at: Date.now(), resumed: false });
}

/** The address of a request that waits, younger than ten minutes and not resumed before; null when none waits. */
export function waitingAuthorization(): string | null {
  const kept = readPending();
  return kept && !kept.resumed && Date.now() - kept.at <= RESUME_MS ? `/oauth/authorize?${kept.query}` : null;
}

/** At `/`, right after a sign-in: the address of the request that waits, which it marks as resumed; null when none waits. */
export function resumeAuthorization(): string | null {
  const address = waitingAuthorization();
  const kept = readPending();
  if (address && kept) writePending({ ...kept, resumed: true });
  return address;
}

/** The request of this page: its own query, else the one that waits (a confirmation comes back without it). */
function requestQuery(): string {
  const own = window.location.search.replace(/^\?/, '');
  if (own) {
    keepAuthorization(own);
    return own;
  }
  const kept = readPending();
  if (!kept || Date.now() - kept.at > KEEP_MS) return '';
  replaceSearch(`?${kept.query}`);
  return kept.query;
}

// --- where the page may go ------------------------------------------------------------------------

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The hub's `back` as an address the page goes to, or null: https, or http to this computer; at the
 * host the page showed, where it showed one.
 */
function backAddress(back: string, host: string | null): string | null {
  let url: URL;
  try {
    url = new URL(back);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return null;
  if (host !== null) {
    let shown: string;
    try {
      shown = new URL(`https://${host}`).hostname;
    } catch {
      return null;
    }
    if (shown !== url.hostname) return null;
  }
  return url.href;
}

// --- the sentences ----------------------------------------------------------------------------------

/** Why the page cannot ask: the page's own sentence for each problem the hub names, never its message. */
function problemText(view: Extract<AuthorizationView, { ok: false }>): string {
  switch (view.problem) {
    // The hub's word for it in the view; a decision that meets the limit answers `too_many_apps`.
    case 'too_many':
      return errorText('too_many_apps', '') ?? view.message;
    case 'request':
      return t('The app’s request is not one this server can answer. Go back to the app and start again there.');
    default:
      return errorText(view.problem, '') ?? view.message;
  }
}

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

// --- the page ---------------------------------------------------------------------------------------

type Shown = { kind: 'loading' } | { kind: 'none' } | { kind: 'failed'; message: string } | { kind: 'view'; view: AuthorizationView };

export function AuthorizePage({ state, client }: { state: ClientState; client: BoardClient }) {
  const [query] = useState(requestQuery);
  const [shown, setShown] = useState<Shown>(() => (query ? { kind: 'loading' } : { kind: 'none' }));
  const [asking, setAsking] = useState(0);
  const signedIn = state.me !== null;

  useEffect(() => {
    if (!query || !signedIn) return;
    let active = true;
    client.authorizationView(query).then(
      (view) => active && setShown({ kind: 'view', view }),
      (error: unknown) => active && setShown({ kind: 'failed', message: errorSentence(error) }),
    );
    return () => {
      active = false;
    };
  }, [client, query, signedIn, asking]);

  /** Puts the request aside: nothing is sent, and the board shows. */
  const notNow = () => {
    forgetAuthorization();
    navigate('/', { replace: true });
  };

  if (shown.kind === 'none') {
    return (
      <AuthLayout title={t('Apps with access')} lead={t('No app is asking for access to your board here right now. Start again in the app.')}>
        <BoardButton onClick={notNow} />
      </AuthLayout>
    );
  }
  if (shown.kind === 'failed') {
    return (
      <AuthLayout title={t('Something went wrong')} lead={shown.message}>
        <div className="authorize-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              setShown({ kind: 'loading' });
              setAsking((n) => n + 1);
            }}
          >
            {t('Try again')}
          </button>
          <BoardButton onClick={notNow} />
        </div>
      </AuthLayout>
    );
  }
  if (shown.kind === 'loading' || !signedIn) {
    return (
      <AuthLayout title={t('Apps with access')}>
        <p className="status-text status-loading" role="status">
          {t('Loading…')}
        </p>
      </AuthLayout>
    );
  }
  const { view } = shown;
  if (!view.ok) return <Problem view={view} onBoard={notNow} />;
  return <Consent key={query} query={query} view={view} client={client} onBoard={notNow} onAgain={() => setAsking((n) => n + 1)} />;
}

function BoardButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="button button-block" onClick={onClick}>
      {t('Back to the board')}
    </button>
  );
}

/** Goes to the app's address the hub answered; the page is left. */
function useLeave(): [boolean, string | null, (back: string, host: string | null) => boolean] {
  const [leaving, setLeaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    // Back from the app with the browser's Back: the page is there again, not busy.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(false);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);
  const leave = (back: string, host: string | null) => {
    const address = backAddress(back, host);
    if (address === null) {
      setRefused(t('This server answered with an address the page does not go to, so it stays here. Start again in the app.'));
      return false;
    }
    forgetAuthorization();
    setLeaving(true);
    window.location.assign(address);
    return true;
  };
  return [leaving, refused, leave];
}

/** A request the page cannot ask about: why, and the way back to the app where the hub gave one. */
function Problem({ view, onBoard }: { view: Extract<AuthorizationView, { ok: false }>; onBoard: () => void }) {
  const [leaving, refused, leave] = useLeave();
  const text = problemText(view);
  return (
    <AuthLayout title={t('This app cannot get access')}>
      <p className="dialog-notice" role="alert" data-testid="authorize-problem" data-problem={view.problem}>
        {text}
      </p>
      {refused && (
        <p className="form-error" role="alert">
          {refused}
        </p>
      )}
      <div className="authorize-actions">
        {view.back !== null && (
          <button type="button" className="button button-primary" disabled={leaving} aria-busy={leaving} onClick={() => leave(view.back!, null)}>
            {leaving && <SpinnerIcon size={14} />}
            {t('Back to the app')}
          </button>
        )}
        <BoardButton onClick={onBoard} />
      </div>
    </AuthLayout>
  );
}

interface ConsentProps {
  query: string;
  view: Extract<AuthorizationView, { ok: true }>;
  client: BoardClient;
  onBoard: () => void;
  /** Asks the hub about the request again, after an answer that says it changed. */
  onAgain: () => void;
}

/** The codes after which the request itself is in question: the page asks the hub about it again. */
const ASK_AGAIN = new Set(['unknown_app', 'app_unreadable', 'return_address', 'page_account', 'too_many_apps', 'invalid_request']);

function Consent({ query, view, client, onBoard, onAgain }: ConsentProps) {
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
  const asked = usePasswordAgain(client, 'apps', () => ({ scopes: [...scopes] }) satisfies AuthorizeKept);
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
      const answer = await client.decideAuthorization(allow ? { query, allow, scopes: chosen, ...(asked.without ? {} : { password }) } : { query, allow });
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
