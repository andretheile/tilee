// /welcome, the first visit of an account an invitation made. It shows the state of the person's workspace, the choice of
// the AI they already pay for, and the guided sign-in as a page. It ends when a sign-in ends well: the board then opens
// the chat on the builder with the hub's greeting. Or it ends when the person goes on without an AI: the chat stays
// closed, and the First steps card (FirstSteps.tsx) begins with the first tiles.
//
// The page is read by people without technical knowledge: plain sentences, with the server's own name (APP_NAME) in place
// of "Tilee".

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useSignIn } from '../../agents/index.ts';
import { CheckIcon } from '../../components/icons.tsx';
import { t } from '../../i18n/index.ts';
import { HelpMark, PageFoot } from '../../parts/Foot.tsx';
import { useHeld } from '../../parts/held.ts';
import type { FirstVisit } from '../../server/index.ts';
import { AGENT_SERVICES, type AgentName } from '../../shared/index.ts';
import { useSurroundings } from '../surroundings.ts';
import { Choice, NoSubscription } from './choosing.tsx';
import { SignInStep } from './SignInStep.tsx';
import { leaveWelcome, welcome } from './visit.ts';

type View = 'choose' | 'none' | 'sign-in' | 'connected';

export function WelcomePage({ visit }: { visit: FirstVisit }) {
  const { appName } = useSurroundings();
  const { login } = useSignIn();
  const connected = useHeld(welcome)?.connected ?? null;
  const [none, setNone] = useState(false);
  const view: View = connected ? 'connected' : login ? 'sign-in' : none ? 'none' : 'choose';
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = t('Welcome · {app}', { app: appName });
  }, [appName]);

  // Each new step starts at its heading, also for a keyboard and a screen reader.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [view]);

  return (
    <div className="onb-page">
      {/* No account menu here: the help's "?" at the corner. */}
      <HelpMark corner />
      <main className="onb-card" data-view={view}>
        <Stepper done={view === 'connected'} />
        {view === 'connected' && connected ? (
          <Connected agent={connected} headingRef={headingRef} />
        ) : view === 'sign-in' && login ? (
          <SignInStep login={login} headingRef={headingRef} />
        ) : view === 'none' ? (
          <NoSubscription visit={visit} headingRef={headingRef} onBack={() => setNone(false)} />
        ) : (
          <Choice visit={visit} headingRef={headingRef} onNone={() => setNone(true)} />
        )}
      </main>
      {/* The server's links. */}
      <PageFoot />
    </div>
  );
}

function Stepper({ done }: { done: boolean }) {
  return (
    <ol className="stepper" aria-label={t('Steps')}>
      <li data-state="done">
        <span className="stepper-n" aria-hidden="true">
          <CheckIcon size={11} />
        </span>
        {t('Your account')}
      </li>
      <li data-state={done ? 'done' : 'on'} aria-current={done ? undefined : 'step'}>
        <span className="stepper-n" aria-hidden="true">
          {done ? <CheckIcon size={11} /> : 2}
        </span>
        {t('Your AI')}
      </li>
      <li data-state={done ? 'on' : undefined} aria-current={done ? 'step' : undefined}>
        <span className="stepper-n" aria-hidden="true">
          3
        </span>
        {t('Your board')}
      </li>
    </ol>
  );
}

function Connected({ agent, headingRef }: { agent: AgentName; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const label = AGENT_SERVICES[agent];
  return (
    <div className="onb-step">
      <div className="signin-outcome" data-ok="" role="status">
        <span className="signin-outcome-icon">
          <CheckIcon size={16} />
        </span>
        <div>
          <h1 className="signin-outcome-title" tabIndex={-1} ref={headingRef}>
            {t('{agent} is connected', { agent: label })}
          </h1>
          <p className="signin-outcome-text">{t('Your board is ready. Next, you choose your first tiles.')}</p>
        </div>
      </div>
      <div className="onb-foot">
        <span />
        <button type="button" className="button button-primary" onClick={leaveWelcome}>
          {t('Go to my board')}
        </button>
      </div>
    </div>
  );
}
