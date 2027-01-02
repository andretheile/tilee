// The words about the agents and their runs that the page, the server and the runner say to each other
// (crates/rules/src/agents.rs and internet.rs have them for the other two).

/**
 * The agents, in the order the page lists them. A new agent is added here and then wherever the
 * compiler asks for it: every table keyed by AgentName.
 */
export const AGENT_NAMES = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode', 'server'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/**
 * Those that a person signs in to. Nobody signs in to `server`, the open model that the server itself has: whoever runs the
 * server says who may use it.
 */
export type SignInAgent = Exclude<AgentName, 'server'>;
export const hasSignIn = (agent: AgentName): agent is SignInAgent => agent !== 'server';

/**
 * The three points of separation, whether an agent can get at its own CLI's login: through its
 * commands, its file tools, its own web tools.
 */
export const SEPARATION_POINTS = ['commands', 'tools', 'network'] as const;

/** "Stay signed in": always, or for this many hours. */
export const STAY_SIGNED_IN = ['always', 1, 4, 12, 24] as const;

/**
 * How much internet the CLI's own web tools have in an assistant or routine run, from the strictest:
 * none, web search, search and pages on the user's listed sites, any page. The order is part of the
 * rule: a level that cannot be given becomes one before it, never one after it.
 * The commands of such a run have no network at any level; a builder run always has the internet.
 */
export const INTERNET_LEVELS = ['off', 'search', 'sites', 'open'] as const;
export type InternetLevel = (typeof INTERNET_LEVELS)[number];

/** Whether this is one of the levels. */
export function isInternetLevel(value: unknown): value is InternetLevel {
  return typeof value === 'string' && (INTERNET_LEVELS as readonly string[]).includes(value);
}

/**
 * What an agent does with a level, by the levels its runner says it can give here: gives it;
 * gives the most open level it lists that is not more open than asked; or, when it
 * lists nothing as strict as asked, does not start the run at all. It is never given more than
 * asked. Null when its runner does not say which levels it can give.
 */
export type InternetFit = { kind: 'gives' } | { kind: 'stricter'; given: InternetLevel } | { kind: 'refuses'; can: InternetLevel[] };

export function internetFit(level: InternetLevel, levels: readonly InternetLevel[] | null | undefined): InternetFit | null {
  if (!levels) return null;
  if (levels.includes(level)) return { kind: 'gives' };
  for (let i = INTERNET_LEVELS.indexOf(level) - 1; i >= 0; i--) {
    if (levels.includes(INTERNET_LEVELS[i]!)) return { kind: 'stricter', given: INTERNET_LEVELS[i]! };
  }
  return { kind: 'refuses', can: INTERNET_LEVELS.filter((l) => levels.includes(l)) };
}

/** The kinds of run a model and thinking level are chosen for. */
export const RUN_KINDS = ['builder', 'assistant', 'routine'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

/** The programs that answer, by their own names: only where the page says which program runs, and its version. */
export const AGENT_LABELS: Record<AgentName, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok Build',
  antigravity: 'Antigravity',
  copilot: 'GitHub Copilot CLI',
  opencode: 'OpenCode',
  server: 'OpenCode',
};

/**
 * The names a person knows an AI by: the service they pay for or signed up with, the same in every
 * language. Every text for a person says these. The program (AGENT_LABELS) and its maker stand beside
 * the name only where a person connects it.
 */
export const AGENT_SERVICES: Record<AgentName, string> = {
  claude: 'Claude',
  codex: 'ChatGPT',
  grok: 'Grok',
  antigravity: 'Google AI',
  copilot: 'GitHub Copilot',
  opencode: 'OpenCode',
  server: 'Server AI',
};

/** Who makes each: also whose site one signs in on. */
export const AGENT_VENDORS: Record<SignInAgent, string> = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  copilot: 'GitHub',
  antigravity: 'Google',
  grok: 'SpaceXSI',
  opencode: 'OpenCode',
};

/**
 * Agents that left, with their product names: a run one of them did stays named for it (in the
 * API, the page and every text that names a run's agent), and nothing offers one for choosing.
 */
const GONE_AGENT_LABELS = { cursor: 'Cursor' } as const satisfies Record<string, string>;
type GoneAgentName = keyof typeof GONE_AGENT_LABELS;

function isGoneAgentName(value: unknown): value is GoneAgentName {
  return typeof value === 'string' && Object.hasOwn(GONE_AGENT_LABELS, value);
}

/** The name a person knows the agent of a run by. */
export function runAgentLabel(agent: string): string {
  return isGoneAgentName(agent) ? GONE_AGENT_LABELS[agent] : (AGENT_SERVICES[agent as AgentName] ?? agent);
}
