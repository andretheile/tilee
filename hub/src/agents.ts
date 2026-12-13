// Agents in server mode: what the runner reports about each agent CLI, and
// the agent that answers the chat. Kept in hub.sqlite next to the accounts.
//
// Every method takes the user as its first argument, and the caller has it from the session or the
// workspace token. A report never carries an account name, an email address or a token; the hub
// also drops a `detail` that looks as if it did, so a careless adapter cannot put one on the page.

import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { cleanModelList, looksPrivate, MODEL_LIST_MAX } from '@tilee/rules/model-names';
import { AGENT_CHOSEN_BY, AGENT_NAMES, AGENT_NAMES_TEXT, INTERNET_LEVELS, isAgentName, saidOf, type AgentChosenBy, type AgentName, type AgentState, type Said } from './shared/types.ts';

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

/** Text a person could read, cut to `max` characters, without control characters. */
function cleanText(text: string, max: number): string {
  return [...text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, max).join('');
}

/** Whether a value of a said, or of a sentence in it, looks private (looksPrivate). */
function saidLooksPrivate(said: Said): boolean {
  return Object.values(said.values ?? {}).some((v) => (typeof v === 'string' ? looksPrivate(v) : typeof v === 'object' ? saidLooksPrivate(v) : false));
}

/**
 * The stored form of one reported agent: cut to length, and without anything that looks private;
 * its models only while it is signed in, each a model name for `agent` (cleanModelList).
 */
export function cleanAgentState(state: z.infer<typeof stateSchema>, agent: AgentName): AgentState {
  const detail = cleanText(state.detail ?? '', DETAIL_MAX);
  // A code goes with the whole detail only, and never with one that looks private.
  const detailSaid = detail && detail === state.detail && !looksPrivate(detail) && state.detailSaid && !saidLooksPrivate(state.detailSaid) ? state.detailSaid : null;
  const version = state.version ? cleanText(state.version, VERSION_MAX) : null;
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

export class AgentStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  /** Users whose stored report was named in the log as not one the route takes, until their next report. */
  readonly #unread = new Set<string>();
  /** Users whose chosen agent was named in the log without how it was chosen, until their next choice. */
  readonly #unknownChoice = new Set<string>();

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #row(user: string): { report: string | null; active: string | null; chosen_by: string | null } | undefined {
    return this.#db.prepare('SELECT report, active, chosen_by FROM agent_state WHERE user_id = ?').get(user) as
      | { report: string | null; active: string | null; chosen_by: string | null }
      | undefined;
  }

  /**
   * The runner's last report; empty before the first one. It is read with the schema of the route
   * that took it: a stored report that does not pass it is named in the log and reads as none, until
   * the runner's next report replaces it.
   */
  report(user: string): AgentReport {
    const raw = this.#row(user)?.report;
    if (!raw) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const checked = agentReportSchema.safeParse({ agents: parsed });
    if (!checked.success) {
      if (!this.#unread.has(user)) {
        this.#unread.add(user);
        const issue = checked.error.issues[0];
        const found = parsed === undefined ? 'it is not JSON' : `${issue?.path.slice(1).map(String).join('.') || 'the report'}: ${issue?.message ?? 'not a report'}`;
        console.error(`agents.stored @${user}: the stored report is not one the runner's report takes (${found}); it reads as no report until the runner's next one`);
      }
      return {};
    }
    // As stored: the route cleaned each entry (cleanAgentState) and kept only the agents this hub knows.
    return Object.fromEntries(Object.entries(parsed as Record<string, AgentState>).filter(([name]) => isAgentName(name))) as AgentReport;
  }

  /** One agent of the report, or null when the runner did not report it. */
  agent(user: string, name: AgentName): AgentState | null {
    return this.report(user)[name] ?? null;
  }

  /** Stores a report. Returns false when nothing changed, so that no event needs to be sent. */
  setReport(user: string, agents: AgentReport): boolean {
    const ordered = Object.fromEntries(Object.entries(agents).sort(([a], [b]) => a.localeCompare(b)));
    const json = JSON.stringify(ordered);
    const changed = this.#row(user)?.report !== json;
    this.#unread.delete(user);
    this.#db
      .prepare(
        `INSERT INTO agent_state (user_id, report, reported_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET report = excluded.report, reported_at = excluded.reported_at`,
      )
      .run(user, json, new Date(this.#now()).toISOString());
    return changed;
  }

  /** The agent that answers the chat. */
  active(user: string): AgentName | null {
    const active = this.#row(user)?.active;
    return isAgentName(active) ? active : null;
  }

  /**
   * How the chat's agent came to be chosen: by the user, as the only signed-in agent when none was
   * chosen before, or by taking over from a chosen agent that was signed out. Null while none is
   * chosen; a choice stored without one of these is named in the log and says null too.
   */
  chosenBy(user: string): AgentChosenBy | null {
    const row = this.#row(user);
    if (!row || !isAgentName(row.active)) return null;
    if ((AGENT_CHOSEN_BY as readonly string[]).includes(row.chosen_by ?? '')) return row.chosen_by as AgentChosenBy;
    if (!this.#unknownChoice.has(user)) {
      this.#unknownChoice.add(user);
      console.error(`agents.chosen-by @${user}: ${row.active} is chosen, with chosen_by ${JSON.stringify(row.chosen_by)}, not one of ${AGENT_CHOSEN_BY.join(', ')}; how it was chosen reads as unknown until the next choice`);
    }
    return null;
  }

  /**
   * The agent that can answer the chat or run a routine: the active one, installed, and not known
   * to be signed out.
   */
  ready(user: string): { ok: true; agent: AgentName } | { ok: false; reason: 'no_active_agent' | 'not_signed_in'; agent: AgentName | null } {
    const agent = this.active(user);
    const state = agent ? this.agent(user, agent) : null;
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
  chooseIfOnly(user: string, options: { before?: AgentReport; alsoSignedIn?: AgentName } = {}): { from: AgentName | null; to: AgentName; takeover: boolean } | null {
    const report = this.report(user);
    const signedIn = AGENT_NAMES.filter(
      (name) => (name === options.alsoSignedIn && report[name]?.signedIn !== null) || (report[name]?.installed === true && report[name]?.signedIn === true),
    );
    if (signedIn.length !== 1) return null;
    const only = signedIn[0]!;
    const current = this.active(user);
    if (current === only) return null;
    // A chosen agent that cannot say whether it is signed in was chosen by hand, and stays.
    if (current !== null && report[current]?.installed === true && report[current]?.signedIn === null) return null;
    const takeover = current !== null && options.before?.[current]?.signedIn === true;
    this.setActive(user, only, takeover ? 'takeover' : 'only');
    return { from: current, to: only, takeover };
  }

  /** Sets the chat's agent; `by` says how it was chosen (the user's own choice unless said). */
  setActive(user: string, agent: AgentName, by: AgentChosenBy = 'user'): void {
    this.#unknownChoice.delete(user);
    this.#db
      .prepare(
        `INSERT INTO agent_state (user_id, active, chosen_by) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET active = excluded.active, chosen_by = excluded.chosen_by`,
      )
      .run(user, agent, by);
  }
}
