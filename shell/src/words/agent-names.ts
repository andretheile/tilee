// The small line below an AI's name (AGENT_SERVICES in rules/agent-words.ts): where a person
// connects it, the page also says which program runs and who makes it. The names are plain words, used as
// their makers' rules allow: to say what a person can connect, never as a mark or a logo.

import { AGENT_LABELS, AGENT_SERVICES, AGENT_VENDORS, type SignInAgent } from '../shared/index.ts';
import { t } from '../i18n/index.ts';

/** Where a vendor says on what terms its program is used, for those that a person can have put here. */
export const AGENT_TERMS: Partial<Record<SignInAgent, string>> = {
  claude: 'https://code.claude.com/docs/en/legal-and-compliance',
  codex: 'https://openai.com/policies/',
  grok: 'https://x.ai/legal/terms-of-service',
  antigravity: 'https://antigravity.google/terms',
  copilot: 'https://github.com/github/copilot-cli/blob/main/LICENSE.md',
};

/** "Runs Codex, from OpenAI"; only the maker where service and program are one. */
export function agentRuns(agent: SignInAgent): string {
  const vendor = AGENT_VENDORS[agent];
  const program = AGENT_LABELS[agent];
  return program === AGENT_SERVICES[agent] ? t('From {vendor}', { vendor }) : t('Runs {program}, from {vendor}', { program, vendor });
}
