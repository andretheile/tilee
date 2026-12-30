// What the First steps card (FirstSteps.tsx) shows after its two steps, or when the page asks for it: the offer to connect
// one's own AI. It is one choice and one press, "Continue with …": the server is asked for the workspace the AI works in,
// and the sign-in starts by itself as soon as that is there (connectAi). "Not now" puts the card away; a board works
// without an AI. Where the server has an AI of its own for the person there is nothing to choose: it is there with the
// workspace, and one press asks for that where it is not made by itself. Another is a quiet link beside it.
//
// Also what stands in its place: a board that waits for the workspace on the person's own computer, a workspace that could
// not be made, a server without a place for one, and, once an AI is connected, the way to the first request.

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useAction } from '../../parts/action.ts';
import { agents, beginAtOnce, chooseForLater, isOffered, useSignIn, whoReads } from '../../agents/index.ts';
import { ArrowIcon } from '../../parts/icons.tsx';
import { LoadingRows } from '../../parts/Skeleton.tsx';
import { Onward } from '../../parts/Steps.tsx';
import { linkTo } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { still } from '../../parts/lite.ts';
import { useKept } from '../../server/index.ts';
import { modelTitle } from '../../words/model-names.ts';
import { settingsPlace } from '../../words/settings-place.ts';
import { AGENT_SERVICES, hasSignIn, type AgentName } from '../../shared/index.ts';
import { useAccount } from '../account.ts';
import { requestWorkspace } from '../own-workspace.ts';
import { useSurroundings } from '../surroundings.ts';
import { AgentChoices, offeredAgents } from './AgentChoices.tsx';
import { beginRequest } from './first-request.ts';
import { firstVisit } from './visit.ts';
import type { WorkspaceStep } from './workspace-step.ts';
import { WorkspaceStrip } from './WorkspaceStrip.tsx';

interface Props {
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

/** What the person gets with an AI of their own, in one sentence. */
const whatForText = (noBuilder: boolean): string =>
  noBuilder ? t('The assistant answers about your data and your day, and can change your data and what is in Today.') : t("Say what you'd like to see, and your own AI builds it.");

const notMade = (workspace: WorkspaceStep) => workspace.kind === 'making' && workspace.setup.state === 'failed';

function titleOf({ workspace, agent }: Props, byItself: boolean): string {
  if (workspace.kind === 'waiting') return t('Your board waits for your computer');
  if (notMade(workspace)) return t("Your board isn't ready yet");
  if (agent) return t('Your AI is connected');
  return byItself ? t('{agent} is almost ready', { agent: AGENT_SERVICES.server }) : t('Connect your AI');
}

/** The server's own AI, by the model that answers until they choose another; undefined where there is none for them. */
const useServerAi = () => useKept(firstVisit).value?.serverAi[0];

export function AiOffer(props: Props) {
  const { headingRef } = props;
  const headingId = useId();
  const { chosen } = useSignIn();
  const serverAi = useServerAi();
  // Its workspace is on its way: the server's own AI comes with it, without a word from the person.
  const byItself = chosen === null && serverAi !== undefined && props.workspace.kind === 'making';

  // "Continue with …" goes with the list: the focus goes to the heading, over what happens now.
  const waited = useRef(chosen);
  useEffect(() => {
    if (chosen && !waited.current) headingRef.current?.focus();
    waited.current = chosen;
  }, [chosen, headingRef]);

  // One heading for everything that may stand here: it keeps the focus while what is under it changes.
  return (
    <section className="ai-offer" aria-labelledby={headingId} data-testid="ai-offer">
      <h3 className="first-step-title" id={headingId} tabIndex={-1} ref={headingRef}>
        {titleOf(props, byItself)}
      </h3>
      <Content {...props} chosen={byItself ? 'server' : chosen} byItself={byItself} headingId={headingId} />
    </section>
  );
}

function Content({ chosen, byItself, headingId, ...props }: Props & { chosen: AgentName | null; byItself: boolean; headingId: string }) {
  const { workspace, agent, onWorkspaceSettings } = props;
  if (workspace.kind === 'waiting') {
    return (
      <>
        <p>{t('Nothing on your board can change until your own computer has connected.')}</p>
        <p>{t('Start it there with the command {place} showed you with its key; if you no longer have it, Replace key there shows a new one.', { place: settingsPlace('workspace') })}</p>
        <div className="first-step-actions">
          <Onward onClick={() => onWorkspaceSettings()}>{t('Open the settings')}</Onward>
          <button type="button" className="button" onClick={() => onWorkspaceSettings(true)}>
            {t('Keep my board here')}
          </button>
        </div>
      </>
    );
  }
  if (workspace.kind === 'making' && notMade(workspace)) return <WorkspaceStrip workspace={workspace.setup} />;
  if (agent) return <Connected {...props} />;
  if (chosen) return <Chosen workspace={workspace} agent={chosen} byItself={byItself} />;
  return <Offer {...props} headingId={headingId} />;
}

/** An AI is connected: the way to the first request. */
function Connected({ onWrite }: Props) {
  const noBuilder = useAccount()?.noBuilder === true;
  return (
    <>
      <p>
        {noBuilder
          ? t('The assistant answers about your data and your day, and can change your data and what is in Today.')
          : t('The builder builds what you describe in your own words and puts it on your board.')}
      </p>
      <div className="first-step-actions">
        <Onward onClick={onWrite}>{noBuilder ? t('Write to the assistant') : t('Write to the builder')}</Onward>
      </div>
    </>
  );
}

/** The person chose an AI, whose sign-in waits for the workspace; the server's own waits for it without one, `byItself` without a choice too. */
function Chosen({ agent, workspace, byItself }: { agent: AgentName; workspace: WorkspaceStep; byItself: boolean }) {
  const serverAi = useServerAi();
  if (!hasSignIn(agent)) {
    return (
      <>
        {workspace.kind === 'making' ? <WorkspaceStrip workspace={workspace.setup} /> : <LoadingRows n={2} />}
        <p>{t('{agent} needs no sign-in: you can write to it as soon as its place is ready.', { agent: AGENT_SERVICES[agent] })}</p>
        {serverAi && <p>{whoReads(serverAi)}</p>}
        {byItself ? (
          <p>{t('You can connect another AI at any time, in {place}.', { place: settingsPlace('agents') })}</p>
        ) : (
          <div className="first-step-actions">
            <button type="button" className="link-button" onClick={() => chooseForLater(null)}>
              {t('Choose another')}
            </button>
          </div>
        )}
      </>
    );
  }
  if (workspace.kind === 'making') {
    return (
      <>
        <WorkspaceStrip workspace={workspace.setup} />
        <p>{t('Then you sign in to {agent}: the page for it opens here by itself.', { agent: AGENT_SERVICES[agent] })}</p>
      </>
    );
  }
  // The person was busy elsewhere on the page when the workspace was there: nothing opened over it.
  return (
    <>
      <p role="status">{t('Everything is ready for your sign-in.')}</p>
      <div className="first-step-actions">
        <Onward onClick={() => beginAtOnce(agent, beginRequest)}>{t('Connect {agent}', { agent: AGENT_SERVICES[agent] })}</Onward>
      </div>
    </>
  );
}

/** Beside a way on it is a quiet link, alone a button. */
const NotNow = ({ alone = false, onNotNow }: { alone?: boolean; onNotNow: () => void }) => (
  <button type="button" className={alone ? 'button' : 'link-button'} onClick={onNotNow}>
    {t('Not now')}
  </button>
);

const OwnComputer = ({ onWorkspaceSettings }: Pick<Props, 'onWorkspaceSettings'>) => (
  <button type="button" className="link-button" onClick={() => onWorkspaceSettings()}>
    {t('Run it on your own computer')}
  </button>
);

/** Nobody chose one yet: what the server and the workspace allow. */
function Offer(props: Props & { headingId: string }) {
  const { workspace, reachable, agent, onNotNow, onWorkspaceSettings } = props;
  const { appName: app } = useSurroundings();
  const lead = whatForText(useAccount()?.noBuilder === true);
  switch (workspace.kind) {
    case 'full':
      return (
        <>
          <p>{t('{app} has no place left for your own AI right now. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">
            <a className="button button-primary" href="/gallery" onClick={linkTo('/gallery')}>
              {t('Open the gallery')}
              <ArrowIcon size={16} />
            </a>
            <NotNow onNotNow={onNotNow} />
            <OwnComputer onWorkspaceSettings={onWorkspaceSettings} />
          </div>
        </>
      );
    case 'own-only':
      return (
        <>
          <p>{lead}</p>
          <p>{t('On {app}, your AI works on your own computer, which needs Docker there. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">
            <Onward onClick={() => onWorkspaceSettings()}>{t('Show me the steps')}</Onward>
            <NotNow onNotNow={onNotNow} />
          </div>
        </>
      );
    case 'none':
      return (
        <>
          <p>{t('{app} offers no place for your own AI to this account at the moment. Ask the person who runs it. Ready-made tiles work without one.', { app })}</p>
          <div className="first-step-actions">
            <NotNow alone onNotNow={onNotNow} />
          </div>
        </>
      );
    case 'loading':
      return <LoadingRows n={2} />;
    case 'ready':
      if (agent === undefined) return <LoadingRows n={2} />;
      if (!reachable) {
        return (
          <>
            <p>{lead}</p>
            <p>{t('Your AI is offline. You can sign in and out once it is back.')}</p>
            <div className="first-step-actions">
              <NotNow alone onNotNow={onNotNow} />
            </div>
          </>
        );
      }
  }
  return <Choose {...props} lead={lead} />;
}

/** The AIs to choose from, and one press: without a workspace the server is asked for it first, and the choice waits until it is there. */
function Choose({ workspace, reachable, headingId, onNotNow, onWorkspaceSettings, lead }: Props & { headingId: string; lead: string }) {
  const me = useAccount();
  const [last, setPicked] = useState<AgentName | null>(firstVisit.get().value?.agent ?? null);
  /** They want to see the others beside the server's own. */
  const [looks, setLooks] = useState(false);
  const { busy, error, run } = useAction();
  const { value: ais } = useKept(agents);
  const serverAi = useServerAi();
  const offered = offeredAgents(serverAi);
  // The server's own comes with a workspace that it makes: one press, and nothing to choose.
  const isServers = serverAi !== undefined && workspace.kind === 'ask' && !looks;
  const picked = last ?? (serverAi !== undefined && workspace.kind === 'ask' ? 'server' : null);

  // On a phone the press that goes on is below what is in view, or under the chat's button.
  const actionsRef = useRef<HTMLDivElement>(null);
  const pick = (agent: AgentName) => {
    setPicked(agent);
    actionsRef.current?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
  };
  // How long the agent stays signed in is not asked here: the choice of before holds.
  const go = async (agent: AgentName) => {
    if (me?.workspaceMode === 'hub') await requestWorkspace();
    if (reachable && hasSignIn(agent)) beginAtOnce(agent, beginRequest);
    else chooseForLater(agent);
  };

  // Of a workspace that has said which agents it has, or can have, only those.
  const reported = workspace.kind === 'ready' ? offered.filter((name) => isOffered(name, ais)) : [];
  return (
    <form
      className="ai-offer-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (picked) void run(() => go(picked));
      }}
    >
      <p>{isServers && me?.noBuilder !== true ? t("Say what you'd like to see, and it builds it.") : lead}</p>
      {workspace.kind === 'ask' && workspace.failed && <p>{t('Setting it up did not work last time. You can try again.')}</p>}
      {isServers ? (
        <>
          <p>{t('{agent} is {model} here. It needs no subscription and no sign-in.', { agent: AGENT_SERVICES.server, model: modelTitle(serverAi.model) })}</p>
          <p>{whoReads(serverAi)}</p>
        </>
      ) : (
        <AgentChoices agents={reported.length > 0 ? reported : offered} serverAi={serverAi} picked={picked} name="offer-agent" labelledBy={headingId} onPick={pick} />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="first-step-actions" ref={actionsRef}>
        <Onward type="submit" busy={busy !== null} disabled={!picked || busy !== null}>
          {!picked ? t('Connect') : hasSignIn(picked) ? t('Connect {agent}', { agent: AGENT_SERVICES[picked] }) : t('Use {agent}', { agent: AGENT_SERVICES[picked] })}
        </Onward>
        <NotNow onNotNow={onNotNow} />
        {isServers && (
          <button type="button" className="link-button" onClick={() => setLooks(true)}>
            {t('Choose another')}
          </button>
        )}
        {workspace.kind === 'ask' && <OwnComputer onWorkspaceSettings={onWorkspaceSettings} />}
      </div>
    </form>
  );
}
