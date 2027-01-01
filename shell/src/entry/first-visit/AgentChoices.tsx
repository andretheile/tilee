// The AIs to pick from, one of them, each by its subscription's name: on /welcome and on the First steps card. Where the
// server has an AI of its own for this account nobody is asked, and it stands first for whoever wants to choose after all.

import { isOffered } from '../../agents/index.ts';
import { t } from '../../i18n/index.ts';
import type { Agents, ServerAi } from '../../server/index.ts';
import { AGENT_SERVICES, type AgentName, type SignInAgent } from '../../shared/index.ts';
import { calledHere } from '../../words/model-names.ts';

/**
 * The agents /welcome offers: those that somebody can connect from the page, in its order. e2e/api/chat checks those with a
 * sign-in at their vendor against its hosts; OpenCode takes the key of a provider.
 */
export const ONBOARDING_AGENTS: readonly SignInAgent[] = ['claude', 'codex', 'copilot', 'antigravity', 'grok', 'opencode'];

/** Those to pick from, with the server's own AI where it has one for this account. */
export const offeredAgents = (serverAi: ServerAi | undefined): readonly AgentName[] => (serverAi === undefined ? ONBOARDING_AGENTS : ['server', ...ONBOARDING_AGENTS]);

/** The same where a workspace may have said already which agents it has, or can have: only those then. The server's own comes by itself. */
export function choicesOf(serverAi: ServerAi | undefined, reported: Agents | null): readonly AgentName[] {
  const offered = offeredAgents(serverAi);
  if (!reported || Object.keys(reported.agents).length === 0) return offered;
  const there = offered.filter((name) => name === 'server' || isOffered(name, reported));
  return there.length > 0 ? there : offered;
}

interface Props {
  agents: readonly AgentName[];
  /** The model that the server's own AI answers with until they choose another. */
  serverAi: ServerAi | undefined;
  picked: AgentName | null;
  name: string;
  labelledBy: string;
  onPick: (agent: AgentName) => void;
}

export function AgentChoices({ agents, serverAi, picked, name, labelledBy, onPick }: Props) {
  return (
    <div className="choices" role="radiogroup" aria-labelledby={labelledBy}>
      {agents.map((agent) => (
        <label key={agent} className="choice" data-on={picked === agent ? '' : undefined}>
          <input type="radio" name={name} value={agent} checked={picked === agent} onChange={() => onPick(agent)} />
          <span className="choice-text">
            <span className="choice-name">{AGENT_SERVICES[agent]}</span>
            {agent === 'opencode' && <span className="choice-note">{t('With your own key from OpenRouter, Mistral or another provider.')}</span>}
            {agent === 'server' && <span className="choice-note">{t('{model}. You don’t need a subscription or a sign-in.', { model: serverAi ? calledHere(serverAi) : '' })}</span>}
          </span>
          <span className="choice-radio" aria-hidden="true" />
        </label>
      ))}
    </div>
  );
}
