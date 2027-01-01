// The guided sign-in of an AI as a dialog. It asks first how long the agent stays signed in, and says where the login is kept.

import { useRef, useState } from 'react';
import { CloseButton } from '../parts/CloseButton.tsx';
import { WithHint } from '../parts/Hint.tsx';
import { AlertIcon, CheckIcon } from '../parts/icons.tsx';
import { t, useLanguage } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import type { StaySignedIn } from '../server/index.ts';
import { AGENT_SERVICES, AGENT_VENDORS, STAY_SIGNED_IN, type SignInAgent } from '../shared/index.ts';
import { useWindow } from '../parts/windows.ts';
import { STAY_LABELS } from './availability.ts';
import { InstallButton, InstallStep } from './Program.tsx';
import { beginLogin, closeLogin, hasEnded, startLogin, type LoginView } from './sign-in.ts';
import { SignInProgress } from './SignInProgress.tsx';
import { SIGN_IN_TEXT } from './words.ts';

/** Where the login is kept, beside "Stay signed in"; an element, so that it is in the page's language wherever it is shown. */
function StayNote() {
  useLanguage();
  return t('Your sign-in is kept where your AI runs. If you set a time limit, it is removed when the time is up.');
}

export const STAY_NOTE = <StayNote />;

interface Shown {
  login: LoginView;
  /** The workspace wakes now, and what is started in it waits for that. */
  waking: boolean;
}

export function SignInDialog({ login, waking }: Shown) {
  const ref = useRef<HTMLDialogElement>(null);
  const [stay, setStay] = useState<StaySignedIn>(login.stay);
  const { phase } = login;
  const label = AGENT_SERVICES[login.agent];
  const ended = hasEnded(login);

  useWindow(ref);

  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      className="dialog signin-dialog"
      aria-labelledby="signin-title"
      data-phase={login.phase}
      // Escape and the close buttons end here: a sign-in in progress is cancelled. A click on the
      // backdrop does nothing, so that a stray click cannot cancel it.
      onClose={closeLogin}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <WithHint
            about={t('Connect {agent}', { agent: label })}
            hint={
              SIGN_IN_TEXT[login.agent]?.lead ??
              t("You sign in on {vendor}'s own site, in a new tab. This server never sees your password.", {
                vendor: AGENT_VENDORS[login.agent],
              })
            }
          >
            <h2 id="signin-title">{t('Connect {agent}', { agent: label })}</h2>
          </WithHint>
          <CloseButton label={ended || phase === 'install' ? undefined : t('Cancel sign-in')} onClick={close} />
        </header>
        {phase === 'install' ? (
          <InstallStep name={login.agent} />
        ) : phase === 'choose' ? (
          <StayForm agent={login.agent} stay={stay} onStay={setStay} />
        ) : (
          <SignInProgress login={login} waking={waking} />
        )}
        {ended && <Outcome login={login} />}
        <footer className="dialog-foot">
          <Foot login={login} onClose={close} />
        </footer>
      </div>
    </dialog>
  );
}

/** The first question: how long the agent stays signed in. The button that sends it is in the dialog's foot. */
function StayForm({ agent, stay, onStay }: { agent: SignInAgent; stay: StaySignedIn; onStay: (stay: StaySignedIn) => void }) {
  return (
    <form
      id="signin-stay-form"
      className="signin-stay"
      onSubmit={(event) => {
        event.preventDefault();
        void beginLogin(agent, stay);
      }}
    >
      <fieldset>
        <legend className="signin-step-title">
          <WithHint about={t('Stay signed in')} hint={STAY_NOTE}>
            <span>{t('Stay signed in')}</span>
          </WithHint>
        </legend>
        <div className="stay-choices" role="radiogroup" aria-label={t('Stay signed in')}>
          {STAY_SIGNED_IN.map((choice) => (
            <label key={String(choice)} className="stay-choice">
              <input type="radio" name="stay" value={String(choice)} checked={stay === choice} onChange={() => onStay(choice)} />
              <span>{STAY_LABELS[choice]}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </form>
  );
}

function Outcome({ login }: { login: LoginView }) {
  const own = SIGN_IN_TEXT[login.agent];
  return (
    <div className="signin-outcome" data-ok={login.ok ? '' : undefined} role={login.ok ? 'status' : 'alert'}>
      <span className="signin-outcome-icon">{login.ok ? <CheckIcon size={16} /> : <AlertIcon size={16} />}</span>
      <div>
        <p className="signin-outcome-title">{login.ok ? t('{agent} is connected', { agent: AGENT_SERVICES[login.agent] }) : t('The sign-in didn’t finish')}</p>
        {login.message && <p className="signin-outcome-text">{saidText(login.message, login.messageSaid)}</p>}
        {!login.ok && own && <p className="signin-outcome-text" data-testid="signin-failed-note">{own.failedNote}</p>}
      </div>
    </div>
  );
}

function Foot({ login, onClose }: { login: LoginView; onClose: () => void }) {
  if (login.phase === 'install')
    return (
      <>
        <button type="button" className="button" onClick={onClose}>
          {t('Close')}
        </button>
        <InstallButton name={login.agent} />
      </>
    );
  if (login.phase === 'choose')
    return (
      <>
        <button type="button" className="button" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button type="submit" form="signin-stay-form" className="button button-primary">
          {t('Start sign-in')}
        </button>
      </>
    );
  if (!hasEnded(login))
    return (
      <>
        <span />
        <button type="button" className="button" onClick={onClose}>
          {t('Cancel sign-in')}
        </button>
      </>
    );
  return (
    <>
      {login.ok ? (
        <span />
      ) : (
        <button type="button" className="button" onClick={() => startLogin(login.agent)}>
          {t('Try again')}
        </button>
      )}
      <button type="button" className="button button-primary" onClick={onClose}>
        {t('Done')}
      </button>
    </>
  );
}
