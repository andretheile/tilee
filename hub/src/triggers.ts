// The hub side of the runner connection. A runner holds
// `GET /api/workspace/triggers` open; while it does, the workspace is online. The hub sends
// triggers on that stream and waits up to 60 seconds for the runner's answer.
//
// While it waits, the hub keeps a record of the trigger with its type and the ids it is about, and
// nothing else: not the encrypted code of a sign-in, not a chat prompt, not a
// run token. What a trigger carries is written to the runner's stream once and then
// forgotten. The same holds for the encrypted value of a secret and the encrypted
// code of a connection: only the secret's name and the connection's id are kept; and of the
// encrypted sign-in of a mailbox: only the server's name.

import { randomUUID } from 'node:crypto';
import { WIDGET_NAME_PATTERN } from './shared/types.ts';
import type { AgentName, TriggerOutcome, Said } from './shared/types.ts';
import type { DirectTrigger, TriggerRequest, TriggerType } from './shared/triggers.ts';
import { reported, say, type Sentence } from './said.ts';
import type { Ability } from '@tilee/rules/abilities';
import type { TileFacts } from '@tilee/rules/taken';
import type { ShownScript } from '@tilee/rules/tile-script';

export type { DirectTrigger, RunNotes } from './shared/triggers.ts';

export const TRIGGER_TIMEOUT_MS = 60_000;

type Trigger = TriggerRequest & { id: string };

/** What the hub keeps of a trigger while it waits for the answer. */
export interface TriggerRecord {
  id: string;
  type: TriggerType;
  widget?: string;
  sha?: string;
  agent?: AgentName;
  login?: string;
  run?: string;
  /** board-edit: which part of the board. */
  edit?: 'layout' | 'theme' | 'page';
  /** secret-set, secret-delete: the secret's name. */
  name?: string;
  /** mail-set: the mail server's name. Never the encrypted user name and password. */
  server?: string;
  /** connect-start, connect-code, connect-cancel: the connection. */
  connect?: string;
  /** agent-check: the check. Never its run tokens. */
  check?: string;
  /** library-take, library-update: the entry, starter or idea. Never its files. */
  entry?: string;
}

type TriggerIds = Omit<TriggerRecord, 'id' | 'type'>;

/** The ids each kind of request is about, and nothing it carries: all that the hub keeps of one. */
const IDS_OF: { [T in TriggerType]: (request: Extract<TriggerRequest, { type: T }>) => TriggerIds } = {
  restore: ({ sha, widget }) => (widget === undefined ? { sha } : { sha, widget }),
  refresh: ({ widget }) => ({ widget }),
  sync: () => ({}),
  sleep: () => ({}),
  logout: ({ agent }) => ({ agent }),
  'login-start': ({ login, agent }) => ({ login, agent }),
  'login-code': ({ login }) => ({ login }),
  'login-cancel': ({ login }) => ({ login }),
  'agent-run': ({ run, agent }) => ({ run, agent }),
  'run-cancel': ({ run }) => ({ run }),
  'board-edit': (request) => ({ edit: 'layout' in request ? 'layout' : 'page' in request ? 'page' : 'theme' }),
  'access-set': ({ agent }) => ({ agent }),
  pause: ({ agent }) => ({ agent }),
  resume: ({ agent }) => ({ agent }),
  'agent-check': ({ agent, check }) => ({ agent, check }),
  'secret-set': ({ name }) => ({ name }),
  'secret-delete': ({ name }) => ({ name }),
  'mail-set': ({ server }) => ({ server }),
  'mail-test': () => ({}),
  'mail-delete': () => ({}),
  'connect-start': ({ connect, widget }) => ({ connect, widget }),
  'connect-code': ({ connect }) => ({ connect }),
  'connect-cancel': ({ connect }) => ({ connect }),
  'library-take': ({ entry }) => ({ entry }),
  'memory-tile': () => ({}),
  'script-write': (request) => ('widget' in request ? { widget: request.widget } : {}),
  'script-read': ({ widget }) => ({ widget }),
  'library-update-check': ({ widget, entry }) => ({ widget, entry }),
  'library-update': ({ widget, entry }) => ({ widget, entry }),
  'playbook-set': ({ widget }) => ({ widget }),
  'kept-verify': () => ({}),
  tiles: () => ({}),
};

function recordOf(trigger: Trigger): TriggerRecord {
  const idsOf = IDS_OF[trigger.type] as (request: TriggerRequest) => TriggerIds;
  return { id: trigger.id, type: trigger.type, ...idsOf(trigger) };
}

/**
 * Which of the ids the outcome names, and so the page hears. A run, a check and a mailbox tell the page
 * about themselves (chat.ts, checks.ts, mailboxes.ts); their ids stay in the record that those get.
 */
const IN_OUTCOME: Record<keyof TriggerIds, boolean> = { widget: true, sha: true, agent: true, login: true, edit: true, name: true, connect: true, entry: true, run: false, check: false, server: false };

/** The ids of a waiting trigger that go into its outcome. */
function idsForOutcome(record: TriggerRecord): Omit<TriggerIds, 'run' | 'check' | 'server'> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => IN_OUTCOME[key as keyof TriggerIds]));
}

interface Connection {
  send(trigger: Trigger | DirectTrigger): void;
  close(): void;
  /** What the runner said it knows when it connected (rules/abilities.ts). */
  knows?: ReadonlySet<Ability>;
}

/** Questions alone, which change nothing in the workspace: asked twice, they do no harm. */
const ONLY_ASKS: ReadonlySet<Trigger['type']> = new Set(['script-read', 'library-update-check'] as const);

interface Pending {
  user: string;
  record: TriggerRecord;
  /** The trigger itself while it is one of ONLY_ASKS; of any other, nothing is kept but its record. */
  question: Trigger | null;
  timer: NodeJS.Timeout;
  /** Who waits for the answer besides onOutcome (`POST /api/workspace/refresh/:widget?wait=1`). */
  waiters: ((settled: SettledTrigger) => void)[];
}

/** How a trigger ended, for someone who waits for it. */
interface SettledTrigger {
  outcome: TriggerOutcome;
  timedOut: boolean;
  /** library-update-check: the tile's facts, as the runner answered them. */
  tile?: TileFacts;
  /** script-read: the tile's script, as the runner answered it. */
  script?: ShownScript;
}

/** What an answer may hold beside its message: each read of the kinds of trigger that ask for it, and of no other. */
interface AnswerParts {
  /** The name a new tile got. */
  widget: string | null;
  tile: TileFacts | null;
  script: ShownScript | null;
}
const NO_PARTS: AnswerParts = { widget: null, tile: null, script: null };
/** The kinds of trigger whose tile's name the runner chooses. */
const NAMES_TILE: ReadonlySet<string> = new Set(['library-take', 'memory-tile', 'script-write']);

interface TriggerHubOptions {
  timeoutMs?: number;
  /** A trigger was answered (`timedOut` false), or not answered in time. */
  onOutcome(user: string, outcome: TriggerOutcome, record: TriggerRecord, timedOut: boolean): void;
  /** A runner connected or went away. */
  onPresence(user: string, online: boolean): void;
}

export class TriggerHub {
  readonly #connections = new Map<string, Connection>();
  readonly #pending = new Map<string, Pending>();
  readonly #options: TriggerHubOptions;
  readonly #timeoutMs: number;

  constructor(options: TriggerHubOptions) {
    this.#options = options;
    this.#timeoutMs = options.timeoutMs ?? TRIGGER_TIMEOUT_MS;
  }

  isOnline(user: string): boolean {
    return this.#connections.has(user);
  }

  /** Whether the user's connected runner said it knows `ability`; false without a runner. */
  knows(user: string, ability: Ability): boolean {
    return this.#connections.get(user)?.knows?.has(ability) ?? false;
  }

  /**
   * Registers a runner's stream. A newer connection replaces an older one (the runner
   * reconnected, and the old socket may not have noticed yet). What was asked meanwhile may have gone
   * into the dead one, so the questions that still wait are asked again. Returns the disconnect function.
   */
  connect(user: string, connection: Connection): () => void {
    const previous = this.#connections.get(user);
    this.#connections.set(user, connection);
    if (previous) previous.close();
    else this.#options.onPresence(user, true);
    for (const { user: asked, question } of this.#pending.values()) if (asked === user && question) connection.send(question);
    return () => {
      if (this.#connections.get(user) !== connection) return;
      this.#connections.delete(user);
      this.#options.onPresence(user, false);
    };
  }

  /** Ends the user's runner stream immediately (e.g. after rotating or revoking a workspace token). */
  disconnect(user: string): void {
    const connection = this.#connections.get(user);
    if (!connection) return;
    this.#connections.delete(user);
    connection.close();
    this.#options.onPresence(user, false);
  }

  /** Sends a trigger to the user's runner. Null when no runner is connected. */
  send(user: string, request: TriggerRequest): TriggerRecord | null {
    const connection = this.#connections.get(user);
    if (!connection) return null;
    const trigger = { id: randomUUID(), ...request } as Trigger;
    const record = recordOf(trigger);
    const timer = setTimeout(() => {
      this.#settle(user, record.id, false, say('trigger.timeout', { n: Math.round(this.#timeoutMs / 1000) }), true);
    }, this.#timeoutMs);
    timer.unref();
    this.#pending.set(record.id, { user, record, question: ONLY_ASKS.has(trigger.type) ? trigger : null, timer, waiters: [] });
    connection.send(trigger);
    return record;
  }

  /** Writes a direct trigger to the user's runner, keeping nothing. False when no runner is connected. */
  push(user: string, trigger: DirectTrigger): boolean {
    const connection = this.#connections.get(user);
    if (!connection) return false;
    connection.send(trigger);
    return true;
  }

  /**
   * Resolves once the trigger `id` of `user` is answered or has timed out; null when no such
   * trigger is waiting (answered already, or never sent).
   */
  settled(user: string, id: string): Promise<SettledTrigger> | null {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user) return null;
    return new Promise((resolve) => pending.waiters.push(resolve));
  }

  /**
   * The runner's answer. Only the user the trigger was sent to can answer it; anything else, and
   * an answer after the timeout, is unknown (false).
   */
  answer(user: string, id: string, ok: boolean, message: string, messageSaid: Said | null = null, parts: AnswerParts = NO_PARTS): boolean {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user) return false;
    const { type } = pending.record;
    this.#settle(user, id, ok, reported(message, messageSaid), false, {
      widget: NAMES_TILE.has(type) && parts.widget !== null && WIDGET_NAME_PATTERN.test(parts.widget) ? parts.widget : null,
      tile: type === 'library-update-check' && ok ? parts.tile : null,
      script: type === 'script-read' && ok ? parts.script : null,
    });
    return true;
  }

  /** How many runners are connected, and how many triggers wait for an answer, over every account (`hub admin load`). */
  counts(): { runners: number; waiting: number } {
    return { runners: this.#connections.size, waiting: this.#pending.size };
  }

  /** Triggers of a user that are still waiting for an answer, as kept: ids only. */
  pending(user: string): TriggerRecord[] {
    return [...this.#pending.values()].filter((p) => p.user === user).map((p) => ({ ...p.record }));
  }

  close(): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      // said-ignore: for whoever waits on the answer (bin/board refresh), never shown on a page
      for (const waiter of pending.waiters) waiter({ outcome: { id: pending.record.id, type: pending.record.type, ok: false, message: 'The hub is shutting down.' }, timedOut: true });
    }
    this.#pending.clear();
    for (const connection of [...this.#connections.values()]) connection.close();
    this.#connections.clear();
  }

  #settle(user: string, id: string, ok: boolean, message: Sentence, timedOut: boolean, { widget, tile, script }: AnswerParts = NO_PARTS): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(id);
    const { record } = pending;
    // The runner's sentence, with its code when it gave one.
    const outcome: TriggerOutcome = { id, type: record.type, ok, message: message.text, ...(message.said ? { messageSaid: message.said } : {}), ...idsForOutcome(record) };
    if (widget !== null) outcome.widget = widget;
    this.#options.onOutcome(user, outcome, record, timedOut);
    for (const waiter of pending.waiters) waiter({ outcome, timedOut, ...(tile ? { tile } : {}), ...(script ? { script } : {}) });
  }
}
