// How long an agent is available, kept per user and agent in hub.sqlite.
//
// Two controls. "Stay signed in" is the user's choice, `always` or a number of hours; the time
// counts from the moment the hub learns that the agent is signed in (the end of a guided sign-in, or
// the runner's report after a sign-in over the server's shell), and "Extend" or a new choice counts
// from the moment it is made. A pause stops the agent until it ends or the user resumes it.
//
// This store keeps the state and answers two questions: what the runner must act on
// (`forRunner`), and whether a run may start now (`unavailable`). The runner keeps the limit on its
// own clock; the hub checks the same before it starts a run. Sending the triggers is the caller's
// (agents-api.ts), because a change can be made while the workspace is offline: the runner then
// reads `forRunner` when it is back. A pause with an end is over at that time without anything
// being sent. Every method takes the user first, from the session or the workspace token.

import { say, type Sentence } from './said.ts';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_LABELS,
  AGENT_NAMES,
  STAY_SIGNED_IN,
  type AgentAccess,
  type AgentName,
  type RunnerAccess,
  type StaySignedIn,
  type WorkspaceAgentAccess,
} from './shared/types.ts';

const HOUR_MS = 60 * 60 * 1000;

interface Row {
  stay: string;
  signed_in_until: string | null;
  counting: number;
  paused: number;
  paused_until: string | null;
}

function stayOf(raw: string | undefined): StaySignedIn {
  const value = raw === 'always' ? 'always' : Number(raw);
  return (STAY_SIGNED_IN as readonly (string | number)[]).includes(value) ? (value as StaySignedIn) : 'always';
}

/**
 * Why an agent cannot run now: paused, or the time the user chose is up. `message` says so and what
 * to do, as one sentence; `skipped` is what a routine that came due records.
 */
/** Why an agent may not run now: `message` for a run or a check, `skipped` for a routine, each with its code. */
type Unavailable = { reason: 'paused' | 'time_up'; until: string | null; message: Sentence; skipped: Sentence };

export class AgentAccessStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #iso(ms: number): string {
    return new Date(ms).toISOString();
  }

  #row(user: string, agent: AgentName): Row | null {
    return (
      (this.#db.prepare('SELECT stay, signed_in_until, counting, paused, paused_until FROM agent_access WHERE user_id = ? AND agent = ?').get(user, agent) as
        | Row
        | undefined) ?? null
    );
  }

  #save(user: string, agent: AgentName, row: Row): void {
    this.#db
      .prepare(
        `INSERT INTO agent_access (user_id, agent, stay, signed_in_until, counting, paused, paused_until) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, agent) DO UPDATE SET stay = excluded.stay, signed_in_until = excluded.signed_in_until,
           counting = excluded.counting, paused = excluded.paused, paused_until = excluded.paused_until`,
      )
      .run(user, agent, row.stay, row.signed_in_until, row.counting, row.paused, row.paused_until);
  }

  #current(user: string, agent: AgentName): Row {
    return this.#row(user, agent) ?? { stay: 'always', signed_in_until: null, counting: 0, paused: 0, paused_until: null };
  }

  /** A pause whose end has passed is over, with no trigger. */
  #paused(row: Row): boolean {
    if (row.paused !== 1) return false;
    return row.paused_until === null || Date.parse(row.paused_until) > this.#now();
  }

  /** What the page shows: `GET /api/agents`. */
  get(user: string, agent: AgentName): AgentAccess {
    const row = this.#current(user, agent);
    const paused = this.#paused(row);
    return { staySignedIn: stayOf(row.stay), signedInUntil: row.signed_in_until, paused, pausedUntil: paused ? row.paused_until : null };
  }

  /**
   * The choice and the end, as the runner acts on them (`access-set`). An end only while it counts: once
   * the agent is signed out, the runner hears "the choice, and null", so that no end of an earlier
   * sign-in is left anywhere; the page keeps its own record (get).
   */
  runnerView(user: string, agent: AgentName): RunnerAccess {
    const row = this.#current(user, agent);
    return { staySignedIn: stayOf(row.stay), signedInUntil: row.counting === 1 ? row.signed_in_until : null };
  }

  /** What the runner acts on, for every agent (`GET /api/workspace/agent-access`), from what is stored. */
  forRunner(user: string): WorkspaceAgentAccess {
    const agents = {} as WorkspaceAgentAccess['agents'];
    for (const agent of AGENT_NAMES) {
      const row = this.#current(user, agent);
      const paused = this.#paused(row);
      agents[agent] = { ...this.runnerView(user, agent), paused, pausedUntil: paused ? row.paused_until : null };
    }
    return { agents };
  }

  #until(stay: StaySignedIn): string | null {
    return stay === 'always' ? null : this.#iso(this.#now() + stay * HOUR_MS);
  }

  /**
   * The user's choice, for now and later sign-ins. While the agent is signed in, the time counts from
   * now ("Extend" is the same choice again). Returns what the runner is to be told either way.
   */
  setStay(user: string, agent: AgentName, stay: StaySignedIn, signedIn: boolean | null = false): RunnerAccess {
    const row = this.#current(user, agent);
    // An agent whose CLI cannot say whether it is signed in (signedIn null) is taken as signed in
    // from the moment the user chooses: the hub never learns more about it.
    const counting = row.counting === 1 || signedIn === null;
    this.#save(user, agent, { ...row, stay: String(stay), signed_in_until: counting ? this.#until(stay) : row.signed_in_until, counting: counting ? 1 : 0 });
    return this.runnerView(user, agent);
  }

  /** The hub learnt that the agent is signed in: the time starts now, from the user's choice. Returns what the runner is told. */
  startCounting(user: string, agent: AgentName): RunnerAccess {
    const row = this.#current(user, agent);
    this.#save(user, agent, { ...row, signed_in_until: this.#until(stayOf(row.stay)), counting: 1 });
    return this.runnerView(user, agent);
  }

  isCounting(user: string, agent: AgentName): boolean {
    return this.#row(user, agent)?.counting === 1;
  }

  /**
   * The agent is signed out: nothing counts. When that happened because the time was up, its end
   * stays for the page to say so; a sign-out before it takes the limit with the login. Returns
   * whether it was counting.
   */
  stopCounting(user: string, agent: AgentName): boolean {
    const row = this.#row(user, agent);
    if (!row || row.counting !== 1) return false;
    const passed = row.signed_in_until !== null && Date.parse(row.signed_in_until) <= this.#now();
    this.#save(user, agent, { ...row, counting: 0, signed_in_until: passed ? row.signed_in_until : null });
    return true;
  }

  /** Pauses the agent for `hours`, or until resumed. Returns the end. */
  pause(user: string, agent: AgentName, hours: number | null): string | null {
    const until = hours === null ? null : this.#iso(this.#now() + Math.round(hours * HOUR_MS));
    this.#save(user, agent, { ...this.#current(user, agent), paused: 1, paused_until: until });
    return until;
  }

  resume(user: string, agent: AgentName): void {
    this.#save(user, agent, { ...this.#current(user, agent), paused: 0, paused_until: null });
  }

  /**
   * Why `agent` cannot run now, or null when it can: its time is up (whether the runner has signed it
   * out yet or not; a sign-out before the time took the end with it, see stopCounting), or it is
   * paused. A plain sign-out is not this store's: the agents report says it (not_signed_in).
   */
  unavailable(user: string, agent: AgentName): Unavailable | null {
    const row = this.#row(user, agent);
    if (!row) return null;
    const label = AGENT_LABELS[agent];
    if (row.signed_in_until !== null && Date.parse(row.signed_in_until) <= this.#now()) {
      return { reason: 'time_up', until: row.signed_in_until, message: say('access.time_up', { agent: label }), skipped: say('access.skipped_time_up', { agent: label }) };
    }
    if (this.#paused(row)) {
      return { reason: 'paused', until: row.paused_until, message: say('access.paused', { agent: label }), skipped: say('access.skipped_paused', { agent: label }) };
    }
    return null;
  }
}
