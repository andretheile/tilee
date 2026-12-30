// /welcome, the first visit of an account an invitation made. It shows the state of the person's workspace, the choice of
// the AI they already pay for, and the guided sign-in as a page. It ends when a sign-in ends well: the board then opens
// the chat on the builder with the hub's greeting. Or it ends when the person goes on without an AI: the chat stays
// closed, and the First steps card (FirstSteps.tsx) begins with the first tiles. Where the server has an AI of its own for the
// person nobody is asked and nobody signs in: it is theirs, and they connect another in the settings if they like.
//
// The page is read by people without technical knowledge: plain sentences, with the server's own name (APP_NAME) in place
// of "Tilee".

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useSignIn, whoReads } from '../../agents/index.ts';
import { CheckIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { HelpMark, PageFoot } from '../../parts/Foot.tsx';
import { useHeld } from '../../parts/held.ts';
import type { FirstVisit, ServerAi } from '../../server/index.ts';
import { AGENT_SERVICES, hasSignIn, type AgentName } from '../../shared/index.ts';
import { useSurroundings } from '../surroundings.ts';
import { TwoLinks } from '../TwoLinks.tsx';
import { Choice, NoSubscription, WaitForServerAi } from './choosing.tsx';
import { SignInStep } from './SignInStep.tsx';
import { leaveWelcome, welcome } from './visit.ts';

type View = 'choose' | 'none' | 'server' | 'sign-in' | 'connected';

export function WelcomePage({ visit }: { visit: FirstVisit }) {
  const { appName } = useSurroundings();
  const { login } = useSignIn();
  const connected = useHeld(welcome)?.connected ?? null;
  // Where the person went from the choice; null while they went nowhere, and what the hub says of their AI decides.
  const [went, setWent] = useState<'choose' | 'none' | 'server' | null>(null);
  const waits = visit.agent !== null && !hasSignIn(visit.agent) && visit.serverAi.length > 0;
  const view: View = connected ? 'connected' : login ? 'sign-in' : (went ?? (waits ? 'server' : 'choose'));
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
          <Connected agent={connected} serverAi={visit.serverAi[0]} headingRef={headingRef} />
        ) : view === 'sign-in' && login ? (
          <SignInStep login={login} headingRef={headingRef} />
        ) : view === 'none' ? (
          <NoSubscription visit={visit} headingRef={headingRef} onBack={() => setWent('choose')} />
        ) : view === 'server' ? (
          <WaitForServerAi visit={visit} headingRef={headingRef} onBack={went === 'server' ? () => setWent('choose') : undefined} />
        ) : (
          <Choice visit={visit} headingRef={headingRef} onNone={() => setWent('none')} onServer={() => setWent('server')} />
        )}
        {/* Whoever only wants to talk is where they want to be without a choice here, which waits for them on the board. */}
        {visit.serverAi.length > 0 && view !== 'sign-in' && <TwoLinks />}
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

function Connected({ agent, serverAi, headingRef }: { agent: AgentName; serverAi: ServerAi | undefined; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const label = AGENT_SERVICES[agent];
  return (
    <div className="onb-step">
      <div className="signin-outcome" data-ok="" role="status">
        <span className="signin-outcome-icon">
          <CheckIcon size={16} />
        </span>
        <div>
          <h1 className="signin-outcome-title" tabIndex={-1} ref={headingRef}>
            {hasSignIn(agent) ? t('{agent} is connected', { agent: label }) : t('{agent} is ready', { agent: label })}
          </h1>
          {!hasSignIn(agent) && serverAi && <p className="signin-outcome-text">{whoReads(serverAi)}</p>}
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
