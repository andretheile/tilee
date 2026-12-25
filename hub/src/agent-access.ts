// How long an agent is available: a record of the account per agent.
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
// being sent.

import { say, type Sentence } from './said.ts';
import type { Kind, Records } from './account-records.ts';
import {
  AGENT_SERVICES,
  AGENT_NAMES,
  type AgentAccess,
  type AgentName,
  type RunnerAccess,
  type StaySignedIn,
  type WorkspaceAgentAccess,
} from './shared/types.ts';

const HOUR_MS = 60 * 60 * 1000;

/** What the user chose for an agent, and where it stands. */
export interface AgentAccessRecord {
  agent: AgentName;
  stay: StaySignedIn;
  signedInUntil: string | null;
  /** Whether the time counts: the agent is signed in, as far as the hub knows. */
  counting: boolean;
  paused: boolean;
  pausedUntil: string | null;
}

export const AGENT_ACCESS: Kind<AgentAccessRecord> = { name: 'agent-access', id: ({ agent }) => agent };

/** Why an agent may not run now: `message` for a run or a check, `skipped` for a routine, each with its code. */
type Unavailable = { reason: 'paused' | 'time_up'; until: string | null; message: Sentence; skipped: Sentence };

export class AgentAccessHub {
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  #iso(ms: number): string {
    return new Date(ms).toISOString();
  }

  #current(own: Records, agent: AgentName): AgentAccessRecord {
    return own.get(AGENT_ACCESS, agent) ?? { agent, stay: 'always', signedInUntil: null, counting: false, paused: false, pausedUntil: null };
  }

  #change(own: Records, agent: AgentName, change: Partial<AgentAccessRecord>): void {
    own.put(AGENT_ACCESS, { ...this.#current(own, agent), ...change });
  }

  /** A pause whose end has passed is over, with no trigger. */
  #paused({ paused, pausedUntil }: AgentAccessRecord): boolean {
    return paused && (pausedUntil === null || Date.parse(pausedUntil) > this.#now());
  }

  /** What the page shows: `GET /api/agents`. */
  get(own: Records, agent: AgentName): AgentAccess {
    const row = this.#current(own, agent);
    const paused = this.#paused(row);
    return { staySignedIn: row.stay, signedInUntil: row.signedInUntil, paused, pausedUntil: paused ? row.pausedUntil : null };
  }

  /**
   * The choice and the end, as the runner acts on them (`access-set`). An end only while it counts: once
   * the agent is signed out, the runner hears "the choice, and null", so that no end of an earlier
   * sign-in is left anywhere; the page keeps its own record (get).
   */
  runnerView(own: Records, agent: AgentName): RunnerAccess {
    const row = this.#current(own, agent);
    return { staySignedIn: row.stay, signedInUntil: row.counting ? row.signedInUntil : null };
  }

  /** What the runner acts on, for every agent (`GET /api/workspace/agent-access`), from what is stored. */
  forRunner(own: Records): WorkspaceAgentAccess {
    const agents = {} as WorkspaceAgentAccess['agents'];
    for (const agent of AGENT_NAMES) {
      const row = this.#current(own, agent);
      const paused = this.#paused(row);
      agents[agent] = { ...this.runnerView(own, agent), paused, pausedUntil: paused ? row.pausedUntil : null };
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
  setStay(own: Records, agent: AgentName, stay: StaySignedIn, signedIn: boolean | null = false): RunnerAccess {
    const row = this.#current(own, agent);
    // An agent whose CLI cannot say whether it is signed in (signedIn null) is taken as signed in
    // from the moment the user chooses: the hub never learns more about it.
    const counting = row.counting || signedIn === null;
    this.#change(own, agent, { stay, signedInUntil: counting ? this.#until(stay) : row.signedInUntil, counting });
    return this.runnerView(own, agent);
  }

  /** The hub learnt that the agent is signed in: the time starts now, from the user's choice. Returns what the runner is told. */
  startCounting(own: Records, agent: AgentName): RunnerAccess {
    this.#change(own, agent, { signedInUntil: this.#until(this.#current(own, agent).stay), counting: true });
    return this.runnerView(own, agent);
  }

  isCounting(own: Records, agent: AgentName): boolean {
    return this.#current(own, agent).counting;
  }

  /**
   * The agent is signed out: nothing counts. When that happened because the time was up, its end
   * stays for the page to say so; a sign-out before it takes the limit with the login. Returns
   * whether it was counting.
   */
  stopCounting(own: Records, agent: AgentName): boolean {
    const { counting, signedInUntil } = this.#current(own, agent);
    if (!counting) return false;
    const passed = signedInUntil !== null && Date.parse(signedInUntil) <= this.#now();
    this.#change(own, agent, { counting: false, signedInUntil: passed ? signedInUntil : null });
    return true;
  }

  /** Pauses the agent for `hours`, or until resumed. Returns the end. */
  pause(own: Records, agent: AgentName, hours: number | null): string | null {
    const until = hours === null ? null : this.#iso(this.#now() + Math.round(hours * HOUR_MS));
    this.#change(own, agent, { paused: true, pausedUntil: until });
    return until;
  }

  resume(own: Records, agent: AgentName): void {
    this.#change(own, agent, { paused: false, pausedUntil: null });
  }

  /**
   * Why `agent` cannot run now, or null when it can: its time is up (whether the runner has signed it
   * out yet or not; a sign-out before the time took the end with it, see stopCounting), or it is
   * paused. A plain sign-out is not this store's: the agents report says it (not_signed_in).
   */
  unavailable(own: Records, agent: AgentName): Unavailable | null {
    const row = this.#current(own, agent);
    const label = AGENT_SERVICES[agent];
    if (row.signedInUntil !== null && Date.parse(row.signedInUntil) <= this.#now()) {
      return { reason: 'time_up', until: row.signedInUntil, message: say('access.time_up', { agent: label }), skipped: say('access.skipped_time_up', { agent: label }) };
    }
    if (this.#paused(row)) {
      return { reason: 'paused', until: row.pausedUntil, message: say('access.paused', { agent: label }), skipped: say('access.skipped_paused', { agent: label }) };
    }
    return null;
  }
}
