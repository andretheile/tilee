// The AIs to pick from, one of them, each by its subscription's name: on /welcome and on the First steps card.

import { isOffered } from '../../agents/index.ts';
import type { Agents } from '../../server/index.ts';
import { AGENT_SERVICES, type AgentName } from '../../shared/index.ts';

/**
 * The agents /welcome offers: those with a guided sign-in, in the page's
 * order. e2e/api/chat checks them against the vendors' sign-in hosts.
 */
export const ONBOARDING_AGENTS: readonly AgentName[] = ['claude', 'codex', 'copilot', 'antigravity', 'grok'];

/** Of a workspace that has said which agents it has, or can have, only those, and all of them before. */
export function choicesOf(reported: Agents | null): readonly AgentName[] {
  const offered = ONBOARDING_AGENTS.filter((name) => isOffered(name, reported));
  return offered.length > 0 ? offered : ONBOARDING_AGENTS;
}

export function AgentChoices({ agents = ONBOARDING_AGENTS, picked, name, labelledBy, onPick }: { agents?: readonly AgentName[]; picked: AgentName | null; name: string; labelledBy: string; onPick: (agent: AgentName) => void }) {
  return (
    <div className="choices" role="radiogroup" aria-labelledby={labelledBy}>
      {agents.map((agent) => (
        <label key={agent} className="choice" data-on={picked === agent ? '' : undefined}>
          <input type="radio" name={name} value={agent} checked={picked === agent} onChange={() => onPick(agent)} />
          <span className="choice-text">
            <span className="choice-name">{AGENT_SERVICES[agent]}</span>
          </span>
          <span className="choice-radio" aria-hidden="true" />
        </label>
      ))}
    </div>
  );
}
