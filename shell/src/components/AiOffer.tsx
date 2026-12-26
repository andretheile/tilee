// What the First steps card (FirstSteps.tsx) shows after its two steps, or when the page asks for it:
// the offer to connect one's own AI. It is one choice and one press, "Continue with …": the server is
// asked for the workspace the AI works in, and the sign-in starts by itself as soon as that is there
// (connectAi). "Not now" puts the card away; a board works without an AI.
//
// Also what stands in its place: a board that waits for the workspace on the person's own computer, a
// workspace that could not be made, a server without a place for one, and, once an AI is connected,
// the way to the first request.

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { agentOf, agents, beginAtOnce, chooseForLater, useSignIn } from '../agents/index.ts';
import { AGENT_SERVICES, DEFAULT_CONVERSATION, ONBOARDING_AGENTS, type AgentName } from '../shared/index.ts';
import { canReach, errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { still } from '../lite.ts';
import { useKept } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import type { WorkspaceStep } from './FirstSteps.tsx';
import { ArrowIcon } from './icons.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { Onward } from './Steps.tsx';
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

/** The sign-in this card begins, at once or as soon as the workspace is there: once it ends well, the chat opens at the first request. */
export function signInFromCard(client: BoardClient, agent: AgentName): void {
  beginAtOnce(agent, () => {
    if (client.getState().noBuilder) client.askAssistant(client.keptChatText(DEFAULT_CONVERSATION) ?? '');
    else client.tellBuilder();
  });
}

/**
 * "Continue with …": the sign-in, which needs the workspace. Without one the server is asked for it first, and the
 * choice waits until it is there. How long the agent stays signed in is not asked here: the choice of before holds.
 */
async function connectAi(client: BoardClient, agent: AgentName): Promise<void> {
  if (client.getState().workspaceMode === 'hub') await client.requestManagedWorkspace();
  if (canReach(client.getState().board?.workspace)) signInFromCard(client, agent);
  else chooseForLater(agent);
}

export function AiOffer({ state, client, app, workspace, reachable, agent, headingRef, onNotNow, onWorkspaceSettings, onWrite }: Props) {
  const headingId = useId();
  const [picked, setPicked] = useState<AgentName | null>(state.onboarding?.agent ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { chosen } = useSignIn();
  const { value: ais } = useKept(agents);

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
      await connectAi(client, picked);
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
  // Beside a way on it is a quiet link, alone a button.
  const notNow = (alone = false) => (
    <button type="button" className={alone ? 'button' : 'link-button'} onClick={onNotNow}>
      {t('Not now')}
    </button>
  );
  const strip = workspace.kind === 'making' && <WorkspaceStrip workspace={workspace.setup} appName={app} mailed={Boolean(state.address && state.mailOptions?.codes)} />;

  if (workspace.kind === 'waiting') {
    return section(
      t('Your board waits for your computer'),
      <>
        <p>{t('Nothing on your board can change until your own computer has connected.')}</p>
        <p>{t('Start it there with the command {place} showed you with its key; if you no longer have it, Replace key there shows a new one.', { place: settingsPlace('workspace') })}</p>
        <div className="first-step-actions">
          <Onward onClick={() => onWorkspaceSettings()}>{t('Open the settings')}</Onward>
          <button type="button" className="button" onClick={() => onWorkspaceSettings(true)}>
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
          <Onward onClick={onWrite}>{state.noBuilder ? t('Write to the assistant') : t('Write to the builder')}</Onward>
        </div>
      </>,
    );
  }

  const title = t('Connect your AI');

  if (chosen) {
    return section(
      title,
      strip ? (
        <>
          {strip}
          <p>{t('Then you sign in to {agent}: the page for it opens here by itself.', { agent: AGENT_SERVICES[chosen] })}</p>
        </>
      ) : (
        // The person was busy elsewhere on the page when the workspace was there: nothing opened over it.
        <>
          <p role="status">{t('Everything is ready for your sign-in.')}</p>
          <div className="first-step-actions">
            <Onward onClick={() => signInFromCard(client, chosen)}>{t('Connect {agent}', { agent: AGENT_SERVICES[chosen] })}</Onward>
          </div>
        </>
      ),
    );
  }

  const ownComputer = (
    <button type="button" className="link-button" onClick={() => onWorkspaceSettings()}>
      {t('Run it on your own computer')}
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
            <a className="button button-primary" href="/gallery" onClick={linkTo('/gallery')}>
              {t('Open the gallery')}
              <ArrowIcon size={16} />
            </a>
            {notNow()}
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
            <Onward onClick={() => onWorkspaceSettings()}>{t('Show me the steps')}</Onward>
            {notNow()}
          </div>
        </>,
      );
    case 'none':
      return section(
        title,
        <>
          <p>{t('{app} offers no place for your own AI to this account at the moment. Ask the person who runs it. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">{notNow(true)}</div>
        </>,
      );
    case 'loading':
      return section(title, <LoadingRows n={2} />);
    case 'ready':
      if (agent === undefined) return section(title, <LoadingRows n={2} />);
      if (!reachable) {
        return section(
          title,
          <>
            <p>{lead}</p>
            <p>{t('Your AI is offline. You can sign in and out once it is back.')}</p>
            <div className="first-step-actions">{notNow(true)}</div>
          </>,
        );
      }
  }

  // Of a workspace that has said which agents it has, only those.
  const reported = workspace.kind === 'ready' ? ONBOARDING_AGENTS.filter((name) => agentOf(name, ais)?.installed) : [];
  return section(
    title,
    <form
      className="ai-offer-form"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      <p>{lead}</p>
      {workspace.kind === 'ask' && workspace.failed && <p>{t('Setting it up did not work last time. You can try again.')}</p>}
      <AgentChoices agents={reported.length > 0 ? reported : ONBOARDING_AGENTS} picked={picked} name="offer-agent" labelledBy={headingId} onPick={pick} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="first-step-actions" ref={actionsRef}>
        <Onward type="submit" busy={busy} disabled={!picked || busy}>
          {picked ? t('Connect {agent}', { agent: AGENT_SERVICES[picked] }) : t('Connect')}
        </Onward>
        {notNow()}
        {workspace.kind === 'ask' && ownComputer}
      </div>
    </form>,
  );
}
