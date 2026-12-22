// What the First steps card (FirstSteps.tsx) shows after its two steps, or when the page asks for it:
// the offer to connect one's own AI. It is one choice and one press, "Continue with …": the server is
// asked for the workspace the AI works in, and the sign-in starts by itself as soon as that is there
// (client.connectAi). "Not now" puts the card away; a board works without an AI.
//
// Also what stands in its place: a board that waits for the workspace on the person's own computer, a
// workspace that could not be made, a server without a place for one, and, once an AI is connected,
// the way to the first request.

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { ONBOARDING_AGENTS, type AgentName } from '@tilee/hub/shared';
import { AGENT_SERVICES } from '../agent-names.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { still } from '../lite.ts';
import { settingsPlace } from '../settings-place.ts';
import type { WorkspaceStep } from './FirstSteps.tsx';
import { SpinnerIcon } from './icons.tsx';
import { AgentChoices, WorkspaceStrip } from './Welcome.tsx';

interface Props {
  state: ClientState;
  client: BoardClient;
  /** The server's name (APP_NAME). */
  app: string;
  workspace: WorkspaceStep;
  /** The workspace can be reached now: it is connected, or wakes for what is sent. */
  reachable: boolean;
  /** The agent that is signed in; null without one, undefined while not known. */
  agent: AgentName | null | undefined;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onNotNow: () => void;
  /** Opens the workspace settings; `leave`, at the way back from a workspace of one's own. */
  onWorkspaceSettings: (leave?: boolean) => void;
  /** Opens the chat on the builder (on the assistant without the builder). */
  onWrite: () => void;
}

export function AiOffer({ state, client, app, workspace, reachable, agent, headingRef, onNotNow, onWorkspaceSettings, onWrite }: Props) {
  const headingId = useId();
  const [picked, setPicked] = useState<AgentName | null>(state.onboarding?.agent ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = state.aiChosen;

  // "Continue with …" goes with the list: the focus goes to the heading, over what happens now.
  const waited = useRef(chosen);
  useEffect(() => {
    if (chosen && !waited.current) headingRef.current?.focus();
    waited.current = chosen;
  }, [chosen, headingRef]);

  // On a phone the press that goes on is below what is in view, or under the chat's button.
  const actionsRef = useRef<HTMLDivElement>(null);
  const pick = (agent: AgentName) => {
    setPicked(agent);
    actionsRef.current?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
  };

  const go = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.connectAi(picked);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  const section = (title: string, body: React.ReactNode) => (
    <section className="ai-offer" aria-labelledby={headingId} data-testid="ai-offer">
      <h3 className="first-step-title" id={headingId} tabIndex={-1} ref={headingRef}>
        {title}
      </h3>
      {body}
    </section>
  );
  const notNow = (
    <button type="button" className="button button-small" onClick={onNotNow}>
      {t('Not now')}
    </button>
  );
  const strip = workspace.kind === 'making' && <WorkspaceStrip workspace={workspace.setup} appName={app} mailed={Boolean(state.address && state.mailOptions?.codes)} />;

  if (workspace.kind === 'waiting') {
    return section(
      t('Your board waits for your computer'),
      <>
        <p>{t('Nothing on your board can change until the workspace on your own computer has connected.')}</p>
        <p>{t('Start it there with the command {place} showed you with its token; if you no longer have it, Replace token there shows a new one.', { place: settingsPlace('workspace') })}</p>
        <div className="first-step-actions">
          <button type="button" className="button button-small button-primary" onClick={() => onWorkspaceSettings()}>
            {t('Open the workspace settings')}
          </button>
          <button type="button" className="button button-small" onClick={() => onWorkspaceSettings(true)}>
            {t('Keep my board here')}
          </button>
        </div>
      </>,
    );
  }
  if (workspace.kind === 'making' && workspace.setup.state === 'failed') return section(t("Your board isn't ready yet"), strip);

  if (agent) {
    return section(
      t('Your AI is connected'),
      <>
        <p>
          {state.noBuilder
            ? t('The assistant answers about your data and your day, and can change your data and what is in Today.')
            : t('The builder builds what you describe in your own words and puts it on your board.')}
        </p>
        <div className="first-step-actions">
          <button type="button" className="button button-small button-primary" onClick={onWrite}>
            {state.noBuilder ? t('Write to the assistant') : t('Write to the builder')}
          </button>
        </div>
      </>,
    );
  }

  const title = state.noBuilder ? t('Connect your AI') : t('Want tiles made just for you?');

  if (chosen) {
    return section(
      title,
      strip ? (
        <>
          {strip}
          <p>{t('Then you sign in to {agent}: the window for it opens here by itself.', { agent: AGENT_SERVICES[chosen] })}</p>
        </>
      ) : (
        // The person was busy elsewhere on the page when the workspace was there: nothing opened over it.
        <>
          <p role="status">{t('Everything is ready for your sign-in.')}</p>
          <div className="first-step-actions">
            <button type="button" className="button button-small button-primary" onClick={() => client.signInFromCard(chosen)}>
              {t('Sign in to {agent}', { agent: AGENT_SERVICES[chosen] })}
            </button>
          </div>
        </>
      ),
    );
  }

  const ownComputer = (
    <button type="button" className="link-button" onClick={() => onWorkspaceSettings()}>
      {t("I'd rather run it on my own computer")}
    </button>
  );
  const lead = state.noBuilder
    ? t('The assistant answers about your data and your day, and can change your data and what is in Today.')
    : t("Say what you'd like to see, and your own AI builds it.");

  switch (workspace.kind) {
    case 'full':
      return section(
        title,
        <>
          <p>{t('{app} has no place left for your own AI right now. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">
            <a className="button button-small button-primary" href="/gallery" onClick={linkTo('/gallery')}>
              {t('Open the gallery')}
            </a>
            {notNow}
            {ownComputer}
          </div>
        </>,
      );
    case 'own-only':
      return section(
        title,
        <>
          <p>{lead}</p>
          <p>{t('On {app}, your AI works on your own computer, which needs Docker there. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">
            <button type="button" className="button button-small button-primary" onClick={() => onWorkspaceSettings()}>
              {t('Show me the steps')}
            </button>
            {notNow}
          </div>
        </>,
      );
    case 'none':
      return section(
        title,
        <>
          <p>{t('{app} offers no place for your own AI to this account at the moment. Ask the person who runs it. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">{notNow}</div>
        </>,
      );
    case 'loading':
      return section(title, <p className="share-hint">{t('Loading…')}</p>);
    case 'ready':
      if (agent === undefined) return section(title, <p className="share-hint">{t('Loading…')}</p>);
      if (!reachable) {
        return section(
          title,
          <>
            <p>{lead}</p>
            <p>{t('Your workspace is offline. Signing in and out needs it running.')}</p>
            <div className="first-step-actions">{notNow}</div>
          </>,
        );
      }
  }

  // Of a workspace that has said which agents it has, only those.
  const reported = workspace.kind === 'ready' ? ONBOARDING_AGENTS.filter((name) => state.agents?.agents[name]?.installed) : [];
  return section(
    title,
    <form
      className="ai-offer-form"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      <p>
        {lead} {t('Pick the one you already use: you sign in on its own website, and {app} never sees your password.', { app })}
      </p>
      {workspace.kind === 'ask' && workspace.failed && <p>{t('Setting it up did not work last time. You can try again.')}</p>}
      <AgentChoices agents={reported.length > 0 ? reported : ONBOARDING_AGENTS} picked={picked} name="offer-agent" labelledBy={headingId} onPick={pick} />
      <p>
        {workspace.kind === 'ask' && `${t('{app} sets up a private place for it on its server, your workspace, which takes about a minute.', { app })} `}
        {workspace.kind === 'making' && `${t('Your workspace is still being set up. The sign-in starts by itself as soon as it is ready.')} `}
        {t('You stay signed in until you sign out; {place} changes that.', { place: settingsPlace('agents') })}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="first-step-actions" ref={actionsRef}>
        <button type="submit" className="button button-small button-primary" disabled={!picked || busy}>
          {busy && <SpinnerIcon size={12} />}
          {picked ? t('Continue with {agent}', { agent: AGENT_SERVICES[picked] }) : t('Continue')}
        </button>
        {notNow}
        {workspace.kind === 'ask' && ownComputer}
      </div>
    </form>,
  );
}
