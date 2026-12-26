// The AIs to pick from, one of them, each by its subscription's name: on /welcome and on the First steps card.

import { AGENT_SERVICES, ONBOARDING_AGENTS, type AgentName } from '../../shared/index.ts';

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
