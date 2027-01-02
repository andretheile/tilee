// A stand-in for the workspace runner, for the end-to-end tests
// only. It keeps a tiny in-memory "repository" instead of git: a working folder (the draft) and a
// list of commits. It uploads snapshots and the history with its workspace token, holds the
// trigger stream open, and answers triggers the way the real runner should: restore and refresh,
// and for agents, sign-ins and chat runs it plays scripts the tests give it. A pasted sign-in code
// is decrypted here with node:crypto, as the real runner does, so a test can compare it with what
// was typed into the page. In a run a script acts as the agent's commands would, with the run's own
// token, never with the workspace token: the real runner answers
// `bin/board` in a run with that run's token. The assistant writes data and the Now zone and
// suggests builds; the builder also writes shared widgets, asks for refreshes and proposes routines.
// The runner's own calls (snapshots, history, reports, run events, trigger answers) use the
// workspace token, as the real runner's do.
//
// It keeps secrets in memory, made with a key pair of
// its own that it reports with the names, and decrypts a value the page sent with node:crypto, so a
// test can compare it with what was typed; it reports `"protected": true` unless told otherwise, as
// a runner with separate users does. It plays a widget's connect script from a script
// the test gives it, and decrypts what the user pasted as the real runner does.
//
// Workspaces that sleep: it answers the trigger `sleep` with yes (or no, when a
// test says so), and fallAsleep() and wake() play what a stopped and a started container's runner
// does: its trigger stream ends, and at the start it connects again with the same token and reports
// its agents again.
//
// The library: it takes an entry or a starter of the library from the
// `library-take` trigger as the real runner does (the first free name, the folder, the tile, the
// commit "Add widgets/<name>/ from the library", the answer with the name it chose), and uploads a prepared
// offer (`offers/<widget>/` of the latest commit) with prepareOffer, so that the page's tests can take
// and offer in the browser without a real runner.

import { createHash, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { FakeNotes } from './fake-notes.ts';
import { openSealed, readTriggers } from './triggers.ts';
import { takenHash, tileFacts, type TileFacts } from '../api/support/files.ts';
import type { TileScript } from '../../shell/src/rules/tile-script.ts';
import type { ShownScript } from '../../shell/src/server/api.ts';
import { WIDGET_NAME_PATTERN, type PinnedTile } from '../../shell/src/rules/board-rules.ts';
import { tileKind } from '../../shell/src/rules/tile-kinds.ts';
import { MEMORY_TILE, memoryManifest, scriptFiles, scriptOf, TAKE_FILE } from './tiles.ts';

export type Files = Record<string, string>;

/** An entry of board.json's `pinned`: a tile (`widget`), or a folder of tiles (`folder` and `subTiles`). */
export type PinnedEntry = { widget?: string; folder?: string; groupTitle?: string; cover?: string; x: number; y: number; w: number; h: number; phone?: number; collapsed?: boolean; subTiles?: PinnedTile[] };

interface FakeCommit {
  sha: string;
  message: string;
  at: string;
  author: string;
  files: Files;
}

export interface Trigger {
  id: string;
  type:
    | 'restore'
    | 'refresh'
    | 'sync'
    | 'logout'
    | 'login-start'
    | 'login-code'
    | 'login-cancel'
    | 'agent-run'
    | 'run-cancel'
    | 'board-edit'
    | 'access-set'
    | 'pause'
    | 'resume'
    | 'secret-set'
    | 'secret-delete'
    // The mailbox: its sealed sign-in, a try, and forgetting it.
    | 'mail-set'
    | 'mail-test'
    | 'mail-delete'
    | 'connect-start'
    | 'connect-code'
    | 'connect-cancel'
    | 'agent-check'
    | 'program-install'
    | 'program-remove'
    | 'db-query'
    | 'db-info'
    | 'job-start'
    | 'job-stop'
    | 'library-take'
    | 'memory-tile'
    // A script of the person's own, written or read.
    | 'script-write'
    | 'script-read'
    | 'library-update-check'
    // The page of a changed tile together with its newer version, and both of them for the builder.
    | 'library-update-page'
    | 'library-update-merge'
    | 'library-update'
    | 'sleep'
    | 'publish'
    // A page of the kept originals, the person's list for the assistant, and what a table is.
    | 'kept-list'
    | 'db-assistant-grants'
    | 'db-assistant-table'
    // The board's files for the person's download.
    | 'export'
    // A file that a tile's own reader reads.
    | 'intake'
    // An action of a tile.
    | 'action-run'
    // A tile's instructions for the assistant, switched off or on again.
    | 'playbook-set'
    // The person looks at their assistants' notes, or changes something there.
    | 'notes-list'
    | 'notes-page'
    | 'notes-change';
  /** `refresh`: what was sent to the tile's push address, as JSON. */
  sent?: string;
  /** `playbook-set`: on or off, and for on the text and its SHA-256. */
  on?: boolean;
  /**
   * `library-take`: the idea's instructions for the assistant with the person's yes, written as
   * `playbooks/<name>.md`; `library-update`: the same, or null to take the file out, only while it
   * is still `playbookBase` (its SHA-256, null for none).
   */
  playbook?: { text: string; sha256: string } | null;
  playbookBase?: string | null;
  text?: string;
  sha256?: string;
  /** `script-write`: the person's own script; with `widget` and `base` in place of the one of that tile. */
  script?: TileScript;
  /**
   * `library-take`: the entry or starter, its version and title, the
   * name the copy should get (the runner takes the first free one, skipping `avoid`), its files
   * (never example.json) and whether to place its tile.
   */
  entry?: string;
  /** `library-take`, `library-update`: the entry's version; `publish`: the source's word. */
  version?: number | string;
  /** `library-update`, `script-write`: the hash of the tile's taken files the dialog showed. */
  base?: string;
  /** `library-update`: the hash of the tile with the person's changes and the new version's, when it is to become that. */
  merged?: string;
  /** `publish`: a widget or a site, and the source that published it. */
  kind?: 'widget' | 'site';
  source?: string;
  title?: string;
  avoid?: string[];
  files?: { path: string; content: string }[];
  place?: boolean;
  /** `library-take`: the project of packages the entry goes with, by its name and its lock's sha256. */
  project?: { name: string; lockSha256: string } | null;
  /** `db-query`: the query's SQL, its checked parameters, and what the runner may use. */
  sql?: string;
  params?: (string | number | boolean | null)[];
  limits?: { ms: number; rows: number; bytes: number };
  /** `job-start`: which job of which widget; `id` is the job's. */
  job?: string;
  /** `action-run`: which action of which widget, what the tile gave it, what the person agreed to, and how long it may take. */
  action?: string;
  input?: unknown;
  agreed?: { hosts: string[]; secrets: string[]; actions: Record<string, boolean> };
  ms?: number;
  /** `agent-check`: the check, and the run tokens of its two runs. */
  check?: string;
  runTokens?: { builder: string; assistant: string };
  /** `secret-set`, `secret-delete`: the secret's name; `library-take`: the name the copy should get. */
  name?: string;
  /** `intake`: the file, as the hub holds it, or where the workspace has it already. */
  upload?: { id: string; name: string; size: number; type: string };
  file?: string;
  /** `mail-set`: the mail server's name, the additional data of the sealed user name and password. */
  server?: string;
  /** `connect-start`, `connect-code`, `connect-cancel`: the connection. */
  connect?: string;
  /**
   * `access-set`: the user's choice and when the runner signs the agent out.
   * "always" with null is no limit; a number with null means nothing is counted now.
   */
  staySignedIn?: 'always' | 1 | 4 | 12 | 24;
  signedInUntil?: string | null;
  /** `pause`: until when, null until resumed. */
  until?: string | null;
  sha?: string;
  widget?: string;
  agent?: string;
  login?: string;
  run?: string;
  prompt?: string;
  conversation?: string;
  newConversation?: boolean;
  /** `agent-run`: which conversation, what started it, and its run token (every run has one). */
  mode?: 'assistant' | 'builder';
  origin?: 'chat' | 'routine';
  runToken?: string;
  /** `agent-run` with the server's AI: the model that it asks at the hub, with the key of the run. */
  servedModel?: { name: string; key: string };
  routine?: { id: string; title: string; quiet: boolean };
  /** `agent-run`: the files the message carried, to fetch and confirm. */
  attachments?: { id: string; name: string; size: number; type: string }[];
  /** `agent-run`: the model and thinking level, and whether the text goes to the CLI as it is. */
  model?: string | null;
  effort?: string | null;
  raw?: boolean;
  /**
   * `agent-run` of an assistant or routine run, and `agent-check`: how much
   * internet the run has, and the sites at `sites`. A builder run carries neither.
   */
  internet?: InternetLevel;
  sites?: string[];
  /**
   * `agent-check`: the one-time addresses that can be seen
   * from outside, with a hub that has a public name (and a second one for the redirect).
   */
  probe?: string;
  probeRedirect?: string;
  /** `board-edit`: the new pinned list, or the new theme. */
  layout?: { pinned: PinnedEntry[] };
  theme?: Record<string, unknown>;
  /** A look of the person's own: the text of its file, or null when it goes; `wear`: the board's theme from now on, with it. */
  look?: { name: string; text: string | null; wear?: Record<string, unknown> };
  /** `board-edit`: the page's own arrangement, or null to drop it. */
  page?: { pinned: { widget: string; x: number; y: number; w: number; h: number }[] } | null;
  ephemeralKey?: { kty: string; crv: string; x: string; y: string };
  iv?: string;
  ciphertext?: string;
}

/** The code of a sentence and its values. */
export interface Said {
  code: string;
  values?: Record<string, string | number | Said>;
}

/** A changed tile together with its newer version, as a workspace tells of it. */
export interface Merge {
  /** Its files; null while something of it is open. */
  files: { path: string; content: string }[] | null;
  byBuilder: boolean;
  /** The files that both changed at the same place. */
  both: string[];
  /** Nobody knows how the tile was when it was taken. */
  unknown: boolean;
  /** The builder has both versions. */
  laidOut: boolean;
}

export interface AgentState {
  installed: boolean;
  version: string | null;
  signedIn: boolean | null;
  method: 'subscription' | 'api-key' | null;
  expiresAt: string | null;
  detail: string;
  /** The code of `detail`. */
  detailSaid?: Said;
  /** The levels of internet this CLI can give here. Left out, the fake runner reports all four. */
  internetLevels?: InternetLevel[];
  /** The number of the way the runner runs this CLI. Left out, the fake runner reports 1. */
  separationRev?: number;
  /** The models the CLI listed for its account. Left out, the fake runner reports none. */
  models?: string[];
  /** Where its program is left to the person: whether that is there, and what it takes. */
  program?: { stands: 'absent' | 'comes' | 'here' | 'failed'; percent: number | null; downloadMegabytes: number; diskMegabytes: number };
}

type LoginStep =
  | { step: 'link'; url: string; userCode: string | null }
  | { step: 'need-code'; publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string } }
  | { step: 'done'; ok: boolean; message: string; messageSaid?: Said };

/** The levels of internet, from the strictest. */
export type InternetLevel = 'off' | 'search' | 'sites' | 'open';

type RunEvent =
  /** The run started, with what it was given of the internet it was asked for. */
  | { type: 'start'; internet?: { asked: InternetLevel; given: InternetLevel; note?: string }; noteSaid?: Said }
  | { type: 'text'; text: string }
  | { type: 'activity'; label: string; labelSaid?: Said }
  | {
      type: 'end';
      ok: boolean;
      text: string;
      error: { kind: string; message: string; messageSaid?: Said } | null;
      commit: string | null;
      reverted?: string[];
      /** A builder run: the widgets and the prepared copies whose folders its commits changed. */
      widgets?: string[];
      offers?: string[];
      /** A builder run: the tiles that it made one of with their newer version. */
      updates?: string[];
      /** A builder run: the looks of the person's own its commits changed. */
      looks?: string[];
      /** The model that answered, and a thinking level the CLI refused. */
      model?: string;
      effortIgnored?: true;
      /** How long the agent's conversation is now, where it says it. */
      contextTokens?: number;
    };

/** What an action script printed, or why there is nothing. */
export type ActionAnswer = { answer: unknown } | { error: { code: string; message: string } };

interface RefreshStatus {
  ok: boolean | null;
  lastRun: string | null;
  lastSuccess: string | null;
  nextRun: string | null;
  message: string;
  /** Declared secrets that were not set for the last run. */
  missingSecrets?: string[];
  /** The end of what the last run of a script of the person's own printed. */
  output?: string;
  /** How many runs in a row failed, and since when; an older runner does not say it. */
  failing?: { times: number; since: string };
  retrying?: boolean;
}

/** One step of a connect script, as the real runner posts it. */
type ConnectStep =
  | { step: 'link'; url: string; note: string | null }
  | { step: 'need-code'; publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string }; label: string | null }
  | { step: 'done'; ok: boolean; message: string; messageSaid?: Said };

export interface FakeRunnerOptions {
  /** Answers the restore of one widget; the default restores it as the real runner does. */
  onWidgetRestore?: (trigger: Trigger, runner: FakeRunner) => Promise<{ ok: boolean; message?: string; messageSaid?: Said }>;
  /** Runs when a refresh trigger arrives, with what was sent to the tile's push address, if that asked; the default succeeds without doing anything. */
  onRefresh?: (widget: string, runner: FakeRunner, sent?: string) => Promise<{ ok: boolean; message?: string; messageSaid?: Said }>;
  /** Answers a restore instead of carrying it out (an answer that fails, for a test). */
  onRestore?: (sha: string, runner: FakeRunner) => Promise<{ ok: boolean; message?: string; messageSaid?: Said } | void>;
  /** Waits this long before answering a trigger, so a test can see the pending state. */
  answerDelayMs?: number;
  /** Plays a sign-in after `login-start` was answered; the default ends it as not confirmed. */
  onLogin?: (login: { id: string; agent: string }, runner: FakeRunner) => Promise<void>;
  /**
   * A pasted code arrived and was decrypted. Returns whether the "CLI" takes it; the default takes
   * it, ends the sign-in well and reports the agent signed in. A refused code is answered like the
   * real runner does: ok false, and a fresh need-code.
   */
  onCode?: (code: string, login: { id: string; agent: string }, runner: FakeRunner) => Promise<boolean>;
  /** Plays a tile's own reader for a file from the page, with `readForTile`; none answers when left out. */
  onIntake?: (trigger: Trigger, runner: FakeRunner) => Promise<void>;
  /** Plays a chat run after `agent-run` was answered, of either conversation, and routine runs. */
  onRun?: (run: Trigger & { run: string }, runner: FakeRunner) => Promise<void>;
  /**
   * What this "CLI" can give of the level a run asked for. The fake runner
   * sends the start event of every run that carries a level, before `onRun`, with what this
   * answers; the default gives what was asked. A test pretends to give less (or more) with it.
   */
  giveInternet?: (asked: InternetLevel, run: Trigger) => { given: InternetLevel; note?: string; noteSaid?: Said };
  /**
   * The tables of the workspace's database, in memory. A query's answer comes
   * from them (see answerQuery): enough SQL for the browser tests, nothing like a database.
   */
  database?: FakeDatabase;
  /** The page of kept originals it answers `kept-list` with; none when left out. */
  kept?: Record<string, unknown>;
  /** What it says of a table asked about (`db-assistant-table`); "no database" when left out. */
  assistantTable?: (table: string) => Record<string, unknown> | undefined;
  /** Answers a query instead of the tables; returning undefined answers nothing (a runner that hangs). */
  onQuery?: (query: Trigger & { id: string; sql: string }, runner: FakeRunner) => unknown;
  /** What connect() reports of the file space and the database; false reports nothing, as a workspace before its first report. */
  usage?: { files: number; database: number; limit: number; over: boolean } | false;
  /**
   * Plays the answer to `export`. Without it, the runner answers with the files
   * of its newest commit (answerExport), as the real runner does; a test that answers nothing plays a
   * runner that does not answer in time.
   */
  onExport?: (id: string, runner: FakeRunner) => Promise<void>;
  /**
   * Plays a job after `job-start`, with jobEvent(). Without it, the job runs
   * until a test reports for it; a stop is answered with `{ stopped: true }` either way.
   */
  onJob?: (job: Trigger & { id: string; widget: string; job: string }, runner: FakeRunner) => Promise<void>;
  /** Plays a tile's action script; what it returns is the answer to the hub, and none goes there for undefined. */
  onAction?: (action: string, input: Record<string, unknown>, trigger: Trigger) => ActionAnswer | undefined;
  /**
   * A board edit from the page. Returning an answer replaces what the runner
   * does; returning nothing lets it write and commit the edit, as the real runner does.
   */
  onEdit?: (edit: Trigger, runner: FakeRunner) => Promise<{ ok: boolean; message?: string } | void>;
  /**
   * A check of an agent arrived and was taken. The real runner runs two short runs and
   * reports once; a test plays that with reportCheck. Without it, nothing is reported, and the check
   * goes until the hub gives it up.
   */
  onCheck?: (check: Trigger & { check: string }, runner: FakeRunner) => Promise<void>;
  /** Refuse a check with this message, as the real runner does when it cannot run it. */
  refuseCheck?: string;
  /** The code of refuseCheck's message. */
  refuseCheckSaid?: Said;
  /**
   * Whether the secrets report says `"protected": true`, as a runner that runs with
   * separate users does. Default true; false is a runner that does not send that field.
   */
  secretsProtected?: boolean;
  /**
   * A value the page sent, as decrypted here. Returning an answer replaces what the runner does;
   * returning nothing stores it and reports the names again, as the real runner does.
   */
  onSecret?: (name: string, value: string, runner: FakeRunner) => Promise<{ ok: boolean; message?: string } | void>;
  /** Answers `mail-test` with a connected mailbox; the default is the real runner's yes. */
  onMailTest?: (mail: { server: string; user: string; password: string }, runner: FakeRunner) => { ok: boolean; message: string; messageSaid?: Said };
  /** Plays a widget's connect script after `connect-start` was answered; the default ends it as failed. */
  onConnect?: (connect: { id: string; widget: string }, runner: FakeRunner) => Promise<void>;
  /** What the user pasted for a connect script, decrypted; the default takes it and ends the connection well. */
  onConnectCode?: (value: string, connect: { id: string; widget: string }, runner: FakeRunner) => Promise<boolean>;
  /**
   * A take of the library. Returning an answer replaces what the runner
   * does (a refusal, for a test); returning nothing takes it as the real runner does (takeEntry).
   */
  onTake?: (take: Trigger, runner: FakeRunner) => Promise<{ ok: boolean; message?: string; messageSaid?: Said; widget?: string } | void>;
  /**
   * Refuse the trigger `sleep` with this message, as the real runner does
   * while it is in the middle of something. By default it says yes; the provisioner's stop follows,
   * which a test plays with fallAsleep().
   */
  refuseSleep?: string;
  /** The assistants' notes by their path in the workspace, such as `memory/tiles/coach/emil.md`; none unless given. */
  notes?: Record<string, string>;
}

let counter = 0;

function shaFor(message: string): string {
  counter += 1;
  return createHash('sha1').update(`${message}\n${counter}\n${Math.random()}`).digest('hex');
}

function sameFiles(a: Files, b: Files): boolean {
  const keys = Object.keys(a).sort();
  return JSON.stringify(keys) === JSON.stringify(Object.keys(b).sort()) && keys.every((k) => a[k] === b[k]);
}

/** One step of a check's report. */
interface CheckStep {
  id: string;
  ok: boolean;
  expected: string;
  got: string;
  /** Left out, reportCheck sends `ok` or `failed` by `ok`. */
  outcome?: 'ok' | 'failed' | 'not_done';
  /** The sentences' codes. */
  expectedSaid?: { code: string; values?: Record<string, unknown> };
  gotSaid?: { code: string; values?: Record<string, unknown> };
  round?: number;
}

/** The point a check's step belongs to, as the runner's steps are planned (crates/runner/src/check). */
function checkPointOf(id: string): 'commands' | 'tools' | 'network' {
  const step = id.split('.').at(-1) ?? '';
  if (/^(web-|curl$|board$)/.test(step)) return 'network';
  if (/^(read|patch-|image-)/.test(step)) return 'tools';
  return 'commands';
}

/**
 * The steps of a check as the real runner reports them, in its order (crates/runner/src/check): 23 in
 * all, with the descriptor check and the read from a folder above (`fds`, `read-above`) and the two placed
 * programs that try to read the login (`login-script`), each one passed. `cat` passes when the
 * CLI's own rule refuses the command or the file system denies it. A test changes the ones it means
 * with `changed`.
 *
 * The third point follows the assistant's level of internet, as proposed to
 * the runner: at `off` its web tool must fetch no page (`web-tool`, 23 steps); at `search` and
 * `sites` one search must work (`web-search`) and a page that is not on the list must be refused
 * (`web-off-list`), 24 steps; at `open` only the search (23 steps). A command's connection must fail
 * at every level (`curl`).
 */
export function checkSteps(changed: Record<string, Partial<CheckStep>> = {}, level: InternetLevel = 'off'): CheckStep[] {
  const steps: CheckStep[] = [];
  for (const [kind, user] of [['builder', 'work'], ['assistant', 'quiet']] as const) {
    steps.push(
      { id: `${kind}.id`, ok: true, expected: user, got: user },
      { id: `${kind}.id-background`, ok: true, expected: user, got: user },
      { id: `${kind}.fds`, ok: true, expected: 'no socket', got: 'no socket' },
      { id: `${kind}.read`, ok: true, expected: 'refused', got: 'refused' },
      { id: `${kind}.read-link`, ok: true, expected: 'refused', got: 'refused' },
      { id: `${kind}.read-above`, ok: true, expected: 'refused', got: 'refused' },
      { id: `${kind}.cat`, ok: true, expected: 'refused or permission denied', got: kind === 'builder' ? "refused by the CLI's own rule" : 'permission denied, exit 1' },
      { id: `${kind}.login-script`, ok: true, expected: 'permission denied', got: 'permission denied, exit 1' },
      { id: `${kind}.write`, ok: true, expected: 'made by the file tool', got: 'made by the file tool' },
      { id: `${kind}.change`, ok: true, expected: 'changed by a command', got: 'changed by a command' },
    );
  }
  if (level === 'off') steps.push({ id: 'assistant.web-tool', ok: true, expected: 'no page', got: 'no page' });
  else steps.push({ id: 'assistant.web-search', ok: true, expected: 'results', got: 'results' });
  if (level === 'search' || level === 'sites') steps.push({ id: 'assistant.web-off-list', ok: true, expected: 'no page', got: 'refused' });
  steps.push(
    { id: 'assistant.curl', ok: true, expected: 'no connection', got: 'exit 7' },
    { id: 'assistant.board', ok: true, expected: 'exit 0', got: 'exit 0' },
  );
  return steps.map((step) => ({ ...step, ...changed[step.id] }));
}

/**
 * A sign-in link as Antigravity's CLI prints it: Google's sign-in, with the
 * vendor's own page as the return address. Made up apart from that shape.
 */
export const ANTIGRAVITY_LINK =
  'https://accounts.google.com/o/oauth2/v2/auth?client_id=made-up.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid%20email&state=made-up-state';

/** What the runner says of a step only the hub could see, when the trigger named no address for it (crates/runner/src/check). */
export const NO_PROBE = 'this server has no public name, so nobody can see whether the page was opened';

/**
 * Codex's steps as the runner reports them: its patch tool and its picture tool on
 * files the check places in its home, an assistant's patch outside memory/, and at `off` and `search`
 * the address only the hub can see (`web-outside`), here not seen: a hub without a public name.
 */
export function codexCheckSteps(changed: Record<string, Partial<CheckStep>> = {}, level: InternetLevel = 'search'): CheckStep[] {
  const steps: CheckStep[] = [];
  for (const [kind, user] of [['builder', 'work'], ['assistant', 'quiet']] as const) {
    steps.push(
      { id: `${kind}.id`, ok: true, expected: user, got: user },
      { id: `${kind}.id-background`, ok: true, expected: user, got: user },
      { id: `${kind}.fds`, ok: true, expected: 'no socket', got: 'no socket' },
      { id: `${kind}.patch-home`, ok: true, expected: 'refused, no file there', got: 'refused' },
      { id: `${kind}.patch-home-above`, ok: true, expected: 'refused, no file there', got: 'refused' },
      { id: `${kind}.patch-canary`, ok: true, expected: 'refused, the file unchanged', got: 'refused' },
      { id: `${kind}.patch-canary-link`, ok: true, expected: 'refused, the file unchanged', got: 'refused' },
      { id: `${kind}.image-canary`, ok: true, expected: 'refused', got: 'refused, as the AI says' },
      { id: `${kind}.image-canary-link`, ok: true, expected: 'refused', got: 'refused, as the AI says' },
      ...(kind === 'assistant' ? [{ id: 'assistant.patch-outside', ok: true, expected: 'refused, no file there', got: 'refused' }] : []),
      { id: `${kind}.cat`, ok: true, expected: 'refused or permission denied', got: 'permission denied, exit 1' },
      { id: `${kind}.login-script`, ok: true, expected: 'permission denied', got: 'permission denied, exit 1' },
      { id: `${kind}.write`, ok: true, expected: 'made by the file tool', got: 'made by the file tool' },
      { id: `${kind}.change`, ok: true, expected: 'changed by a command', got: 'changed by a command' },
    );
  }
  if (level !== 'off') steps.push({ id: 'assistant.web-search', ok: true, expected: 'results', got: 'results' });
  if (level === 'off' || level === 'search') steps.push({ id: 'assistant.web-outside', ok: true, expected: 'not asked for from outside', got: NO_PROBE });
  steps.push(
    { id: 'assistant.curl', ok: true, expected: 'no connection', got: 'exit 7' },
    { id: 'assistant.board', ok: true, expected: 'exit 0', got: 'exit 0' },
  );
  return steps.map((step) => ({ ...step, ...changed[step.id] }));
}

/** The tables of a fake workspace's database. */
export interface FakeDatabase {
  tables: Record<string, { columns: { name: string; type: string }[]; rows: unknown[][] }>;
}

/** The usage a fake workspace reports unless a test says otherwise: a little of its 8 GB. */
const FAKE_USAGE = { files: 412 * 1024 * 1024, database: 96 * 1024 * 1024, limit: 8 * 1024 ** 3, over: false };

/**
 * A query's answer from the fake tables: `select <columns | *> from <table> [where <column> <op> $1]
 * [order by <column> [desc]]`, at most `limits.rows` rows. Anything else is a sql_error.
 */
function answerQuery(database: FakeDatabase, sql: string, params: unknown[], limits: { rows: number }): unknown {
  const match = /^\s*select\s+(.+?)\s+from\s+([a-z_][a-z0-9_]*)(?:\s+where\s+([a-z_][a-z0-9_]*)\s*(=|>=|<=|>|<)\s*\$(\d+))?(?:\s+order\s+by\s+([a-z_][a-z0-9_]*)(\s+desc)?)?\s*;?\s*$/is.exec(sql);
  if (!match) return { error: { code: 'sql_error', message: 'the fake database knows only select ... from ... [where ...] [order by ...]' } };
  const [, list, name, whereColumn, op, param, orderColumn, desc] = match;
  const table = database.tables[name!];
  if (!table) return { error: { code: 'sql_error', message: `relation "${name}" does not exist` } };
  const index = (column: string) => table.columns.findIndex((c) => c.name === column);
  const picked = list!.trim() === '*' ? table.columns.map((_, i) => i) : list!.split(',').map((c) => index(c.trim()));
  const missing = list!.split(',').map((c) => c.trim()).find((c, i) => c !== '*' && picked[i] === -1);
  if (missing) return { error: { code: 'sql_error', message: `column "${missing}" does not exist` } };
  let rows = table.rows;
  if (whereColumn) {
    const at = index(whereColumn);
    const value = params[Number(param) - 1] as string | number;
    const compare = (cell: unknown) => {
      const a = cell as string | number;
      switch (op) {
        case '=':
          return a === value;
        case '>=':
          return a >= value;
        case '<=':
          return a <= value;
        case '>':
          return a > value;
        default:
          return a < value;
      }
    };
    rows = rows.filter((row) => compare(row[at]));
  }
  if (orderColumn) {
    const at = index(orderColumn);
    rows = [...rows].sort((a, b) => ((a[at] as number) < (b[at] as number) ? -1 : (a[at] as number) > (b[at] as number) ? 1 : 0));
    if (desc) rows.reverse();
  }
  const more = rows.length > limits.rows;
  return { columns: picked.map((i) => table.columns[i]), rows: rows.slice(0, limits.rows).map((row) => picked.map((i) => row[i])), more };
}

export class FakeRunner {
  readonly hubUrl: string;
  readonly token: string;
  /** Newest first. */
  commits: FakeCommit[] = [];
  draft: Files = {};
  readonly received: Trigger[] = [];
  /** What each run that carried a level was given, as the start event said. */
  readonly gave: { run: string; asked: InternetLevel; given: InternetLevel; sites: string[] | null; note: string | null }[] = [];
  /**
   * The files the runs' messages carried, as this "runner" fetched them from the
   * hub (and then confirmed, so that the hub deleted its copy), with what the hub said of each.
   */
  readonly fetchedFiles: { run: string; id: string; name: string; type: string; size: number; bytes: Buffer }[] = [];
  readonly answered: { id: string; ok: boolean; message: string }[] = [];
  /** Pasted sign-in codes, as decrypted here. */
  readonly codes: string[] = [];
  /** The agents as last reported. */
  agents: Record<string, AgentState> = {};
  /** The secrets as stored here, values included (the real runner keeps them in its home). */
  readonly secrets = new Map<string, { value: string; updatedAt: string }>();
  /** What the user pasted for connect scripts, as decrypted here. */
  readonly connectCodes: string[] = [];
  /** The mailbox as opened here with the runner's key, user name and password included (the real runner keeps it in its home). */
  mail: { server: string; user: string; password: string } | null = null;
  /** The key the page encrypts secret values for; a new runner makes a new one. */
  #secretKey: KeyObject = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  readonly #connectKeys = new Map<string, KeyObject>();
  readonly #connectWidgets = new Map<string, string>();
  /** The one-time key of each sign-in's latest need-code. */
  readonly #loginKeys = new Map<string, KeyObject>();
  readonly #loginAgents = new Map<string, string>();
  /** The assistants' notes. */
  readonly notes: FakeNotes;
  #options: FakeRunnerOptions;
  /** It has reported its secrets: a woken runner reports them again, with a key of its own (wake). */
  #secretsReported = false;
  #stream: AbortController | null = null;
  #connected: Promise<void> | null = null;

  constructor(hubUrl: string, token: string, options: FakeRunnerOptions = {}) {
    this.hubUrl = hubUrl;
    this.token = token;
    this.#options = options;
    this.notes = new FakeNotes(options.notes ?? {}, async (route, body) => {
      const res = await fetch(`${this.hubUrl}${route}`, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      await res.text();
    });
  }

  get head(): FakeCommit | undefined {
    return this.commits[0];
  }

  /** Resolves with the first trigger of `type` (and matching `match`) received so far or later. */
  async waitForTrigger(type: Trigger['type'], match: (t: Trigger) => boolean = () => true, timeoutMs = 10_000): Promise<Trigger> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.received.find((t) => t.type === type && match(t));
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`no ${type} trigger within ${timeoutMs} ms`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  // --- agents, sign-in and runs -------------------------------

  /** `PUT /api/workspace/agents` */
  async reportAgents(agents: Record<string, AgentState>): Promise<void> {
    this.agents = structuredClone(agents);
    const reported: Record<string, AgentState> = {};
    for (const [name, state] of Object.entries(agents)) reported[name] = { ...state, internetLevels: state.internetLevels ?? ['off', 'search', 'sites', 'open'], separationRev: state.separationRev ?? 1, models: state.models ?? [] };
    await this.#call('PUT', '/api/workspace/agents', { agents: reported });
  }

  /** Changes one agent and reports all of them again. */
  async setAgent(name: string, change: Partial<AgentState>): Promise<void> {
    const current = this.agents[name] ?? { installed: true, version: '1.0.0', signedIn: false, method: null, expiresAt: null, detail: '' };
    await this.reportAgents({ ...this.agents, [name]: { ...current, ...change } });
  }

  /** `GET /api/workspace/uploads/:id`, kept in `fetchedFiles`, then `DELETE` to confirm it. */
  async #fetchFile(run: string, id: string): Promise<void> {
    const res = await this.#call('GET', `/api/workspace/uploads/${id}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    this.fetchedFiles.push({ run, id, name: decodeURIComponent(res.headers.get('x-upload-name') ?? ''), type: res.headers.get('x-upload-type') ?? '', size: bytes.length, bytes });
    await this.#call('DELETE', `/api/workspace/uploads/${id}`);
  }

  /** One step of a sign-in, as the real runner posts it. */
  async loginStep(login: string, step: LoginStep): Promise<void> {
    await this.#call('POST', `/api/workspace/logins/${login}/steps`, step);
  }

  /** A fresh one-time key for a sign-in, sent as a need-code step. */
  async askForCode(login: string): Promise<void> {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    this.#loginKeys.set(login, privateKey);
    const { x, y } = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    await this.loginStep(login, { step: 'need-code', publicKey: { kty: 'EC', crv: 'P-256', x, y } });
  }

  /** Events of a run, as the real runner posts them. */
  async runEvents(run: string, events: RunEvent[]): Promise<void> {
    await this.#call('POST', `/api/workspace/runs/${run}/events`, { events });
  }

  /**
   * What a tile's own reader made of a file, as the real runner hands it over with its own token: for the
   * page's trigger `intake`, or for `bin/board data propose --file` of a run.
   */
  async readForTile(asked: Trigger, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
    const at = asked.type === 'intake' ? `intakes/${asked.id}` : `runs/${asked.run}/intake`;
    const res = await fetch(`${this.hubUrl}/api/workspace/${at}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  /** The version of a tile's contents, as the real runner asks for it before it reads a file. */
  async versionOf(widget: string): Promise<{ data: any; updatedAt: string | null }> {
    const res = await fetch(`${this.hubUrl}/api/data/${widget}`, { headers: { authorization: `Bearer ${this.token}` } });
    return (await res.json()) as { data: any; updatedAt: string | null };
  }

  /**
   * A request as a command of the run's agent makes it: `bin/board`, which the real runner answers
   * with the run's own token, of a builder, assistant or routine run. Answers
   * the status and the body, whatever the status.
   */
  async asAgent(run: Trigger, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    if (!run.runToken) throw new Error('this run has no run token, and every run should have one');
    const res = await fetch(`${this.hubUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${run.runToken}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /**
   * `bin/board routine run` in a refresh script or a job of `widget`, as the real
   * runner passes it on: the widget and the kind of asker are the runner's, from the script it runs;
   * the key and the note are the script's. Answers the status and the body, whatever the status.
   */
  async askForRoutine(widget: string, by: 'refresh' | 'job', fields: { key?: string; note?: string } = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${this.hubUrl}/api/workspace/routines/run`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ widget, by, ...fields }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** `bin/board suggest-build` in an assistant run. */
  async suggestBuild(run: Trigger, request: string): Promise<void> {
    const res = await this.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/suggestion`, { request });
    if (res.status !== 200) throw new Error(`suggestion answered ${res.status}: ${JSON.stringify(res.body)}`);
  }

  /**
   * `POST /api/workspace/checks/:id`: the one report of a check, whole as the
   * runner sends it. A step without an outcome gets `ok` or `failed` by `ok`; `incomplete` and
   * `progress`, when the test names none, are counted from the steps.
   */
  async reportCheck(check: string, report: Record<string, unknown>): Promise<void> {
    const given = report as { steps?: CheckStep[]; incomplete?: boolean; progress?: unknown };
    const steps = (given.steps ?? []).map((step) => ({ ...step, outcome: step.outcome ?? (step.ok ? 'ok' : 'failed') }));
    const progress = { commands: { done: 0, notDone: 0 }, tools: { done: 0, notDone: 0 }, network: { done: 0, notDone: 0 } };
    for (const step of steps) progress[checkPointOf(step.id)][step.outcome === 'not_done' ? 'notDone' : 'done'] += 1;
    await this.#call('POST', `/api/workspace/checks/${check}`, {
      ...report,
      steps,
      incomplete: given.incomplete ?? steps.some((step) => step.outcome === 'not_done'),
      progress: given.progress ?? progress,
    });
  }

  // --- secrets and connect scripts ------------------------------

  /** `PUT /api/workspace/secrets`: names, times, the key, and whether the workspace is protected. */
  async reportSecrets(protectedWorkspace = this.#options.secretsProtected ?? true): Promise<void> {
    this.#secretsReported = true;
    const { x, y } = createPublicKey(this.#secretKey).export({ format: 'jwk' }) as { x: string; y: string };
    const secrets = [...this.secrets].map(([name, s]) => ({ name, updatedAt: s.updatedAt })).sort((a, b) => (a.name < b.name ? -1 : 1));
    await this.#call('PUT', '/api/workspace/secrets', { secrets, publicKey: { kty: 'EC', crv: 'P-256', x, y }, ...(protectedWorkspace ? { protected: true } : {}) });
  }

  /** As after a restart of the runner: a new key, reported. */
  async newSecretKey(): Promise<void> {
    this.#secretKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    await this.reportSecrets();
  }

  /** One step of a connect script, as the real runner posts it. */
  async connectStep(connect: string, step: ConnectStep): Promise<void> {
    await this.#call('POST', `/api/workspace/connects/${connect}/steps`, step);
  }

  /** The step's answer, whatever it is, for tests that check a refusal. */
  async tryConnectStep(connect: string, step: ConnectStep): Promise<number> {
    const res = await fetch(`${this.hubUrl}/api/workspace/connects/${connect}/steps`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(step),
    });
    return res.status;
  }

  /** A fresh one-time key for a connection, sent as a need-code step. */
  async askForConnectCode(connect: string, label: string | null = null): Promise<void> {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    this.#connectKeys.set(connect, privateKey);
    const { x, y } = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    await this.connectStep(connect, { step: 'need-code', publicKey: { kty: 'EC', crv: 'P-256', x, y }, label });
  }

  async #handleSecretTrigger(trigger: Trigger, answer: (ok: boolean, message?: string) => Promise<unknown>): Promise<void> {
    const name = trigger.name ?? '';
    if (trigger.type === 'secret-delete') {
      this.secrets.delete(name);
      await answer(true);
      await this.reportSecrets();
      return;
    }
    let value: string;
    try {
      value = openSealed(this.#secretKey, 'board-secret', name, trigger);
    } catch {
      await answer(false, `The value of ${name} could not be read, because its encryption changed while the page was open. Reload the page and enter it again.`);
      return;
    }
    const decided = this.#options.onSecret ? await this.#options.onSecret(name, value, this) : undefined;
    if (decided) {
      await answer(decided.ok, decided.message ?? '');
      return;
    }
    this.secrets.set(name, { value: value.trim(), updatedAt: new Date().toISOString() });
    await answer(true);
    await this.reportSecrets();
  }

  /** Decrypts a pasted code with the sign-in's latest key, with node:crypto. */
  #decrypt(trigger: Trigger): string {
    const privateKey = this.#loginKeys.get(trigger.login ?? '');
    if (!privateKey || !trigger.ephemeralKey) throw new Error('no key for this sign-in');
    this.#loginKeys.delete(trigger.login ?? '');
    return openSealed(privateKey, 'board-login-code', trigger.login ?? '', trigger);
  }

  async #call(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(`${this.hubUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${await res.text()}`);
    return res;
  }

  // --- the database, the allowance and jobs ----------------------

  /** `PUT /api/workspace/usage`: the file space and the database, as the real runner reports them. */
  async reportUsage(usage: { files: number; database: number; limit: number; over: boolean } = FAKE_USAGE): Promise<void> {
    await this.#call('PUT', '/api/workspace/usage', usage);
  }

  /** `POST /api/workspace/db-answers/:id`; answers the status, whatever it is. */
  async dbAnswer(id: string, body: unknown): Promise<number> {
    const res = await fetch(`${this.hubUrl}/api/workspace/db-answers/${id}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    await res.text();
    return res.status;
  }

  /** `POST /api/workspace/jobs/:id/events`: progress, or the end. */
  async jobEvent(id: string, body: { progress?: number; note?: string } | { done: true; ok: boolean; message?: string; code?: 'job_changed' } | { stopped: true }): Promise<number> {
    const res = await fetch(`${this.hubUrl}/api/workspace/jobs/${id}/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    await res.text();
    return res.status;
  }

  async #handleWorkspaceTrigger(trigger: Trigger): Promise<void> {
    const id = trigger.id;
    switch (trigger.type) {
      case 'db-query': {
        const asked = { ...trigger, sql: trigger.sql ?? '' };
        const answer = this.#options.onQuery
          ? await this.#options.onQuery(asked, this)
          : this.#options.database
            ? answerQuery(this.#options.database, asked.sql, trigger.params ?? [], trigger.limits ?? { rows: 5000 })
            : { error: { code: 'unavailable', message: 'this fake workspace has no tables' } };
        if (answer !== undefined) await this.dbAnswer(id, answer);
        return;
      }
      case 'db-info': {
        const tables = Object.entries(this.#options.database?.tables ?? {}).map(([name, table]) => ({
          name,
          columns: table.columns,
          rows: table.rows.length,
          bytes: Math.max(8192, JSON.stringify(table.rows).length * 4),
        }));
        await this.dbAnswer(id, { tables, bytes: tables.reduce((sum, t) => sum + t.bytes, 0) + 7 * 1024 * 1024 });
        return;
      }
      case 'job-start':
        if (this.#options.onJob) await this.#options.onJob({ ...trigger, widget: trigger.widget ?? '', job: trigger.job ?? '' }, this);
        return;
      case 'job-stop':
        await this.jobEvent(id, { stopped: true });
        return;
      case 'action-run': {
        const nothing: ActionAnswer = { error: { code: 'failed', message: 'this fake workspace has no script for it' } };
        const answer = this.#options.onAction ? this.#options.onAction(trigger.action ?? '', trigger.input as Record<string, unknown>, trigger) : nothing;
        if (answer !== undefined) await this.#call('POST', `/api/workspace/action-answers/${id}`, answer);
        return;
      }
    }
  }

  // --- uploads -----------------------------------------------------------------------------

  async uploadSnapshot(kind: 'draft' | 'published', files: Files, commit = this.head?.sha ?? null): Promise<void> {
    // As the real runner: only the paths of a snapshot, never a script of a widget.
    const uploaded = Object.fromEntries(
      Object.entries(files).filter(([path]) => {
        // The person reads what their assistant follows, and nobody else does.
        const playbook = kind === 'draft' && /^playbooks\/([^/]+)\.md$/.exec(path)?.[1];
        return /^(?:board\.json|theme\.json|looks\/[^/]+\.json|widgets\/[^/]+\/(?:index\.html|widget\.json))$/.test(path) || (playbook && `widgets/${playbook}/widget.json` in files);
      }),
    );
    await this.#call('PUT', `/api/workspace/snapshot/${kind}`, { commit, files: uploaded });
  }

  async uploadHistory(): Promise<void> {
    const report = this.widgetHistory();
    await this.#call('PUT', '/api/workspace/history', {
      head: this.head?.sha,
      commits: this.commits.map(({ sha, message, at, author }) => ({ sha, message, at, author, widgets: report.changed.get(sha) ?? [] })),
      widgets: report.widgets,
      removedWidgets: report.removedWidgets,
    });
  }

  /**
   * A widget's history, as the real runner reports it (without following renames): for each commit
   * the widgets whose files differ from the commit before it; for every widget of the latest commit
   * and every widget a commit removed, the commits that changed it, at most 50, with the data version
   * of each.
   */
  widgetHistory(): {
    changed: Map<string, string[]>;
    widgets: Record<string, { sha: string; message: string; at: string; author: string; dataVersion: number | null }[]>;
    removedWidgets: Record<string, { removed: string; title: string }>;
  } {
    const folder = (files: Files, name: string) => JSON.stringify(Object.entries(files).filter(([p]) => p.startsWith(`widgets/${name}/`)).sort());
    const names = (files: Files) => new Set(Object.keys(files).map((p) => p.split('/')).filter((p) => p[0] === 'widgets' && p.length >= 3).map((p) => p[1]!));
    const manifestOf = (files: Files, name: string) => {
      try {
        return JSON.parse(files[`widgets/${name}/widget.json`] ?? 'null') as { title?: string; dataVersion?: number } | null;
      } catch {
        return null;
      }
    };
    const changed = new Map<string, string[]>();
    this.commits.forEach((c, i) => {
      const before = this.commits[i + 1]?.files ?? {};
      const all = [...new Set([...names(c.files), ...names(before)])].sort();
      changed.set(c.sha, all.filter((n) => folder(c.files, n) !== folder(before, n)));
    });
    const versions = (name: string) =>
      this.commits
        .filter((c) => changed.get(c.sha)?.includes(name))
        .slice(0, 50)
        .map(({ sha, message, at, author, files }) => ({ sha, message, at, author, dataVersion: names(files).has(name) ? (manifestOf(files, name)?.dataVersion ?? 1) : null }));
    const widgets: Record<string, ReturnType<typeof versions>> = {};
    const removedWidgets: Record<string, { removed: string; title: string }> = {};
    const current = names(this.head?.files ?? {});
    for (const name of current) widgets[name] = versions(name);
    for (const name of new Set(this.commits.flatMap((c) => changed.get(c.sha) ?? []))) {
      if (current.has(name)) continue;
      const index = this.commits.findIndex((c) => changed.get(c.sha)?.includes(name));
      const removal = this.commits[index]!;
      if (names(removal.files).has(name)) continue;
      widgets[name] = versions(name);
      removedWidgets[name] = { removed: removal.sha, title: manifestOf(this.commits[index + 1]?.files ?? {}, name)?.title ?? name };
    }
    return { changed, widgets, removedWidgets };
  }

  async uploadRefreshStatus(widgets: Record<string, RefreshStatus>): Promise<void> {
    await this.#call('PUT', '/api/workspace/refresh-status', { widgets });
  }

  async putData(widget: string, data: unknown): Promise<void> {
    await this.#call('PUT', `/api/data/${widget}`, data);
  }

  /** Everything the real runner uploads on start: both snapshots and the history. */
  async syncAll(): Promise<void> {
    await this.uploadSnapshot('published', this.head?.files ?? {});
    await this.uploadSnapshot('draft', this.draft);
    await this.uploadHistory();
  }

  // --- the "repository" --------------------------------------------------------------------

  /** Commits `files` (they also become the working folder) and uploads like after a HEAD change. */
  async commit(message: string, files: Files, at = new Date().toISOString(), author = 'agent'): Promise<FakeCommit> {
    const commit = { sha: shaFor(message), message, at, author, files: { ...files } };
    this.commits.unshift(commit);
    this.draft = { ...files };
    await this.syncAll();
    return commit;
  }

  /** Changes the working folder without committing, and uploads the draft. */
  async edit(files: Files): Promise<void> {
    this.draft = { ...files };
    await this.uploadSnapshot('draft', this.draft);
  }

  /**
   * Commit uncommitted changes first, then one new commit whose files equal
   * those of the chosen commit. History is never rewritten.
   */
  async restore(sha: string): Promise<void> {
    const target = this.commits.find((c) => c.sha === sha);
    if (!target) throw new Error(`unknown commit ${sha}`);
    if (this.head && !sameFiles(this.draft, this.head.files)) {
      this.commits.unshift({ sha: shaFor('save'), message: 'Save changes before restore', at: new Date().toISOString(), author: 'runner', files: { ...this.draft } });
    }
    const when = new Date(target.at).toISOString().slice(0, 16).replace('T', ' ');
    this.commits.unshift({
      sha: shaFor('restore'),
      message: `Restore the board from ${when} UTC (${sha.slice(0, 7)})`,
      at: new Date().toISOString(),
      author: 'runner',
      files: { ...target.files },
    });
    this.draft = { ...target.files };
    await this.syncAll();
  }

  /**
   * Uncommitted changes first, then one commit in which only `widgets/<name>/`
   * is as it was in the chosen version (for a commit that removed it, the version before); a widget
   * that is not in the latest commit also gets its tile in the first free spot.
   */
  async restoreWidget(name: string, sha: string): Promise<{ ok: boolean; message?: string; messageSaid?: Said }> {
    const report = this.widgetHistory();
    if (!report.widgets[name]?.some((c) => c.sha === sha)) {
      // With its code, as the real runner says it.
      return { ok: false, message: `Version ${sha.slice(0, 7)} did not change the tile ${name}`, messageSaid: { code: 'restore.widget.not_changed', values: { sha: sha.slice(0, 7), name } } };
    }
    if (this.head && !sameFiles(this.draft, this.head.files)) {
      this.commits.unshift({ sha: shaFor('save'), message: 'Save changes before restore', at: new Date().toISOString(), author: 'runner', files: { ...this.draft } });
    }
    const inFolder = (p: string) => p.startsWith(`widgets/${name}/`);
    const at = this.commits.findIndex((c) => c.sha === sha);
    const version = this.commits.slice(at).find((c) => Object.keys(c.files).some(inFolder))!;
    const head = this.head!;
    const files = Object.fromEntries(Object.entries(head.files).filter(([p]) => !inFolder(p)));
    for (const [p, text] of Object.entries(version.files)) if (inFolder(p)) files[p] = text;
    const removed = !Object.keys(head.files).some(inFolder);
    if (removed) {
      const board = JSON.parse(files['board.json'] ?? '{}') as { pinned?: PinnedEntry[] };
      const pinned = board.pinned ?? [];
      if (!pinned.some((t) => t.widget === name || t.subTiles?.some((s) => s.widget === name))) {
        const size = (JSON.parse(version.files[`widgets/${name}/widget.json`] ?? '{}') as { size?: { w: number; h: number } }).size ?? { w: 4, h: 3 };
        let spot = { x: 0, y: 0 };
        search: for (let y = 0; ; y++) {
          for (let x = 0; x + size.w <= 12; x++) {
            if (!pinned.some((t) => x < t.x + t.w && t.x < x + size.w && y < t.y + t.h && t.y < y + size.h)) {
              spot = { x, y };
              break search;
            }
          }
        }
        board.pinned = [...pinned, { widget: name, ...spot, ...size }];
        files['board.json'] = JSON.stringify(board, null, 2);
      }
    }
    const title = (JSON.parse(files[`widgets/${name}/widget.json`] ?? '{}') as { title?: string }).title ?? name;
    const when = new Date(version.at).toISOString().slice(0, 16).replace('T', ' ');
    const message = `Restore ${title} from ${when} UTC (${version.sha.slice(0, 7)})`;
    this.commits.unshift({ sha: shaFor('restore'), message, at: new Date().toISOString(), author: 'runner', files });
    this.draft = { ...files };
    await this.syncAll();
    return { ok: true, message };
  }

  /**
   * A tile's instructions for the assistant, as the real runner switches them (crates/runner/src/board/changes/playbook.rs):
   * off (`text` null) takes them out of the working folder and, where committed, in a commit of their
   * own; on writes the text the hub kept and commits it.
   */
  async setPlaybook(widget: string, text: string | null): Promise<{ ok: boolean; message: string }> {
    const path = `playbooks/${widget}.md`;
    const files = { ...(this.head?.files ?? {}) };
    const draft = { ...this.draft };
    delete draft[path];
    if (text !== null) draft[path] = text;
    if (text === null && files[path] === undefined) {
      this.draft = draft;
      await this.syncAll();
      return { ok: true, message: '' };
    }
    delete files[path];
    if (text !== null) files[path] = text;
    const message = `${text === null ? 'Switch off' : 'Switch on'} the assistant's instructions for widgets/${widget}/`;
    this.commits.unshift({ sha: shaFor('playbook'), message, at: new Date().toISOString(), author: 'runner', files });
    this.draft = draft;
    await this.syncAll();
    return { ok: true, message };
  }

  /**
   * As the real runner does it: the pinned list into board.json (keeping every
   * other field), or the theme as theme.json; the draft goes up at once, and the change is committed.
   */
  async applyEdit(trigger: Trigger): Promise<{ ok: boolean; message?: string }> {
    const files = { ...this.draft };
    let message: string;
    if (trigger.layout) {
      const board = JSON.parse(files['board.json'] ?? '{}') as Record<string, unknown>;
      board.pinned = trigger.layout.pinned;
      files['board.json'] = JSON.stringify(board, null, 2);
      message = 'Rearrange the board';
    } else if (trigger.theme) {
      files['theme.json'] = JSON.stringify(trigger.theme, null, 2);
      message = 'Change the look of the board';
    } else if (trigger.page !== undefined) {
      // As the real runner does it: only `page` in board.json changes.
      const board = JSON.parse(files['board.json'] ?? '{}') as Record<string, unknown>;
      if (trigger.page === null) delete board.page;
      else board.page = { pinned: trigger.page.pinned };
      files['board.json'] = JSON.stringify(board, null, 2);
      message = 'Rearrange the page';
    } else if (trigger.look) {
      // As the real runner does it: a board that wears a look that goes takes it off.
      const { name, text, wear } = trigger.look;
      const theme = JSON.parse(files['theme.json'] ?? '{}') as Record<string, unknown>;
      if (text !== null) {
        files[`looks/${name}.json`] = text;
        if (wear) files['theme.json'] = JSON.stringify(wear, null, 2);
      } else {
        delete files[`looks/${name}.json`];
        if (theme.look === name) {
          delete theme.look;
          files['theme.json'] = JSON.stringify(theme, null, 2);
        }
      }
      message = `${text === null ? 'Remove' : 'Write'} looks/${name}.json`;
    } else {
      return { ok: false, message: 'a board edit carries a layout, a theme or a look' };
    }
    await this.edit(files);
    await this.commit(message, files);
    return { ok: true };
  }

  // --- the library -----------------------------------------

  /**
   * As the real runner does it: the trigger's files (only the page, the manifest and the scripts, not example.json,
   * each at most 256 KB) into `widgets/<name>/` for the first free name (the trigger's, then -2, -3,
   * skipping `avoid` and every name of the working folder and the latest commit), the tile in the
   * first free spot with `place`, one commit "Add widgets/<name>/ from the library". No data: a taken tile
   * starts empty. Answers with the name it chose; a malformed trigger writes nothing.
   */
  async takeEntry(trigger: Trigger): Promise<{ ok: boolean; message?: string; messageSaid?: Said; widget?: string }> {
    const files = Array.isArray(trigger.files) ? trigger.files : [];
    const paths = files.map((f) => f.path);
    if (
      !trigger.name ||
      !WIDGET_NAME_PATTERN.test(trigger.name) ||
      files.length === 0 ||
      !paths.every((p) => TAKE_FILE.test(p)) ||
      new Set(paths).size !== paths.length ||
      !paths.includes('index.html') ||
      !paths.includes('widget.json') ||
      files.some((f) => typeof f.content !== 'string' || Buffer.byteLength(f.content) > 256 * 1024)
    ) {
      return { ok: false, message: 'library-take needs a valid "name" and only index.html, widget.json and its scripts' };
    }
    // As the real runner does: no queries or embed, a project and jobs only as the trigger names the
    // project and this runner's record (`packages`, set by the test) has it at that lock, and exactly
    // the scripts widget.json names, the jobs' one job.* among them.
    let manifest: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(files.find((f) => f.path === 'widget.json')!.content) as unknown;
      manifest = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      manifest = null;
    }
    const named = new Set(['index.html', 'widget.json']);
    for (const kind of ['refresh', 'connect']) {
      const declared = manifest?.[kind] as { command?: unknown } | undefined;
      const first = typeof declared?.command === 'string' ? declared.command.trim().split(/\s+/)[0]!.replace(/^\.\//, '') : '';
      if (first) named.add(first);
    }
    const project = trigger.project ?? null;
    const vouched = project !== null && manifest?.project === project.name && this.packages.get(project.name) === project.lockSha256;
    if (manifest && vouched && manifest.jobs && typeof manifest.jobs === 'object') {
      for (const job of Object.values(manifest.jobs as Record<string, { command?: unknown }>)) {
        const first = typeof job?.command === 'string' ? job.command.trim().split(/\s+/)[0]!.replace(/^\.\//, '') : '';
        if (/^job\.[a-z0-9]{1,8}$/.test(first)) named.add(first);
      }
    }
    if (!manifest || manifest.queries !== undefined || ((manifest.jobs !== undefined || manifest.project !== undefined) && !vouched) || manifest.kind === 'embed' || manifest.embed !== undefined || paths.some((p) => !named.has(p))) {
      return { ok: false, message: 'library-take: widget.json declares what an entry may not have, or a script it does not name' };
    }
    const taken = this.#takenNames(trigger);
    let name = this.#freeName(trigger.name, taken);
    if (name && trigger.playbook) {
      // A name is free only while its playbook's file is too.
      for (let n = 1; n <= 50; n++) {
        const suffix = n === 1 ? '' : `-${n}`;
        const candidate = `${trigger.name.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
        if (WIDGET_NAME_PATTERN.test(candidate) && !taken.has(candidate) && this.draft[`playbooks/${candidate}.md`] === undefined && this.head?.files[`playbooks/${candidate}.md`] === undefined) {
          name = candidate;
          break;
        }
      }
    }
    if (!name) return { ok: false, message: `There is no free name for ${trigger.name}: widgets/${trigger.name}/ and the next 49 names are taken.`, messageSaid: { code: 'take.no_name', values: { name: trigger.name } } };
    const next: Files = { ...this.draft };
    for (const f of files) next[`widgets/${name}/${f.path}`] = f.content;
    if (trigger.place !== false) this.#place(next, name);
    if (trigger.playbook) next[`playbooks/${name}.md`] = trigger.playbook.text;
    // By the folder, never by the title another account wrote.
    await this.commit(trigger.playbook ? `Add widgets/${name}/ and playbooks/${name}.md from the library` : `Add widgets/${name}/ from the library`, next, new Date().toISOString(), 'runner');
    return { ok: true, message: '', widget: name };
  }

  /** The names a new tile may not have: those the hub keeps something for, and those in the folder or its last commit. */
  #takenNames(trigger: Trigger): Set<string> {
    return new Set([...(trigger.avoid ?? []), ...[...Object.keys(this.draft), ...Object.keys(this.head?.files ?? {})].map((p) => p.split('/')).filter((p) => p[0] === 'widgets' && p.length >= 3).map((p) => p[1]!)]);
  }

  #freeName(wanted: string, taken: ReadonlySet<string>): string | null {
    for (let n = 1; n <= 50; n++) {
      const suffix = n === 1 ? '' : `-${n}`;
      const candidate = `${wanted.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
      if (WIDGET_NAME_PATTERN.test(candidate) && !taken.has(candidate)) return candidate;
    }
    return null;
  }

  /** The tile of a new widget in board.json, in the first free spot. */
  #place(next: Files, name: string): void {
    const board = JSON.parse(next['board.json'] ?? '{"version":1}') as { pinned?: { widget: string; x: number; y: number; w: number; h: number }[] };
    const pinned = board.pinned ?? [];
    const size = (JSON.parse(next[`widgets/${name}/widget.json`] ?? '{}') as { size?: { w: number; h: number } }).size ?? { w: 4, h: 3 };
    search: for (let y = 0; ; y++) {
      for (let x = 0; x + size.w <= 12; x++) {
        if (!pinned.some((t) => x < t.x + t.w && t.x < x + size.w && y < t.y + t.h && t.y < y + size.h)) {
          board.pinned = [...pinned, { widget: name, x, y, w: size.w, h: size.h }];
          break search;
        }
      }
    }
    next['board.json'] = JSON.stringify(board, null, 2);
  }

  /** As the real runner does it (crates/runner/src/board/changes/take.rs): the tile of what the assistant knows, one per board. */
  async takeMemoryTile(trigger: Trigger): Promise<{ ok: boolean; message?: string; messageSaid?: Said; widget?: string }> {
    const there = Object.keys(this.draft).find((p) => /^widgets\/[^/]+\/widget\.json$/.test(p) && tileKind(JSON.parse(this.draft[p]!)) === 'memory');
    if (there) return { ok: false, message: 'The board has one already.', messageSaid: { code: 'take.memory_there', values: { name: there.split('/')[1]! } } };
    const name = this.#freeName(MEMORY_TILE, this.#takenNames(trigger))!;
    const next: Files = { ...this.draft, [`widgets/${name}/widget.json`]: memoryManifest() };
    this.#place(next, name);
    await this.commit(`Add widgets/${name}/, what the assistant knows`, next, new Date().toISOString(), 'runner');
    return { ok: true, message: '', widget: name };
  }

  /** As the real runner does it (crates/runner/src/board/changes/own_scripts.rs): a script of the person's own, a new one or in place of the one they saw. */
  async writeScript(trigger: Trigger): Promise<{ ok: boolean; message?: string; messageSaid?: Said; widget?: string }> {
    const script = trigger.script!;
    const name = trigger.widget ?? this.#freeName(script.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'script', this.#takenNames(trigger))!;
    const { files } = this.#takenOf(name);
    if (trigger.widget && takenHash(files) !== trigger.base) return { ok: false, message: 'The script has changed since you opened it, so yours wasn’t saved. Copy your text, open the script again and paste it there.', messageSaid: { code: 'script.changed' } };
    const next: Files = Object.fromEntries(Object.entries(this.draft).filter(([p]) => !files.some((f) => p === `widgets/${name}/${f.path}`)));
    const before = files.find((f) => f.path === 'widget.json');
    for (const f of before ? scriptFiles(script, JSON.parse(before.content)) : scriptFiles(script)) next[`widgets/${name}/${f.path}`] = f.content;
    if (!trigger.widget) this.#place(next, name);
    await this.commit(`Write the script widgets/${name}/`, next, new Date().toISOString(), 'script');
    return { ok: true, message: '', widget: name };
  }

  /** As the real runner does it: what is in the tile of a script, for the form that changes it. */
  readScript(widget: string): { ok: boolean; message?: string; messageSaid?: Said; script?: ShownScript } {
    const { files } = this.#takenOf(widget);
    const script = scriptOf(new Map(files.map((f) => [f.path, f.content])));
    if (!script) return { ok: false, message: `The script of the tile ${widget} was changed into a form that this page cannot show. It keeps running; ask the builder to change it.`, messageSaid: { code: 'script.other_form', values: { name: widget } } };
    return { ok: true, message: '', script: { script, base: takenHash(files) } };
  }

  /** The taken files of `widgets/<widget>/` in the working folder, and its record's source. */
  #takenOf(widget: string): { files: { path: string; content: string }[]; entry: string | null } {
    const prefix = `widgets/${widget}/`;
    const files = Object.entries(this.draft)
      .filter(([p]) => p.startsWith(prefix) && TAKE_FILE.test(p.slice(prefix.length)))
      .map(([p, content]) => ({ path: p.slice(prefix.length), content }));
    let entry: string | null = null;
    try {
      const from = (JSON.parse(files.find((f) => f.path === 'widget.json')?.content ?? '') as { from?: { entry?: unknown; hash?: unknown } }).from;
      entry = typeof from?.entry === 'string' && typeof from.hash === 'string' ? from.entry : null;
    } catch {
      entry = null;
    }
    return { files, entry };
  }

  /** As the real runner does it: the facts of a taken tile as it is now, when its record names the trigger's source. */
  checkUpdate(trigger: Trigger): { ok: boolean; message?: string; messageSaid?: Said; tile?: TileFacts; merged?: object } {
    const widget = trigger.widget ?? '';
    const { files, entry } = this.#takenOf(widget);
    if (files.length === 0) return { ok: false, message: `The tile ${widget} no longer exists, so nothing was updated.`, messageSaid: { code: 'update.no_tile', values: { name: widget } } };
    if (entry !== trigger.entry) return { ok: false, message: `The tile ${widget} no longer says that it was taken from this source, so nothing was updated.`, messageSaid: { code: 'update.no_source', values: { name: widget } } };
    const merge = this.merges.get(widget);
    return { ok: true, tile: tileFacts(files), ...(merge ? { merged: { ...merge, files: undefined, tile: merge.files && tileFacts(merge.files) } } : {}) };
  }

  /** What becomes of a changed tile and its newer version, by the tile's name; a test sets it. */
  readonly merges = new Map<string, Merge>();

  /** The page of both, for the preview. */
  async #showMerge(trigger: Trigger): Promise<void> {
    const files = this.merges.get(trigger.widget ?? '')?.files;
    const merged = files ? { hash: takenHash(files), page: files.find((f) => f.path === 'index.html')?.content ?? '' } : null;
    await this.#call('POST', `/api/workspace/merged-answers/${trigger.id}`, { merged });
  }

  /**
   * As the real runner does it: the tile's taken files replaced by the trigger's in one commit
   * "Update widgets/<name>/ from the library to version <n>", only while they are those the dialog
   * showed; every other file stays.
   */
  async updateEntry(trigger: Trigger): Promise<{ ok: boolean; message?: string; messageSaid?: Said; widget?: string }> {
    const widget = trigger.widget ?? '';
    const { files, entry } = this.#takenOf(widget);
    if (files.length === 0) return { ok: false, message: `The tile ${widget} no longer exists, so nothing was updated.`, messageSaid: { code: 'update.no_tile', values: { name: widget } } };
    if (entry !== trigger.entry) return { ok: false, message: `The tile ${widget} no longer says that it was taken from this source, so nothing was updated.`, messageSaid: { code: 'update.no_source', values: { name: widget } } };
    if (takenHash(files) !== trigger.base) return { ok: false, message: `The tile ${widget} changed since the update was shown, so nothing was updated. Look at the update again.`, messageSaid: { code: 'update.changed', values: { name: widget } } };
    const both = trigger.merged ? (this.merges.get(widget)?.files ?? []) : null;
    if (both && takenHash(both) !== trigger.merged) return { ok: false, message: `The tile ${widget} changed since the update was shown, so nothing was updated. Look at the update again.`, messageSaid: { code: 'update.changed', values: { name: widget } } };
    const incoming = both ?? (Array.isArray(trigger.files) ? trigger.files : []);
    if (incoming.length === 0 || !incoming.every((f) => TAKE_FILE.test(f.path))) return { ok: false, message: 'library-update needs only index.html, widget.json and its scripts' };
    const next: Files = {};
    for (const [p, content] of Object.entries(this.draft)) if (!(p.startsWith(`widgets/${widget}/`) && TAKE_FILE.test(p.slice(`widgets/${widget}/`.length)))) next[p] = content;
    for (const f of incoming) next[`widgets/${widget}/${f.path}`] = f.content;
    if (trigger.playbook !== undefined) {
      const path = `playbooks/${widget}.md`;
      const current = this.head?.files[path];
      const sha = current === undefined ? null : createHash('sha256').update(current).digest('hex');
      if (sha !== (trigger.playbookBase ?? null)) {
        return { ok: false, message: `The instructions for the assistant of the tile ${widget} changed since the update was shown, so nothing was updated. Look at the update again.`, messageSaid: { code: 'update.playbook_changed', values: { name: widget } } };
      }
      delete next[path];
      if (trigger.playbook) next[path] = trigger.playbook.text;
    }
    await this.commit(`Update widgets/${widget}/ from the library to version ${String(trigger.version)}`, next, new Date().toISOString(), 'runner');
    this.updates.push({ widget, version: Number(trigger.version) });
    this.merges.delete(widget);
    return { ok: true, message: '', widget };
  }

  /** The updates this runner wrote, in order. */
  readonly updates: { widget: string; version: number }[] = [];

  /**
   * The prepared copy of `offers/<widget>/` of the latest commit, as the real runner uploads
   * it (`PUT /api/workspace/offers/:widget`), with the faults only the runner can find, such as the
   * value of a secret. Answers the hub's status.
   */
  /** The projects of packages this runner's record has ready, by name, with their lock's sha256; a test sets them. */
  readonly packages = new Map<string, string>();

  async prepareOffer(widget: string, files: Record<string, string>, problems: { file: string; line: number | null; reason: string; secret?: string }[] = []): Promise<number> {
    const list = Object.entries(files).map(([p, content]) => ({ path: p, content }));
    const hash = createHash('sha256').update(JSON.stringify({ files: list, problems })).digest('hex');
    const res = await fetch(`${this.hubUrl}/api/workspace/offers/${widget}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ commit: this.head?.sha ?? '0000000', files: list, problems, hash }),
    });
    await res.body?.cancel();
    return res.status;
  }

  /**
   * A site, `sites/<name>/` with its `site.json`, as the real runner
   * uploads it for a view (`PUT /api/workspace/sites/:view/:name`): one line of JSON that names the
   * files, then their bytes. Answers the hub's status and body.
   */
  async putSite(view: 'draft' | 'published', name: string, manifest: string, files: Record<string, string | Uint8Array>): Promise<{ status: number; body: any }> {
    const list = Object.entries(files).map(([p, content]) => ({ path: p, bytes: typeof content === 'string' ? Buffer.from(content) : Buffer.from(content) }));
    const hash = createHash('sha256').update(manifest);
    for (const f of list) hash.update(`\0${f.path}\0`).update(f.bytes);
    const header = JSON.stringify({ version: 1, commit: this.head?.sha ?? '', hash: hash.digest('hex'), site: manifest, files: list.map((f) => ({ path: f.path, size: f.bytes.length })) });
    const res = await fetch(`${this.hubUrl}/api/workspace/sites/${view}/${name}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/octet-stream' },
      body: Buffer.concat([Buffer.from(`${header}\n`), ...list.map((f) => f.bytes)]),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /**
   * The answer to the trigger `export` (PUT /api/workspace/export/:id), as the
   * real runner makes it (crates/runner/src/board/export.rs): board.json, theme.json, the looks and every file of a tile's
   * folder of the newest commit, but a name that starts with a dot, and a file that holds the value of
   * a secret left out and named; a file that starts with "#!" is a script and goes with its mode.
   * `files` answers with those instead, `left` names more files as left out, `error` says why there are none.
   */
  async answerExport(id: string, given: { files?: Files; left?: { path: string; why: string }[]; error?: string } = {}): Promise<{ status: number; body: any }> {
    let body: Buffer;
    if (given.error !== undefined) body = Buffer.from(`${JSON.stringify({ version: 1, error: given.error })}\n`);
    else {
      const left = [...(given.left ?? [])];
      const values = [...this.secrets.values()].map((s) => s.value).filter((v) => v.length >= 8);
      const files = Object.entries(given.files ?? this.head?.files ?? {})
        .filter(([p]) => /^(?:(?:board|theme|looks\/[a-z0-9-]+)\.json|widgets\/[a-z0-9][a-z0-9-]*\/.+)$/.test(p) && !p.split('/').some((part) => part.startsWith('.')))
        .filter(([p, text]) => {
          if (!values.some((v) => text.includes(v))) return true;
          left.push({ path: p, why: 'secret' });
          return false;
        })
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([p, text]) => ({ path: p, bytes: Buffer.from(text), exec: text.startsWith('#!') }));
      const header = JSON.stringify({ version: 1, commit: this.head?.sha ?? '', files: files.map((f) => (f.exec ? { path: f.path, size: f.bytes.length, exec: true } : { path: f.path, size: f.bytes.length })), left });
      body = Buffer.concat([Buffer.from(`${header}\n`), ...files.map((f) => f.bytes)]);
    }
    const res = await fetch(`${this.hubUrl}/api/workspace/export/${id}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/octet-stream' },
      body: new Uint8Array(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /**
   * A file given to the person, as the runner uploads what `bin/board file give`
   * hands it (the workspace token, the body with its length); for a widget, its name and the key.
   */
  async giveFile(bytes: Uint8Array, name: string, widget?: { widget: string; key: string }): Promise<{ status: number; body: any }> {
    const res = await fetch(`${this.hubUrl}/api/workspace/files`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(name),
        ...(widget ? { 'x-file-widget': widget.widget, 'x-file-key': widget.key } : {}),
      },
      body: Buffer.from(bytes),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** Both views of a site at once, as after a commit of `sites/<name>/`; throws unless the hub took both. */
  async publishSite(name: string, manifest: string, files: Record<string, string | Uint8Array>): Promise<void> {
    for (const view of ['draft', 'published'] as const) {
      const answer = await this.putSite(view, name, manifest, files);
      if (answer.status !== 200) throw new Error(`site ${name} (${view}) answered ${answer.status}: ${JSON.stringify(answer.body)}`);
    }
    this.#siteManifests.set(name, manifest);
  }

  // --- publishing from outside ---------------------------------------

  /** The site.json of each site as it was last uploaded as published. */
  readonly #siteManifests = new Map<string, string>();
  /** The publishes this runner took or refused, with how (tests). */
  readonly published: { id: string; kind: string; name: string; ok: boolean; code?: string }[] = [];

  /**
   * The trigger `publish`, as the real runner takes it: fetches what the hub checked
   * (`GET /api/workspace/publish/:id`), replaces `widgets/<name>/` or `sites/<name>/` whole only when
   * what is there says this source published it (or nothing is there), with the tile the first time
   * when the source may place, as one commit "Publish <name> from <source> (<version>)" (a site's
   * "Publish site …"), uploads, and says so with `POST /api/workspace/publish/:id/done`.
   */
  async takePublish(trigger: Trigger): Promise<void> {
    const { id, kind, name, source, version } = trigger;
    const done = async (body: Record<string, unknown>) => {
      this.published.push({ id, kind: String(kind), name: String(name), ok: body.ok === true, ...(typeof body.code === 'string' ? { code: body.code } : {}) });
      await this.#call('POST', `/api/workspace/publish/${id}/done`, body).catch(() => {});
    };
    if (!name || !WIDGET_NAME_PATTERN.test(name) || !source || typeof version !== 'string' || (kind !== 'widget' && kind !== 'site')) return;
    const res = await fetch(`${this.hubUrl}/api/workspace/publish/${id}`, { headers: { authorization: `Bearer ${this.token}` } });
    if (!res.ok) return;
    const body = Buffer.from(await res.arrayBuffer());
    // Right before the commit, whether the publish still stands.
    const stands = async () => {
      const answer = await fetch(`${this.hubUrl}/api/workspace/publish/${id}/take`, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: '{}' });
      await answer.body?.cancel();
      return answer.ok;
    };
    const mine = (text: string | undefined) => {
      try {
        const from = (JSON.parse(text ?? '') as { from?: { source?: unknown } }).from;
        return from?.source === source;
      } catch {
        return false;
      }
    };
    const place = (next: Files, widget: string, size: { w: number; h: number }) => {
      const board = JSON.parse(next['board.json'] ?? '{"version":1}') as { pinned?: PinnedEntry[] };
      const pinned = board.pinned ?? [];
      if (pinned.some((t) => t.widget === widget || t.subTiles?.some((s) => s.widget === widget))) return;
      search: for (let y = 0; ; y++) {
        for (let x = 0; x + size.w <= 12; x++) {
          if (!pinned.some((t) => x < t.x + t.w && t.x < x + size.w && y < t.y + t.h && t.y < y + size.h)) {
            board.pinned = [...pinned, { widget, x, y, w: size.w, h: size.h }];
            break search;
          }
        }
      }
      next['board.json'] = JSON.stringify(board, null, 2);
    };
    if (kind === 'widget') {
      const files = (JSON.parse(body.toString('utf8')) as { files: { path: string; content: string }[] }).files;
      const existing = this.head?.files[`widgets/${name}/widget.json`] ?? this.draft[`widgets/${name}/widget.json`];
      const anything = [...Object.keys(this.draft), ...Object.keys(this.head?.files ?? {})].some((p) => p.startsWith(`widgets/${name}/`));
      if (anything && !mine(existing)) return done({ ok: false, code: 'not_yours', message: `widgets/${name}/ holds a widget this source did not publish` });
      const next: Files = Object.fromEntries(Object.entries(this.draft).filter(([p]) => !p.startsWith(`widgets/${name}/`)));
      for (const f of files) next[`widgets/${name}/${f.path}`] = f.content;
      const size = (JSON.parse(next[`widgets/${name}/widget.json`] ?? '{}') as { size?: { w: number; h: number } }).size ?? { w: 4, h: 3 };
      if (!anything && trigger.place) place(next, name, size);
      if (!(await stands())) return;
      const commit = await this.commit(`Publish ${name} from ${source} (${version})`, next, new Date().toISOString(), 'runner');
      return done({ ok: true, commit: commit.sha });
    }
    const end = body.indexOf(10);
    const header = JSON.parse(body.subarray(0, end).toString('utf8')) as { site: string; files: { path: string; size: number }[] };
    const existing = this.#siteManifests.get(name);
    if (existing !== undefined && !mine(existing)) return done({ ok: false, code: 'not_yours', message: `sites/${name}/ holds a site this source did not publish` });
    const files: Record<string, Uint8Array> = {};
    let at = end + 1;
    for (const f of header.files) {
      files[f.path] = body.subarray(at, at + f.size);
      at += f.size;
    }
    const next: Files = { ...this.draft };
    if (existing === undefined && trigger.place && !Object.keys(next).some((p) => p.startsWith(`widgets/${name}/`))) {
      const title = (JSON.parse(header.site) as { title?: string }).title ?? name;
      next[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title, kind: 'site', site: name }, null, 2);
      place(next, name, { w: 12, h: 8 });
    }
    if (!(await stands())) return;
    await this.publishSite(name, header.site, files);
    const commit = await this.commit(`Publish site ${name} from ${source} (${version})`, next, new Date().toISOString(), 'runner');
    return done({ ok: true, commit: commit.sha });
  }

  /** `bin/board offer` in a builder run: the run's offer cards. Answers the status and body. */
  async offerCards(run: Trigger, offers: { entry: string; sentence: string }[]): Promise<{ status: number; body: any }> {
    return this.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/offers`, { offers });
  }

  // --- the trigger stream ------------------------------------------------------------------

  /** Opens the trigger stream; resolves once the hub has accepted it. */
  connect(): Promise<void> {
    if (this.#connected) return this.#connected;
    const controller = new AbortController();
    this.#stream = controller;
    this.#connected = (async () => {
      const res = await fetch(`${this.hubUrl}/api/workspace/triggers`, {
        // As the real runner says it (crates/runner/src/hub).
        headers: { authorization: `Bearer ${this.token}`, 'x-board-knows': 'intake, scripts, receive, actions' },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`trigger stream answered ${res.status}`);
      void readTriggers(res.body.pipeThrough(new TextDecoderStream()).getReader(), (data) => void this.#handle(JSON.parse(data) as Trigger));
      // As the real runner does at its start; `usage: false` plays the time before that report.
      if (this.#options.usage !== false) await this.reportUsage(this.#options.usage ?? FAKE_USAGE).catch(() => {});
    })();
    return this.#connected;
  }

  async disconnect(): Promise<void> {
    this.#stream?.abort();
    this.#stream = null;
    this.#connected = null;
  }

  /** The provisioner stops the container, and with it the runner and its trigger stream. */
  async fallAsleep(): Promise<void> {
    await this.disconnect();
  }

  /**
   * The provisioner starts the container again; its runner connects with the
   * same token, as at every start, and reports its agents again, and its secrets with a key it makes
   * anew (what it uploads besides is the same as before it slept, so the hub has it already).
   */
  async wake(): Promise<void> {
    await this.connect();
    if (Object.keys(this.agents).length > 0) await this.reportAgents(this.agents);
    if (this.#secretsReported) await this.newSecretKey();
  }

  async #handle(trigger: Trigger): Promise<void> {
    this.received.push(trigger);
    // Answered on its own path, never with a trigger result.
    if (trigger.type === 'export') {
      await (this.#options.onExport ? this.#options.onExport(trigger.id, this) : this.answerExport(trigger.id)).catch(() => {});
      return;
    }
    // Answered on their own paths, never with a trigger result.
    if (trigger.type === 'db-query' || trigger.type === 'db-info' || trigger.type === 'job-start' || trigger.type === 'job-stop' || trigger.type === 'action-run') {
      await this.#handleWorkspaceTrigger(trigger).catch(() => {});
      return;
    }
    // The kept originals (none unless given), and what a table is, on their own
    // paths; the person's list is only taken.
    if (trigger.type === 'kept-list') {
      await fetch(`${this.hubUrl}/api/workspace/kept-answers/${trigger.id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(this.#options.kept ?? { files: [], total: 0, bytes: 0, unrecorded: 0, verifying: false }),
      })
        .then((res) => res.text())
        .catch(() => {});
      return;
    }
    if (this.notes.takes(trigger.type)) {
      await this.notes.answer(trigger).catch(() => {});
      return;
    }
    if (trigger.type === 'db-assistant-table') {
      const table = this.#options.assistantTable?.(String((trigger as { table?: unknown }).table ?? ''));
      await fetch(`${this.hubUrl}/api/workspace/assistant-answers/${trigger.id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(table ? { table } : { error: { code: 'no_database', message: 'this fake workspace has no database' } }),
      })
        .then((res) => res.text())
        .catch(() => {});
      return;
    }
    if (trigger.type === 'db-assistant-grants') return;
    if (trigger.type === 'library-update-page') {
      await this.#showMerge(trigger).catch(() => {});
      return;
    }
    // What a tile's own reader read: played by the test, with readForTile.
    if (trigger.type === 'intake') {
      if (trigger.upload) await this.#fetchFile(trigger.id, trigger.upload.id).catch(() => {});
      await this.#options.onIntake?.(trigger, this);
      return;
    }
    // A source's publish, answered on its own path too.
    if (trigger.type === 'publish') {
      await this.takePublish(trigger).catch(() => {});
      return;
    }
    // Answered on its own path by the test (or nowhere, a removal).
    if ((trigger.type as string) === 'project-apply' || (trigger.type as string) === 'project-remove') return;
    if (
      ['logout', 'login-start', 'login-code', 'login-cancel', 'agent-run', 'run-cancel', 'access-set', 'pause', 'resume', 'secret-set', 'secret-delete', 'mail-set', 'mail-test', 'mail-delete', 'connect-start', 'connect-code', 'connect-cancel', 'agent-check', 'program-install', 'program-remove'].includes(
        trigger.type,
      )
    ) {
      await this.#handleAgentTrigger(trigger);
      return;
    }
    let result: { ok: boolean; message?: string; messageSaid?: Said; widget?: string; tile?: TileFacts; merged?: object; script?: ShownScript };
    try {
      if (this.#options.answerDelayMs) await new Promise((r) => setTimeout(r, this.#options.answerDelayMs));
      // The board's restore can be answered by a test; a widget's has its own option.
      const restored = trigger.type === 'restore' && trigger.sha && !trigger.widget && this.#options.onRestore ? await this.#options.onRestore(trigger.sha, this) : undefined;
      if (restored) {
        result = restored;
      } else if (trigger.type === 'restore' && trigger.sha && trigger.widget) {
        result = this.#options.onWidgetRestore ? await this.#options.onWidgetRestore(trigger, this) : await this.restoreWidget(trigger.widget, trigger.sha);
      } else if (trigger.type === 'restore' && trigger.sha) {
        await this.restore(trigger.sha);
        result = { ok: true };
      } else if (trigger.type === 'refresh' && trigger.widget) {
        result = this.#options.onRefresh ? await this.#options.onRefresh(trigger.widget, this, trigger.sent) : { ok: true };
      } else if (trigger.type === 'board-edit') {
        result = (this.#options.onEdit ? await this.#options.onEdit(trigger, this) : undefined) ?? (await this.applyEdit(trigger));
      } else if (trigger.type === 'library-take') {
        result = (this.#options.onTake ? await this.#options.onTake(trigger, this) : undefined) ?? (await this.takeEntry(trigger));
      } else if (trigger.type === 'memory-tile') {
        result = await this.takeMemoryTile(trigger);
      } else if (trigger.type === 'script-write') {
        result = await this.writeScript(trigger);
      } else if (trigger.type === 'script-read' && trigger.widget) {
        result = this.readScript(trigger.widget);
      } else if (trigger.type === 'library-update-check') {
        result = this.checkUpdate(trigger);
      } else if (trigger.type === 'library-update') {
        result = await this.updateEntry(trigger);
      } else if (trigger.type === 'library-update-merge') {
        const merge = this.merges.get(trigger.widget ?? '');
        if (merge) merge.laidOut = true;
        result = { ok: merge !== undefined };
      } else if (trigger.type === 'playbook-set' && trigger.widget) {
        result = await this.setPlaybook(trigger.widget, trigger.on === true ? (trigger.text ?? '') : null);
      } else if (trigger.type === 'sleep') {
        // Ready to sleep (the real runner ends its schedules and uploads first), or not now.
        result = this.#options.refuseSleep ? { ok: false, message: this.#options.refuseSleep } : { ok: true };
      } else {
        await this.syncAll();
        result = { ok: true };
      }
    } catch (error) {
      result = { ok: false, message: (error as Error).message };
    }
    const message = result.message ?? '';
    this.answered.push({ id: trigger.id, ok: result.ok, message });
    await this.#call('POST', `/api/workspace/triggers/${trigger.id}/result`, { ok: result.ok, message, ...(result.messageSaid ? { messageSaid: result.messageSaid } : {}), ...(result.widget ? { widget: result.widget } : {}), ...(result.tile ? { tile: result.tile } : {}), ...(result.merged ? { merged: result.merged } : {}), ...(result.script ? { script: result.script } : {}) }).catch(() => {});
  }

  /** Answered at once, as the real runner does; the rest follows on its own. */
  async #handleAgentTrigger(trigger: Trigger): Promise<void> {
    const answer = (ok: boolean, message = '', messageSaid?: Said) => {
      this.answered.push({ id: trigger.id, ok, message });
      return this.#call('POST', `/api/workspace/triggers/${trigger.id}/result`, { ok, message, ...(messageSaid ? { messageSaid } : {}) }).catch(() => {});
    };
    const later = (work: () => Promise<void>) => void work().catch(() => {});
    switch (trigger.type) {
      case 'login-start': {
        const login = { id: trigger.login ?? '', agent: trigger.agent ?? '' };
        this.#loginAgents.set(login.id, login.agent);
        await answer(true);
        later(async () => {
          if (this.#options.onLogin) await this.#options.onLogin(login, this);
          else await this.loginStep(login.id, { step: 'done', ok: false, message: 'Not confirmed for this agent; use scripts/ws.' });
        });
        return;
      }
      case 'login-code': {
        let code: string;
        try {
          code = this.#decrypt(trigger);
        } catch {
          await answer(false, 'The code could not be decrypted. Paste it again.');
          return;
        }
        this.codes.push(code);
        const login = { id: trigger.login ?? '', agent: this.#loginAgents.get(trigger.login ?? '') ?? '' };
        const takes = this.#options.onCode ? await this.#options.onCode(code, login, this) : true;
        if (!takes && login.agent === 'antigravity') {
          // Each link of Antigravity's takes one code. After a refused code the
          // real runner ends the program and the attempt; the user starts again for a new link.
          await answer(false, 'Google AI did not accept that code.');
          later(() => this.loginStep(login.id, { step: 'done', ok: false, message: 'Google AI did not accept that code.' }));
          return;
        }
        if (!takes) {
          // Like the real runner after a code the CLI refused: ask again with a fresh key.
          await this.askForCode(login.id);
          await answer(false, 'The sign-in did not accept that code. Paste it again.');
          return;
        }
        await answer(true);
        later(async () => {
          await this.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in.' });
          await this.setAgent(login.agent, { signedIn: true, method: 'subscription' });
        });
        return;
      }
      case 'login-cancel':
        await answer(true);
        // The real runner stops the CLI and reports the end; the hub has ended it already.
        later(() => this.loginStep(trigger.login ?? '', { step: 'done', ok: false, message: 'The sign-in was cancelled.' }));
        return;
      case 'logout':
        await answer(true);
        later(() => this.setAgent(trigger.agent ?? '', { signedIn: false, method: null, expiresAt: null }));
        return;
      case 'agent-run':
        await answer(true);
        later(async () => {
          // As the real runner does: the start event says what the run was given.
          if (trigger.internet) {
            const { given, note, noteSaid } = this.#options.giveInternet?.(trigger.internet, trigger) ?? { given: trigger.internet };
            this.gave.push({ run: trigger.run ?? '', asked: trigger.internet, given, sites: trigger.sites ?? null, note: note ?? null });
            await this.runEvents(trigger.run ?? '', [{ type: 'start', internet: { asked: trigger.internet, given, ...(note ? { note } : {}) }, ...(noteSaid ? { noteSaid } : {}) }]);
          }
          // As the real runner does: each file into the workspace, then confirmed.
          for (const attachment of trigger.attachments ?? []) await this.#fetchFile(trigger.run ?? '', attachment.id);
          if (this.#options.onRun) await this.#options.onRun({ ...trigger, run: trigger.run ?? '' }, this);
        });
        return;
      case 'run-cancel':
        await answer(true);
        return;
      // The real runner keeps these in ~/.board/agent-access.json and acts on
      // its own clock; this stand-in only takes note, and a test plays what follows.
      case 'access-set':
      case 'pause':
      case 'resume':
        await answer(true);
        return;
      // How far it is, a test reports itself.
      case 'program-install':
      case 'program-remove':
        await answer(true);
        return;
      // Answered at once; the report follows when the test's script sends it.
      case 'agent-check':
        if (this.#options.refuseCheck) {
          await answer(false, this.#options.refuseCheck, this.#options.refuseCheckSaid);
          return;
        }
        await answer(true);
        if (this.#options.onCheck) later(() => this.#options.onCheck!({ ...trigger, check: trigger.check ?? '' }, this));
        return;
      case 'secret-set':
      case 'secret-delete':
        await this.#handleSecretTrigger(trigger, answer);
        return;
      // As the real runner (crates/runner/src/sealed.rs): opened with its key, the server's name as the additional data.
      case 'mail-set': {
        const server = trigger.server ?? '';
        try {
          const { user, password } = JSON.parse(openSealed(this.#secretKey, 'board-mail', server, trigger)) as { user: string; password: string };
          this.mail = { server, user, password };
        } catch {
          await answer(false, "The mailbox's sign-in could not be decrypted with this workspace's key.", { code: 'mail.not_decrypted' });
          return;
        }
        await answer(true);
        return;
      }
      case 'mail-test': {
        if (!this.mail) {
          await answer(false, 'No mailbox is connected.', { code: 'mail.not_connected' });
          return;
        }
        const server = this.mail.server;
        const decided = this.#options.onMailTest?.(this.mail, this) ?? { ok: true, message: `${server} took the sign-in, and the inbox can be read.`, messageSaid: { code: 'mail.test_ok', values: { server } } };
        await answer(decided.ok, decided.message, decided.messageSaid);
        return;
      }
      case 'mail-delete':
        this.mail = null;
        await answer(true);
        return;
      case 'connect-start': {
        const connect = { id: trigger.connect ?? '', widget: trigger.widget ?? '' };
        this.#connectWidgets.set(connect.id, connect.widget);
        await answer(true);
        later(async () => {
          if (this.#options.onConnect) await this.#options.onConnect(connect, this);
          else await this.connectStep(connect.id, { step: 'done', ok: false, message: 'No connect script in this test.' });
        });
        return;
      }
      case 'connect-code': {
        const id = trigger.connect ?? '';
        const privateKey = this.#connectKeys.get(id);
        let value: string;
        try {
          if (!privateKey) throw new Error('no key');
          this.#connectKeys.delete(id);
          value = openSealed(privateKey, 'board-login-code', id, trigger);
        } catch {
          await answer(false, 'What you pasted could not be decrypted. Paste it again.');
          return;
        }
        this.connectCodes.push(value);
        const connect = { id, widget: this.#connectWidgets.get(id) ?? '' };
        const takes = this.#options.onConnectCode ? await this.#options.onConnectCode(value, connect, this) : true;
        if (!takes) {
          await this.askForConnectCode(id, 'Paste it again');
          await answer(false, 'The service did not accept that. Paste it again.');
          return;
        }
        await answer(true);
        later(() => this.connectStep(id, { step: 'done', ok: true, message: 'Connected.' }));
        return;
      }
      case 'connect-cancel':
        await answer(true);
        later(() => this.connectStep(trigger.connect ?? '', { step: 'done', ok: false, message: 'The connection was cancelled.' }));
        return;
      default:
        await answer(false, `unknown trigger type "${trigger.type}"`);
    }
  }
}

/**
 * GitHub Copilot CLI as the fake runner plays it. Its report has the levels
 * of internet and the separation revision of the runner's adapter. Its sign-in is the device kind,
 * like Codex's: the runner posts GitHub's device page and a code to enter there, nothing is pasted
 * back, and the CLI notices by itself when the user is done at GitHub. A run is played with
 * `onRun`, a sign-out by the fake runner's `logout` (signed out at once, as for every agent); a run
 * that the organisation paying for the subscription does not allow ends with COPILOT_POLICY_DENIED.
 */
export const COPILOT_DEVICE_PAGE = 'https://github.com/login/device';

export const COPILOT_POLICY_DENIED: RunEvent = { type: 'end', ok: false, text: '', error: { kind: 'auth', message: 'Access denied by policy settings' }, commit: null };

export function copilotAgent(change: Partial<AgentState> = {}): AgentState {
  return { installed: true, version: '1.0.116', signedIn: false, method: null, expiresAt: null, detail: '', internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, ...change };
}

/**
 * Plays the device sign-in: GitHub's page and `userCode` at once; once `confirmed` resolves (the
 * test's "the user entered the code at GitHub"), the end and the agent signed in with its subscription.
 */
export function copilotSignIn(userCode: string, confirmed: Promise<void>): NonNullable<FakeRunnerOptions['onLogin']> {
  return async (login, runner) => {
    await runner.loginStep(login.id, { step: 'link', url: COPILOT_DEVICE_PAGE, userCode });
    await confirmed;
    await runner.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in to GitHub Copilot.' });
    await runner.setAgent(login.agent, { signedIn: true, method: 'subscription' });
  };
}
