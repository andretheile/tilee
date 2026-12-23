// The words the hub and the runner say to each other about the agents and their runs: which agents
// there are, what a run may be given, and the token a run shows. A word that only one of the two knew
// would be refused, or read as the strictest there is, without anybody having decided it; so there is
// one list of each, which both import (the workspace package @tilee/rules), and the page with them.

/**
 * The agents, in the order the page lists them. A new agent is added here and then wherever the
 * compiler asks for it: every table keyed by AgentName, in the hub, the page and the runner, whose
 * adapters (runner/src/agents/) say how each is run.
 */
export const AGENT_NAMES = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export function isAgentName(value: unknown): value is AgentName {
  return typeof value === 'string' && (AGENT_NAMES as readonly string[]).includes(value);
}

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

/** A run's token: the prefix that tells it from every other token of the hub, and 32 random bytes as base64url. */
export const RUN_TOKEN_PREFIX = 'br_';
export const RUN_TOKEN_PATTERN = /^br_[A-Za-z0-9_-]{43}$/;
