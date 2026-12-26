// The consent page at /oauth/authorize, where a person lets an AI app of their own (Claude, ChatGPT, Gemini…) use their
// board through MCP (crates/apps, flow C).
//
// The app opens this page with its OAuth request in the query. The page hands that query unchanged to the hub
// (`GET /api/oauth/authorization?<query>`), which checks it and says what to show: the app's name and whether its address
// confirms it, where the person goes back to, and the rights it asks for. What the hub cannot ask about it says too, with
// an address back to the app only where it may send the person there. The person ticks the rights, of those the app asked
// for only (reading is always among them; the hub refuses any other), and allows; or does not allow, which the app
// learns; or leaves it for now, which tells the app nothing and leads to the board.
//
// The page's only writes are `POST /api/oauth/authorization` and, after it, the navigation to the `back` address the hub
// answered: it never goes anywhere else on its own, and goes there only when that address is https (or a program on this
// computer) at the host it showed.

import { useEffect, useState } from 'react';
import { LoadingRows } from '../../components/Skeleton.tsx';
import { SpinnerIcon } from '../../components/icons.tsx';
import { errorSentence } from '../../error-sentence.ts';
import { navigate } from '../../hooks.ts';
import { errorText } from '../../i18n/errors.ts';
import { t } from '../../i18n/index.ts';
import { ask, type AuthorizationView } from '../../server/index.ts';
import { useAccount } from '../account.ts';
import { AuthLayout } from '../signing-in/AuthLayout.tsx';
import { forgetAuthorization, requestQuery } from './authorization.ts';
import { Consent } from './Consent.tsx';
import { useLeave } from './leave.ts';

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

type Shown = { kind: 'loading' } | { kind: 'none' } | { kind: 'failed'; message: string } | { kind: 'view'; view: AuthorizationView };

export function AuthorizePage() {
  const [query] = useState(requestQuery);
  const [shown, setShown] = useState<Shown>(() => (query ? { kind: 'loading' } : { kind: 'none' }));
  const [asking, setAsking] = useState(0);
  const signedIn = useAccount() !== null;

  useEffect(() => {
    if (!query || !signedIn) return;
    let active = true;
    ask('GET /api/oauth/authorization', { query }).then(
      (view) => active && setShown({ kind: 'view', view }),
      (error: unknown) => active && setShown({ kind: 'failed', message: errorSentence(error) }),
    );
    return () => {
      active = false;
    };
  }, [query, signedIn, asking]);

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
        <LoadingRows />
      </AuthLayout>
    );
  }
  const { view } = shown;
  if (!view.ok) return <Problem view={view} onBoard={notNow} />;
  return <Consent key={query} query={query} view={view} onBoard={notNow} onAgain={() => setAsking((n) => n + 1)} />;
}

function BoardButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="button button-block" onClick={onClick}>
      {t('Back to the board')}
    </button>
  );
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
