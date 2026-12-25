// Chat runs: the `agent-run` and `run-cancel` triggers, events to the
// hub in batches, the agent's session per conversation, and what happens after a run.
//
// Two kinds of run, one of each at a time: a builder run may change everything and is committed
// afterwards; an assistant run may change only data, the Now zone, routines and its notes in
// memory/ (each tile's chat its own, which the hub names: every other set is closed to it), is never committed, and whatever else it changed in the repository is put back
// afterwards (new files are moved to .board/stray-<run id>/, guard.ts), unless a builder run or a
// restore changed the repository at the same time, when the two cannot be told apart.
//
// Every run has a run token from the hub, and no token is ever in an agent's
// environment. The run's commands reach the hub through the runner's socket for bin/board, which
// knows the run by its CLI processes (placeRuns below). In a workspace container the CLI runs as its
// own user, and when the run ends every process of `work` (builder) or `quiet` (assistant, routine)
// is ended, so that nothing a run left behind can serve a later one. For a CLI whose
// commands run apart from its login, board-sh is its shell, and its commands run as `work` or
// `quiet`; its adapter adds the switches that keep the repo's settings out and, in an assistant
// run, its web tools off. "Check" (check.ts) uses checkRun below.
//
// A run that arrives while one of its kind is still going means that the hub has given up on the
// earlier one (five minutes of silence, a stop that did not happen, a trigger nobody answered): the
// runner stops the earlier one if it is not stopping already, and starts the new one as soon as the
// place is free, or ends it with a message when the earlier one could not be stopped in time.

import path from 'node:path';
import { briefOf } from './brief.ts';
import { AgentRun, type AgentRunTimings } from './agent-run.ts';
import { BRIDGE_DEADLINE_MS } from './agents/codex.ts';
import { activityEvent, truncate as truncateText } from './agents/common.ts';
import { CHECK_INSTRUCTIONS } from './check.ts';
import { giveInternet, impossibleSentence, internetOfTrigger, reducedNote, type InternetAsk, type InternetGiven, type InternetLevel } from './internet.ts';
import type { RunPlace } from './board-socket.ts';
import { AGENT_USER, plainExec, type Exec } from './exec.ts';
import type { Adapter, AgentName, ErrorKind, InvocationOptions, ParsedEvent, ParsedResult } from './agents/types.ts';
import { isAgentName, manualFileOf } from './agents/types.ts';
import type { Git } from './git.ts';
import { AssistantCheck, REVERTED_MAX, type CheckOutcome } from './guard.ts';
import type { HubClient, RunEvent, TriggerResult } from './hub.ts';
import type { Logger } from './log.ts';
import { RUN_TOKEN_PATTERN } from '@tilee/rules/agent-words';
import { modelNameProblem, modelNameText } from '@tilee/rules/model-names';
import { errorText } from './log.ts';
import { HUB_ID, MAX_WIDGETS, WIDGET_NAME } from './limits.ts';
import { lookOf } from '@tilee/rules/board-rules';
import { playbookOf } from '@tilee/rules/snapshot';
import type { NotesLook } from './notes-look.ts';
import { Outbox } from './outbox.ts';
import { BOARD_NOTES, notesFolder, type MemoryKept, type RunNotes } from './repo-files.ts';
import { failure, redactSaid, say, type Said, type Sentence } from './said.ts';
import type { SessionStore } from './sessions.ts';
import { attachmentLines, attachmentsOf, type Attachment, type Uploads } from './uploads.ts';

/** Builder runs: the two fixed sentences before the user's text. */
// said-ignore: PROMPT_PREFIX and ASSISTANT_PREAMBLE are what the agent is given, not sentences for a person
export const PROMPT_PREFIX =
  // said-ignore
  "This message comes from the chat on the user's board, not from a terminal. " +
  // said-ignore
  "The user sees only your final answer, so keep it short and write it in the user's language.";

/** The languages a run can be told, by the code the hub sends. */
const LANGUAGE_NAMES: Readonly<Record<string, string>> = { en: 'English', de: 'German' };

/**
 * The one line every run of a person who chose a language is given,
 * after its preamble, for every CLI: builder, assistant and routine runs alike. Null without a
 * language (the person never chose one, or the trigger carries none): then nothing is said.
 */
export function languageLine(language: unknown): string | null {
  // The table's own entries only: `in` would also take what every object inherits ("constructor").
  if (typeof language !== 'string' || !Object.hasOwn(LANGUAGE_NAMES, language)) return null;
  // said-ignore: the line for the agent
  return `The user's language is ${LANGUAGE_NAMES[language]} (${language}): answer in it, and write what you build for them in it (the words a widget shows, a routine's messages), unless they write to you in another language or ask for another.`;
}

/** Assistant runs: the fixed preamble in place of the builder's two sentences. */
export const ASSISTANT_PREAMBLE =
  // said-ignore
  "You are the user's assistant on their board, not its builder. Follow ASSISTANT.md. " +
  // said-ignore
  'Never change widget code, board.json or theme.json, and never commit. ' +
  // said-ignore
  'You may change widget data, the Now zone, routines and your notes in memory/. ' +
  // said-ignore
  "Answer briefly, in the user's language: the user sees only your final answer.";

/** At most this many keys in each list of a run's notes: more than a board can have tiles and folders. */
const NOTES_KEYS_MAX = 2 * MAX_WIDGETS;

/**
 * Whose notes a trigger gives the run: `notes`, {own, read, make, look}, each key checked before it is ever part
 * of a path. An error's text when it is anything else.
 */
export function notesOfTrigger(value: unknown): RunNotes | string {
  const { own, read, make, look } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const key = (v: unknown): v is string => typeof v === 'string' && WIDGET_NAME.test(v);
  if (own !== null && !key(own)) return `"notes" names no tile or folder: ${JSON.stringify(own)?.slice(0, 80)}`;
  const keys = (v: unknown): v is string[] => Array.isArray(v) && v.length <= NOTES_KEYS_MAX && v.every(key);
  if (read !== 'all' && !keys(read)) return '"notes" needs "read": "all" or the names of tiles';
  if (make !== undefined && !keys(make)) return '"notes" has a "make" that is no list of tiles and folders';
  if (look !== undefined && typeof look !== 'boolean') return '"notes" has a "look" that is not true or false';
  return { own, read, ...(make ? { make } : {}), ...(look ? { look } : {}) };
}

/**
 * The line that tells an assistant or routine run where its notes are. It is enough by itself: a
 * person may have changed their ASSISTANT.md, and the runner then keeps theirs.
 */
export function notesLine({ own, read, look }: RunNotes): string {
  if (look) {
    // said-ignore: the lines for the agent
    return `Your notes are in ${notesFolder(own)}/, those of the tiles' chats each in ${notesFolder('<tile>')}/ by its name. This run only looks through them: it changes, adds and deletes none, and what it changes all the same is put back. What the user should decide you suggest with bin/board notes clash, over and same.`;
  }
  // said-ignore: the lines for the agent
  const mine = `Your notes for this conversation are in ${notesFolder(own)}/ and nowhere else.`;
  if (read === 'all') {
    // said-ignore
    return `${mine} You may read the notes of the tiles' chats too, each in ${notesFolder('<tile>')}/ by its name; write there only when the user asks you to.`;
  }
  const others = read.filter((key) => key !== own).map((key) => `${notesFolder(key)}/`);
  // said-ignore
  const also = others.length ? ` You may read the notes of this folder's tiles too, where there are any: ${others.join(', ')}.` : '';
  // said-ignore
  return `${mine}${also} Other notes are closed to you. When the user misses something you should know, say that they can ask the board's chat to pass it on.`;
}

/**
 * What an assistant run must not change, relative to the workspace (folders end in "/"). Adapters
 * with a confirmed way pass it to the CLI; the check after the run covers the whole repository.
 * `offers/` is the builder's prepared copies for the library; `opencode.json`, `opencode.jsonc` and
 * `.opencode/` are OpenCode's files, which would configure it.
 */
export const PROTECTED_PATHS = ['widgets/', 'offers/', 'playbooks/', 'projects.json', 'board.json', 'theme.json', 'looks/', 'bin/', 'examples/', 'manual/', 'AGENTS.md', 'ASSISTANT.md', 'CLAUDE.md', '.gitignore', '.git/', '.board/', '.claude/', 'opencode.json', 'opencode.jsonc', '.opencode/', '.grok/', '.cursor/', '.mcp.json'] as const;

const COMMIT_SUBJECT_MAX = 72;
/** The most of a manual that goes to a CLI with `passesManual`. */
const MANUAL_MAX = 128 * 1024;
const PROMPT_MAX = 32_000;
/** The longest `ownMcp` (the hub's own MCP endpoint) the runner takes from a trigger. */
const OWN_MCP_MAX = 300;
// A model name, by the rule the hub keeps it by (rules/model-names.ts, the hub's too).
// Each part starts with a letter or digit, so it is never read as an option, and it goes as one
// argument after the CLI's own model switch.
/** A thinking level, a plain word such as `high`; the CLI decides which it accepts. */
const EFFORT_LEVEL = /^[a-z][a-z0-9_-]{0,31}$/;

/** What a builder run's commits changed: the folders of widgets and of prepared copies, the tiles whose playbook, and the looks. */
interface RunFolders {
  widgets: string[];
  offers: string[];
  playbooks: string[];
  looks: string[];
}
/** At most this many folders of each kind go with a run's end. */
const RUN_FOLDERS_MAX = 50;

/** The names of the folders under `top/` that the paths are in, those that are widget names, sorted. */
export function foldersIn(paths: readonly string[], top: 'widgets' | 'offers'): string[] {
  const names = new Set<string>();
  for (const p of paths) {
    const [first, name, rest] = p.split('/', 3);
    if (first === top && name && rest !== undefined && WIDGET_NAME.test(name)) names.add(name);
  }
  return [...names].sort().slice(0, RUN_FOLDERS_MAX);
}

/** The tiles whose playbook, `playbooks/<widget>.md`, is among the paths: written, changed or removed. */
export function playbooksIn(paths: readonly string[]): string[] {
  const names = new Set(paths.map(playbookOf).filter((name): name is string => name !== null));
  return [...names].sort().slice(0, RUN_FOLDERS_MAX);
}

/** The looks of the person's own, `looks/<name>.json`, that are among the paths. */
export function looksIn(paths: readonly string[]): string[] {
  const names = new Set(paths.map(lookOf).filter((name): name is string => name !== null));
  return [...names].sort().slice(0, RUN_FOLDERS_MAX);
}

type RunMode = 'assistant' | 'builder';
type RunOrigin = 'chat' | 'routine';

interface ChatTimings extends AgentRunTimings {
  /** Least time between two event deliveries of one run. */
  eventIntervalMs: number;
  /**
   * After this long without an event, the current activity is sent again, so that the hub, which
   * fails a run after 5 minutes without any event, does not fail one that is busy with a long command.
   */
  keepAliveMs: number;
  retryMinMs: number;
  retryMaxMs: number;
  /**
   * How long a run waits for the place of an earlier run of its kind that is being stopped: at
   * most what stopping a run takes (SIGINT and SIGTERM, each with its grace period, then SIGKILL)
   * and the work after it (the commit or the check). Defaults to twice the grace period and 30 s.
   */
  slotWaitMs?: number;
  /** How long after the CLI started its bridge must have been asked for (BRIDGE_DEADLINE_MS). */
  bridgeDeadlineMs?: number;
}

interface ChatOptions {
  dir: string;
  git: Git;
  /** Runs a git operation after any other one (restores, commits and checks never overlap). */
  withGitLock: <T>(fn: () => Promise<T>) => Promise<T>;
  hub: HubClient;
  log: Logger;
  adapters: Readonly<Record<AgentName, Adapter>>;
  /**
   * The environment agent runs start from. Whatever in it holds the workspace token is left out
   * (no agent process gets a token in its environment).
   */
  env: NodeJS.ProcessEnv;
  /** As whom the CLIs run, and how the commands of a run are ended. Without it, plainly. */
  exec?: Exec;
  /** The runner's socket for bin/board (BOARD_SOCKET). */
  socketPath?: () => string;
  sessions: SessionStore;
  timings: ChatTimings;
  /** Brings the board as it is in the workspace to the hub, and waits for that a limited time. */
  uploadBoard: () => Promise<void>;
  /** A run ended and may have moved HEAD. */
  afterRun: () => void;
  /** The folders of the projects' own commands, appended to an assistant run's search path. */
  assistantPathDirs?: () => string[];
  /** The account's time zone (an IANA name), which every run and its commands get as BOARD_TIME_ZONE. */
  timeZone?: () => string;
  /** A run of this agent said it has no login and was stopped for it. */
  needsSignIn?: (agent: AgentName) => void;
  /**
   * Replaces the value of every stored secret in what goes to the hub. An agent can read
   * the secrets file until it has its own Unix user, so an answer could quote one.
   */
  redact?: (text: string) => string;
  /** With `redact`: how much of the end of a text could be the start of a value (streamed text keeps it back). */
  startAtEnd?: (text: string) => number;
  /** Fetches and writes the files a message carries; without it, there is no file space. */
  uploads?: Uploads;
  /** Keeps the notes as they are for a run that only looks through them, and puts them back after it. */
  notesLook?: NotesLook;
}

/**
 * `{ "id", "type": "agent-run", "run", "agent", "prompt", "conversation", "newConversation", "mode",
 * "origin", "runToken", "routine", "model", "effort", "raw", "attachments", "language" }`
 */
type AgentRunTrigger = Record<string, unknown>;

/**
 * Why a run of a CLI that did not ask for its environment was stopped, with its
 * code. A version of the CLI that does not ask for it must fail loudly, not
 * run its file tools with its own rights.
 */
function notBridgedSentence(adapter: Adapter): Sentence {
  return say('run.not_bridged', { agent: adapter.label });
}

/** Why a run ended, with the code of the runner's sentence. */
type RunError = { kind: ErrorKind; message: string; messageSaid?: Said };

/** The commit message: the first line of the user's message, cut to 72 characters. */
export function commitSubject(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return line.slice(0, COMMIT_SUBJECT_MAX).trimEnd() || 'Chat message';
}

/** The CLI's message names the model, as a refusal of it does ("the selected model (opus-9)"). */
function mentions(message: string, model: string): boolean {
  return model.length >= 2 && message.toLowerCase().includes(model.toLowerCase());
}

/** Adjacent pieces of text become one event. */
export function mergeEvents(events: RunEvent[]): RunEvent[] {
  const out: RunEvent[] = [];
  for (const event of events) {
    const last = out.at(-1);
    if (event.type === 'text' && last?.type === 'text') out[out.length - 1] = { type: 'text', text: last.text + event.text };
    else out.push(event);
  }
  return out;
}

/**
 * For one run: merges a batch of events and redacts it. Streamed text is delivered in
 * batches, and a value spread over three of them would leave a piece in the middle one that no
 * redaction of that batch alone can recognise. So the end of the streamed text that could be the
 * start of a value waits for the next batch, and goes out at the latest before the next other event
 * (the run's end is one). Call it once per batch, in order.
 */
export function redactingMerge(redact: (text: string) => string, startAtEnd: (text: string) => number): (events: RunEvent[]) => RunEvent[] {
  let held = '';
  return (events) => {
    const out: RunEvent[] = [];
    for (const event of mergeEvents(events)) {
      if (event.type === 'text') {
        held += event.text;
        continue;
      }
      if (held) out.push({ type: 'text', text: redact(held) });
      held = '';
      out.push(redactEvent(event, redact));
    }
    if (held) {
      const keep = startAtEnd(held);
      const now = held.slice(0, held.length - keep);
      held = held.slice(held.length - keep);
      if (now) out.push({ type: 'text', text: redact(now) });
    }
    return out;
  };
}

/** A run event with every text in it redacted, the values of its sentences' codes too. */
function redactEvent(event: RunEvent, redact: (text: string) => string): RunEvent {
  if (event.type === 'text') return { type: 'text', text: redact(event.text) };
  if (event.type === 'activity') return { type: 'activity', label: redact(event.label), ...(event.labelSaid ? { labelSaid: redactSaid(event.labelSaid, redact) } : {}) };
  if (event.type === 'start') return event; // the runner's own words, and fixed levels
  return {
    ...event,
    text: redact(event.text),
    error: event.error ? { ...event.error, message: redact(event.error.message), ...(event.error.messageSaid ? { messageSaid: redactSaid(event.error.messageSaid, redact) } : {}) } : null,
  };
}

/** The trigger's `ownMcp`: an http(s) URL of at most OWN_MCP_MAX characters, else null (ignored). */
function ownMcpOf(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > OWN_MCP_MAX) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : null;
  } catch {
    return null;
  }
}

interface Current {
  run: string;
  agent: AgentName;
  mode: RunMode;
  origin: RunOrigin;
  /** The run's token, with which the runner passes on its commands' requests. */
  runToken: string;
  /** The process ids of the run's CLI processes, one per attempt, for placing bin/board's callers. */
  cliPids: number[];
  /** Routine runs: the routine's id, for the log. */
  routine: string | null;
  /** What the trigger asks for; null passes nothing and the CLI decides. */
  model: string | null;
  effort: string | null;
  /** The user's text is the whole prompt, without the preamble (a command such as /review). */
  raw: boolean;
  /** The user's original message text, used to verify repo names on project add. */
  userPrompt: string;
  /** The line that tells the agent the person's language, or null. */
  language: string | null;
  /** Whose notes an assistant or routine run uses; null for a builder run. */
  notes: RunNotes | null;
  /** They were opened for this run, and are not closed again yet. */
  notesOpen?: boolean;
  /** The folders of the notes that the run was only to look through and changed: they are as they were. */
  notesPutBack?: string[];
  /** Assistant runs: the check after the run, while it records the state before the run. */
  check: AssistantCheck | null;
  process: AgentRun | null;
  cancelled: boolean;
  /** Why the runner itself stopped the run (a pause, a sign-out); its end says so. */
  stopError: RunError | null;
  /** An assistant or routine run's internet as the trigger asked; null for a builder run. */
  internet: InternetAsk | null;
  /** The agent's session of this run is not kept (it belongs to a login that is gone). */
  dropSession: boolean;
  /** The files the message carries, fetched before the CLI starts. */
  attachments: Attachment[];
  /**
   * The hub's own MCP endpoint, as the trigger named it (an http(s) URL), which the run's CLI must
   * not load through the account's connectors; null when the hub has no apps with access, and in a
   * run of "Check".
   */
  ownMcp: string | null;
  /** A run of "Check" whose steps name the stand-in for the login: its line, which the CLI's home program keeps. */
  standIn?: string;
  /** A chat run's moments for the log's timing lines; a run of "Check" has none. */
  timing?: RunTiming;
  finished: Promise<void>;
}

/**
 * When a chat run's trigger was received and when it started, and which of the once-per-run
 * lines (first output, first text, first batch sent) the log has had.
 */
interface RunTiming {
  received: number;
  started: number;
  output: boolean;
  text: boolean;
  sent: boolean;
}

type Outcome = Awaited<AgentRun['done']>;

/** One run of "Check" (Chat.checkRun). */
interface CheckRunSpec {
  run: string;
  agent: AgentName;
  mode: RunMode;
  /** The whole prompt, without a preamble. */
  prompt: string;
  /** The run token the hub gave for this run of the check. */
  runToken: string;
  limitMs: number;
  /** The assistant's kind runs at the level the check's trigger names. */
  internet?: InternetAsk;
  /** The CLI's conversation of the round before, continued with the steps still open; null or absent for a new one. */
  session?: string | null;
  /** The stand-in's line, which the CLI's home program keeps (and does not remove) before this run. */
  standIn?: string;
}

export interface CheckRunResult {
  /** null when it did not start, for `reason`. */
  outcome: Outcome | null;
  reason?: string;
  /** Something stopped it: a chat run of its kind, a sign-out, the runner. */
  cancelled: boolean;
}

export class Chat {
  private readonly opts: ChatOptions;
  private readonly slots: Record<RunMode, Current | null> = { assistant: null, builder: null };
  /** A run that waits for the place of an earlier one of its kind (see the top of this file). */
  private readonly waiting: Record<RunMode, string | null> = { assistant: null, builder: null };
  private readonly recent: string[] = [];
  private stopped = false;
  /** The change to the notes that their owner is making, once it is done. */
  private notesChanged: Promise<void> = Promise.resolve();
  /** Builder runs and restores going on now. */
  private writers = 0;
  /** Changes with every start and end of a builder run or restore. */
  private epoch = 0;
  /** An assistant run's check in progress; a builder run waits for it before its agent starts. */
  private checking: Promise<unknown> = Promise.resolve();
  /** Waiting for the moment no run is going (whenIdle). */
  private idleWaiters: Array<() => void> = [];

  constructor(opts: ChatOptions) {
    this.opts = opts;
  }

  get busy(): boolean {
    return this.slots.assistant !== null || this.slots.builder !== null;
  }

  /** A builder run is going: it commits whatever is in the folder when it ends. */
  get builderGoing(): boolean {
    return this.slots.builder !== null;
  }

  /** A run of `agent` is going. */
  agentGoing(agent: AgentName): boolean {
    return this.slots.assistant?.agent === agent || this.slots.builder?.agent === agent;
  }

  /** Resolves once no run is going (at once when none is). */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /**
   * A change the user made from the page to `rel`, which is already written. The check
   * of an assistant run going now takes the new content as the state before the run, so that it is
   * neither put back nor blamed on the assistant. Call it inside the git lock.
   */
  async adoptUserEdit(rel: string): Promise<void> {
    const check = this.slots.assistant?.check;
    if (!check) return;
    try {
      await check.adopt(rel);
    } catch (error) {
      this.opts.log.warn('run.check-adopt-failed', { run: this.slots.assistant?.run, path: rel, error: errorText(error) });
    }
  }

  /** Runs `fn`, a change to the repository by something other than a chat run (a restore). */
  async asRepoWriter<T>(fn: () => Promise<T>): Promise<T> {
    this.writers += 1;
    this.epoch += 1;
    try {
      return await fn();
    } finally {
      this.writers -= 1;
      this.epoch += 1;
    }
  }

  /** The runs that are going, for the socket of bin/board. */
  placeRuns(): RunPlace[] {
    return [this.slots.builder, this.slots.assistant]
      .filter((c): c is Current => c !== null)
      .map((c) => ({ run: c.run, mode: c.mode, agent: c.agent, pids: c.cliPids, token: c.runToken, web: this.webOf(c) }));
  }

  /** The web level a run's agent has: `open` in a builder run, the level its CLI keeps in an assistant or routine run. */
  private webOf(c: Current): InternetLevel {
    if (!c.internet) return 'open';
    return giveInternet(this.opts.adapters[c.agent], c.internet.level)?.given ?? 'open';
  }

  /** The user's message for the currently active builder run, if any. */
  activeBuilderPrompt(runId?: string): string | null {
    const b = this.slots.builder;
    if (!b) return null;
    if (runId !== undefined && b.run !== runId) return null;
    return b.userPrompt;
  }

  private get slotWaitMs(): number {
    return this.opts.timings.slotWaitMs ?? 2 * this.opts.timings.graceMs + 30_000;
  }

  /**
   * `agent-run`: answered at once, accepted or not; the run reports through its events.
   * `received` is when the trigger arrived, from which the run's timing lines count.
   */
  start(trigger: AgentRunTrigger, received = Date.now()): TriggerResult {
    const prepared = this.prepare(trigger, received);
    if ('message' in prepared) return prepared;
    const { current } = prepared;
    const { run, mode } = current;
    if (this.stopped) return { ok: false, message: 'the runner is shutting down' };
    if (this.recent.includes(run)) return { ok: false, message: 'this run was already carried out' };
    const earlier = this.slots[mode];
    if (earlier && this.waiting[mode]) return { ok: false, message: `another ${mode} run is already waiting for the earlier one to stop` };
    this.remember(run);
    if (earlier) {
      this.waiting[mode] = run;
      void this.takeOver(earlier, prepared);
      return { ok: true, message: '' };
    }
    this.launch(prepared);
    return { ok: true, message: '' };
  }

  private remember(run: string): void {
    this.recent.push(run);
    if (this.recent.length > 100) this.recent.shift();
  }

  /** The trigger checked and turned into a run that has not started. */
  private prepare(trigger: AgentRunTrigger, received: number): TriggerResult | { current: Current; prompt: string; conversation: string; fresh: boolean } {
    const { run, agent, prompt, conversation, newConversation } = trigger;
    const mode = trigger.mode;
    const origin = trigger.origin ?? 'chat';
    if (typeof run !== 'string' || !HUB_ID.test(run)) return { ok: false, message: 'agent-run needs a valid "run"' };
    if (!isAgentName(agent)) return { ok: false, message: `unknown agent "${String(agent)}"` };
    // A message may carry files and no text; then the files are the message.
    const withFiles = Array.isArray(trigger.attachments) && trigger.attachments.length > 0;
    if (typeof prompt !== 'string' || (!prompt.trim() && !withFiles) || prompt.length > PROMPT_MAX) return { ok: false, message: 'agent-run needs a "prompt"' };
    if (typeof conversation !== 'string' || !HUB_ID.test(conversation)) return { ok: false, message: 'agent-run needs a valid "conversation"' };
    if (mode !== 'assistant' && mode !== 'builder') return { ok: false, message: mode === undefined ? 'agent-run needs a "mode"' : `unknown mode "${String(mode).slice(0, 40)}"` };
    if (origin !== 'chat' && origin !== 'routine') return { ok: false, message: `unknown origin "${String(origin).slice(0, 40)}"` };
    if (origin === 'routine' && mode !== 'assistant') return { ok: false, message: 'a routine runs as the assistant' };
    // Every run has a token of its own, builder runs too.
    const runToken = trigger.runToken;
    if (typeof runToken !== 'string' || !RUN_TOKEN_PATTERN.test(runToken)) return { ok: false, message: `${mode === 'assistant' ? 'an assistant' : 'a builder'} run needs a valid "runToken"` };
    // The model and the thinking level, each null for the CLI's own.
    if (!('model' in trigger) || !('effort' in trigger)) return { ok: false, message: 'agent-run needs "model" and "effort" (each null for the CLI\'s own)' };
    const model = trigger.model;
    if (model !== null) {
      const problem = typeof model === 'string' ? modelNameProblem(agent, model) : 'form';
      if (problem) return { ok: false, message: `"model" is not a valid model name for ${agent} (${modelNameText(agent, problem)}): ${JSON.stringify(model).slice(0, 80)}` };
    }
    const effort = trigger.effort;
    if (effort !== null && (typeof effort !== 'string' || !EFFORT_LEVEL.test(effort))) return { ok: false, message: `"effort" is not a valid thinking level: ${JSON.stringify(effort).slice(0, 80)}` };
    // A routine's prompt always starts with the hub's own line, never with a command.
    const raw = trigger.raw === true && origin === 'chat';
    const r = origin === 'routine' && trigger.routine && typeof trigger.routine === 'object' ? (trigger.routine as Record<string, unknown>).id : null;
    const routine = typeof r === 'string' && HUB_ID.test(r) ? r : null;
    const attachments = attachmentsOf(trigger);
    if ('error' in attachments) return { ok: false, message: `agent-run: ${attachments.error}` };
    const notes = mode === 'assistant' ? notesOfTrigger(trigger.notes) : null;
    if (typeof notes === 'string') return { ok: false, message: `agent-run: ${notes}` };
    const current: Current = {
      run, agent, mode, origin, runToken, cliPids: [], routine,
      model: model as string | null, effort: effort as string | null, raw, userPrompt: prompt, check: null, process: null, cancelled: false, stopError: null, dropSession: false, attachments,
      language: languageLine(trigger.language),
      notes,
      ownMcp: ownMcpOf(trigger.ownMcp),
      // No level, or one the runner does not know, is off; a builder run has none.
      internet: mode === 'assistant' ? internetOfTrigger(trigger) : null,
      timing: { received, started: received, output: false, text: false, sent: false },
      finished: Promise.resolve(),
    };
    // A routine run never resumes a session: every one starts fresh.
    return { current, prompt, conversation, fresh: newConversation === true || origin === 'routine' };
  }

  private launch({ current, prompt, conversation, fresh }: { current: Current; prompt: string; conversation: string; fresh: boolean }): void {
    const { run, mode } = current;
    this.slots[mode] = current;
    current.finished = this.carryOut(current, prompt, conversation, fresh)
      .catch((error: unknown) => {
        this.opts.log.error('run.failed-internally', { run, error: errorText(error) });
      })
      .then(() => (current.notesOpen ? this.closeNotes(current) : undefined))
      .finally(() => {
        if (this.slots[mode] === current) this.slots[mode] = null;
        if (!this.busy) for (const resolve of this.idleWaiters.splice(0)) resolve();
      });
  }

  /**
   * A run arrived while an earlier one of its kind is still going: the hub has given up on that
   * one. It is stopped, and the new run starts once its place is free, within the time stopping a
   * run can take; after that the new run ends at once, with a message.
   */
  private async takeOver(earlier: Current, next: { current: Current; prompt: string; conversation: string; fresh: boolean }): Promise<void> {
    const { log } = this.opts;
    const mode = next.current.mode;
    log.warn('run.superseded', { run: earlier.run, by: next.current.run, mode, stopping: earlier.cancelled || undefined });
    if (!earlier.cancelled) {
      earlier.cancelled = true;
      earlier.stopError ??= failure('cancelled', say('run.superseded'));
      void earlier.process?.cancel();
    }
    const freed = await Promise.race([earlier.finished.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), this.slotWaitMs).unref?.())]);
    if (this.waiting[mode] === next.current.run) this.waiting[mode] = null;
    if (freed && !this.slots[mode] && !this.stopped) {
      log.info('run.took-over', { run: next.current.run, from: earlier.run, mode });
      this.launch(next);
      return;
    }
    const message = this.stopped ? say('run.restarting') : say(mode === 'builder' ? 'run.earlier_not_stopped.builder' : 'run.earlier_not_stopped.assistant');
    log.warn('run.not-started', { run: next.current.run, mode, reason: this.stopped ? 'stopping' : 'the earlier run could not be stopped in time', waitedMs: this.slotWaitMs });
    this.endAtOnce(next.current.run, failure('crash', message));
  }

  /** `run-cancel`: stops the run's process group with SIGINT, SIGTERM, then SIGKILL. */
  async cancel(run: unknown): Promise<TriggerResult> {
    const current = [this.slots.assistant, this.slots.builder].find((c) => c?.run === run);
    if (current) {
      current.cancelled = true;
      this.opts.log.info('run.cancel', { run: current.run, mode: current.mode });
      await current.process?.cancel();
      return { ok: true, message: '' };
    }
    if (typeof run === 'string' && this.recent.includes(run)) return { ok: true, message: 'the run had already ended' };
    return { ok: false, message: 'no such run in this workspace' };
  }

  /**
   * An `agent-run` that is not started, because its agent is paused or its time is up.
   * The trigger is taken, and the run ends at once with `error` (kind `unavailable`).
   */
  refuse(trigger: AgentRunTrigger, error: RunError): TriggerResult {
    const { run, agent } = trigger;
    if (typeof run !== 'string' || !HUB_ID.test(run)) return { ok: false, message: 'agent-run needs a valid "run"' };
    if (this.recent.includes(run)) return { ok: false, message: 'this run was already carried out' };
    this.remember(run);
    this.opts.log.info('run.refused', { run, agent: isAgentName(agent) ? agent : undefined, reason: error.kind });
    this.endAtOnce(run, error);
    return { ok: true, message: error.message, ...(error.messageSaid ? { messageSaid: error.messageSaid } : {}) };
  }

  /** Ends a run that never started: its only event is its end. */
  private endAtOnce(run: string, error: RunError): void {
    const { log, timings } = this.opts;
    const outbox = new Outbox<RunEvent>({
      send: (events) => this.opts.hub.postRunEvents(run, events),
      batch: true,
      retryMinMs: timings.retryMinMs,
      retryMaxMs: timings.retryMaxMs,
      log,
      what: 'run.events',
      fields: { run },
    });
    outbox.push({ type: 'end', ok: false, text: '', error, commit: null });
  }

  /**
   * Stops every run of `agent` that is going (a pause, a sign-out); each ends with
   * `error`. With `dropSession` its agent session is not kept. Resolves once the agent's processes
   * have exited, not once the ends are delivered: the hub may be unreachable.
   */
  async stopAgent(agent: AgentName, error: RunError, dropSession: boolean): Promise<number> {
    const running = [this.slots.assistant, this.slots.builder].filter((c): c is Current => c !== null && c.agent === agent);
    await Promise.all(
      running.map(async (current) => {
        current.cancelled = true;
        current.stopError ??= error;
        if (dropSession) current.dropSession = true;
        this.opts.log.info('run.stop', { run: current.run, mode: current.mode, agent, reason: error.kind });
        await current.process?.cancel();
      }),
    );
    return running.length;
  }

  /** Runner shutdown: the current runs are cancelled and their ends reported, if the hub takes them soon. */
  async stop(): Promise<void> {
    this.stopped = true;
    const running = [this.slots.assistant, this.slots.builder].filter((c): c is Current => c !== null);
    await Promise.all(
      running.map(async (current) => {
        current.cancelled = true;
        await current.process?.cancel();
        await Promise.race([current.finished, new Promise((r) => setTimeout(r, 5000).unref?.())]);
      }),
    );
  }

  /**
   * The preamble, then the text. A routine's prompt arrives with its fixed line already in front
   * (the hub puts it there), so the assistant preamble and the lines after it are all the runner adds. A raw
   * message (a command such as `/review`) goes to the CLI exactly as the user wrote it,
   * so that its own commands and the user's skills work; everything else about the run stays.
   */
  private promptFor(current: Current, text: string, brief = ''): string {
    if (current.raw) return text;
    // The person's language, as one line after the preamble, when they chose one.
    const preamble = current.mode === 'builder' ? PROMPT_PREFIX : ASSISTANT_PREAMBLE;
    const lines = [preamble, current.notes ? notesLine(current.notes) : null, current.language];
    return `${lines.filter(Boolean).join('\n')}\n\n${brief ? `${brief}\n\n` : ''}${text}`;
  }

  /** What the workspace says of itself to an assistant that begins anew. Without it the agent asks for that itself. */
  private async briefFor(current: Current, env: NodeJS.ProcessEnv): Promise<string> {
    if (current.mode !== 'assistant' || current.raw || current.cancelled) return '';
    try {
      // It is no command of a CLI, which would find the image's shells first.
      return await briefOf(this.opts.dir, { ...env, PATH: this.opts.env.PATH }, this.exec.spawner('quiet'), (pid) => current.cliPids.push(pid));
    } catch (error) {
      this.opts.log.warn('run.not-briefed', { run: current.run, error: errorText(error) });
      return '';
    }
  }

  /**
   * The agent's environment: no token at all, and no hub address; bin/board reaches the
   * hub through the runner's socket, which knows the run by its processes. Both kinds learn their
   * run id and kind, which `bin/board suggest-build` needs, and in a container the kind's temporary
   * folder, which the CLI and its command user share, and the account's time zone. An assistant or
   * routine run finds the folder of its notes in BOARD_NOTES, also where no line of its prompt says it
   * (a raw message).
   */
  private envFor(current: Current, given: { level: string; sites: readonly string[] } | null = null): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...this.opts.env, BOARD_RUN: current.run, BOARD_RUN_MODE: current.mode };
    const zone = this.opts.timeZone?.();
    if (zone) env.BOARD_TIME_ZONE = zone;
    delete env.BOARD_NOTES;
    delete env.BOARD_NOTES_LOOK;
    if (current.notes) env.BOARD_NOTES = path.join(this.opts.dir, notesFolder(current.notes.own));
    if (current.notes?.look) env.BOARD_NOTES_LOOK = '1';
    const workspaceToken = this.opts.env.BOARD_TOKEN;
    if (workspaceToken) for (const [key, value] of Object.entries(env)) if (value === workspaceToken) delete env[key];
    delete env.BOARD_TOKEN;
    delete env.BOARD_HUB_URL;
    const socket = this.opts.socketPath?.();
    if (socket) env.BOARD_SOCKET = socket;
    // Nothing the CLI loads again is kept there: its service gives it Node's compile cache in its own
    // home (runner/exec/board_exec.py, COMPILE_CACHE).
    const tmp = this.exec.tmp(current.mode);
    if (tmp) env.TMPDIR = tmp;
    // What the image's managed hook for Claude Code's WebFetch decides by
    // (runner/exec/board-webfetch): the level given, `open` for a builder run.
    // Set for every run: the hook refuses every page when the level is missing.
    env.BOARD_WEB_LEVEL = given ? given.level : current.mode === 'builder' ? 'open' : 'off';
    env.BOARD_WEB_SITES = given ? given.sites.join(',') : '';
    // A CLI whose commands run apart from its login finds board-sh first, as its shell
    // and as every shell on its search path; board-sh hands each command to the kind's command user.
    const shim = this.exec.shim;
    if (shim && this.opts.adapters[current.agent].separation.commands === 'built') {
      env.PATH = [shim, ...(env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':').filter((p) => p && p !== shim)].join(':');
      env.SHELL = `${shim}/bash`;
      env.CLAUDE_CODE_SHELL = `${shim}/bash`;
      // GitHub Copilot CLI's own variable for its bash; without it, its fixed list of
      // places for bash comes before the search path.
      env.COPILOT_BASH_PATH = `${shim}/bash`;
    }
    // The folders of the projects' own commands (one small script per command, which asks the runner
    // to run it fenced, as the slot's command user) are on an assistant run's PATH, and named in BOARD_PROJECT_PATH,
    // which /etc/profile.d/board-projects.sh appends again in a login shell (a CLI's commands run as
    // `bash -l -c`, and /etc/profile sets PATH anew).
    delete env.BOARD_PROJECT_PATH;
    if (current.mode === 'assistant' && this.opts.assistantPathDirs) {
      const extra = this.opts.assistantPathDirs();
      if (extra.length > 0) {
        const cur = (env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':').filter(Boolean);
        env.PATH = [...cur, ...extra.filter((d) => !cur.includes(d))].join(':');
        env.BOARD_PROJECT_PATH = extra.join(':');
      }
    }
    return env;
  }

  /**
   * What a run's CLI gets on top of the adapter's own flags: the kind of run (an assistant
   * run's web tools are off), the other kind's temporary folder out of reach of its file tools, and
   * the repo's manual for a CLI whose switches keep the repo's instruction files out, and the hub's
   * own MCP endpoint to deny (never in a run of "Check").
   */
  private async invocationFor(current: Current, adapter: Adapter, check = false): Promise<Pick<InvocationOptions, 'mode' | 'denyRead' | 'instructions' | 'check' | 'denyMcpUrls'>> {
    const other = this.exec.tmp(current.mode === 'builder' ? 'assistant' : 'builder');
    let instructions: string | null = null;
    if (check) {
      // A check's runs get a fixed instruction and nothing from the repo.
      instructions = adapter.passesManual ? CHECK_INSTRUCTIONS : null;
    } else if (adapter.passesManual) {
      try {
        // Read as work, through no link.
        const manual = await this.opts.git.files.readFile(manualFileOf(current));
        instructions = manual?.subarray(0, MANUAL_MAX).toString('utf8').trim() || null;
      } catch {
        instructions = null; // no manual (yet), or larger than MANUAL_MAX: the run goes without it, as it would without CLAUDE.md
      }
    }
    return {
      mode: current.mode, denyRead: other ? [other] : [], instructions, ...(check ? { check: true } : {}),
      ...(current.ownMcp && !check ? { denyMcpUrls: [current.ownMcp] } : {}),
    };
  }

  /**
   * An assistant or routine run's internet as this CLI can give it: what the start
   * event says, what the adapter turns into switches, or why the run cannot start (no level of
   * the CLI is as strict as asked). Nothing for a builder run.
   */
  private internetFor(current: Current, adapter: Adapter): { given?: InternetGiven; noteSaid?: Said; invocation?: { level: InternetGiven['given']; sites: readonly string[] }; refused?: Sentence } {
    if (!current.internet) return {};
    const given = giveInternet(adapter, current.internet.level);
    if (!given) {
      this.opts.log.warn('run.internet-impossible', { run: current.run, agent: current.agent, asked: current.internet.level, levels: adapter.internetLevels.join(',') });
      return { refused: impossibleSentence(adapter, current.internet.level) };
    }
    if (given.note) this.opts.log.info('run.internet-reduced', { run: current.run, agent: current.agent, asked: given.asked, given: given.given });
    // The note's code goes beside the event's `internet`, which the hub takes as it is.
    const noteSaid = given.note ? reducedNote(adapter, given.asked, given.given).said : null;
    return { given, ...(noteSaid ? { noteSaid } : {}), invocation: { level: given.given, sites: given.given === 'sites' ? current.internet.sites : [] } };
  }

  /** The run's files, fetched and written; the lines for its message. */
  private async attach(current: Current, onEvent: (event: ParsedEvent) => void): Promise<string> {
    const count = current.attachments.length;
    onEvent(activityEvent(count === 1 ? say('activity.fetching_file') : say('activity.fetching_files', { n: count })));
    const uploads = this.opts.uploads;
    if (!uploads) return attachmentLines([], 'this workspace has no file space.', current.attachments);
    try {
      return await uploads.deliver(current.run, current.attachments, () => current.cancelled);
    } catch (error) {
      this.opts.log.error('upload.failed-internally', { run: current.run, error: errorText(error) });
      return attachmentLines([], `the runner could not fetch them (${errorText(error)}).`, current.attachments);
    }
  }

  /**
   * Only the CLI processes of this run may hand commands to its command user (work for a
   * builder run, quiet for an assistant or routine run); the commands of the other kind may not.
   */
  private nameRoots(current: Current, pids: readonly number[]): Promise<void> {
    const user = current.mode === 'builder' ? 'work' : 'quiet';
    return this.exec.setRoots(user, pids).catch((error: unknown) => {
      this.opts.log.warn('run.roots-not-named', { run: current.run, user, error: errorText(error) });
    });
  }

  /** A timing line of a chat run: ids and milliseconds only, `ms` counted from the trigger's arrival. */
  private mark(current: Current, event: string, fields: Record<string, number> = {}): void {
    if (!current.timing) return;
    this.opts.log.info(event, { run: current.run, ms: Date.now() - current.timing.received, ...fields });
  }

  /** A timing line that a run logs once, however many attempts it takes. */
  private markFirst(current: Current, moment: 'output' | 'text' | 'sent', event: string): void {
    if (!current.timing || current.timing[moment]) return;
    current.timing[moment] = true;
    this.mark(current, event);
  }

  private get exec(): Exec {
    return this.opts.exec ?? plainExec(this.opts.dir);
  }

  /**
   * When a run ends, every process of its command user ends too (work for a builder run,
   * quiet for an assistant or routine run), also one that detached itself. The runner's own git
   * calls, which run as work, wait meanwhile, so that none of them is cut off. Then the notes that
   * an assistant or routine run had open are closed again.
   */
  private async endCommands(current: Current): Promise<void> {
    const user = current.mode === 'builder' ? 'work' : 'quiet';
    await this.nameRoots(current, []);
    try {
      const ended = await (user === 'work' ? this.opts.git.exclusive(() => this.exec.endAll(user)) : this.exec.endAll(user));
      if (ended) this.opts.log.warn('run.commands-ended', { run: current.run, user, processes: ended });
    } catch (error) {
      this.opts.log.error('run.commands-not-ended', { run: current.run, user, error: errorText(error) });
    }
    if (current.notesOpen) await this.closeNotes(current);
  }

  /**
   * A file of the repo that would make the CLI start a program as its own user (GitHub
   * Copilot CLI: `.github/lsp.json`, read even in a folder it does not trust) keeps the run from
   * starting. Looked at as work, through no link; what cannot be looked at
   * counts as there.
   */
  private async repoRefusal(current: Current, adapter: Adapter): Promise<Sentence | null> {
    for (const rel of adapter.refusedRepoFiles ?? []) {
      let there = true;
      try {
        there = (await this.opts.git.files.stat(rel)).type !== 'missing';
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') there = false;
      }
      if (!there) continue;
      this.opts.log.warn('run.repo-file-refused', { run: current.run, agent: current.agent, path: rel });
      return say('run.repo_file', { file: rel, agent: adapter.label });
    }
    return null;
  }

  /**
   * A run of a kind starts only once nothing of its command user is left
   * from an earlier run. Returns the reason when something is still there, else null.
   */
  private async clearCommands(current: Current): Promise<Sentence | null> {
    const user = current.mode === 'builder' ? 'work' : 'quiet';
    try {
      const ended = await (user === 'work' ? this.opts.git.exclusive(() => this.exec.endAll(user)) : this.exec.endAll(user));
      if (ended) this.opts.log.warn('run.leftovers-ended', { run: current.run, user, processes: ended });
      return null;
    } catch (error) {
      this.opts.log.error('run.leftovers-not-ended', { run: current.run, user, error: errorText(error) });
      return say('run.processes_left', { user, error: errorText(error) });
    }
  }

  /**
   * An assistant or routine run writes its notes only into memory/ of the runner and the group
   * memory: work, which owns the repo, can rename that folder and put one of its own, which it
   * reads, in its place. Once nothing of quiet is left from before, the runner puts it right (what
   * work put there is moved aside, the runner's own folder gets its name back) or the run does not
   * start. While a builder run is going, work can do it again during this run.
   *
   * With that, the run's own notes are opened, and those it may read, and every other set is closed:
   * the kernel then refuses it to the run's commands and to its CLI's file tools alike, whatever path
   * they were told. Only one assistant or routine run goes at a time, so none has another's open.
   *
   * Before a run that only looks through the notes they are kept as they are (notes-look.ts); one whose
   * notes cannot be kept does not start, and neither does any run while an earlier one's are not back.
   */
  private async keepMemory(current: Current): Promise<Sentence | null> {
    if (!current.notes) return null;
    // Their owner is changing them on the board (betweenRuns): the run finds them as they are after it.
    await this.notesChanged;
    try {
      // Also when it fails: a part of them may be open then.
      current.notesOpen = true;
      await this.opts.notesLook?.putBack();
      this.logKept(await this.exec.keepMemory(this.opts.dir, current.notes), current.run);
      if (current.notes.look) await this.opts.notesLook?.keep();
      return null;
    } catch (error) {
      this.opts.log.error('run.memory-not-kept', { run: current.run, error: errorText(error) });
      return say('run.memory_not_kept', { error: errorText(error) });
    }
  }

  /**
   * Runs `write`, a change their owner makes to the notes (notes.ts), while no assistant or routine run
   * uses them: 'working', without running it, when one is going or waits. One at a time, and a run that
   * starts meanwhile opens its notes only once it is done.
   */
  async betweenRuns<T>(write: () => Promise<T>): Promise<T | 'working'> {
    if (this.slots.assistant || this.waiting.assistant) return 'working';
    const done = this.notesChanged.then(() => this.opts.notesLook?.putBack()).then(write);
    this.notesChanged = done.then(
      () => {},
      () => {},
    );
    return done;
  }

  /**
   * Closes every set of notes: when the run that had some open has ended, however it ended, and when
   * the runner starts. The next run closes what this could not, or does not start. What a run changed
   * that was only to look is put back first.
   */
  async closeNotes(current?: Pick<Current, 'run' | 'notesOpen' | 'notesPutBack'>): Promise<void> {
    if (current) current.notesOpen = false;
    try {
      const putBack = (await this.opts.notesLook?.putBack()) ?? [];
      if (current) current.notesPutBack = putBack;
      if (putBack.length) this.opts.log.warn('run.notes-put-back', { run: current?.run, sets: putBack.length, reason: 'the run was only to look through the notes' });
    } catch (error) {
      this.opts.log.error('run.notes-not-put-back', { run: current?.run, error: (error as { code?: string }).code ?? 'EIO', effect: 'the next run, and the next change by their owner, puts them back first' });
    }
    try {
      this.logKept(await this.exec.keepMemory(this.opts.dir, 'closed'), current?.run);
    } catch (error) {
      this.opts.log.error('run.notes-not-closed', { run: current?.run, error: errorText(error) });
    }
  }

  /** What putting memory/ and the notes in it right did, where it did anything. */
  private logKept(kept: MemoryKept | null, run: string | undefined): void {
    if (!kept) return;
    if (kept.aside || kept.restored || kept.made || kept.mode) {
      this.opts.log.warn('run.memory-put-right', {
        run, aside: kept.aside ?? undefined, restored: kept.restored ?? undefined, made: kept.made || undefined, mode: kept.mode || undefined,
        others: kept.others.join(',') || undefined, builderGoing: this.slots.builder !== null || undefined,
      });
    }
    if (kept.moved) this.opts.log.info('run.notes-moved', { run, entries: kept.moved, to: notesFolder(null) });
    if (kept.stuck.length) this.opts.log.warn('run.notes-not-moved', { run, names: kept.stuck.slice(0, 20).join(','), effect: 'tile chats do not run until the workspace\'s container is made again, which moves them' });
  }

  private async carryOut(current: Current, text: string, conversation: string, fresh: boolean): Promise<void> {
    const builder = current.mode === 'builder';
    if (!builder) return this.carryOutAssistant(current, text, conversation, fresh);
    this.writers += 1;
    this.epoch += 1;
    try {
      await this.checking; // an assistant run that just ended finishes its check first
      const headBefore = await this.opts.git.head().catch(() => null);
      await this.runAgent(current, text, conversation, fresh, async (result) => {
        const committed = await this.commitAfter(text, headBefore, current.run);
        // Before the hub hears that the run is over: a tile that the answer speaks of is there for whoever comes next.
        await this.opts.uploadBoard();
        return { ...committed, result };
      });
    } finally {
      this.writers -= 1;
      this.epoch += 1;
    }
  }

  private async carryOutAssistant(current: Current, text: string, conversation: string, fresh: boolean): Promise<void> {
    const { log, withGitLock, git } = this.opts;
    const epoch = this.epoch;
    let check: AssistantCheck | null = null;
    if (this.writers === 0) {
      try {
        // Known to the run inside the lock, so that a page edit that comes next is adopted by it.
        let took = 0;
        check = await withGitLock(async () => {
          const begun = Date.now();
          current.check = await AssistantCheck.begin(git, current.run);
          took = Date.now() - begun;
          return current.check;
        });
        this.mark(current, 'run.check-begun', { took });
      } catch (error) {
        log.warn('run.check-unavailable', { run: current.run, error: errorText(error) });
      }
    }
    await this.runAgent(current, text, conversation, fresh, async (result) => {
      let outcome: CheckOutcome | null = null;
      if (check) {
        const begun = check;
        const decided = withGitLock(async () => {
          // Decided under the git lock: a builder run that starts later waits for this check.
          try {
            if (this.writers > 0 || this.epoch !== epoch) return null;
            return await begun.finish();
          } finally {
            current.check = null;
          }
        });
        this.checking = decided.catch(() => {});
        try {
          outcome = await decided;
        } catch (error) {
          log.warn('run.check-failed', { run: current.run, error: errorText(error) });
        }
        if (outcome === null) log.info('run.check-skipped', { run: current.run, reason: 'a builder run or a restore changed the repository meanwhile; the changes cannot be told apart, so they stay' });
      } else {
        log.info('run.check-skipped', { run: current.run, reason: this.writers > 0 || this.epoch !== epoch ? 'a builder run or a restore was going when the run started' : 'the state before the run could not be recorded' });
      }
      if (outcome?.reverted.length) log.warn('run.reverted', { run: current.run, files: outcome.reverted.length, paths: outcome.reverted.slice(0, 20).join(',') });
      if (outcome?.undo) log.warn('run.undo-commit', { run: current.run, commit: outcome.undo.slice(0, 7), reason: 'the assistant committed by itself' });
      const reverted = outcome?.reverted.filter((p) => p.length <= 300).slice(0, REVERTED_MAX) ?? [];
      // Where the new files went, and which of the paths they were.
      const moved = outcome?.moved.filter((p) => p.length <= 300).slice(0, REVERTED_MAX) ?? [];
      return { commit: null, result, reverted, stray: outcome?.stray ?? null, moved };
    });
  }

  /** Starts the agent (with the retries below), streams its events, and ends with `after`'s answer. */
  private async runAgent(
    current: Current,
    text: string,
    conversation: string,
    fresh: boolean,
    after: (result: ParsedResult) => Promise<{ commit: string | null; result: ParsedResult; reverted?: string[]; stray?: string | null; moved?: string[]; folders?: RunFolders }>,
  ): Promise<void> {
    const { log, sessions, timings, dir } = this.opts;
    const adapter = this.opts.adapters[current.agent];
    const started = Date.now();
    const { redact, startAtEnd } = this.opts;
    const outbox = new Outbox<RunEvent>({
      // Merged and redacted once per delivery, before any retry of it (see redactingMerge). A
      // delivery whose text all waits for the next one sends nothing.
      send: async (events) => {
        if (!events.length) return;
        await this.opts.hub.postRunEvents(current.run, events);
        this.markFirst(current, 'sent', 'run.first-sent');
      },
      batch: true,
      minIntervalMs: timings.eventIntervalMs,
      merge: redact ? redactingMerge(redact, startAtEnd ?? (() => 0)) : mergeEvents,
      retryMinMs: timings.retryMinMs,
      retryMaxMs: timings.retryMaxMs,
      log,
      what: 'run.events',
      fields: { run: current.run },
    });
    let lastEvent = Date.now();
    let lastActivity: RunEvent = activityEvent(say('activity.working'));
    const onEvent = (event: ParsedEvent) => {
      lastEvent = Date.now();
      // An activity line goes with the code of its sentence.
      const next: RunEvent = event.type === 'text' ? { type: 'text', text: event.text } : { type: 'activity', label: event.label, ...(event.labelSaid ? { labelSaid: event.labelSaid } : {}) };
      if (next.type === 'activity') lastActivity = next;
      else this.markFirst(current, 'text', 'run.first-text');
      outbox.push(next);
    };
    const keepAlive = setInterval(() => {
      if (Date.now() - lastEvent < timings.keepAliveMs) return;
      lastEvent = Date.now();
      outbox.push(lastActivity);
    }, Math.max(50, Math.min(timings.keepAliveMs / 4, 15_000)));

    // The two conversations never share an agent session: the builder's is kept under the
    // conversation alone, the assistant's under it with a prefix.
    const key = current.mode === 'assistant' ? `assistant:${conversation}` : conversation;
    let sessionId = fresh ? null : sessions.get(key, current.agent);
    const assistant = current.mode === 'assistant';
    let protect = assistant && adapter.fileGuard ? PROTECTED_PATHS.map((p) => `${path.join(dir, p.replace(/\/$/, ''))}${p.endsWith('/') ? '/' : ''}`) : undefined;
    // A CLI without a thinking level ignores it; the log says so, once for the run.
    let effort = current.effort && adapter.efforts.length ? current.effort : null;
    // A model whose name ends in another thinking level than the one set, which the CLI would
    // refuse: the run gets the name that takes the level, where the CLI's list for this account has
    // it, as long as the level stays; the end event says so.
    const short = current.model && effort && adapter.runModel ? adapter.runModel(current.model, effort) : null;
    const modelFor = () => (short && effort ? short : current.model);
    if (current.timing) current.timing.started = Date.now();
    log.info('run.start', {
      run: current.run, agent: current.agent, mode: current.mode, origin: current.origin, routine: current.routine ?? undefined, resume: sessionId !== null,
      model: current.model ?? undefined, modelAs: short ?? undefined, effort: effort ?? undefined, raw: current.raw || undefined, attachments: current.attachments.length || undefined,
      protection: assistant ? (adapter.fileGuard ? `${adapter.label} ${adapter.fileGuard}; then the check after the run` : `the check after the run only: ${adapter.label} has no confirmed way to forbid file edits`) : undefined,
      commandsAs: this.exec.shim && adapter.separation.commands === 'built' ? (current.mode === 'builder' ? 'work' : 'quiet') : this.exec.ids ? AGENT_USER[current.agent] : undefined,
    });
    if (current.effort && !effort) log.info('run.effort-ignored', { run: current.run, agent: current.agent, effort: current.effort, reason: `${adapter.label} has no setting for a thinking level` });
    // The level this CLI gives for the one asked, never more open; the start event
    // says what the run got before any text of it.
    const net = this.internetFor(current, adapter);
    if (net.given) outbox.push({ type: 'start', internet: net.given, ...(net.noteSaid ? { noteSaid: net.noteSaid } : {}) });
    const env = this.envFor(current, net.invocation ?? null);
    const separate = await this.invocationFor(current, adapter);
    const failedAtOnce = (o: Outcome) => !current.cancelled && !o.producedOutput && o.result.error?.kind === 'crash' && timings.limitMs - (Date.now() - started) > 10_000;
    const left = () => timings.limitMs - (Date.now() - started);
    // A repo file that would make the CLI start a program as itself keeps the run from starting.
    const blocked = net.refused ?? (await this.repoRefusal(current, adapter)) ?? (await this.clearCommands(current)) ?? (await this.keepMemory(current));
    // The attached files, once nothing of the run's command user is left from an earlier run
    // and only if the run starts; their lines follow the user's text.
    const attached = !blocked && current.attachments.length ? await this.attach(current, onEvent) : '';
    const brief = !blocked && sessionId === null ? await this.briefFor(current, env) : '';
    const prompt = this.promptFor(current, attached ? (text.trim() ? `${text}\n\n${attached}` : attached) : text, brief);
    const attempt = (session: string | null, limitMs: number): Promise<Outcome> =>
      blocked
        ? Promise.resolve({ result: { ok: false, text: '', error: failure('unavailable' as const, blocked) }, sessionId: null, producedOutput: false, model: null })
        : this.once(current, adapter, prompt, session, env, { ...separate, protect, model: modelFor(), effort, ...(net.invocation ? { internet: net.invocation } : {}) }, onEvent, limitMs);

    let outcome = await attempt(sessionId, timings.limitMs);
    // A thinking level the CLI or the model does not take must not cost the answer: once more
    // without it, and the end event says so.
    let effortDropped = false;
    if (effort && failedAtOnce(outcome)) {
      log.warn('run.effort-dropped', { run: current.run, agent: current.agent, effort, reason: 'the CLI failed at once with this thinking level; retrying without it' });
      effort = null;
      effortDropped = true;
      outcome = await attempt(sessionId, left());
    }
    // A model the CLI refuses fails the run: no further retries, which could only fail
    // the same way, and would give up the conversation's session.
    const ran = modelFor();
    const refused = ran !== null && failedAtOnce(outcome) && mentions(outcome.result.error?.message ?? '', ran);
    if (refused) log.warn('run.model-refused', { run: current.run, agent: current.agent, model: ran });
    // A CLI that fails at once on the file-edit rules must not cost the answer: once more without
    // them; the check after the run still applies.
    if (!refused && protect && failedAtOnce(outcome)) {
      log.warn('run.guard-dropped', { run: current.run, agent: current.agent, reason: 'the CLI failed at once with its file-edit rules; retrying without them' });
      protect = undefined;
      outcome = await attempt(sessionId, left());
    }
    // A session that cannot be resumed (its files are gone, or it belongs to another install) fails
    // before saying anything: start once more without it, in the time that is left. The stored
    // session is given up only when the fresh start gets further.
    let keepStored = false;
    if (!refused && sessionId && failedAtOnce(outcome)) {
      log.warn('run.resume-failed', { run: current.run, agent: current.agent, retry: 'new session' });
      outcome = await attempt(null, left());
      if (failedAtOnce(outcome)) {
        keepStored = true;
        log.warn('run.resume-retry-failed', { run: current.run, agent: current.agent, kept: 'the stored session, since a new one failed the same way' });
      } else {
        sessions.forget(key, current.agent);
      }
      sessionId = null;
    }
    const effortIgnored = effortDropped && !failedAtOnce(outcome);
    const modelAs = short && effort ? short : null;
    // A routine run's session is never resumed, so it is not kept: the store does not grow with
    // every routine run. A run stopped for a sign-out keeps none either.
    if (outcome.sessionId && current.origin !== 'routine' && !keepStored && !current.dropSession) {
      try {
        sessions.set(key, current.agent, outcome.sessionId);
      } catch (error) {
        log.warn('run.session-not-saved', { run: current.run, error: errorText(error) });
      }
    }

    clearInterval(keepAlive);
    await this.endCommands(current);
    // Stopped by the runner itself: the end says why, not just "cancelled".
    if (current.stopError) outcome = { ...outcome, result: { ok: false, text: outcome.result.text, error: current.stopError } };
    const end = await after(outcome.result);
    const result = end.result;
    const reverted = [...(current.notesPutBack ?? []), ...(end.reverted ?? [])].slice(0, REVERTED_MAX);
    const extra = {
      ...(reverted.length ? { reverted } : {}),
      ...(end.stray ? { stray: end.stray } : {}),
      ...(end.stray && end.moved?.length ? { moved: end.moved } : {}),
      ...(end.folders?.widgets.length ? { widgets: end.folders.widgets } : {}),
      ...(end.folders?.offers.length ? { offers: end.folders.offers } : {}),
      ...(end.folders?.playbooks.length ? { playbooks: end.folders.playbooks } : {}),
      ...(end.folders?.looks.length ? { looks: end.folders.looks } : {}),
      ...(outcome.model ? { model: outcome.model } : {}),
      ...(effortIgnored ? { effortIgnored: true as const } : {}),
      ...(modelAs ? { modelAs } : {}),
    };
    outbox.push({ type: 'end', ok: result.ok, text: result.text, error: result.error, commit: end.commit, ...extra });
    log.info('run.end', {
      run: current.run, agent: current.agent, mode: current.mode, ok: result.ok, error: result.error?.kind, ms: Date.now() - started, commit: end.commit?.slice(0, 7),
      reverted: reverted.length || undefined, model: outcome.model ?? undefined, effortIgnored: effortIgnored || undefined, modelAs: modelAs ?? undefined,
    });
    this.opts.afterRun();
    await outbox.idle();
  }

  private async once(current: Current, adapter: Adapter, prompt: string, sessionId: string | null, env: NodeJS.ProcessEnv, invocation: InvocationOptions, onEvent: (e: ParsedEvent) => void, limitMs: number): Promise<Outcome> {
    if (current.cancelled) {
      return { result: { ok: false, text: '', error: failure('cancelled' as const, say('run.stopped')) }, sessionId: null, producedOutput: false, model: null };
    }
    // The process ids of an earlier, failed attempt are forgotten first, so
    // that an id the system gives out again is never taken for this run.
    current.cliPids = [];
    await this.nameRoots(current, []);
    const user = AGENT_USER[current.agent];
    // The CLI's home is set before every run, as its own user (Codex: its
    // configuration and environments files, written fresh; what would run a program, removed).
    // A run of "Check" keeps its stand-in for the login; every other run's
    // setting of the home removes one that a check left.
    if (adapter.homeHelper && this.exec.ids) {
      try {
        await this.exec.prepareHome(user, adapter.homeHelper, current.standIn ? { standIn: current.standIn } : undefined);
      } catch (error) {
        this.opts.log.error('run.home-not-set', { run: current.run, agent: current.agent, error: errorText(error) });
        return { result: { ok: false, text: '', error: failure('unavailable', say('run.settings_failed', { agent: adapter.label, error: truncateText(errorText(error), 300) })) }, sessionId: null, producedOutput: false, model: null };
      }
    }
    // A CLI that does its tool work in the bridge's environment must have asked
    // for it soon after it started; one that did not is stopped, and an attempt that ended before
    // the deadline without asking fails, so that a version going another way fails loudly.
    const watch = adapter.bridged && this.exec.ids ? (current.mode === 'builder' ? 'work' : 'quiet') : null;
    let deadline: NodeJS.Timeout | null = null;
    const notBridged = async (): Promise<boolean> => (watch ? (await this.exec.bridged(watch).catch(() => null)) === 0 : false);
    // What the CLI's own file tools wrote is made writable for the group, path by path as
    // the stream shows each write done, and everything once the run has ended, however it ended.
    const sharer = adapter.writeSharer && this.exec.ids ? adapter.writeSharer : null;
    let sharing: Promise<void> = Promise.resolve();
    const share = (paths: readonly string[] | null): void => {
      if (!sharer) return;
      sharing = sharing
        .then(() => this.exec.shareWrites(user, sharer, paths))
        .catch((error: unknown) => this.opts.log.warn('run.share-failed', { run: current.run, agent: current.agent, paths: paths ? paths.length : 'all', error: errorText(error) }));
    };
    if (current.timing) this.mark(current, 'run.prepared', { took: Date.now() - current.timing.started });
    const agentRun = new AgentRun({
      adapter, prompt, sessionId, cwd: this.opts.dir, env, invocation, onEvent, timings: { ...this.opts.timings, limitMs },
      spawn: this.exec.spawner(user),
      onWrites: (paths) => share(paths),
      onFirstOutput: () => this.markFirst(current, 'output', 'run.first-output'),
      onStarted: (pid) => {
        this.mark(current, 'run.spawned');
        current.cliPids.push(pid);
        this.nameRoots(current, current.cliPids);
        if (watch) {
          deadline = setTimeout(() => {
            void notBridged().then(async (missing) => {
              if (!missing || current.process !== agentRun) return;
              this.opts.log.error('run.not-bridged', { run: current.run, agent: current.agent, user: watch, afterMs: this.opts.timings.bridgeDeadlineMs ?? BRIDGE_DEADLINE_MS });
              current.cancelled = true;
              current.stopError ??= failure('crash', notBridgedSentence(adapter));
              await agentRun.cancel();
            });
          }, this.opts.timings.bridgeDeadlineMs ?? BRIDGE_DEADLINE_MS);
          deadline.unref?.();
        }
      },
    });
    current.process = agentRun;
    if (current.cancelled) void agentRun.cancel();
    const outcome = await agentRun.done;
    if (deadline) clearTimeout(deadline);
    share(null);
    await sharing;
    if (outcome.needsSignIn) {
      this.opts.log.warn('run.needs-sign-in', { run: current.run, agent: current.agent });
      this.opts.needsSignIn?.(current.agent);
    }
    if (watch && !current.stopError && outcome.producedOutput && (await notBridged())) {
      this.opts.log.error('run.not-bridged', { run: current.run, agent: current.agent, user: watch, afterMs: 'the end' });
      return { ...outcome, result: { ok: false, text: outcome.result.text, error: failure('crash', notBridgedSentence(adapter)) } };
    }
    return outcome;
  }

  /**
   * "Check" (check.ts): one short run with a fixed prompt, of the builder's or the
   * assistant's kind, with the run token the hub gave for it. It takes the place of its kind like any
   * run (so bin/board knows it, and its command user's processes end with it), but nothing of it
   * reaches the hub, no session is kept, nothing is committed, and an assistant-kind run has the
   * check after the run. A chat run that arrives meanwhile stops it, as it would stop any run.
   * The CLI's conversation of a round is not stored, but given back in the
   * outcome, so that the next round of the same check can continue it (`session`).
   */
  async checkRun(spec: CheckRunSpec): Promise<CheckRunResult> {
    const { log, git, withGitLock } = this.opts;
    const { run, mode } = spec;
    if (this.stopped) return { outcome: null, reason: 'the runner is stopping', cancelled: false };
    if (this.slots[mode] || this.waiting[mode]) return { outcome: null, reason: `a ${mode} run is going`, cancelled: false };
    let resolveFinished!: () => void;
    const current: Current = {
      run, agent: spec.agent, mode, origin: 'chat', runToken: spec.runToken, cliPids: [], routine: null,
      model: null, effort: null, raw: true, userPrompt: '', check: null, process: null, cancelled: false, stopError: null, dropSession: true, attachments: [], language: null, ownMcp: null, notes: mode === 'assistant' ? BOARD_NOTES : null,
      internet: mode === 'assistant' ? (spec.internet ?? { level: 'off', sites: [] }) : null,
      ...(spec.standIn ? { standIn: spec.standIn } : {}),
      finished: new Promise<void>((resolve) => (resolveFinished = resolve)),
    };
    this.remember(run);
    this.slots[mode] = current;
    const builder = mode === 'builder';
    if (builder) {
      this.writers += 1;
      this.epoch += 1;
    }
    try {
      if (builder) await this.checking;
      let guard: AssistantCheck | null = null;
      if (!builder && this.writers === 0) {
        guard = await withGitLock(async () => (current.check = await AssistantCheck.begin(git, run))).catch((error: unknown) => {
          log.warn('run.check-unavailable', { run, error: errorText(error) });
          return null;
        });
      }
      const adapter = this.opts.adapters[spec.agent];
      const protect = !builder && adapter.fileGuard ? PROTECTED_PATHS.map((p) => `${path.join(this.opts.dir, p.replace(/\/$/, ''))}${p.endsWith('/') ? '/' : ''}`) : undefined;
      const separate = await this.invocationFor(current, adapter, true);
      const net = this.internetFor(current, adapter);
      log.info('check.run-start', { run, agent: spec.agent, mode, internet: net.given ? net.given.given : undefined, resume: spec.session ? true : undefined });
      const blocked = net.refused ?? (await this.repoRefusal(current, adapter)) ?? (await this.clearCommands(current)) ?? (await this.keepMemory(current));
      if (blocked) return { outcome: null, reason: blocked.text, cancelled: false };
      // A round asked again continues the conversation of the round before.
      const outcome = await this.once(current, adapter, spec.prompt, spec.session ?? null, this.envFor(current, net.invocation ?? null), { ...separate, protect, ...(net.invocation ? { internet: net.invocation } : {}) }, () => {}, spec.limitMs);
      await this.endCommands(current);
      if (guard) {
        const begun = guard;
        const decided = withGitLock(async () => {
          try {
            return this.writers > 0 ? null : await begun.finish();
          } finally {
            current.check = null;
          }
        });
        this.checking = decided.catch(() => {});
        const checked = await decided.catch(() => null);
        if (checked?.reverted.length) log.warn('run.reverted', { run, files: checked.reverted.length, paths: checked.reverted.slice(0, 20).join(',') });
      }
      log.info('check.run-end', { run, agent: spec.agent, mode, ok: outcome.result.ok, error: outcome.result.error?.kind, cancelled: current.cancelled || undefined });
      return { outcome, cancelled: current.cancelled };
    } finally {
      if (builder) {
        this.writers -= 1;
        this.epoch += 1;
      }
      if (current.notesOpen) await this.closeNotes(current);
      if (this.slots[mode] === current) this.slots[mode] = null;
      resolveFinished();
      if (!this.busy) for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }

  /**
   * Commits what a builder run left uncommitted; returns HEAD when the run changed it, with the
   * widgets and prepared copies whose folders its commits changed (the hub puts the next step of a
   * copy, and the hint for a tile that changed since it was offered, under the answer), and the tiles
   * whose playbook they changed (the hub says so under the answer, for the person to read), and the
   * looks (the person tries them from there).
   */
  private commitAfter(text: string, headBefore: string | null, run: string): Promise<{ commit: string | null; folders?: RunFolders }> {
    const { git, log } = this.opts;
    return this.opts.withGitLock(async () => {
      try {
        await git.commitAll(commitSubject(text));
      } catch (error) {
        log.warn('run.commit-failed', { run, error: errorText(error) });
      }
      const head = await git.head().catch(() => null);
      if (!head || head === headBefore) return { commit: null };
      if (!headBefore) return { commit: head };
      const paths = await git.changedPaths(headBefore, head).catch((error: unknown) => {
        log.warn('run.changes-unknown', { run, error: errorText(error) });
        return [];
      });
      return { commit: head, folders: { widgets: foldersIn(paths, 'widgets'), offers: foldersIn(paths, 'offers'), playbooks: playbooksIn(paths), looks: looksIn(paths) } };
    });
  }
}
