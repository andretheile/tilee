// The step of /welcome that signs the person in to their AI. The sign-in link comes from the CLI inside the workspace, so
// the sign-in cannot start before the workspace's runner has connected: "Start sign-in" then waits for it and starts it
// by itself. A sign-in that runs shows again after a reload.

import { useEffect, useState, type RefObject } from 'react';
import { agents, beginLogin, closeLogin, hasEnded, InstallButton, InstallStep, SIGN_IN_TEXT, SignInProgress, startLogin, STAY_LABELS, STAY_NOTE, type LoginView } from '../../agents/index.ts';
import { AlertIcon, LockIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import { isWaking } from '../../rules/workspace.ts';
import { errorSentence, useKept, type StaySignedIn } from '../../server/index.ts';
import { AGENT_SERVICES, AGENT_VENDORS, STAY_SIGNED_IN } from '../../shared/index.ts';
import { useWorkspace } from '../../workspace/index.ts';
import { useSurroundings } from '../surroundings.ts';
import { firstVisit, skipWelcome } from './visit.ts';
import { useMailFollows } from './WorkspaceStrip.tsx';

interface StayProps {
  stay: StaySignedIn;
  onStay: (stay: StaySignedIn) => void;
  /** The workspace could not be made: no sign-in can start. */
  failed: boolean;
  /** The sign-in starts by itself once the workspace is there. */
  waiting: boolean;
  onStart: () => void;
}

/** For how long the AI stays signed in; its button stands at the foot of the step. */
function StayForm({ stay, onStay, failed, waiting, onStart }: StayProps) {
  const mailed = useMailFollows();
  return (
    <form
      id="welcome-stay-form"
      className="signin-stay"
      onSubmit={(event) => {
        event.preventDefault();
        if (!waiting && !failed) onStart();
      }}
    >
      <fieldset>
        <legend className="signin-step-title">{t('Stay signed in')}</legend>
        <div className="stay-choices" role="radiogroup" aria-label={t('Stay signed in')}>
          {STAY_SIGNED_IN.map((choice) => (
            <label key={String(choice)} className="stay-choice">
              <input type="radio" name="stay" value={String(choice)} checked={stay === choice} disabled={waiting} onChange={() => onStay(choice)} />
              <span>{STAY_LABELS[choice]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="signin-note signin-stay-note">
        <LockIcon size={11} /> {STAY_NOTE}
      </p>
      {failed ? (
        <p className="form-error" role="alert">
          {mailed
            ? t("Your AI’s place couldn't be set up yet, so the sign-in can't start. We'll e-mail you when it's ready; your choice is kept.")
            : t("Your AI’s place couldn't be set up yet, so the sign-in can't start. Your choice is kept.")}
        </p>
      ) : (
        waiting && (
          <p className="signin-waiting" role="status">
            <SpinnerIcon size={13} /> {t('It is almost ready. The sign-in starts by itself in a moment.')}
          </p>
        )
      )}
    </form>
  );
}

/** Why it ended: the runner's sentence in the page's language. */
function Ended({ login }: { login: LoginView }) {
  const own = SIGN_IN_TEXT[login.agent];
  return (
    <div className="signin-outcome" role="alert">
      <span className="signin-outcome-icon">
        <AlertIcon size={16} />
      </span>
      <div>
        <p className="signin-outcome-title">{t("The sign-in didn't finish")}</p>
        {login.message && <p className="signin-outcome-text">{saidText(login.message, login.messageSaid)}</p>}
        {own && <p className="signin-outcome-text">{own.failedNote}</p>}
      </div>
    </div>
  );
}

export function SignInStep({ login, headingRef }: { login: LoginView; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const label = AGENT_SERVICES[login.agent];
  const own = SIGN_IN_TEXT[login.agent];
  const { appName } = useSurroundings();
  const workspace = useWorkspace();
  const choosing = login.phase === 'choose';
  const installing = login.phase === 'install';
  const ended = hasEnded(login);
  const [stay, setStay] = useState<StaySignedIn>(login.stay);
  /** "Start sign-in" was pressed before the workspace's runner connected: it starts by itself once it has. */
  const [waiting, setWaiting] = useState<StaySignedIn | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { value: reported } = useKept(agents);
  const online = workspace?.online ?? reported?.workspace.online ?? false;
  const failed = useKept(firstVisit).value?.workspace.state === 'failed';

  const start = (choice: StaySignedIn) => {
    setError(null);
    if (online) void beginLogin(login.agent, choice);
    else setWaiting(choice);
  };
  // The `workspace` event says the runner is there: the sign-in starts by itself.
  useEffect(() => {
    if (waiting !== null && online) {
      setWaiting(null);
      void beginLogin(login.agent, waiting);
    }
  }, [waiting, online, login.agent]);

  const skip = async () => {
    setSkipping(true);
    try {
      await skipWelcome();
    } catch (failure) {
      setError(errorSentence(failure));
      setSkipping(false);
    }
  };

  return (
    <div className="onb-step" data-phase={login.phase}>
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t('Connect {agent}', { agent: label })}
      </h1>
      <p className="auth-lead">
        {own?.lead ??
          t("You sign in on {vendor}'s own website, in a new tab. {app} never sees your password.", {
            vendor: AGENT_VENDORS[login.agent],
            app: appName,
          })}
      </p>

      {choosing && <StayForm stay={stay} onStay={setStay} failed={failed} waiting={waiting !== null} onStart={() => start(stay)} />}

      {installing && <InstallStep name={login.agent} />}

      {!choosing && !installing && <SignInProgress login={login} waking={isWaking(workspace)} />}

      {ended && <Ended login={login} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="onb-foot">
        {installing ? (
          <>
            <button type="button" className="button" onClick={closeLogin}>
              {t('Back')}
            </button>
            <InstallButton name={login.agent} />
          </>
        ) : choosing ? (
          <>
            <button type="button" className="button" onClick={closeLogin}>
              {t('Back')}
            </button>
            <button type="submit" form="welcome-stay-form" className="button button-primary" disabled={waiting !== null || failed}>
              {waiting !== null && <SpinnerIcon size={13} />}
              {waiting !== null ? t('Starting…') : t('Start sign-in')}
            </button>
          </>
        ) : ended ? (
          <div className="onb-actions">
            <button type="button" className="button" disabled={skipping} onClick={() => void skip()}>
              {t('Skip for now')}
            </button>
            <button type="button" className="button" onClick={closeLogin}>
              {t('Choose another')}
            </button>
            <button type="button" className="button button-primary" onClick={() => (online ? start(login.stay) : startLogin(login.agent))}>
              {t('Try again')}
            </button>
          </div>
        ) : (
          <>
            <span className="signin-note">{t('The sign-in stops by itself after 10 minutes.')}</span>
            <button type="button" className="button" onClick={closeLogin}>
              {t('Cancel sign-in')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
