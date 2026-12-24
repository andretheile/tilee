// The names a person knows an AI by: the service they pay for or signed up with. Where the page asks
// which AI to use, that name comes first and the program the workspace runs stands small below it
// (AGENT_LABELS), because the plan is what a person recognises and the program is what signs in. They
// are plain words, used as their makers' rules allow: to say what a person can connect, never as a
// mark or a logo, and never without the program and its maker beside them.

import { AGENT_LABELS, AGENT_PLANS, type AgentName } from './shared/index.ts';
import { t } from './i18n/index.ts';

/** Product names, the same in every language. */
export const AGENT_SERVICES: Record<AgentName, string> = {
  claude: 'Claude',
  codex: 'ChatGPT',
  grok: 'Grok', // i18n-ignore
  antigravity: 'Google AI', // i18n-ignore
  copilot: 'GitHub Copilot',
  opencode: 'OpenCode',
};

/** The small line below: "Runs Codex, from OpenAI"; only the maker where service and program are one. */
export function agentRuns(agent: AgentName): string {
  const vendor = AGENT_PLANS[agent].vendor;
  const program = AGENT_LABELS[agent];
  return program === AGENT_SERVICES[agent] ? t('From {vendor}', { vendor }) : t('Runs {program}, from {vendor}', { program, vendor });
}

/** The two letters of its mark: "Cl", "Ch". One letter would be the same for several of them. */
export function agentMark(agent: AgentName): string {
  return AGENT_SERVICES[agent].slice(0, 2);
}
