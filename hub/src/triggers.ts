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
import type { AgentName, ChatMode, EncryptedCode, InternetLevel, Language, PinnedEntry, QueryParam, RunnerAccess, RunOrigin, ThemeFile, TriggerOutcome, TriggerType, Said } from './shared/types.ts';
import { reported, say, type Sentence } from './said.ts';
import type { NoteChange } from '@tilee/rules/note-pages';
import type { TileFacts } from '@tilee/rules/taken';

export const TRIGGER_TIMEOUT_MS = 60_000;

/**
 * Whose notes a run uses: `own`, the tile's or folder's whose chat it is by its key, or null for the
 * board's; `read`, the keys of the tiles whose notes it may read besides, or all of them; and for the
 * board's chat `make`, the keys of the tiles and folders to which it can pass something on. With `look`
 * it only goes through them: the runner puts back what it changes.
 */
export interface RunNotes {
  own: string | null;
  read: 'all' | string[];
  make?: string[];
  look?: boolean;
}

type TriggerRequest =
  /** The board, or with `widget` that widget's folder only. */
  | { type: 'restore'; sha: string; widget?: string }
  | { type: 'refresh'; widget: string }
  | { type: 'sync' }
  /**
   * Get ready to sleep. The runner ends its schedules, uploads what it
   * has and answers ok, or answers not ok while it is in the middle of something.
   */
  | { type: 'sleep' }
  | { type: 'logout'; agent: AgentName }
  | { type: 'login-start'; login: string; agent: AgentName }
  | ({ type: 'login-code'; login: string } & EncryptedCode)
  | { type: 'login-cancel'; login: string }
  | {
      type: 'agent-run';
      run: string;
      agent: AgentName;
      prompt: string;
      /** The agent session to resume; each conversation (builder, assistant, a tile's chat) has its own. */
      conversation: string;
      newConversation: boolean;
      mode: ChatMode;
      origin: RunOrigin;
      /** The model and thinking level, each null for the CLI's own. */
      model: string | null;
      effort: string | null;
      /** A message that starts with "/": sent as the whole prompt, without the preamble. */
      raw?: true;
      /**
       * Every run, builder runs too: the token the agent's commands
       * use instead of the workspace token, valid until the run ends.
       */
      runToken: string;
      /**
       * Assistant and routine runs only: whose notes in the workspace the run uses, which its runner
       * opens for it; every other set is closed to it. A runner from before ignores it.
       */
      notes?: RunNotes;
      /** Routine runs only; `prompt` already starts with the routine's fixed line. */
      routine?: { id: string; title: string; quiet: boolean };
      /**
       * The files the message carried, to fetch (GET /api/workspace/uploads/:id)
       * and confirm (DELETE); only those still at the hub. Left out without any.
       */
      attachments?: { id: string; name: string; size: number; type: string }[];
      /**
       * The person's language, which the runner tells the agent; left
       * out while the person never chose one.
       */
      language?: Language;
      /**
       * With apps with access (MCP), the hub's own MCP endpoint, which the run's agent must not load
       * through its vendor account's connectors (runner/src/agents/claude.ts); left out otherwise.
       */
      ownMcp?: string;
    }
  | { type: 'run-cancel'; run: string }
  /** The page's new layout (the whole pinned list) or theme, for the runner to write and commit. */
  | { type: 'board-edit'; layout: { pinned: PinnedEntry[] } }
  | { type: 'board-edit'; theme: ThemeFile }
  /** The page's own arrangement, or null to drop it. */
  | { type: 'board-edit'; page: { pinned: PinnedEntry[] } | null }
  /**
   * The user's choice and when the runner signs the agent out (UTC); with a
   * number of hours, null means that nothing is counted now, never "always" (RunnerAccess).
   */
  | ({ type: 'access-set'; agent: AgentName } & RunnerAccess)
  /** Stop the agent now, until `until` (UTC) or, with null, until resumed. */
  | { type: 'pause'; agent: AgentName; until: string | null }
  | { type: 'resume'; agent: AgentName }
  /**
   * Run the fixed check prompts of `agent`, a builder's and an assistant's kind,
   * each with its run token, and report once to POST /api/workspace/checks/:check.
   */
  | {
      type: 'agent-check';
      agent: AgentName;
      check: string;
      runTokens: { builder: string; assistant: string };
      /** The assistant's level of internet, and the sites at `sites`. */
      internet: InternetLevel;
      sites?: string[];
      /** The addresses to be seen from outside, with a public name (or two). */
      probe?: string;
      probeRedirect?: string;
    }
  /** A value, encrypted for the runner's key; the hub keeps only the name. */
  | ({ type: 'secret-set'; name: string } & EncryptedCode)
  | { type: 'secret-delete'; name: string }
  /**
   * The mailbox: its user name and password encrypted for the runner's key with the server's name as
   * the additional data; the hub keeps the server's name only. Tried once, and forgotten.
   */
  | ({ type: 'mail-set'; server: string } & EncryptedCode)
  | { type: 'mail-test' }
  | { type: 'mail-delete' }
  /** A widget's connect script, started by the user on the page. */
  | { type: 'connect-start'; connect: string; widget: string }
  | ({ type: 'connect-code'; connect: string } & EncryptedCode)
  | { type: 'connect-cancel'; connect: string }
  /**
   * Take an entry or a starter into the workspace. The runner writes
   * `files` (never an example.json) into `widgets/<name>/` for the first free name (`name`, then
   * `-2`, `-3`, … skipping `avoid`, the names whose data the hub still keeps), places the tile with
   * `place`, commits "Add widgets/<name>/ from the library", and answers with the name it chose.
   */
  | {
      type: 'library-take';
      entry: string;
      version: number;
      title: string;
      name: string;
      avoid: string[];
      files: { path: string; content: string }[];
      place: boolean;
      /** The project of packages the entry goes with, which the hub set up in the workspace first: the runner takes the tile only when its own record has it at this lock. */
      project?: { name: string; lockSha256: string };
      /**
       * An idea of the product's gallery, on the person's yes to exactly this text on the page: the
       * runner writes it as `playbooks/<name>.md` in the take's commit, only when its form and its
       * SHA-256 hold. Never anything else's.
       */
      playbook?: { text: string; sha256: string };
    }
  /**
   * The person puts the tile of what their assistant knows on the board: the runner writes its widget.json
   * itself, under the first free name (skipping `avoid`, as a take), and answers with that name. One that
   * did not say it knows `memory` is not asked.
   */
  | { type: 'memory-tile'; avoid: string[] }
  /**
   * Before an update of a taken tile: the runner reads `widgets/<widget>/` as it is now and answers
   * with its facts (rules/taken.ts, tileFacts), when its record names `entry`. It writes nothing.
   */
  | { type: 'library-update-check'; widget: string; entry: string }
  /**
   * The person's yes to an update: the runner replaces the taken files of `widgets/<widget>/` with
   * `files` in one commit, only while its record names `entry` and its taken files' hash is `base`,
   * and leaves everything else of the folder and the board as it is.
   */
  | {
      type: 'library-update';
      widget: string;
      entry: string;
      version: number;
      base: string;
      files: { path: string; content: string }[];
      /** As a take's: the project the runner's own record must have at this lock. */
      project?: { name: string; lockSha256: string };
      /**
       * An idea of the product's gallery whose instructions for the assistant the update changes: the
       * text the person said yes to, written as `playbooks/<widget>.md`, or null, which takes the file
       * out; in the update's commit, and only while that file is still the one shown (`playbookBase`,
       * its SHA-256, null for none). Left out, the file stays as it is.
       */
      playbook?: { text: string; sha256: string } | null;
      playbookBase?: string | null;
    }
  /**
   * The person switched a tile's instructions for the assistant off or on: the runner removes
   * `playbooks/<widget>.md`, or writes exactly `text` there (only when its form and its SHA-256 hold),
   * in one commit. The hub keeps only the tile's name while it waits, never the text.
   */
  | { type: 'playbook-set'; widget: string; on: false }
  | { type: 'playbook-set'; widget: string; on: true; text: string; sha256: string }
  /** The person asks for the checksums of the kept originals again (none named: all). */
  | { type: 'kept-verify'; refs?: string[] }
  /** A connector's tiles, or their addresses, changed: it asks for them again (GET /api/connector/tiles). */
  | { type: 'tiles' };
type Trigger = TriggerRequest & { id: string };

/**
 * Triggers whose `id` is the id of what they are about (a query, a
 * look at the database, a job). They are answered on their own paths (db-answers, jobs events),
 * never with a trigger result, so the hub keeps no record of them here: the part of the hub that
 * sends one keeps what it needs, and no longer than it waits.
 */
export type DirectTrigger =
  | { type: 'db-query'; id: string; sql: string; params: QueryParam[]; limits: { ms: number; rows: number; bytes: number } }
  | { type: 'db-info'; id: string }
  /** `digest`: of the definition the user was shown (jobs.ts, jobDigest). `input`: the answer to its question, only for a job that asks. */
  | { type: 'job-start'; id: string; widget: string; job: string; digest: string; input?: string }
  | { type: 'job-stop'; id: string }
  /**
   * A publish of a source, checked by the hub, for the runner to fetch
   * (GET /api/workspace/publish/:id), take as one commit and answer on its own path
   * (POST /api/workspace/publish/:id/done). `id` is the publish's.
   */
  | { type: 'publish'; id: string; kind: 'widget' | 'site'; name: string; source: string; version: string; place: boolean }
  /**
   * The person's list for the assistant (sent at every connection and
   * after every change; the runner reports what holds with PUT /api/workspace/assistant-grants), and
   * the question what a table is (answered on POST /api/workspace/assistant-answers/:id).
   */
  | { type: 'db-assistant-grants'; id: string; version: number; grants: Array<{ table: string; oid: number; privileges: Array<'insert' | 'update' | 'delete'>; shape: string }> }
  | { type: 'db-assistant-table'; id: string; table: string }
  /** A page of the kept originals, and the person's removal of some (answered on POST /api/workspace/kept-answers/:id). */
  | { type: 'kept-list'; id: string; offset: number; limit: number }
  | { type: 'kept-remove'; id: string; refs: string[] }
  /**
   * The person looks at one set of their assistants' notes, or changes something there; `set` is the
   * key of the tile or folder whose chat it belongs to, null the board's (answered on
   * POST /api/workspace/notes-answers/:id). `check`: with what only the person can decide about them,
   * where what one of the tiles in `theirs` said, which others may change, is somebody else's; a runner
   * from before that leaves it out of its answer.
   */
  | { type: 'notes-list'; id: string; set: string | null; check: true; tiles: true; theirs: string[] }
  | { type: 'notes-page'; id: string; set: string | null; path: string }
  /** One page, or those that hold any of `entries`, as somebody else could be shown them (entry-shares.ts). */
  | { type: 'notes-entries'; id: string; set: string | null; path?: string; entries?: string[] }
  /** `shown`: what is shown of this set to anybody; the answer says what it was before the change, and is after it. */
  | { type: 'notes-change'; id: string; set: string | null; change: NoteChange; shown?: string[] }
  /**
   * The person agreed to a project's request; the request's own
   * row, answered on POST /api/workspace/projects/requests/:id/done. `id` is the request's.
   */
  | { type: 'project-apply'; source: 'repository'; id: string; kind: 'add' | 'update'; name: string; url: string; commit: string; fromCommit: string | null; hosts: string[]; fetchSecret: { name: string; host: string } | null; purpose: string }
  | { type: 'project-apply'; source: 'packages'; id: string; kind: 'add' | 'update'; name: string; package: string; lock: string; lockSha256: string; fromLockSha256: string | null; hosts: string[]; purpose: string }
  /** The person removed a project; the runner empties its folder. Answered nowhere. */
  | { type: 'project-remove'; id: string; name: string }
  /**
   * The values the person set for each project's settings (project-settings.ts), with a version that
   * goes up with every change: sent at every connection and after every change, the whole list each
   * time. The runner keeps it in its state folder and answers nowhere.
   */
  | { type: 'project-settings'; id: string; version: number; projects: Array<{ name: string; values: Record<string, string> }> }
  /**
   * The board's files at the newest commit, for the person's download;
   * answered with the files on PUT /api/workspace/export/:id. `id` is what the hub waits for.
   */
  | { type: 'export'; id: string }
  /**
   * A file for a tile's own reader (intakes-api.ts): one the hub holds, which the runner fetches as a
   * chat's attachment, or one that is in the file space already; answered on POST
   * /api/workspace/intakes/:id. `name`: what its script is told the file is called.
   */
  | ({ type: 'intake'; id: string; widget: string; name: string } & ({ upload: { id: string; name: string; size: number; type: string } } | { file: string }));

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

/** The ids a trigger is about, and nothing it carries. */
function recordOf(trigger: Trigger): TriggerRecord {
  const record: TriggerRecord = { id: trigger.id, type: trigger.type };
  switch (trigger.type) {
    case 'restore':
      record.sha = trigger.sha;
      if (trigger.widget !== undefined) record.widget = trigger.widget;
      break;
    case 'refresh':
      record.widget = trigger.widget;
      break;
    case 'logout':
    case 'access-set':
    case 'pause':
    case 'resume':
      record.agent = trigger.agent;
      break;
    case 'agent-check':
      record.agent = trigger.agent;
      record.check = trigger.check;
      break;
    case 'login-start':
      record.login = trigger.login;
      record.agent = trigger.agent;
      break;
    case 'login-code':
    case 'login-cancel':
      record.login = trigger.login;
      break;
    case 'agent-run':
      record.run = trigger.run;
      record.agent = trigger.agent;
      break;
    case 'run-cancel':
      record.run = trigger.run;
      break;
    case 'board-edit':
      record.edit = 'layout' in trigger ? 'layout' : 'page' in trigger ? 'page' : 'theme';
      break;
    case 'secret-set':
    case 'secret-delete':
      record.name = trigger.name;
      break;
    case 'mail-set':
      record.server = trigger.server;
      break;
    case 'connect-start':
      record.connect = trigger.connect;
      record.widget = trigger.widget;
      break;
    case 'connect-code':
    case 'connect-cancel':
      record.connect = trigger.connect;
      break;
    case 'library-take':
      record.entry = trigger.entry;
      break;
    case 'library-update-check':
    case 'library-update':
      record.widget = trigger.widget;
      record.entry = trigger.entry;
      break;
    case 'playbook-set':
      record.widget = trigger.widget;
      break;
    case 'sync':
    case 'sleep':
    case 'mail-test':
    case 'mail-delete':
    case 'kept-verify':
    case 'memory-tile':
    case 'tiles':
      break;
  }
  return record;
}

interface Connection {
  send(trigger: Trigger): void;
  close(): void;
  /** What the runner said it knows when it connected (`x-board-knows`), such as `folders`. */
  knows?: ReadonlySet<string>;
}

interface Pending {
  user: string;
  record: TriggerRecord;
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
}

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
  knows(user: string, ability: string): boolean {
    return this.#connections.get(user)?.knows?.has(ability) ?? false;
  }

  /**
   * Registers a runner's stream. A newer connection replaces an older one (the runner
   * reconnected, and the old socket may not have noticed yet). Returns the disconnect function.
   */
  connect(user: string, connection: Connection): () => void {
    const previous = this.#connections.get(user);
    this.#connections.set(user, connection);
    if (previous) previous.close();
    else this.#options.onPresence(user, true);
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
    this.#pending.set(record.id, { user, record, timer, waiters: [] });
    connection.send(trigger);
    return record;
  }

  /** Writes a direct trigger to the user's runner, keeping nothing. False when no runner is connected. */
  push(user: string, trigger: DirectTrigger): boolean {
    const connection = this.#connections.get(user);
    if (!connection) return false;
    connection.send(trigger as unknown as Trigger);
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
  answer(user: string, id: string, ok: boolean, message: string, messageSaid: Said | null = null, widget: string | null = null, tile: TileFacts | null = null): boolean {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user) return false;
    // The name a take chose: only for a take, and only a widget's name.
    const chosen = (pending.record.type === 'library-take' || pending.record.type === 'memory-tile') && widget !== null && WIDGET_NAME_PATTERN.test(widget) ? widget : null;
    // A tile's facts: only for the check before an update.
    const facts = pending.record.type === 'library-update-check' && ok ? tile : null;
    this.#settle(user, id, ok, reported(message, messageSaid), false, chosen, facts);
    return true;
  }

  /** Triggers of a user that are still waiting for an answer, as kept: ids only. */
  /** How many runners are connected, and how many triggers wait for an answer, over every account (`hub admin load`). */
  counts(): { runners: number; waiting: number } {
    return { runners: this.#connections.size, waiting: this.#pending.size };
  }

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

  #settle(user: string, id: string, ok: boolean, message: Sentence, timedOut: boolean, chosen: string | null = null, tile: TileFacts | null = null): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(id);
    const { record } = pending;
    // The runner's sentence, with its code when it gave one.
    const outcome: TriggerOutcome = { id, type: record.type, ok, message: message.text, ...(message.said ? { messageSaid: message.said } : {}) };
    if (record.widget !== undefined) outcome.widget = record.widget;
    if (record.sha !== undefined) outcome.sha = record.sha;
    if (record.agent !== undefined) outcome.agent = record.agent;
    if (record.login !== undefined) outcome.login = record.login;
    if (record.edit !== undefined) outcome.edit = record.edit;
    if (record.name !== undefined) outcome.name = record.name;
    if (record.connect !== undefined) outcome.connect = record.connect;
    if (record.entry !== undefined) outcome.entry = record.entry;
    if (chosen !== null) outcome.widget = chosen;
    this.#options.onOutcome(user, outcome, record, timedOut);
    for (const waiter of pending.waiters) waiter({ outcome, timedOut, ...(tile ? { tile } : {}) });
  }
}
