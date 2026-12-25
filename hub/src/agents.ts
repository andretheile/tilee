// Agents in server mode: what the runner reports about each agent CLI, and
// the agent that answers the chat. Both are among the account's records.
//
// A report never carries an account name, an email address or a token; the hub also drops a `detail`
// that looks as if it did, so a careless adapter cannot put one on the page.

import { oneLine } from '@tilee/rules/text';
import { z } from 'zod';
import { cleanModelList, looksPrivate, MODEL_LIST_MAX } from '@tilee/rules/model-names';
import type { Kind, Records } from './account-records.ts';
import { AGENT_NAMES, AGENT_NAMES_TEXT, INTERNET_LEVELS, isAgentName, saidOf, type AgentChosenBy, type AgentName, type AgentState, type Said } from './shared/types.ts';

const DETAIL_MAX = 200;
const VERSION_MAX = 64;

const isoTime = z.iso.datetime({ offset: true, error: 'must be an ISO 8601 date and time with a time zone' });

const stateSchema = z.object(
  {
    installed: z.boolean({ error: 'installed must be true or false' }),
    version: z.string({ error: 'version must be a string or null' }).nullable().optional(),
    signedIn: z.boolean({ error: 'signedIn must be true, false or null' }).nullable(),
    method: z.enum(['subscription', 'api-key'], { error: 'method must be "subscription", "api-key" or null' }).nullable().optional(),
    expiresAt: isoTime.nullable().optional(),
    detail: z.string({ error: 'detail must be a string' }).optional(),
    // The code of `detail`; one that is not a code is left out.
    detailSaid: z.unknown().optional().transform((v) => saidOf(v)),
    // The levels this CLI can really give here; each known level once.
    internetLevels: z
      .array(z.enum(INTERNET_LEVELS, { error: 'internetLevels holds "off", "search", "sites" and "open"' }), { error: 'internetLevels is a list of levels' })
      .refine((levels) => new Set(levels).size === levels.length, { error: 'internetLevels names each level once' }),
    // The number of the way the runner runs this CLI; a check's result counts for it.
    separationRev: z.number({ error: 'separationRev is a whole number' }).int({ error: 'separationRev is a whole number' }).min(1).max(1_000_000),
    // The models the CLI listed for its account; checked again by cleanAgentState. A runner that is
    // older than this hub (a workspace on a person's own computer is updated by that person) sends
    // none: its report counts, with no models.
    models: z
      .array(z.string({ error: 'models holds model names' }), { error: 'models is a list of model names' })
      .max(MODEL_LIST_MAX, { error: `models has at most ${MODEL_LIST_MAX} names` })
      .default([]),
  },
  { error: 'each agent must be { "installed", "version", "signedIn", "method", "expiresAt", "detail", "internetLevels", "separationRev", "models" }' },
);

/**
 * A runner newer than the hub may report an agent the hub does not know yet, and a runner older than
 * the hub one the hub does not offer (`cursor`, before its workspace takes the new image); its entry is
 * left out (the route keeps only known agents) and the rest of the report counts, so that a workspace
 * on its person's own computer, updated before the hub, keeps its agents on the page. A name must
 * still look like an agent's.
 */
const AGENT_KEY = /^[a-z][a-z0-9-]{0,31}$/;

export const agentReportSchema = z.object({
  agents: z
    .record(z.string(), stateSchema, { error: 'agents must be an object keyed by agent name' })
    .refine((agents) => Object.keys(agents).every((name) => isAgentName(name) || AGENT_KEY.test(name)), {
      error: AGENT_NAMES_TEXT,
    }),
});

/** Whether a value of a said, or of a sentence in it, looks private (looksPrivate). */
function saidLooksPrivate(said: Said): boolean {
  return Object.values(said.values ?? {}).some((v) => (typeof v === 'string' ? looksPrivate(v) : typeof v === 'object' ? saidLooksPrivate(v) : false));
}

/**
 * The stored form of one reported agent: cut to length, and without anything that looks private;
 * its models only while it is signed in, each a model name for `agent` (cleanModelList).
 */
export function cleanAgentState(state: z.infer<typeof stateSchema>, agent: AgentName): AgentState {
  const detail = oneLine(state.detail ?? '', DETAIL_MAX);
  // A code goes with the whole detail only, and never with one that looks private.
  const detailSaid = detail && detail === state.detail && !looksPrivate(detail) && state.detailSaid && !saidLooksPrivate(state.detailSaid) ? state.detailSaid : null;
  const version = state.version ? oneLine(state.version, VERSION_MAX) : null;
  return {
    installed: state.installed,
    version: version && !looksPrivate(version) ? version : null,
    signedIn: state.signedIn,
    method: state.method ?? null,
    expiresAt: state.expiresAt ?? null,
    detail: looksPrivate(detail) ? '' : detail,
    ...(detailSaid ? { detailSaid } : {}),
    // Kept in the order of the levels, so that the same levels are the same report.
    internetLevels: INTERNET_LEVELS.filter((level) => state.internetLevels.includes(level)),
    separationRev: state.separationRev,
    models: state.signedIn === true ? cleanModelList(agent, state.models) : [],
  };
}

export type AgentReport = Partial<Record<AgentName, AgentState>>;

const REPORT: Kind<{ agents: AgentReport; at: string }> = { name: 'agents-report', id: () => '' };
const CHOSEN: Kind<{ agent: AgentName; by: AgentChosenBy }> = { name: 'agent-chosen', id: () => '' };

/** The runner's last report, of the agents this hub offers; empty before the first one. */
export function agentReport(own: Records): AgentReport {
  return Object.fromEntries(Object.entries(own.get(REPORT, '')?.agents ?? {}).filter(([name]) => isAgentName(name)));
}

/** When it came, or null before the first one. */
export const agentsReportedAt = (own: Records): string | null => own.get(REPORT, '')?.at ?? null;

/** One agent of the report, or null when the runner did not report it. */
export const reportedAgent = (own: Records, name: AgentName): AgentState | null => agentReport(own)[name] ?? null;

/** Keeps a report. Returns false when nothing changed, so that no event needs to be sent. */
export function keepAgentReport(own: Records, report: AgentReport, now: number): boolean {
  const agents = Object.fromEntries(Object.entries(report).sort(([a], [b]) => a.localeCompare(b)));
  const changed = JSON.stringify(own.get(REPORT, '')?.agents) !== JSON.stringify(agents);
  own.put(REPORT, { agents, at: new Date(now).toISOString() });
  return changed;
}

/**
 * The agent that answers the chat, and how it came to be chosen: by the user, as the only signed-in agent when
 * none was chosen before, or by taking over from a chosen agent that was signed out. Null while none is chosen.
 */
export function chosenAgent(own: Records): { agent: AgentName; by: AgentChosenBy } | null {
  const chosen = own.get(CHOSEN, '');
  return chosen && isAgentName(chosen.agent) ? chosen : null;
}

/** The agent that answers the chat. */
export const activeAgent = (own: Records): AgentName | null => chosenAgent(own)?.agent ?? null;

export const chooseAgent = (own: Records, agent: AgentName, by: AgentChosenBy): void => own.put(CHOSEN, { agent, by });

/**
 * The agent that can answer the chat or run a routine: the active one, installed, and not known
 * to be signed out.
 */
export function readyAgent(own: Records): { ok: true; agent: AgentName } | { ok: false; reason: 'no_active_agent' | 'not_signed_in'; agent: AgentName | null } {
  const agent = activeAgent(own);
  const state = agent ? reportedAgent(own, agent) : null;
  if (!agent || !state?.installed) return { ok: false, reason: 'no_active_agent', agent };
  if (state.signedIn === false) return { ok: false, reason: 'not_signed_in', agent };
  return { ok: true, agent };
}

/**
 * The agent that answers the chat when there is nothing to choose. When exactly one agent is signed in
 * (its report says so; an agent whose CLI cannot say never counts), and the choice is none or an agent
 * known not to be signed in, that one becomes the choice. With more than one signed in, the choice
 * stays; an agent the user chose that cannot say whether it is signed in stays chosen too.
 * `alsoSignedIn` is an agent the hub knows to be signed in before its runner reports it (the end of a
 * guided sign-in), unless its CLI cannot say whether it is signed in (such an agent is never chosen by
 * rule); `before` is the report before this one, to tell a takeover (the chosen agent was signed in,
 * and is not now) from a first choice, which is kept as how the agent was chosen. Returns what
 * changed, or null; it signs nobody in or out.
 */
export function chooseIfOnly(own: Records, options: { before?: AgentReport; alsoSignedIn?: AgentName } = {}): { from: AgentName | null; to: AgentName; takeover: boolean } | null {
  const report = agentReport(own);
  const signedIn = AGENT_NAMES.filter(
    (name) => (name === options.alsoSignedIn && report[name]?.signedIn !== null) || (report[name]?.installed === true && report[name]?.signedIn === true),
  );
  if (signedIn.length !== 1) return null;
  const only = signedIn[0]!;
  const current = activeAgent(own);
  if (current === only) return null;
  // A chosen agent that cannot say whether it is signed in was chosen by hand, and stays.
  if (current !== null && report[current]?.installed === true && report[current]?.signedIn === null) return null;
  const takeover = current !== null && options.before?.[current]?.signedIn === true;
  chooseAgent(own, only, takeover ? 'takeover' : 'only');
  return { from: current, to: only, takeover };
}
