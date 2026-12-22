// Server mode: /welcome, the first visit of an account an invitation made. It
// shows the state of the person's workspace, the choice of the AI they already pay for, and the
// guided sign-in as a page. It ends when a sign-in ends well: the board then opens the chat on the
// builder with the hub's greeting. Or it ends when the person goes on without an AI: the chat stays
// closed, and the First steps card (FirstSteps.tsx) begins with the first tiles.
//
// The sign-in link comes from the CLI inside the workspace, so the sign-in cannot start before the
// workspace's runner has connected: "Start sign-in" then waits for the `workspace` event and starts
// it by itself. The choice is kept by the hub, so a reload or another device comes back to it; a
// sign-in that runs shows again too (GET /api/agents carries it).
//
// The page is read by people without technical knowledge: plain sentences, with the server's own
// name (APP_NAME) in place of "Tilee".

import { useEffect, useRef, useState } from 'react';
import {
  AGENT_LABELS,
  ONBOARDING_AGENTS,
  STAY_SIGNED_IN,
  type AgentName,
  type BoardResponse,
  type StaySignedIn,
  type WorkspaceSetup,
} from '@tilee/hub/shared';
import { AGENT_SERVICES, agentMark, agentRuns } from '../agent-names.ts';
import { STAY_LABELS } from '../availability.ts';
import { errorSentence, type BoardClient, type ClientState, type LoginView } from '../client.ts';
import { useNowUntil } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { SignInProgress, SIGN_IN_TEXT, STAY_NOTE, VENDORS } from './Agents.tsx';
import { HelpMark, PageFoot } from './Foot.tsx';
import { AlertIcon, CheckIcon, ClockIcon, LockIcon, SpinnerIcon } from './icons.tsx';
import { saidText } from '../i18n/said.ts';
import { settingsPlace } from '../settings-place.ts';

/** After this long, the strip says that setting up the workspace takes longer than usual. */
const SLOW_MS = 2 * 60_000;

// What each AI needs, in the page's words: AGENT_PLANS' `needs` and `plan` in English, in both
// languages here. The vendor's name stays as it is.

const PLAN_NEEDS: Record<AgentName, () => string> = {
  claude: () => t('included in Claude Pro and Max'),
  codex: () => t('included in paid ChatGPT plans'),
  copilot: () => t('included in GitHub Copilot plans'),
  antigravity: () => t('sign in with your Google account'),
  grok: () => t('included in SuperGrok and X Premium Plus'),
  opencode: () => t('an API key of a model provider, such as OpenRouter'),
};

const PLAN_NAMES: Record<AgentName, () => string> = {
  claude: () => t('Claude Pro or Max'),
  codex: () => t('a paid ChatGPT plan'),
  copilot: () => t('GitHub Copilot#plan'),
  antigravity: () => t('Antigravity with your Google account'),
  grok: () => t('SuperGrok or X Premium Plus'),
  opencode: () => t('OpenCode#plan'),
};

interface WelcomeProps {
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
}

type View = 'choose' | 'none' | 'sign-in' | 'connected';

export function WelcomePage({ board, state, client }: WelcomeProps) {
  const onboarding = state.onboarding!;
  const login = state.login;
  const connected = state.welcome?.connected ?? null;
  const appName = board.appName;
  // With mail set up and an address, the page says that a mail follows.
  const mailed = Boolean(state.address && state.mailOptions?.codes);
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
          <Connected agent={connected} headingRef={headingRef} client={client} />
        ) : view === 'sign-in' && login ? (
          <SignInStep login={login} board={board} state={state} client={client} headingRef={headingRef} />
        ) : view === 'none' ? (
          <NoSubscription appName={appName} workspace={onboarding.workspace} mailed={mailed} headingRef={headingRef} client={client} onBack={() => setNone(false)} />
        ) : (
          <Choice appName={appName} workspace={onboarding.workspace} mailed={mailed} chosen={onboarding.agent} headingRef={headingRef} client={client} onNone={() => setNone(true)} />
        )}
      </main>
      {/* The server's links. */}
      <PageFoot options={state.mailOptions} />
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

/** Where the person's workspace is, in plain words; also on the board's First steps card (FirstSteps.tsx). */
export function WorkspaceStrip({ workspace, appName, mailed = false }: { workspace: WorkspaceSetup; appName: string; mailed?: boolean }) {
  const started = Date.parse(workspace.requestedAt ?? workspace.since ?? '');
  const now = useNowUntil(Number.isFinite(started) ? [started + SLOW_MS] : []);
  const slow = Number.isFinite(started) && now >= started + SLOW_MS;
  const kind = workspace.state === 'ready' ? 'ready' : workspace.state === 'failed' ? 'failed' : slow ? 'slow' : 'making';
  return (
    <div className="ws" data-s={kind} role="status" data-testid="workspace-strip">
      {kind === 'ready' ? <CheckIcon size={16} /> : kind === 'failed' ? <AlertIcon size={16} /> : kind === 'slow' ? <ClockIcon size={16} /> : <SpinnerIcon size={16} />}
      {kind === 'ready' ? (
        <p className="ws-title">{t('Your workspace is ready')}</p>
      ) : kind === 'failed' ? (
        <>
          <p className="ws-title">{t("Your workspace couldn't be set up")}</p>
          {/* Without an address (or without mail), the sentence about an e-mail is left out. */}
          <p className="ws-text">
            {mailed
              ? t("The person who runs {app} has been told and will fix it. We'll e-mail you when it's ready. You don't need to do anything.", { app: appName })
              : t("The person who runs {app} has been told and will fix it. You don't need to do anything.", { app: appName })}
          </p>
        </>
      ) : kind === 'slow' ? (
        <>
          <p className="ws-title">{t('This is taking longer than usual')}</p>
          <p className="ws-text">{mailed ? t("You can wait here, or close this page: we'll e-mail you when it's ready.") : t('You can wait here, or close this page and come back later.')}</p>
        </>
      ) : (
        <>
          <p className="ws-title">{t('Setting up your workspace')}</p>
          <p className="ws-text">{t('The private place on the server where your AI builds your board. This usually takes less than a minute.')}</p>
        </>
      )}
    </div>
  );
}

/** The AIs to pick from, one of them, each by its subscription's name; on /welcome and on the First steps card (AiOffer.tsx). */
export function AgentChoices({ agents = ONBOARDING_AGENTS, picked, name, labelledBy, onPick }: { agents?: readonly AgentName[]; picked: AgentName | null; name: string; labelledBy: string; onPick: (agent: AgentName) => void }) {
  return (
    <div className="choices" role="radiogroup" aria-labelledby={labelledBy}>
      {agents.map((agent) => (
        <label key={agent} className="choice" data-on={picked === agent ? '' : undefined}>
          <input type="radio" name={name} value={agent} checked={picked === agent} onChange={() => onPick(agent)} />
          <span className="agent-mark" aria-hidden="true">
            {agentMark(agent)}
          </span>
          <span className="choice-text">
            <span className="choice-name">{AGENT_SERVICES[agent]}</span>
            <span className="choice-sub">
              {agentRuns(agent)} · {PLAN_NEEDS[agent]()}
            </span>
          </span>
          <span className="choice-radio" aria-hidden="true" />
        </label>
      ))}
    </div>
  );
}

interface ChoiceProps {
  appName: string;
  workspace: WorkspaceSetup;
  mailed: boolean;
  chosen: AgentName | null;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  client: BoardClient;
  onNone: () => void;
}

function Choice({ appName, workspace, mailed, chosen, headingRef, client, onNone }: ChoiceProps) {
  const [picked, setPicked] = useState<AgentName | null>(chosen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The hub keeps the choice: one made on another device shows here when nothing is picked yet.
  useEffect(() => {
    setPicked((current) => current ?? chosen);
  }, [chosen]);

  const go = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.chooseOnboardingAgent(picked);
      client.startLogin(picked);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };

  return (
    <form
      className="onb-step"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      <WorkspaceStrip workspace={workspace} appName={appName} mailed={mailed} />
      <h1 className="auth-title" id="welcome-title" tabIndex={-1} ref={headingRef}>
        {t('Which AI do you use?')}
      </h1>
      <p className="auth-lead">
        {t("{app} works with an AI subscription you already have. Pick yours: you'll sign in on its own website, and {app} never sees your password.", { app: appName })}
      </p>
      <AgentChoices picked={picked} name="welcome-agent" labelledBy="welcome-title" onPick={setPicked} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="onb-foot">
        <button type="button" className="link-button" onClick={onNone}>
          {t("I don't have any of these")}
        </button>
        <button type="submit" className="button button-primary" disabled={!picked || busy}>
          {busy && <SpinnerIcon size={13} />}
          {picked ? t('Continue with {agent}', { agent: AGENT_SERVICES[picked] }) : t('Continue')}
        </button>
      </div>
    </form>
  );
}

/** "A, B, C, or D". */
function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return t('{list}, or {last}', { list: items.slice(0, -1).join(', '), last: items.at(-1)! });
}

function NoSubscription({
  appName,
  workspace,
  mailed,
  headingRef,
  client,
  onBack,
}: {
  appName: string;
  workspace: WorkspaceSetup;
  mailed: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  client: BoardClient;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skip = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.skipOnboarding();
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <div className="onb-step">
      <WorkspaceStrip workspace={workspace} appName={appName} mailed={mailed} />
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t("You'll need one of these to chat")}
      </h1>
      <p className="auth-lead">
        {t("{app} doesn't come with an AI of its own. It works with your own subscription to one of these: {plans}.", {
          app: appName,
          plans: listText(ONBOARDING_AGENTS.map((agent) => PLAN_NAMES[agent]())),
        })}
      </p>
      <p className="auth-lead">{t('Without one you can still use your board and see what other people share with you. You can connect an AI later, in {place}.', { place: settingsPlace('agents') })}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="onb-foot">
        <button type="button" className="button" onClick={onBack}>
          {t('Back')}
        </button>
        <button type="button" className="button button-primary" disabled={busy} onClick={() => void skip()}>
          {busy && <SpinnerIcon size={13} />}
          {t('Go to my board')}
        </button>
      </div>
    </div>
  );
}

interface SignInStepProps {
  login: LoginView;
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}

function SignInStep({ login, board, state, client, headingRef }: SignInStepProps) {
  const label = AGENT_LABELS[login.agent];
  const own = SIGN_IN_TEXT[login.agent];
  const appName = board.appName;
  const choosing = login.phase === 'choose';
  const ended = login.phase === 'done' || login.phase === 'error';
  const [stay, setStay] = useState<StaySignedIn>(login.stay);
  /** "Start sign-in" was pressed before the workspace's runner connected: it starts by itself once it has. */
  const [waiting, setWaiting] = useState<StaySignedIn | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = board.workspace?.online ?? state.agents?.workspace.online ?? false;
  const failed = state.onboarding?.workspace.state === 'failed';

  const start = (choice: StaySignedIn) => {
    setError(null);
    if (online) void client.beginLogin(login.agent, choice);
    else setWaiting(choice);
  };
  // The `workspace` event says the runner is there: the sign-in starts by itself.
  useEffect(() => {
    if (waiting !== null && online) {
      setWaiting(null);
      void client.beginLogin(login.agent, waiting);
    }
  }, [waiting, online, client, login.agent]);

  const skip = async () => {
    setSkipping(true);
    try {
      await client.skipOnboarding();
    } catch (failure) {
      setError(errorSentence(failure));
      setSkipping(false);
    }
  };

  return (
    <div className="onb-step" data-phase={login.phase}>
      <h1 className="auth-title" tabIndex={-1} ref={headingRef}>
        {t('Sign in to {agent}', { agent: label })}
      </h1>
      <p className="auth-lead">
        {own?.lead ??
          t("You sign in on {vendor}'s own website, in a new tab. {app} never sees your password, and {agent} keeps its sign-in in your workspace.", {
            vendor: VENDORS[login.agent],
            app: appName,
            agent: label,
          })}
      </p>

      {choosing && (
        <form
          id="welcome-stay-form"
          className="signin-stay"
          onSubmit={(event) => {
            event.preventDefault();
            if (waiting === null && !failed) start(stay);
          }}
        >
          <fieldset>
            <legend className="signin-step-title">{t('Stay signed in')}</legend>
            <div className="stay-choices" role="radiogroup" aria-label={t('Stay signed in')}>
              {STAY_SIGNED_IN.map((choice) => (
                <label key={String(choice)} className="stay-choice">
                  <input type="radio" name="stay" value={String(choice)} checked={stay === choice} disabled={waiting !== null} onChange={() => setStay(choice)} />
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
              {state.address && state.mailOptions?.codes
                ? t("Your workspace couldn't be set up yet, so the sign-in can't start. We'll e-mail you when it's ready; your choice is kept.")
                : t("Your workspace couldn't be set up yet, so the sign-in can't start. Your choice is kept.")}
            </p>
          ) : (
            waiting !== null && (
              <p className="signin-waiting" role="status">
                <SpinnerIcon size={13} /> {t('Your workspace is almost ready. The sign-in starts by itself in a moment.')}
              </p>
            )
          )}
        </form>
      )}

      {!choosing && <SignInProgress login={login} client={client} />}

      {ended && (
        <div className="signin-outcome" role="alert">
          <span className="signin-outcome-icon">
            <AlertIcon size={16} />
          </span>
          <div>
            <p className="signin-outcome-title">{t("The sign-in didn't finish")}</p>
            {/* Why it ended: the runner's sentence in the page's language. */}
            {login.message && <p className="signin-outcome-text">{saidText(login.message, login.messageSaid)}</p>}
            {own && <p className="signin-outcome-text">{own.failedNote}</p>}
          </div>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="onb-foot">
        {choosing ? (
          <>
            <button type="button" className="button" onClick={() => client.closeLogin()}>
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
            <button type="button" className="button" onClick={() => client.closeLogin()}>
              {t('Choose another')}
            </button>
            <button type="button" className="button button-primary" onClick={() => (online ? start(login.stay) : client.startLogin(login.agent))}>
              {t('Try again')}
            </button>
          </div>
        ) : (
          <>
            <span className="signin-note">{t('The sign-in stops by itself after 10 minutes.')}</span>
            <button type="button" className="button" onClick={() => client.closeLogin()}>
              {t('Cancel sign-in')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Connected({ agent, headingRef, client }: { agent: AgentName; headingRef: React.RefObject<HTMLHeadingElement | null>; client: BoardClient }) {
  const label = AGENT_LABELS[agent];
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
          <p className="signin-outcome-text">{t("Your board is ready. Ask it for something you'd like to see.")}</p>
        </div>
      </div>
      <div className="onb-foot">
        <span />
        <button type="button" className="button button-primary" onClick={() => client.leaveWelcome()}>
          {t('Go to my board')}
        </button>
      </div>
    </div>
  );
}
