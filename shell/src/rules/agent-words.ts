// The words about the agents and their runs that the page, the server and the runner say to each other
// (crates/rules/src/agents.rs and internet.rs have them for the other two).

/**
 * The agents, in the order the page lists them. A new agent is added here and then wherever the
 * compiler asks for it: every table keyed by AgentName.
 */
export const AGENT_NAMES = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/**
 * The three points of separation, whether an agent can get at its own CLI's login: through its
 * commands, its file tools, its own web tools.
 */
export const SEPARATION_POINTS = ['commands', 'tools', 'network'] as const;
export type SeparationPoint = (typeof SEPARATION_POINTS)[number];

/** "Stay signed in": always, or for this many hours. */
export const STAY_SIGNED_IN = ['always', 1, 4, 12, 24] as const;
export type StaySignedIn = (typeof STAY_SIGNED_IN)[number];

/**
 * How much internet the CLI's own web tools have in an assistant or routine run, from the strictest:
 * none, web search, search and pages on the user's listed sites, any page. The order is part of the
 * rule: a level that cannot be given becomes one before it, never one after it.
 * The commands of such a run have no network at any level; a builder run always has the internet.
 */
export const INTERNET_LEVELS = ['off', 'search', 'sites', 'open'] as const;
export type InternetLevel = (typeof INTERNET_LEVELS)[number];

/** What an assistant's run may be allowed to do to a table. */
export const ASSISTANT_DB_PRIVILEGES = ['insert', 'update', 'delete'] as const;
export type AssistantDbPrivilege = (typeof ASSISTANT_DB_PRIVILEGES)[number];
