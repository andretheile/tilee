// The first visit of an account, and where its workspace is.
//
// An account made by an invitation or by registering has an onboarding record with the state
// `agent` (accounts.ts makes it with the account); an account without one counts as `done`. While
// the state is `agent`, the page shows /welcome instead of the board. The state becomes `done` when
// a guided sign-in ends well while it is `agent` (the hub then greets the person in the builder
// conversation), or when the person skips.
//
// The workspace's state comes from the account's latest `create` job of the provisioner (the option
// `setup`). An account without such a job is `none`, which reads as `ready` once the account's runner
// has connected (or used its token at all, which is how the hub knows a runner: records.lastSeen), and
// `ready` at once for a board that lives on the hub. The provisioner and the workspace records call
// `workspaceChanged` whenever a job moves on or a runner connects for the first time, which sends the
// `onboarding` event to the account and the `invitations` event to the administrators.

import type { DatabaseSync } from 'node:sqlite';
import type { AccountStore } from './accounts.ts';
import type { AgentStore } from './agents.ts';
import type { ChatHub } from './chat.ts';
import { say, type HubCode } from './said.ts';
import {
  AGENT_LABELS,
  isAgentName,
  ONBOARDING_AGENTS,
  type AgentName,
  type OnboardingResponse,
  type WorkspaceSetup,
} from './shared/types.ts';

/** The greeting's three suggestions, by their codes: WELCOME_SUGGESTIONS in English. */
const WELCOME: readonly HubCode[] = ['welcome.weather', 'welcome.todo', 'welcome.colours'];

interface OnboardingRow {
  state: string;
  agent: string | null;
  skipped: number;
  greeted: number;
  first_message_at: string | null;
  connected_at: string | null;
  created_at: string;
}

interface OnboardingOptions {
  db: DatabaseSync;
  accounts: AccountStore;
  agents: AgentStore;
  chat: ChatHub;
  /** Whether the account's runner holds its trigger stream right now. */
  online(user: string): boolean;
  /** When the account's runner was last heard from, or null when never. */
  lastSeen(user: string): string | null;
  /** The `onboarding` event, to the account's streams. */
  publish(user: string, view: OnboardingResponse): void;
  /** The `invitations` event, to every administrator's streams. */
  invitationsChanged(): void;
  /**
   * The provisioner's jobs plug in here: the workspace's state from the account's latest `create` job
   * (`queued` for queued or sent, `making` with its step, `starting`, `ready`, `failed` with the
   * fixed sentence), or null when the account has no job, which leaves `none` and `ready` to the
   * runner as below.
   */
  setup?(user: string): WorkspaceSetup | null;
  now?: () => number;
}

type OnboardingChange = 'ok' | 'done';

/** Whether `agent` can be chosen on /welcome: an agent with a guided sign-in. */
export function isOnboardingAgent(agent: unknown): agent is AgentName {
  return isAgentName(agent) && ONBOARDING_AGENTS.includes(agent);
}

export class OnboardingHub {
  readonly #options: OnboardingOptions;
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(options: OnboardingOptions) {
    this.#options = options;
    this.#db = options.db;
    this.#now = options.now ?? Date.now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  #row(user: string): OnboardingRow | null {
    const row = this.#db
      .prepare('SELECT state, agent, skipped, greeted, first_message_at, connected_at, created_at FROM onboarding WHERE user_id = ?')
      .get(user) as OnboardingRow | undefined;
    return row ?? null;
  }

  /**
   * `GET /api/onboarding`. An account without a record is done, and nothing of the first visit
   * applies to it (`first` is false, so the page opens no chat by itself).
   */
  view(user: string): OnboardingResponse {
    const row = this.#row(user);
    const workspace = this.workspace(user, row);
    if (!row) return { state: 'done', agent: null, skipped: false, first: false, workspace };
    return {
      state: row.state === 'agent' ? 'agent' : 'done',
      agent: isAgentName(row.agent) ? row.agent : null,
      skipped: row.skipped === 1,
      first: row.first_message_at === null,
      workspace,
    };
  }

  /** `GET /api/me`'s `onboarding`. */
  state(user: string): 'agent' | 'done' {
    return this.#row(user)?.state === 'agent' ? 'agent' : 'done';
  }

  /**
   * Where the account's workspace is. Without a `create` job it is `none` since the account was
   * made, and `ready` once a runner has connected; when that runner first connected is not kept, so
   * `since` is null then.
   */
  workspace(user: string, row: OnboardingRow | null = this.#row(user)): WorkspaceSetup {
    const fromJob = this.#options.setup?.(user) ?? null;
    if (fromJob) return fromJob;
    if (this.#options.online(user) || this.#options.lastSeen(user) !== null) {
      return { state: 'ready', step: null, requestedAt: null, since: null, message: null };
    }
    const account = this.#options.accounts.user(user);
    if (account?.workspaceMode === 'hub') {
      return { state: 'ready', step: null, requestedAt: null, since: null, message: null };
    }
    const since = row?.created_at ?? account?.createdAt ?? null;
    return { state: 'none', step: null, requestedAt: null, since, message: null };
  }

  /**
   * Whether a guided sign-in of the account ever ended well or its runner ever reported an agent as
   * signed in (the administrators' `agentConnected`). Kept in the onboarding record; without it,
   * the runner's last report.
   */
  agentConnected(user: string): boolean {
    if (this.#row(user)?.connected_at) return true;
    return Object.values(this.#options.agents.report(user)).some((agent) => agent?.installed === true && agent.signedIn === true);
  }

  /** Keeps the person's choice of the AI while the first visit goes on. */
  choose(user: string, agent: AgentName): OnboardingChange {
    const changed = this.#db.prepare("UPDATE onboarding SET agent = ? WHERE user_id = ? AND state = 'agent'").run(agent, user).changes > 0;
    if (!changed) return 'done';
    this.#publish(user);
    return 'ok';
  }

  /** The person goes on without an AI: done, without an agent. */
  skip(user: string): OnboardingChange {
    const changed = this.#db.prepare("UPDATE onboarding SET state = 'done', skipped = 1, agent = NULL WHERE user_id = ? AND state = 'agent'").run(user).changes > 0;
    if (!changed) return 'done';
    this.#publish(user);
    return 'ok';
  }

  /**
   * A guided sign-in of `agent` ended well. While the first visit is going, it is done, and the hub
   * greets the person once in the builder conversation with three suggestions, unless an
   * administrator switched their builder off.
   */
  signedIn(user: string, agent: AgentName): void {
    const row = this.#row(user);
    if (!row) return;
    const first = this.#connected(user, row);
    if (row.state === 'agent') {
      const ended = this.#db.prepare("UPDATE onboarding SET state = 'done', agent = ?, greeted = 1 WHERE user_id = ? AND state = 'agent'").run(agent, user).changes > 0;
      // The greeting and its suggestions with their codes: the page shows them in its language. Its
      // suggestions are builder requests, so a person without the builder gets none.
      if (ended && row.greeted === 0 && this.#options.accounts.hasBuilder(user)) this.#options.chat.notice(user, 'builder', say('welcome.greeting', { agent: AGENT_LABELS[agent] }), 'welcome', WELCOME.map((code) => say(code)));
      if (ended) this.#publish(user);
    }
    if (first) this.#options.invitationsChanged();
  }

  /** The runner reported an agent as signed in. */
  agentReported(user: string): void {
    const row = this.#row(user);
    if (row && this.#connected(user, row)) this.#options.invitationsChanged();
  }

  /** Records the first time an agent was connected; true when this was it. */
  #connected(user: string, row: OnboardingRow): boolean {
    if (row.connected_at !== null) return false;
    return this.#db.prepare('UPDATE onboarding SET connected_at = ? WHERE user_id = ? AND connected_at IS NULL').run(this.#iso(), user).changes > 0;
  }

  /** The account's first chat message: `first` ends. */
  messageSent(user: string): void {
    const changed = this.#db.prepare('UPDATE onboarding SET first_message_at = ? WHERE user_id = ? AND first_message_at IS NULL').run(this.#iso(), user).changes > 0;
    if (changed) this.#publish(user);
  }

  /**
   * The account's workspace may be somewhere else now: its runner connected for the first time, or
   * a job moved on. The account hears it, and the administrators when an invitation made
   * the account.
   */
  workspaceChanged(user: string): void {
    if (!this.#options.accounts.user(user)) return;
    this.#publish(user);
    if (this.#options.accounts.madeByInvitation(user)) this.#options.invitationsChanged();
  }

  #publish(user: string): void {
    this.#options.publish(user, this.view(user));
  }
}
