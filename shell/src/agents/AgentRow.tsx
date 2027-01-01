// One agent in the settings: how it stands, and what can be done with it.

import { useState } from 'react';
import { AskFirst } from '../parts/AskFirst.tsx';
import type { Action } from '../parts/action.ts';
import { agentRuns } from '../words/agent-names.ts';
import { AlertIcon, ClockIcon, KeyIcon, SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { useHeld } from '../parts/held.ts';
import type { AgentInfo, ServerAi } from '../server/index.ts';
import { AGENT_SERVICES, hasSignIn, type AgentName } from '../shared/index.ts';
import { calledHere } from '../words/model-names.ts';
import { AccessControls } from './AccessControls.tsx';
import { chooseAgent, signOutAgent, signOuts } from './agents.ts';
import { availability } from './availability.ts';
import { startLogin } from './sign-in.ts';
import { runsOn, whoReads } from './server-ai.ts';
import { accessText, signedOutText, stateText } from './words.ts';

interface AgentRowProps {
  name: AgentName;
  agent: AgentInfo;
  /** The models of the server's own AI that this account may use. */
  offers: readonly ServerAi[];
  /** It is the one that answers the chat. */
  answers: boolean;
  signingIn: boolean;
  /** The user just signed it out here: what that did and did not end is said. */
  signedOutNow: boolean;
  onSignedOut: () => void;
  now: number;
  reachable: boolean;
  waking: boolean;
  busy: string | null;
  run: Action['run'];
}

/** What the server's own AI is: its model, and who could read along; or each of them, with where it runs. */
function Offers({ offers }: { offers: readonly ServerAi[] }) {
  const [first, ...others] = offers;
  if (!first) return null;
  if (others.length === 0) return <p className="agent-program">{whoReads(first)}</p>;
  return offers.map((offer) => (
    <p key={offer.model} className="agent-program">
      {t('{model}: {where}', { model: calledHere(offer), where: runsOn(offer) })}
    </p>
  ));
}

export function AgentRow({ name, agent, offers, answers, signingIn, signedOutNow, onSignedOut, now, reachable, waking, busy, run }: AgentRowProps) {
  const signOut = useHeld(signOuts)[name];
  const available = availability(agent, now);
  const access = signingIn ? null : accessText(available, now, AGENT_SERVICES[name]);
  const leaving = busy === `logout:${name}`;
  const [asked, setAsked] = useState(false);
  const canLeave = hasSignIn(name) && agent.signedIn !== false;
  return (
    <li className="agent-row" data-agent={name} data-signed-in={String(agent.signedIn)} data-availability={available.kind}>
      <div className="agent-text">
        <p className="agent-name">{AGENT_SERVICES[name]}</p>
        {hasSignIn(name) ? <p className="agent-program">{agentRuns(name)}</p> : <Offers offers={offers} />}
        <p className="agent-state" title={agent.expiresAt ? t('Ends {time}', { time: fullTime(agent.expiresAt) }) : undefined}>
          <span className="agent-dot" aria-hidden="true" />
          {signingIn ? t('Signing in…') : !hasSignIn(name) && available.kind === 'ready' ? t('Ready, without a sign-in') : stateText(agent, now, available)}
        </p>
        {access && (
          <p className="agent-access" data-testid="agent-access">
            <ClockIcon size={11} />
            <span>{access}</span>
          </p>
        )}
        {!signingIn && agent.signedIn !== false && <AccessControls name={name} agent={agent} state={available} busy={busy} run={run} />}
        {/* What the workspace says about it, such as a sign-out that did not work: plainly, with the agent. That nobody is
            signed in, the line above says already. */}
        {agent.detail && agent.detailSaid?.code !== 'agent.not_signed_in' && agent.detailSaid?.code !== 'agent.opencode.no_key' && (
          <p className={agent.program?.stands === 'comes' ? 'agent-detail agent-comes' : 'agent-detail'} data-testid="agent-detail">
            {agent.program?.stands === 'comes' ? <SpinnerIcon size={12} /> : <AlertIcon size={12} />}
            {/* The runner's sentence in the page's language. */}
            <span>{saidText(agent.detail, agent.detailSaid)}</span>
          </p>
        )}
        {signOut && signOut !== 'going' && !signOut.ok && (
          <p className="agent-detail agent-error" role="alert">
            {signOut.message ? saidText(signOut.message, signOut.messageSaid) : t('The sign-out did not work.')}
          </p>
        )}
        {signedOutNow && hasSignIn(name) && agent.signedIn === false && (
          <p className="agent-detail agent-signed-out" role="status" data-testid="agent-signed-out">
            {signedOutText(name)}
          </p>
        )}
      </div>
      <div className="agent-actions">
        {/* One that is signed out can answer nothing: the choice comes with the sign-in. */}
        {agent.signedIn !== false && (
          <label className="agent-choice" title={t('This AI answers the chat')}>
            <input type="radio" name="active-agent" checked={answers} disabled={busy !== null} onChange={() => void run(() => chooseAgent(name), `active:${name}`)} />
            <span>{t('Chat')}</span>
          </label>
        )}
        {hasSignIn(name) && agent.signedIn !== true && (
          <button type="button" className="button button-small" disabled={!reachable || signingIn} onClick={() => startLogin(name)}>
            <KeyIcon size={12} />
            {agent.signedIn === false ? t('Connect') : t('Sign in')}
          </button>
        )}
        {canLeave && (
          <button
            type="button"
            className="button button-small"
            title={signedOutText(name)}
            disabled={!reachable || busy !== null || signOut === 'going'}
            data-waiting={leaving && waking ? '' : undefined}
            aria-expanded={asked}
            onClick={() => setAsked(true)}
          >
            {(leaving || signOut === 'going') && <SpinnerIcon size={12} />}
            {leaving && waking ? waitingWord() : t('Sign out now')}
          </button>
        )}
      </div>
      {canLeave && asked && (
        <AskFirst
          about={t('Sign {agent} out?', { agent: AGENT_SERVICES[name] })}
          yes={t('Sign out')}
          no={t('Stay signed in')}
          busy={leaving}
          waits={!reachable || busy !== null || signOut === 'going'}
          onYes={() => {
            setAsked(false);
            void run(() => signOutAgent(name).then(onSignedOut), `logout:${name}`);
          }}
          onNo={() => setAsked(false)}
        >
          {t('Sign {agent} out here? Nothing that needs {agent} runs until you sign in again.', { agent: AGENT_SERVICES[name] })}
        </AskFirst>
      )}
    </li>
  );
}
