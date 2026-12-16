// The runner: keeps the hub's copy of the board current, runs refresh
// scripts on schedule, and answers the hub's triggers. With agents set up it
// also reports the agent CLIs, carries out guided sign-ins and sign-outs, and runs chat messages
// and routines: one builder run and one assistant run at a time (chat.ts). It writes the layout and
// theme edits the user makes on the page into the repository and commits them (board-edit.ts).
// It keeps the workspace's secrets (secrets.ts), gives refresh scripts the ones they
// declare, and runs a widget's connect script when the user asks for it (connect.ts).
// It keeps how long each agent may stay signed in, and its pause, and signs an agent
// out on its own clock when its time is up, also without the hub (access.ts).
// In a workspace container it starts every CLI as that CLI's user, every
// script as `script` and git as `work`, through their exec services (exec.ts), and answers bin/board
// on a socket of its own, with the rights of the run or script that asks (board-socket.ts).
// A CLI whose commands run apart from its login (Claude Code) gets board-sh as its shell
// (chat.ts), "Check" confirms per agent what holds (check.ts), and the secrets report says
// "protected" when the runner runs with separate users.
// It answers the hub's read-only queries of widgets and its view of
// the database (db.ts), keeps the allowance for the file space and the database (usage.ts), and
// runs a widget's jobs when the user starts them (jobs.ts).

import path from 'node:path';
import { answer, failure, plain, say, type Sentence } from './said.ts';
import { AgentAccess, DEFAULT_ACCESS_TIMINGS, systemClock, type AccessTimings, type Clock } from './access.ts';
import type { AgentRunTimings } from './agent-run.ts';
import { DEFAULT_RUN_TIMINGS } from './agent-run.ts';
import { AgentMonitor } from './agents-report.ts';
import { BoardEditor, DEFAULT_EDIT_TIMINGS, NO_RUNS, type EditTimings } from './board-edit.ts';
import { commandRunner, type CommandPlace } from './agents/common.ts';
import { BoardSocket, place, type RunPlace, type ScriptPlace, type SocketAnswer } from './board-socket.ts';
import { AGENT_USER, BINARY_USER, IMAGE_GIT, plainExec, plainSpawn, type Exec, type ExecUser } from './exec.ts';
import type { Adapter, AgentName, RunCommand } from './agents/types.ts';
import { isAgentName } from './agents/types.ts';
import { Chat } from './chat.ts';
import { AgentChecks, type CheckTimings } from './check.ts';
import { ConnectSession, DEFAULT_CONNECT_TIMINGS, type ConnectTimings } from './connect.ts';
import { NO_DATABASE, type Database } from './db.ts';
import { Jobs, type JobTimings, type ProjectPlace } from './jobs.ts';
import { TablesAndKept } from './tables-and-kept.ts';
import { buildExport, exportBody, exportFailedBody } from './export.ts';
import { Allowance, walkFiles, type AllowanceTimings, type FilesMeasure } from './usage.ts';
import { IMAGE_UPLOAD, Uploads } from './uploads.ts';
import type { Git } from './git.ts';
import { HubError, HubUnreachable, TriggerStream, answerTrigger, takeTrigger, type ConnectStep, type HubClient, type LoginStep, type Trigger, type TriggerResult } from './hub.ts';
import { notTakenOf, readTaken, takeHandover } from './handover.ts';
import type { HandoverTaken } from './init.ts';
import { DEFAULT_LOGIN_TIMINGS, LoginSession, type LoginTimings } from './login.ts';
import { Outbox } from './outbox.ts';
import { SessionStore } from './sessions.ts';
import { MAX_HISTORY, WIDGET_NAME } from './limits.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { readConnect, readJob, readRefreshEntries, type JobSpec, type ScriptSpec } from './manifest.ts';
import { withoutRunnerKeys, type Launch, type ScriptHandle, type ScriptSlot } from './process.ts';
import { MAX_OFFERS, offerInFolder, offersAt, prepareCopy } from './offers.ts';
import { restore, restoreWidget } from './restore.ts';
import { foldersInBoard } from './folders.ts';
import { checkTile, parseTake, parseUpdate, parseUpdateCheck, takeEntry, updateEntry } from './take.ts';
import { parsePlaybookSet, setPlaybook } from './playbooks.ts';
import { parsePublishedSite, parsePublishedWidget, parsePublishTrigger, PUBLISH_SITE_MAX_BYTES, PUBLISH_WIDGET_MAX_BYTES, publishedBy, publishWidget, type PublishResult } from './publish.ts';
import { publishSite } from './site-publish.ts';
import { PROJECT_SLOTS, PROJECTS_ROOT, ProjectManager, type ApplyTrigger, type ProjectRecord } from './projects.ts';
import { RefreshScheduler, type Waiting } from './scheduler.ts';
import { layered, missingSentence } from './project-values.ts';
import { SecretStore, type SecretRun } from './secrets.ts';
import { Mail, type MailOptions } from './mail.ts';
import { buildDraft, buildPublished, MAX_PROBLEMS, problemsFor, snapshotHash, type BuiltSnapshot, type Problem, type Skipped, type Snapshot } from './snapshot.ts';
import { buildTileRuns, type TileRun } from './tile-runs.ts';
import type { SseEvent } from './sse.ts';
import { Coalescer, Debouncer, backoffDelay, sleep } from './timing.ts';
import { excludeCheckFolders } from './tooling.ts';
import { WorkspaceWatcher } from './watcher.ts';
import { SiteUploads, SitesWatcher } from './sites.ts';
import { historyBody, type HistoryBody } from './widget-history.ts';

type UploadKind = 'draft' | 'published' | 'tile-runs' | 'sites' | 'offers' | 'history' | 'status' | 'agents' | 'secrets' | 'mailbox' | 'projects';

/** How long refresh scripts wait for the first upload round when the hub cannot be reached. */
const SCHEDULER_GRACE_MS = 10_000;
/**
 * How long a runner that said yes to `sleep` waits for its stop. Not stopped by
 * then (the hub took the stop back, or the provisioner is away), it takes up its schedules again. The
 * hub takes back a stop the provisioner has not accepted within 90 seconds of the yes, so
 * that no stop comes after this.
 */
const SLEEP_READY_MS = 2 * 60_000;
const KINDS: UploadKind[] = ['draft', 'published', 'tile-runs', 'sites', 'offers', 'history', 'status', 'agents', 'secrets', 'mailbox', 'projects'];
/** How long a take waits for the draft upload before it answers (as an edit from the page does). */
const TAKE_UPLOAD_WAIT_MS = 10_000;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface RunnerTimings {
  /** Quiet time after the last change before the draft is uploaded. */
  draftDebounceMs: number;
  pollMs: number;
  retryMinMs: number;
  retryMaxMs: number;
  streamIdleMs: number;
  refreshTimeLimitMs: number;
  /** Agent runs: 20 minutes, 10 s to exit after the result, 3 s between signals. */
  run: AgentRunTimings;
  /** Least time between two deliveries of a run's events (at most every 300 ms). */
  eventIntervalMs: number;
  /** A silent run sends its current activity again after this long (the hub fails it after 5 minutes). */
  runKeepAliveMs: number;
  /** Guided sign-in: 10 minutes in all. */
  login: LoginTimings;
  /** The agents report is sent again this often (once an hour). */
  agentsReportMs: number;
  /** Edits from the page: joining them into commits. */
  edit: EditTimings;
  /** Connect scripts: 10 minutes in all. */
  connect: ConnectTimings;
  /** How often the clocks are looked at, how long a sign-out may take, and the waits. */
  access: AccessTimings;
  /** The runs of "Check" and the delivery of its report. */
  check?: Partial<CheckTimings>;
  /** When the allowance is measured and reported. */
  allowance?: Partial<AllowanceTimings>;
  /** A job's events and how it is stopped. */
  jobs?: Partial<JobTimings>;
  /** How long refresh scripts wait at the start for the database to be ready. */
  databaseWaitMs?: number;
  /** How long after Codex started its environment must have been asked for (BRIDGE_DEADLINE_MS). */
  bridgeDeadlineMs?: number;
  /** How long it waits for its stop after its yes to `sleep` (SLEEP_READY_MS). */
  sleepReadyMs?: number;
}

const DEFAULT_TIMINGS: RunnerTimings = {
  draftDebounceMs: 400,
  pollMs: 2000,
  retryMinMs: 1000,
  retryMaxMs: 30_000,
  streamIdleMs: 60_000,
  refreshTimeLimitMs: 60_000,
  run: DEFAULT_RUN_TIMINGS,
  eventIntervalMs: 300,
  runKeepAliveMs: 60_000,
  login: DEFAULT_LOGIN_TIMINGS,
  agentsReportMs: 60 * 60_000,
  edit: DEFAULT_EDIT_TIMINGS,
  connect: DEFAULT_CONNECT_TIMINGS,
  access: DEFAULT_ACCESS_TIMINGS,
};

/** The agent CLIs. */
export interface AgentsSetup {
  adapters: Readonly<Record<AgentName, Adapter>>;
  /**
   * Environment of agent runs: with BOARD_HUB_URL and BOARD_TOKEN, which bin/board needs. Builder
   * runs get it as it is; assistant runs get their run token in place of the workspace token.
   */
  runEnv: NodeJS.ProcessEnv;
  /** Environment of version and status checks, sign-ins and sign-outs: without the workspace token. */
  cliEnv: NodeJS.ProcessEnv;
  /** Working directory of checks and sign-ins: the home folder. */
  home: string;
  /** Where the runner keeps the agents' session ids: a folder in the home volume. */
  stateDir: string;
  /**
   * Until when each agent may stay signed in, and its pause (~/.board/agent-access.json).
   * Without it, `<stateDir>/agent-access.json`.
   */
  accessFile?: string;
}

export interface RunnerOptions {
  dir: string;
  git: Git;
  hub: HubClient;
  log: Logger;
  launch: Launch;
  timings?: Partial<RunnerTimings>;
  agents?: AgentsSetup;
  /**
   * The secrets file in the home volume (/home/runner/.board/secrets.json). Without it the runner
   * keeps no secrets, and refresh scripts get none.
   */
  secretsFile?: string;
  /**
   * The environment of refresh scripts, which connect scripts get too: BOARD_HUB_URL
   * and BOARD_TOKEN. Without it a connect script gets the runner's own environment.
   */
  scriptEnv?: NodeJS.ProcessEnv;
  /** The clock the time limits are kept on. Tests move it by hand. */
  clock?: Clock;
  /** As whom programs run. Without it everything runs as the runner. */
  exec?: Exec;
  /**
   * Where bin/board reaches the runner (the socket the front listens on, and the
   * runner's own behind it); without it, a private folder of its own.
   */
  socket?: { listen: string; inner: string; listenFd?: number | null };
  /** In a container: the folder for BOARD_SECRETS_OUT, which `script` can write to. */
  secretsOutDir?: string;
  /**
   * The one turn of `script` that `launch` (the refresh scripts) uses; connect
   * scripts take it too, before the refresh scripts that wait. Without it a connect script starts at once.
   */
  scriptSlot?: ScriptSlot;
  /** In a container: the folder for a job's BOARD_SECRETS_OUT, which `job` can write to. */
  jobsOutDir?: string;
  /** Where the jobs it started are kept until their end is delivered (the runner's state). */
  jobsStateFile?: string;
  /**
   * The mail connection (mail.ts): its file (/home/runner/.board/mail.json), and for tests the
   * helper as the runner, a stand-in server and its authority. Without it, or without `secretsFile`
   * (whose key it is encrypted for), the runner keeps no mail.
   */
  mail?: Pick<MailOptions, 'file' | 'withoutUsers' | 'python' | 'testHosts' | 'ca' | 'lookup' | 'closed' | 'bounds'>;
  /** The workspace's database; without it there is none. */
  database?: Database;
  /**
   * The allowance for the file space and the database together, and the file space
   * (null when there is none, `filesState` says why). Without it nothing is measured.
   */
  allowance?: { limit: number; filesDir: string | null; filesState: string; walk?: (dir: string) => Promise<FilesMeasure> };
  /**
   * The hand-over the start took (prepareWorkspace), with the commit that holds
   * it; its published view is uploaded until the hub ends the mark.
   */
  handover?: HandoverTaken | null;
  /**
   * Projects. Without separate users they are refused, unless `withoutUsers` (tests on
   * one machine, where everything runs as the developer). `testHosts`, `ca` and
   * `pythonIndex` come from the runner's own environment, for tests with a stand-in git host only.
   */
  projects?: {
    stateFile?: string;
    root?: string;
    withoutUsers?: boolean;
    ports?: readonly number[];
    helper?: string;
    python?: string;
    testHosts?: ReadonlyMap<string, { address: string; port: number }>;
    ca?: string;
    pythonIndex?: string;
    /**
     * In a container: the folder of the projects' BOARD_SECRETS_OUT files (/run/board/project-out),
     * with one folder per slot that only its user's group may enter. Without it a project's script
     * gets a private folder of the runner's (tests, where it runs as the runner).
     */
    secretsOutRoot?: string;
  };
}

const NO_AGENTS: TriggerResult = { ok: false, message: 'agents are not set up in this runner' };
/** Triggers answered on paths of their own, never with POST /api/workspace/triggers/:id/result. */
const OWN_ANSWER: ReadonlySet<string> = new Set(['db-query', 'db-info', 'job-start', 'job-stop', 'publish', 'project-apply', 'project-remove', 'project-settings', 'export', ...TablesAndKept.OWN_ANSWER]);
/**
 * What only reads or sets something for later (a widget's query, the
 * database's view, the agents' access, a pause). The hub sends these to a connected runner whatever
 * its state, without waking it, so after a yes to `sleep` they neither end its readiness nor start
 * its schedules; everything else reaches it only once the hub has kept it awake, and is work.
 */
const QUIET: ReadonlySet<string> = new Set(['db-query', 'db-info', 'access-set', 'pause', 'resume', 'export', 'project-settings', ...TablesAndKept.QUIET]);
/** A query, whoever asks it, is no reason to say no to `sleep`; nor is reading the board's files for a download. */
const QUERIES: ReadonlySet<string> = new Set(['db-query', 'db-info', 'export', ...TablesAndKept.QUERIES]);
const NO_SECRETS: TriggerResult = { ok: false, message: 'secrets are not set up in this runner' };
const NO_MAIL: TriggerResult = answer(false, say('mail.not_set_up'));

export class Runner {
  private readonly dir: string;
  private readonly git: Git;
  private readonly hub: HubClient;
  private readonly log: Logger;
  private readonly timings: RunnerTimings;
  private readonly scheduler: RefreshScheduler;
  private readonly watcher: WorkspaceWatcher;
  private readonly stream: TriggerStream;
  private readonly draftDebounce: Debouncer;
  private readonly headCheck: Coalescer;
  private readonly rescan: Coalescer;
  private readonly uploads: Coalescer;

  private readonly dirty = new Set<UploadKind>();
  /** Hash of what the hub has for each snapshot, to skip uploads that would change nothing. */
  private readonly uploaded: { draft?: string; published?: string; history?: string; agents?: string; secrets?: string; mailbox?: string } = {};
  private head: string | null = null;
  /** The latest commit when it has a file over a limit and was therefore not published. */
  private publishBlocked: { commit: string; skipped: Skipped[] } | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryAttempt = 0;
  private stopped = false;
  private schedulerStarted = false;
  /** The last runs were asked of the hub (or it has no such path): asked once per start. */
  private seeded = false;
  /** It said yes to `sleep`, and waits for its stop until this timer. */
  private sleepReady: ReturnType<typeof setTimeout> | null = null;
  /** Triggers being carried out now, `sleep` and queries aside: the runner is in the middle of something. */
  private working = 0;
  /** The hub has the current draft, so refresh scripts can store data for its widgets. */
  private draftDelivered = false;
  /** Whether a widget's manifest declares the database (queries, or "database": true). */
  private declaresDatabase = false;
  private schedulerGrace: ReturnType<typeof setTimeout> | undefined;
  private gitLock: Promise<unknown> = Promise.resolve();
  /** Hand-overs taken after a refused upload, since the last upload of a view was taken. */
  private handoverTries = 0;
  /**
   * The hand-over this workspace took and the commit it made for it, until the
   * hub takes a published view of that commit and so ends the mark. Commits made meanwhile are
   * uploaded after that.
   */
  private taking: HandoverTaken | null = null;
  private readonly triggers = new Map<string, Promise<TriggerResult>>();
  private readonly agents: AgentsSetup | null;
  private readonly cli: RunCommand | null;
  private readonly monitor: AgentMonitor | null;
  private readonly chat: Chat | null;
  private readonly sessions: SessionStore | null;
  /** Until when each agent may stay signed in, and its pause. */
  private readonly access: AgentAccess | null;
  /** "Check". */
  private readonly checks: AgentChecks | null;
  private readonly clock: Clock;
  private readonly editor: BoardEditor;
  private login: LoginSession | null = null;
  private readonly endedLogins: string[] = [];
  private agentsTimer: ReturnType<typeof setInterval> | undefined;
  private readonly store: SecretStore | null;
  private readonly mail: Mail | null;
  private readonly scriptEnv: NodeJS.ProcessEnv;
  private connect: ConnectSession | null = null;
  private readonly endedConnects: string[] = [];
  /**
   * The prepared offers the hub has, by widget, with the hash of each upload; null until
   * it was asked after a connect.
   */
  private offersKnown: Map<string, string> | null = null;
  /** The digests of the tile files for connectors that the hub has, by tile; null until asked after a connect. */
  private tileRunsKnown: Map<string, string> | null = null;
  /** Why tiles that run at a connector could not be sent; they travel with the draft. */
  private tileRunProblems: Problem[] = [];
  /** The workspace's sites, uploaded on paths of their own; what keeps one out goes with the draft. */
  private readonly sites: SiteUploads;
  private readonly sitesWatcher: SitesWatcher;
  /** When the hub takes no more sites this hour, the one time they are tried again. */
  private sitesRetry: ReturnType<typeof setTimeout> | undefined;
  private readonly exec: Exec;
  private readonly scriptSlot: ScriptSlot | null;
  private readonly socket: BoardSocket;
  /** The scripts that are running, by the process that leads each one's session, with their kind. */
  private readonly scripts = new Map<number, { widget: string; kind: 'refresh' | 'connect' }>();
  /** The job that is running, by the process that leads its session. */
  private readonly jobProcesses = new Map<number, string>();
  private readonly database: Database;
  private readonly allowance: Allowance | null;
  /** The tables an assistant may write, and the kept originals. */
  private readonly tablesAndKept: TablesAndKept;
  private readonly jobs: Jobs;
  /** Projects that exist as repositories, at the commits of the hub's record. */
  private readonly projects: ProjectManager;
  /** Why this runner keeps no projects (it runs without the projects' users), or null. */
  private readonly projectsRefused: string | null;
  /** The folder of a slot's BOARD_SECRETS_OUT files, or null (a private folder per run). */
  private readonly projectOutDir: (slot: number) => string | null;
  /**
   * The files a message carries go to the file space through the image's writer,
   * started by the work service as work (like the repo's helper, under the same lock as git).
   */
  private uploadsFor(opts: RunnerOptions): Uploads {
    const inImage = this.exec.git === IMAGE_GIT;
    const allowance = this.allowance;
    return new Uploads({
      filesDir: opts.allowance?.filesDir ?? null,
      filesState: opts.allowance?.filesState ?? 'missing',
      hub: this.hub,
      allowance: allowance ? { refusal: () => allowance.refusal(), added: (bytes) => allowance.added(bytes), afterUploads: () => allowance.afterUploads() } : null,
      ...(inImage ? { spawner: this.exec.spawner('work'), command: IMAGE_UPLOAD } : {}),
      wrap: (fn) => this.git.track(fn),
      log: this.log,
    });
  }

  constructor(opts: RunnerOptions) {
    this.dir = opts.dir;
    this.git = opts.git;
    this.hub = opts.hub;
    this.log = opts.log;
    this.taking = opts.handover ?? null;
    this.timings = { ...DEFAULT_TIMINGS, ...opts.timings };
    this.agents = opts.agents ?? null;
    this.exec = opts.exec ?? plainExec(opts.agents?.home ?? opts.dir);
    this.scriptSlot = opts.scriptSlot ?? null;
    this.database = opts.database ?? NO_DATABASE;
    this.store = opts.secretsFile ? new SecretStore(opts.secretsFile, this.log, opts.secretsOutDir) : null;
    const keyStore = this.store;
    // The helper runs as `imap` where the image has that user; in a container without it nobody reads mail.
    this.mail = opts.mail && keyStore
      ? new Mail({
          ...opts.mail,
          open: (info, aad, encrypted, max) => keyStore.openText(info, aad, encrypted, max),
          ids: this.exec.ids,
          spawner: this.exec.ids?.imap !== undefined ? this.exec.spawner('imap') : null,
          log: this.log,
          onChange: () => this.mark('mailbox'),
        })
      : null;
    const database = this.database;
    this.allowance = opts.allowance
      ? new Allowance({
          limit: opts.allowance.limit,
          filesDir: opts.allowance.filesDir,
          filesState: opts.allowance.filesState,
          // The projects' folders count with the file space, each measured by its own user.
          walk: async (dir) => {
            const measured = await (opts.allowance!.walk ?? ((d: string) => walkFiles(d)))(dir);
            const projects = await this.projects.measure().catch(() => ({ bytes: 0, skipped: [] as string[] }));
            // A failed project is not measured; its last size counts, and the log says so.
            if (projects.skipped.length) this.log.warn('projects.measure-skipped', { projects: projects.skipped.join(','), effect: 'their last size counts until they are ready again' });
            return { ...measured, bytes: measured.bytes + projects.bytes };
          },
          databaseSize: () => database.size(),
          // False also while a database is being made, or its making failed.
          databasePresent: () => database.state.state !== 'none' && (database.hasDatabase ?? database.state.state !== 'absent'),
          report: (usage) => this.hub.putUsage(usage),
          before: () => database.settled(this.timings.databaseWaitMs ?? 60_000),
          log: this.log,
          timings: this.timings.allowance,
        })
      : null;
    this.tablesAndKept = new TablesAndKept({ database, allowance: this.allowance, exec: this.exec, filesDir: opts.allowance?.filesDir ?? null, workspaceDir: this.dir, hub: this.hub, log: this.log });
    database.onStateChange?.((state) => {
      if (state.state === 'ready' || state.state === 'absent' || state.state === 'failed') {
        void this.allowance?.refreshDatabase();
      }
    });
    this.scriptEnv = opts.scriptEnv ?? process.env;
    // A changed secret is reported, and both snapshots are checked again: a widget file that holds a
    // value is left out of them.
    this.store?.onChange(() => {
      this.mark('secrets');
      this.mark('draft');
      this.mark('published');
      this.mark('tile-runs');
      // A prepared copy that holds a value goes up redacted, with a fault.
      this.mark('offers');
    });
    const store = this.store;
    // Each project runs as a user of its own; a runner without them keeps none.
    const ids = this.exec.ids;
    const withUsers = ids !== null && (ids.projects?.length ?? 0) >= PROJECT_SLOTS;
    this.projectsRefused = withUsers || (ids === null && opts.projects?.withoutUsers) ? null : `this runner runs without the users project1 to project${PROJECT_SLOTS} that a project runs as, so it keeps no projects`;
    const projectsOpts = opts.projects ?? {};
    const stateDir = opts.agents?.stateDir ?? path.join(this.dir, '.board');
    const slotRoot = withUsers ? PROJECTS_ROOT : (projectsOpts.root ?? path.join(stateDir, 'projects'));
    const outRoot = withUsers ? projectsOpts.secretsOutRoot ?? null : null;
    this.projectOutDir = (slot) => (outRoot ? path.join(outRoot, `project${slot}`) : null);
    this.projects = new ProjectManager({
      log: this.log,
      slotDir: (slot) => path.join(slotRoot, `project${slot}`),
      spawner: (slot) => (withUsers ? this.exec.spawner(`project${slot}`) : plainSpawn),
      endAll: (slot) => (withUsers ? this.exec.endAll(`project${slot}`) : Promise.resolve(0)),
      execUser: (slot) => (withUsers ? (`project${slot}` as ExecUser) : null),
      ...(projectsOpts.helper ? { helper: projectsOpts.helper } : {}),
      ...(projectsOpts.python ? { python: projectsOpts.python } : {}),
      baseEnv: this.scriptEnv,
      commandsTmp: this.exec.tmp('assistant'),
      stateFile: projectsOpts.stateFile ?? path.join(stateDir, 'projects-slots.json'),
      // A `time_zone` and a `language` setting are the account's, as the hub last said them.
      account: () => ({ timeZone: this.scheduler.timeZone, language: this.scheduler.language }),
      hub: {
        record: async () => {
          const got = await this.hub.getProjects();
          return { projects: got.projects as ProjectRecord[] };
        },
        request: (body) => this.hub.postProjectRequest(body),
        done: (id, result) => this.hub.postProjectDone(id, result),
      },
      getSecret: (name) => store?.values().find((v) => v.name === name)?.value ?? null,
      hasSecret: (name) => store?.values().some((v) => v.name === name) ?? false,
      declaredSecrets: () => this.declaredSecrets(),
      createSchema: (name) => this.database.createSchema?.(name) ?? Promise.resolve(),
      bindSlot: (slot, schema) => (withUsers ? this.database.bindSlot?.(slot, schema) ?? Promise.resolve() : Promise.resolve()),
      writeRecordFile: (text) => this.editor.record('projects', text),
      recordFileExists: () => this.editor.hasRecord('projects'),
      overAllowance: () => this.allowance?.refusal() ?? null,
      ...(projectsOpts.ports ? { ports: projectsOpts.ports } : withUsers ? {} : { ports: Array.from({ length: PROJECT_SLOTS }, () => 0) }),
      ...(projectsOpts.testHosts ? { testHosts: projectsOpts.testHosts } : {}),
      ...(projectsOpts.ca ? { ca: projectsOpts.ca } : {}),
      ...(projectsOpts.pythonIndex ? { pythonIndex: projectsOpts.pythonIndex } : {}),
      onChange: () => {
        this.mark('projects');
        this.allowance?.touch();
      },
    });
    // The database keeps its slots' bindings over its starts; when it is ready, each is bound again as
    // the record says (one that changed while it was away is put right).
    this.database.watch((event) => {
      if (event.kind === 'ready') void this.projects.bindAllSlots();
    });
    // A secret that reads a repository is never given to a script, a job or a connect script.
    const scriptSecrets = store
      ? {
          beginRun: (declared: readonly string[], what: Record<string, string>, outDir?: string) => store.beginRun(declared.filter((n) => !this.projects.fetchSecretNames().has(n)), what, outDir),
          redact: (text: string) => store.redact(text),
        }
      : null;
    this.cli = this.agents ? commandRunner(withoutRunnerKeys(this.agents.cliEnv, opts.hub.token), this.agents.home, this.commandPlace()) : null;
    // A CLI is asked for its account's models only while its runs may start and none is going (two
    // starts of it at once might both renew its login file).
    this.monitor = this.agents && this.cli ? new AgentMonitor(this.agents.adapters, this.cli, this.log, (agent) => !!this.access && this.access.refusal(agent) === null && !this.chat?.agentGoing(agent)) : null;
    this.clock = opts.clock ?? systemClock;
    this.sessions = this.agents ? new SessionStore(`${this.agents.stateDir}/sessions.json`) : null;
    this.chat = this.agents && this.sessions
      ? new Chat({
          dir: this.dir,
          git: this.git,
          withGitLock: (fn) => this.withGitLock(fn),
          hub: this.hub,
          log: this.log,
          adapters: this.agents.adapters,
          env: this.agents.runEnv,
          exec: this.exec,
          socketPath: () => this.socket.path,
          sessions: this.sessions,
          timings: { ...this.timings.run, eventIntervalMs: this.timings.eventIntervalMs, keepAliveMs: this.timings.runKeepAliveMs, retryMinMs: this.timings.retryMinMs, retryMaxMs: this.timings.retryMaxMs, ...(this.timings.bridgeDeadlineMs ? { bridgeDeadlineMs: this.timings.bridgeDeadlineMs } : {}) },
          afterRun: () => {
            this.allowance?.touch();
            void this.headCheck.request();
          },
          assistantPathDirs: () => this.projects.assistantPathDirs(),
          timeZone: () => this.scheduler.timeZone,
          // The agent is reported as signed out until its login changes.
          needsSignIn: (agent) => {
            const adapter = this.agents?.adapters[agent];
            const cli = this.cli;
            if (!adapter || !cli) return;
            void (adapter.loginRefused?.(cli) ?? Promise.resolve()).catch(() => {}).then(() => this.refreshAgents('run-needs-sign-in'));
          },
          redact: store ? (text) => store.redact(text) : undefined,
          startAtEnd: store ? (text) => store.startAtEnd(text) : undefined,
          uploads: this.uploadsFor(opts),
        })
      : null;
    const chat = this.chat;
    const sessions = this.sessions;
    this.access =
      this.agents && this.cli && chat && sessions
        ? new AgentAccess({
            file: this.agents.accessFile ?? `${this.agents.stateDir}/agent-access.json`,
            adapters: this.agents.adapters,
            cli: this.cli,
            fetchAccess: () => this.hub.getAgentAccess(),
            log: this.log,
            clock: this.clock,
            timings: { ...DEFAULT_ACCESS_TIMINGS, ...this.timings.access },
            retryMinMs: this.timings.retryMinMs,
            retryMaxMs: this.timings.retryMaxMs,
            stopRuns: (agent, error, dropSession) => chat.stopAgent(agent, error, dropSession),
            forgetSessions: (agent) => void sessions.forgetAgent(agent),
            report: (reason) => this.refreshAgents(reason),
            markReport: () => this.mark('agents'),
          })
        : null;
    const monitor = this.monitor;
    const access = this.access;
    this.checks =
      this.agents && chat
        ? new AgentChecks({
            dir: this.dir,
            repoFiles: this.git.files,
            memoryFiles: this.exec.memoryFiles(this.dir),
            chat,
            adapters: this.agents.adapters,
            exec: this.exec,
            plainHome: this.agents.home,
            hubUrl: this.hub.baseUrl,
            report: (check, report) => this.hub.postCheck(check, report),
            probe: (check) => this.hub.getCheckProbe(check),
            ignoreFolders: () => excludeCheckFolders(this.git, this.log),
            version: async (agent) => (monitor ? (await monitor.current())[agent]?.version ?? null : null),
            refusal: (agent) => access?.refusal(agent) ?? null,
            log: this.log,
            timings: { retryMinMs: this.timings.retryMinMs, retryMaxMs: this.timings.retryMaxMs, ...this.timings.check },
          })
        : null;
    this.editor = new BoardEditor({
      dir: this.dir,
      git: this.git,
      log: this.log,
      withGitLock: (fn) => this.withGitLock(fn),
      runs: chat ? { builderGoing: () => chat.builderGoing, busy: () => chat.busy, whenIdle: () => chat.whenIdle(), adopt: (rel) => chat.adoptUserEdit(rel) } : NO_RUNS,
      uploadDraft: () => this.uploadDraftNow(),
      afterCommit: () => void this.headCheck.request(),
      timings: this.timings.edit,
    });
    // A script reaches the hub only through the socket, which knows it by its session.
    // It is told the workspace's use of its allowance before it starts.
    // A widget that names a project has its script run as the project's
    // user, with the project's environment, in the project's turn.
    const launch: Launch = (spec, extraEnv) => {
      this.allowance?.touch();
      const env = { ...this.allowance?.env(), ...extraEnv, BOARD_SOCKET: this.socket.path };
      const handle = spec.project ? this.projectLaunch(spec, env, opts.launch) : opts.launch(spec, env);
      void handle.started?.then((pid) => {
        if (pid === null) return;
        this.scripts.set(pid, { widget: spec.widget, kind: 'refresh' });
        void handle.done.finally(() => this.scripts.delete(pid));
      });
      return handle;
    };
    this.scheduler = new RefreshScheduler({
      launch,
      log: this.log,
      timeLimitMs: this.timings.refreshTimeLimitMs,
      onStatus: () => this.mark('status'),
      secrets: scriptSecrets ?? undefined,
      secretsOutDir: (spec) => (spec.project ? this.projectSecretsOutDir(spec.project) : undefined),
      // Over the allowance; or a required setting of the widget's project has no value, which waits
      // for the person and is no failure of the script.
      refusal: (spec) => {
        const over = spec.files ? this.allowance?.refusalSentence() : null;
        if (over) return over;
        return spec.project ? this.settingsWait(spec.project) : null;
      },
      ensureDatabase: () => this.ensureDatabase(),
    });
    const allowance = this.allowance;
    this.jobs = new Jobs({
      read: (widget, job) => readJob(this.dir, widget, job, this.git.files),
      spawn: this.exec.spawner('job'),
      env: () => ({ ...this.scriptEnv, ...allowance?.env(), BOARD_SOCKET: this.socket.path, BOARD_TIME_ZONE: this.scheduler.timeZone, BOARD_LANGUAGE: this.scheduler.language }),
      secrets: scriptSecrets,
      project: (spec) => this.projectJob(spec),
      secretsOutDir: opts.jobsOutDir,
      refusal: () => allowance?.refusalSentence() ?? null,
      ensureDatabase: () => this.ensureDatabase(),
      settle: () => this.exec.endAll('job'),
      onStarted: (pid, widget) => this.jobProcesses.set(pid, widget),
      onEnded: (pid) => {
        if (pid !== null) this.jobProcesses.delete(pid);
        void allowance?.afterJob();
      },
      post: (id, event) =>
        this.hub.postJobEvent(id, event).catch((error: unknown) => {
          // The hub has the job's end already (a report again after a restart, or a stop while the
          // workspace was away): done, not an error.
          if (error instanceof HubError && error.status === 409 && error.code === 'job_ended') {
            this.log.info('job.end-known', { job: id });
            return;
          }
          throw error;
        }),
      stateFile: opts.jobsStateFile ?? (opts.agents ? `${opts.agents.stateDir}/jobs.json` : undefined),
      log: this.log,
      timings: { retryMinMs: this.timings.retryMinMs, retryMaxMs: this.timings.retryMaxMs, ...this.timings.jobs },
    });
    this.draftDebounce = new Debouncer(this.timings.draftDebounceMs, () => {
      void this.rescan.request();
    });
    this.rescan = new Coalescer(async () => {
      // The draft first: the hub's data API only knows widgets that are in the draft, so a new
      // widget's first refresh run must come after the upload that adds it.
      this.dirty.add('draft');
      if (!this.retryTimer && !this.stopped) await this.uploads.request();
      await this.syncSchedules();
    });
    this.headCheck = new Coalescer(() => this.checkHead());
    this.uploads = new Coalescer(async () => {
      // The last runs the hub kept, before the first status goes up and the scripts start.
      await this.seedSchedules();
      await this.flush();
      if (this.draftDelivered) this.startScheduler();
    });
    this.watcher = new WorkspaceWatcher(this.dir, {
      log: this.log,
      pollMs: this.timings.pollMs,
      onChange: () => this.draftDebounce.poke(),
      onGitChange: () => void this.headCheck.request(),
    });
    this.sites = new SiteUploads({
      hub: this.hub,
      git: this.git,
      log: this.log,
      onProblems: () => this.mark('draft'),
      onRetry: (ms) => {
        if (this.sitesRetry) clearTimeout(this.sitesRetry);
        this.sitesRetry = setTimeout(() => {
          this.sitesRetry = undefined;
          this.mark('sites');
        }, ms);
        this.sitesRetry.unref?.();
      },
    });
    this.sitesWatcher = new SitesWatcher(this.dir, () => this.mark('sites'));
    this.socket = new BoardSocket({
      listen: opts.socket?.listen ?? null,
      listenFd: opts.socket?.listenFd ?? null,
      inner: opts.socket?.inner ?? null,
      decide: (peer) => place(peer, this.chat?.placeRuns() ?? [], this.runningScripts(), this.exec.ids, [...this.jobProcesses].map(([pid, widget]) => ({ pid, widget, kind: 'job' as const }))),
      hub: this.hub,
      workspaceToken: this.hub.token,
      usage: () => this.usageView(),
      offerCheck: (run, widget) => this.checkOffer(run.token, widget),
      projectAction: (run, method, pathname, body) => this.handleProjectAction(run, method, pathname, body),
      ...this.tablesAndKept.socket(),
      ensureDatabase: () => this.ensureDatabase(),
      endWindow: (widget) => this.scheduler.endWindow(widget),
      ...(this.mail ? { mail: { ask: (peer, placement, body) => this.mail!.ask(peer, placement, body), connections: (peer, placement) => this.mail!.connections(peer, placement) } } : {}),
      log: this.log,
    });
    this.stream = new TriggerStream({
      open: (signal) => this.hub.openTriggers(signal),
      onOpen: () => {
        this.resyncAll('connected');
        // What the manifests declare is made once the hub takes the workspace.
        this.makeDeclaredDatabase();
        // The hub's record decides where each project is, at every connect.
        if (!this.projectsRefused) void this.projects.sync();
        // A change of an agent's time made while the runner was away reaches it now.
        this.access?.connected();
      },
      onEvent: (event) => this.onEvent(event),
      log: this.log,
      minDelayMs: this.timings.retryMinMs,
      maxDelayMs: this.timings.retryMaxMs,
      idleTimeoutMs: this.timings.streamIdleMs,
    });
  }

  /** Where each CLI's short commands run: as its user, in its home. */
  private commandPlace(): CommandPlace | undefined {
    if (!this.exec.ids) return undefined;
    const exec = this.exec;
    return (command) => {
      const user = BINARY_USER[command];
      return user ? { spawn: exec.spawner(user), cwd: exec.home(user) } : null;
    };
  }

  /** What `bin/board files` shows, and the database's state. */
  private usageView(): unknown {
    const db = this.database.state;
    const none = { files: 0, database: 0, limit: 0, over: false, measuredAt: null, filesState: 'missing', unmeasured: { folders: 0, examples: [], truncated: null } };
    return { ...(this.allowance?.view() ?? none), databaseState: db.state, databaseMessage: db.message, job: this.jobs.running };
  }

  private runningScripts(): ScriptPlace[] {
    return [...this.scripts].map(([pid, script]) => ({ pid, ...script }));
  }

  /** The path bin/board connects to. */
  get socketPath(): string {
    return this.socket.path;
  }

  async start(): Promise<void> {
    await this.socket.start();
    this.allowance?.start();
    this.tablesAndKept.start();
    this.head = await this.git.head();
    this.log.info('runner.start', { dir: this.dir, hub: this.hub.baseUrl, head: this.head ?? 'none' });
    await this.store?.load();
    await this.mail?.load();
    // Once at the start, what a CLI's file tools wrote in a run whose end the runner did
    // not see (it was stopped with the container) is made writable for the group too.
    void this.shareAtStart();
    // An end that passed while the workspace was off is acted on now, before the hub
    // is asked, and without it.
    this.access?.load();
    this.access?.start();
    await this.editor.start();
    await this.syncSchedules();
    // The proxy of the projects' users, only where projects can be kept.
    if (!this.projectsRefused) await this.projects.start().catch((error: unknown) => this.log.warn('projects.proxy-failed', { error: errorText(error) }));
    this.watcher.start();
    this.sitesWatcher.start(this.timings.pollMs);
    // Every connect of the trigger stream, the first one right after start included, uploads
    // everything. Refresh scripts start after that first upload round (their data needs the
    // widget on the hub), or after a short grace period when the hub cannot be reached.
    this.stream.start();
    // A job the last start of the runner left behind is reported as ended.
    this.jobs.recover();
    this.schedulerGrace = setTimeout(() => this.startScheduler(), SCHEDULER_GRACE_MS);
    if (this.monitor) {
      // On start (the first upload round sends it), after every sign-in or sign-out, and hourly.
      const asked = this.clock.monotonic();
      void this.monitor.check().then((report) => this.access?.noteReport(report, asked), () => {});
      this.agentsTimer = setInterval(() => this.refreshAgents('hourly'), this.timings.agentsReportMs);
      this.agentsTimer.unref?.();
    }
  }

  /** Every CLI with a writeSharer, everything, as its user; a failure is logged. */
  private async shareAtStart(): Promise<void> {
    if (!this.exec.ids || !this.agents) return;
    for (const adapter of Object.values(this.agents.adapters)) {
      if (!adapter.writeSharer) continue;
      await this.exec.shareWrites(AGENT_USER[adapter.name], adapter.writeSharer, null).catch((error: unknown) => this.log.warn('runner.share-failed', { agent: adapter.name, error: errorText(error) }));
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.log.info('runner.stopping', { runningScripts: this.scheduler.active });
    this.watcher.stop();
    this.sitesWatcher.stop();
    this.draftDebounce.cancel();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.sitesRetry) clearTimeout(this.sitesRetry);
    if (this.schedulerGrace) clearTimeout(this.schedulerGrace);
    if (this.agentsTimer) clearInterval(this.agentsTimer);
    if (this.sleepReady) clearTimeout(this.sleepReady);
    // A run in progress is stopped and its end reported before the trigger stream closes.
    // A sign-out that is going finishes: a login whose time is up must not survive a restart.
    await Promise.all([this.chat?.stop(), this.checks?.stop(), this.login?.shutdown(), this.connect?.shutdown(), this.access?.stop(), this.monitor?.stop(), this.jobs.shutdown()]);
    this.allowance?.stop();
    // Edits from the page that still wait for their commit get it now.
    await this.editor.stop().catch((error: unknown) => this.log.warn('edit.stop-failed', { error: errorText(error) }));
    await Promise.all([this.stream.stop(), this.scheduler.stop()]);
    await this.socket.stop();
    await this.projects.stop().catch(() => {});
    // The database server stops cleanly before the container does.
    await this.database.stop().catch((error: unknown) => this.log.warn('db.stop-failed', { error: errorText(error) }));
    this.log.info('runner.stopped');
  }

  private startScheduler(): void {
    if (this.schedulerStarted || this.stopped) return;
    this.schedulerStarted = true;
    if (this.schedulerGrace) clearTimeout(this.schedulerGrace);
    // A first set-up of the database may take a while; scripts wait for it, up to a
    // limit, and for the first measurement of the allowance, which they are told.
    const wait = this.timings.databaseWaitMs ?? 60_000;
    const measured = this.allowance ? Promise.race([this.allowance.measuredOnce, new Promise((r) => setTimeout(r, wait).unref?.())]) : Promise.resolve();
    // The scripts of a project's widgets need the project where the record has it.
    const projects = this.projectsRefused ? Promise.resolve() : Promise.race([this.projects.firstSync, new Promise((r) => setTimeout(r, wait).unref?.())]);
    void Promise.all([this.database.settled(wait), measured, projects]).then(() => {
      if (!this.stopped) this.scheduler.start();
    });
  }

  /**
   * Once per start, the last runs the hub kept from before it, so that a script runs at the start
   * only when its time has passed. A hub that refuses the question or cannot be reached now leaves
   * the schedules as they were (every script runs at the start).
   */
  private async seedSchedules(): Promise<void> {
    if (this.seeded || this.stopped) return;
    try {
      const seed = await this.hub.getRefreshStatus();
      this.seeded = true;
      this.scheduler.setTimeZone(seed.timeZone);
      this.scheduler.setLanguage(seed.language);
      this.scheduler.seed(seed.widgets);
    } catch (error) {
      if (error instanceof HubError && !error.retryable) {
        this.seeded = true;
        this.log.warn('refresh.seed-refused', { error: errorText(error) });
      }
    }
  }

  /**
   * The trigger `sleep`. In the middle of something it says so (no); otherwise it ends its
   * schedules, commits the page's edits, uploads what it has and says yes, and then waits for its
   * stop (SIGTERM, as for an update). Whether it is busy is looked at once more after the uploads,
   * since something may have begun meanwhile.
   */
  private async getReadyToSleep(): Promise<TriggerResult> {
    const busy = this.sleepBusy();
    if (busy) return { ok: false, message: busy };
    this.scheduler.pause();
    try {
      await this.editor.flush();
      await this.headCheck.request();
      this.dirty.add('status');
      if (!this.retryTimer) await this.uploads.request();
    } catch (error) {
      this.scheduler.resume();
      return { ok: false, message: `what it has could not be uploaded: ${errorText(error)}` };
    }
    const late = this.dirty.size > 0 || this.retryTimer ? 'what it has could not be uploaded to the hub yet' : this.sleepBusy();
    if (late) {
      this.scheduler.resume();
      return { ok: false, message: late };
    }
    if (this.sleepReady) clearTimeout(this.sleepReady);
    this.sleepReady = setTimeout(() => this.awakeAgain('its stop did not come'), this.timings.sleepReadyMs ?? SLEEP_READY_MS);
    this.sleepReady.unref?.();
    this.log.info('sleep.ready');
    return { ok: true, message: '' };
  }

  /** Why it may not sleep now; null when nothing is going. */
  private sleepBusy(): string | null {
    if (this.stopped) return 'the runner is stopping';
    if (this.working > 0) return 'it is carrying out what the hub asked';
    if (this.chat?.busy) return 'an agent run is going';
    if (this.checks?.active) return 'a check of an agent is going';
    if (this.login?.active) return 'a sign-in is in progress';
    if (this.connect?.active) return 'a connection is in progress';
    if (this.jobs.running) return 'a job runs';
    if (this.projects.busy) return 'a project is being fetched or built';
    if (!this.schedulerStarted) return 'the refresh scripts have not started yet';
    return this.scheduler.busy();
  }

  /** Said yes to `sleep`, and not stopped after all: the schedules go on. */
  private awakeAgain(why: string): void {
    if (!this.sleepReady) return;
    clearTimeout(this.sleepReady);
    this.sleepReady = null;
    this.log.info('sleep.not-stopped', { reason: why });
    this.scheduler.resume();
  }

  /** Forgets what the hub has and uploads both snapshots, the history and the refresh status. */
  private resyncAll(reason: string): void {
    delete this.uploaded.draft;
    delete this.uploaded.published;
    delete this.uploaded.history;
    delete this.uploaded.agents;
    delete this.uploaded.secrets;
    delete this.uploaded.mailbox;
    this.offersKnown = null;
    this.tileRunsKnown = null;
    this.sites.forget();
    this.retryAttempt = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.log.info('sync.all', { reason });
    for (const kind of KINDS) this.dirty.add(kind);
    void this.uploads.request();
  }

  /** The draft goes to the hub now, not after the quiet time. */
  private async uploadDraftNow(): Promise<void> {
    if (this.stopped) return;
    this.dirty.add('draft');
    if (this.retryTimer) return; // the hub cannot be reached; the retry takes it
    await this.uploads.request();
  }

  private mark(kind: UploadKind): void {
    if (this.stopped) return;
    this.dirty.add(kind);
    if (!this.retryTimer) void this.uploads.request();
  }

  /**
   * A widget that declares queries or a script that uses the database is a first
   * need, without waiting for it; only while the hub takes the workspace (its stream is connected),
   * so that nothing is made for an account the hub suspended, or before it was asked.
   */
  private makeDeclaredDatabase(): void {
    if (!this.declaresDatabase || this.database.state.state !== 'absent' || !this.stream?.connected) return;
    void this.ensureDatabase().catch((error: unknown) => this.log.warn('db.ensure-failed', { error: errorText(error) }));
  }

  /**
   * The database is made only for a workspace the hub takes. While the
   * hub refuses the workspace's token (its account suspended, its token ended), nothing makes it; a
   * database that is there already stays as it is.
   */
  private ensureDatabase(): Promise<{ ok: boolean; error?: string }> {
    if (this.stream?.refused && this.database.state.state !== 'ready') {
      return Promise.resolve({ ok: false, error: 'the hub does not take this workspace now, so its database is not made' });
    }
    return this.database.ensure();
  }

  private async syncSchedules(): Promise<void> {
    try {
      const { entries, unreadable, needsDatabase } = await readRefreshEntries(this.dir, this.git.files);
      this.scheduler.sync(entries, unreadable);
      this.declaresDatabase = needsDatabase;
      this.makeDeclaredDatabase();
    } catch (error) {
      this.log.error('refresh.scan-failed', { error: errorText(error) });
    }
  }

  private async checkHead(): Promise<void> {
    if (this.stopped) return;
    const head = await this.git.head();
    if (head === this.head) return;
    this.log.info('git.head-changed', { from: this.head ?? 'none', to: head ?? 'none' });
    this.head = head;
    // The draft carries HEAD as its commit, so it changes too.
    this.mark('published');
    this.mark('tile-runs');
    this.mark('sites');
    this.mark('offers');
    this.mark('history');
    this.mark('draft');
  }

  /** Uploads everything marked dirty. On failure the rest waits for a retry with backoff. */
  private async flush(): Promise<void> {
    while (!this.stopped && this.dirty.size > 0) {
      const kind = KINDS.find((k) => this.dirty.has(k)) as UploadKind;
      this.dirty.delete(kind);
      try {
        await this.upload(kind);
        this.retryAttempt = 0;
        if (kind === 'draft' || kind === 'published') this.handoverTries = 0;
      } catch (error) {
        // The hub holds a board for this workspace to take over: take it now, and upload again. A
        // second refusal in a row waits as a failure does, so that nothing loops. An upload that did
        // not hold the hand-over is never answered by taking it again (that would write the hub's
        // files over later commits): it is sent again after the wait, and the hub ends the mark after
        // a few such refusals.
        if (error instanceof HubError && error.status === 409 && error.code === 'handover_pending' && this.handoverTries < 2) {
          this.dirty.add(kind);
          this.handoverTries++;
          try {
            await this.takeHandoverNow();
            continue;
          } catch (taking) {
            const delay = backoffDelay(this.retryAttempt++, this.timings.retryMinMs, this.timings.retryMaxMs);
            this.log.warn('handover.fetch-failed', { error: errorText(taking), retryInMs: delay, effect: 'the uploads wait for the hand-over' });
            this.handoverTries = 0;
            this.retryTimer = setTimeout(() => {
              this.retryTimer = undefined;
              void this.uploads.request();
            }, delay);
            return;
          }
        }
        const retry = error instanceof HubUnreachable || (error instanceof HubError && error.retryable) || (error instanceof HubError && error.status === 409 && error.code.startsWith('handover_'));
        if (!retry) {
          // The hub refused this content (400, 413): retrying the same content cannot help. The next
          // change uploads again.
          this.log.error('upload.rejected', { kind, error: errorText(error) });
          continue;
        }
        this.dirty.add(kind);
        // After the wait, a refusal for the hand-over is answered by taking it again.
        if (error instanceof HubError && error.code.startsWith('handover_')) this.handoverTries = 0;
        const delay = backoffDelay(this.retryAttempt++, this.timings.retryMinMs, this.timings.retryMaxMs);
        this.log.warn('upload.failed', { kind, error: errorText(error), retryInMs: delay });
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined;
          void this.uploads.request();
        }, delay);
        return;
      }
    }
  }

  /**
   * The hub refused an upload because it holds a board for this workspace to take over. Asks for it
   * (throws when the hub does not answer), commits it on top as at the start, and names it in the
   * uploads from now on. A hand-over taken before is not taken again; its commit is what the
   * published view is made of until the hub ends the mark.
   */
  private async takeHandoverNow(): Promise<void> {
    const handover = await this.hub.fetchHandover();
    if (!handover) {
      this.hub.handover = null;
      this.taking = null;
      return;
    }
    const taken = await this.withGitLock(async () => {
      await takeHandover(this.git, handover, this.log, this.exec.ids ? 0o664 : 0o644);
      const read = await readTaken(this.git);
      await foldersInBoard(this.git, this.log);
      return read;
    });
    this.hub.handover = handover.id;
    this.taking = taken?.id === handover.id ? { handover, commit: taken.commit } : null;
    await this.checkHead();
    this.mark('published');
    this.mark('draft');
    // A tile of the board the hub held that declares the database is a
    // first need as any manifest is, at once rather than at the watcher's next look.
    await this.syncSchedules();
  }

  /**
   * The published view while the hand-over waits is the one of the commit that
   * holds it, not of HEAD (a later commit may have changed a handed-over file), uploaded even with a
   * file over a limit left out, and each file of the hand-over it does not hold is named with why.
   * Once the hub takes it, the mark is gone: HEAD's published view follows as usual.
   */
  private async uploadHandedOver(taking: HandoverTaken): Promise<void> {
    const built = await buildPublished(this.git, taking.commit, this.guard);
    const notTaken = notTakenOf(taking.handover, built);
    if (built.skipped.length > 0) this.logSkipped('published', built);
    const snapshot: Snapshot = notTaken.length ? { ...built.snapshot, notTaken } : built.snapshot;
    await this.hub.putSnapshot('published', snapshot);
    this.log.info('handover.ended', { commit: taking.commit.slice(0, 7), files: Object.keys(built.snapshot.files).length, notTaken: notTaken.length || undefined });
    for (const file of notTaken) this.log.warn('handover.file-not-taken', { path: file.path, reason: file.reason });
    this.taking = null;
    this.hub.handover = null;
    delete this.uploaded.published;
    this.mark('published');
    this.mark('draft');
  }

  private logSkipped(kind: string, built: BuiltSnapshot): void {
    for (const s of built.skipped) this.log.warn('snapshot.file-skipped', { kind, path: s.path, reason: s.reason });
  }

  private async upload(kind: UploadKind): Promise<void> {
    switch (kind) {
      case 'draft': {
        const head = await this.git.head();
        const built = await buildDraft(this.dir, head, this.guard);
        // Files left out, and a commit that could not be published, travel with the draft.
        const blocked = this.publishBlocked && this.publishBlocked.commit === head ? this.publishBlocked : null;
        // What keeps a site out is told with the draft too.
        const problems = [...problemsFor(built.skipped, blocked), ...this.sites.problems(), ...this.tileRunProblems].slice(0, MAX_PROBLEMS);
        const snapshot: Snapshot = problems.length ? { ...built.snapshot, problems } : built.snapshot;
        const hash = snapshotHash(snapshot);
        if (hash === this.uploaded.draft) return;
        this.logSkipped('draft', built);
        await this.hub.putSnapshot('draft', snapshot);
        this.uploaded.draft = hash;
        this.draftDelivered = true;
        this.editor.noteDraft(snapshot.files['board.json']);
        this.log.info('upload.draft', { commit: snapshot.commit.slice(0, 7) || 'none', files: Object.keys(snapshot.files).length, bytes: built.bytes, problems: problems.length || undefined });
        return;
      }
      case 'published': {
        if (this.taking && !(await this.git.resolveCommit(this.taking.commit))) {
          this.log.warn('handover.commit-gone', { commit: this.taking.commit.slice(0, 7), effect: 'the published view of the latest commit goes instead' });
          this.taking = null;
        }
        if (this.taking) {
          await this.uploadHandedOver(this.taking);
          return;
        }
        const head = await this.git.head();
        if (!head) {
          this.log.warn('upload.skipped', { kind, reason: 'the repository has no commits yet' });
          return;
        }
        const built = await buildPublished(this.git, head, this.guard);
        if (built.skipped.length > 0) {
          // A commit with a file over a limit is not published at all: the last good published
          // snapshot stays, with its audiences, and the draft reports why.
          if (this.publishBlocked?.commit !== head) {
            this.publishBlocked = { commit: head, skipped: built.skipped };
            this.logSkipped('published', built);
            this.log.warn('upload.published-withheld', { commit: head.slice(0, 7), files: built.skipped.length });
            this.mark('draft');
          }
          return;
        }
        if (this.publishBlocked) {
          this.publishBlocked = null;
          this.mark('draft');
        }
        if (built.hash === this.uploaded.published) return;
        await this.hub.putSnapshot('published', built.snapshot);
        this.uploaded.published = built.hash;
        this.log.info('upload.published', { commit: head.slice(0, 7), files: Object.keys(built.snapshot.files).length, bytes: built.bytes });
        return;
      }
      case 'tile-runs':
        await this.uploadTileRuns();
        return;
      case 'offers':
        await this.uploadOffers();
        return;
      case 'sites':
        await this.sites.upload(await this.git.head());
        return;
      case 'history': {
        const head = await this.git.head();
        if (!head) return;
        const commits = await this.git.history(MAX_HISTORY, head);
        const key = `${head}:${commits.length}:${commits[commits.length - 1]?.sha ?? ''}`;
        if (key === this.uploaded.history) return;
        // Each widget's own history goes with it. Should git fail at that, the board's
        // history still goes up, and a widget's history waits for the next change.
        const started = Date.now();
        let body: HistoryBody = { head, commits };
        try {
          body = await historyBody(this.git, head, commits);
        } catch (error) {
          this.log.warn('history.widgets-failed', { error: errorText(error) });
        }
        await this.hub.putHistory(body);
        this.uploaded.history = key;
        this.log.info('upload.history', { head: head.slice(0, 7), commits: commits.length, widgets: body.widgets ? Object.keys(body.widgets).length : undefined, ms: Date.now() - started });
        return;
      }
      case 'status': {
        const widgets = this.scheduler.status();
        const account = await this.hub.putRefreshStatus(widgets);
        this.scheduler.setTimeZone(account.timeZone);
        this.scheduler.setLanguage(account.language);
        return;
      }
      case 'projects': {
        await this.hub.putProjectState(this.projects.status());
        return;
      }
      case 'secrets': {
        if (!this.store) return;
        // Names and times only, never a value. `protected` only with separate users, where no agent
        // and no script can read the store.
        const report = { secrets: this.store.list(), publicKey: this.store.publicKey, ...(this.exec.ids ? { protected: true as const } : {}) };
        const key = JSON.stringify(report);
        if (key === this.uploaded.secrets) return;
        await this.hub.putSecrets(report);
        this.uploaded.secrets = key;
        this.log.info('upload.secrets', { count: report.secrets.length });
        return;
      }
      case 'mailbox': {
        if (!this.mail) return;
        // The server's name, since when and whether refused; never the user name or the password.
        const report = { mailbox: this.mail.view() };
        const key = JSON.stringify(report);
        if (key === this.uploaded.mailbox) return;
        try {
          await this.hub.putMailbox(report);
        } catch (error) {
          // A hub whose operator has not switched mailboxes on has no such path: nothing to report.
          if (!(error instanceof HubError && error.status === 404)) throw error;
        }
        this.uploaded.mailbox = key;
        this.log.info('upload.mailbox', { connected: report.mailbox !== null });
        return;
      }
      case 'agents': {
        if (!this.monitor) return;
        // Where a login whose time is up could not be removed, `detail` says so.
        const checked = await this.monitor.current();
        const report = this.access ? this.access.overlay(checked) : checked;
        const key = JSON.stringify(report);
        if (key === this.uploaded.agents) return;
        await this.hub.putAgents(report);
        this.uploaded.agents = key;
        this.log.info('upload.agents');
        return;
      }
    }
  }

  /**
   * The files of each tile that runs at a connector, at the latest commit, go to the hub when their
   * digest differs from what it has; a tile that no longer runs at one, or whose files cannot go, is
   * deleted there. What keeps a tile's files back travels with the draft.
   */
  private async uploadTileRuns(): Promise<void> {
    if (this.tileRunsKnown === null) {
      try {
        this.tileRunsKnown = await this.hub.listTileRuns();
      } catch (error) {
        // A hub without connectors (a local board) has nothing to take.
        if (!(error instanceof HubError && error.status === 404)) throw error;
        return;
      }
    }
    const known = this.tileRunsKnown;
    const head = await this.git.head();
    const built = head ? await buildTileRuns(this.git, head, this.guard) : { runs: new Map<string, TileRun>(), problems: [] };
    if (JSON.stringify(built.problems) !== JSON.stringify(this.tileRunProblems)) {
      this.tileRunProblems = built.problems;
      this.mark('draft');
    }
    for (const [widget, run] of built.runs) {
      if (known.get(widget) === run.digest) continue;
      try {
        await this.hub.putTileRun(widget, { commit: run.commit, files: run.files.map((f) => ({ path: f.path, exec: f.exec, content: f.bytes.toString('base64') })) });
        known.set(widget, run.digest);
        this.log.info('upload.tile-run', { widget, files: run.files.length, digest: run.digest.slice(0, 12) });
      } catch (error) {
        // The hub refuses the files of a tile its published view does not mark (yet): not again until they change.
        if (error instanceof HubError && !error.retryable) {
          this.log.warn('upload.tile-run-rejected', { widget, error: errorText(error) });
          known.set(widget, run.digest);
          continue;
        }
        throw error;
      }
    }
    for (const widget of [...known.keys()]) {
      if (built.runs.has(widget)) continue;
      await this.hub.deleteTileRun(widget);
      known.delete(widget);
      this.log.info('upload.tile-run-deleted', { widget });
    }
  }

  /**
   * The prepared copies of the latest commit go to the hub, each when it differs
   * from what the hub has; a copy whose folder is gone is deleted there. After a connect the hub is
   * asked first what it has.
   */
  private async uploadOffers(): Promise<void> {
    if (this.offersKnown === null) this.offersKnown = await this.hub.listOffers();
    const known = this.offersKnown;
    const head = await this.git.head();
    const found = head ? await offersAt(this.git, head) : { offers: new Map(), skipped: [] };
    for (const name of found.skipped) this.log.warn('offers.skipped', { folder: `offers/${name.slice(0, 60)}`, reason: 'not a widget name' });
    const names = [...found.offers.keys()].sort();
    if (names.length > MAX_OFFERS) this.log.warn('offers.too-many', { found: names.length, uploaded: MAX_OFFERS });
    const wanted = new Map(names.slice(0, MAX_OFFERS).map((name) => [name, prepareCopy(found.offers.get(name)!, this.store)]));
    for (const [widget, copy] of wanted) {
      if (known.get(widget) === copy.hash) continue;
      try {
        await this.hub.putOffer(widget, { commit: head ?? '', files: copy.files, problems: copy.problems, hash: copy.hash });
        known.set(widget, copy.hash);
        this.log.info('upload.offer', { widget, files: copy.files.length, problems: copy.problems.length || undefined });
      } catch (error) {
        // A copy the hub refuses is not sent again until it changes; the others still go.
        if (error instanceof HubError && !error.retryable) {
          this.log.warn('upload.offer-rejected', { widget, error: errorText(error) });
          known.set(widget, copy.hash);
          continue;
        }
        throw error;
      }
    }
    for (const widget of [...known.keys()]) {
      if (wanted.has(widget)) continue;
      await this.hub.deleteOffer(widget);
      known.delete(widget);
      this.log.info('upload.offer-deleted', { widget });
    }
  }

  /**
   * `bin/board library prepare <widget> --check` in a builder run. The copy in the folder, judged
   * by the runner's rules (only the files an offer may hold, and no secret's value: it goes up
   * redacted, with a fault), then by the hub's, with the run's token; the hub's answer as it came.
   */
  private async checkOffer(token: string, widget: string): Promise<{ status: number; contentType: string | null; body: Buffer }> {
    const entries = await offerInFolder(this.git.files, widget);
    if (!entries) {
      const body = JSON.stringify({ error: { code: 'not_prepared', message: `offers/${widget}/ does not exist: run bin/board library prepare ${widget} first` } });
      return { status: 404, contentType: 'application/json', body: Buffer.from(body) };
    }
    const copy = prepareCopy(entries, this.store);
    return this.hub.forward('POST', '/api/library/check', Buffer.from(JSON.stringify({ widget, files: copy.files, problems: copy.problems })), 'application/json', token, 30_000);
  }

  /**
   * `library-take`. Checked whole first; then the files go into a free
   * widgets/<name>/ in one commit, under the git lock, as a writer of the repository that an
   * assistant run's check does not take for its own; then the new HEAD and the draft go up.
   */
  private async take(trigger: Trigger): Promise<TriggerResult> {
    const take = parseTake(trigger, (name) => this.projects.packagesAt(name));
    if ('error' in take) return { ok: false, message: take.error };
    await this.editor.flush();
    const run = () => takeEntry(this.git, take);
    const result = await this.withGitLock(() => (this.chat ? this.chat.asRepoWriter(run) : run()));
    if (result.ok) {
      this.log.info('take.done', { entry: take.entry, widget: result.widget, commit: result.commit?.slice(0, 7) });
      await this.headCheck.request();
      await this.syncSchedules();
      await Promise.race([this.uploadDraftNow().catch(() => {}), sleep(TAKE_UPLOAD_WAIT_MS)]);
    }
    return { ok: result.ok, message: result.message, ...(result.messageSaid ? { messageSaid: result.messageSaid } : {}), ...(result.widget ? { widget: result.widget } : {}) };
  }

  /** `library-update-check`: the facts of a taken tile as it is now, for the update's dialog; nothing is written. */
  private async checkUpdate(trigger: Trigger): Promise<TriggerResult> {
    const check = parseUpdateCheck(trigger);
    if ('error' in check) return { ok: false, message: check.error };
    await this.editor.flush();
    const result = await checkTile(this.git, check);
    return { ok: result.ok, message: result.message, ...(result.messageSaid ? { messageSaid: result.messageSaid } : {}), ...(result.tile ? { tile: result.tile } : {}) };
  }

  /**
   * `library-update`: the person's yes to an update of a taken tile. Checked whole first, as a
   * take; then its taken files are replaced in one commit under the git lock, as a writer of the
   * repository (as a take), and the new HEAD and the draft go up.
   */
  private async update(trigger: Trigger): Promise<TriggerResult> {
    const update = parseUpdate(trigger, (name) => this.projects.packagesAt(name));
    if ('error' in update) return { ok: false, message: update.error };
    await this.editor.flush();
    const run = () => updateEntry(this.git, update);
    const result = await this.withGitLock(() => (this.chat ? this.chat.asRepoWriter(run) : run()));
    if (result.ok) {
      this.log.info('update.done', { entry: update.entry, widget: update.widget, commit: result.commit?.slice(0, 7) });
      await this.headCheck.request();
      await this.syncSchedules();
      await Promise.race([this.uploadDraftNow().catch(() => {}), sleep(TAKE_UPLOAD_WAIT_MS)]);
    }
    return { ok: result.ok, message: result.message, ...(result.messageSaid ? { messageSaid: result.messageSaid } : {}), ...(result.widget ? { widget: result.widget } : {}) };
  }

  /**
   * `playbook-set`: the person switched a tile's instructions for the assistant off or on. One commit
   * under the git lock, as the repository's writer (as a take), and the draft goes up, so that the
   * hub sees the file gone or back before it answers the page.
   */
  private async setPlaybook(trigger: Trigger): Promise<TriggerResult> {
    const set = parsePlaybookSet(trigger);
    if ('error' in set) return { ok: false, message: set.error };
    await this.editor.flush();
    const run = () => setPlaybook(this.git, set);
    const result = await this.withGitLock(() => (this.chat ? this.chat.asRepoWriter(run) : run()));
    if (result.ok) {
      this.log.info('playbook.set', { widget: set.widget, on: set.on, commit: result.commit?.slice(0, 7) });
      if (result.commit) await this.headCheck.request();
      await Promise.race([this.uploadDraftNow().catch(() => {}), sleep(TAKE_UPLOAD_WAIT_MS)]);
    }
    return { ok: result.ok, message: result.message, ...(result.messageSaid ? { messageSaid: result.messageSaid } : {}) };
  }

  /**
   * `publish`. The runner fetches what the hub checked, checks it again, takes it as one
   * commit under the git lock as the repository's writer (as a take), sends the new HEAD up, and then
   * tells the hub how it went on the publish's own path, so that the source hears of it only once the
   * board has it.
   */
  private async publish(trigger: Trigger): Promise<TriggerResult> {
    const publish = parsePublishTrigger(trigger);
    if ('error' in publish) return { ok: false, message: publish.error };
    let result: PublishResult;
    try {
      const body = await this.hub.fetchPublish(publish.id, publish.kind === 'site' ? PUBLISH_SITE_MAX_BYTES : PUBLISH_WIDGET_MAX_BYTES);
      await this.editor.flush();
      if (publish.kind === 'widget') {
        const widget = parsePublishedWidget(body, publish);
        if ('error' in widget) result = { ok: false, code: 'invalid', message: widget.error };
        else {
          const run = () => publishWidget(this.git, publish, widget, () => this.hub.publishTake(publish.id));
          result = await this.withGitLock(() => (this.chat ? this.chat.asRepoWriter(run) : run()));
        }
      } else {
        const site = parsePublishedSite(body, publish);
        if ('error' in site) result = { ok: false, code: 'invalid', message: site.error };
        else {
          const run = () =>
            publishSite(this.git, {
              name: publish.name,
              manifestText: site.manifestText,
              files: site.files,
              message: `Publish site ${publish.name} from ${publish.source} (${publish.version})`, // said-ignore: a commit message
              // A source replaces only a site that it published, as HEAD's site.json says.
              mayReplace: (existing) => existing === null || publishedBy(existing, publish.source),
              tile: publish.place ? { title: site.title } : null,
              beforeCommit: () => this.hub.publishTake(publish.id),
            });
          const taken = await this.withGitLock(() => (this.chat ? this.chat.asRepoWriter(run) : run()));
          if (taken.ok) result = { ok: true, commit: taken.commit };
          else if (taken.code === 'not_yours' || taken.code === 'too_many_sites' || taken.code === 'workspace_changes' || taken.code === 'ended') result = { ok: false, code: taken.code, message: taken.message };
          else if (taken.code === 'invalid_site') result = { ok: false, code: 'invalid', message: taken.message };
          else if (/not uptodate|would be overwritten/i.test(taken.message)) result = { ok: false, code: 'workspace_changes', message: 'the folder has changes that are not committed yet; nothing was written' };
          else result = { ok: false, code: 'failed', message: taken.message };
        }
      }
    } catch (error) {
      result = { ok: false, code: 'failed', message: errorText(error).slice(0, 300) };
    }
    if (result.ok) {
      this.log.info('publish.done', { kind: publish.kind, name: publish.name, source: publish.source, commit: result.commit.slice(0, 7) });
      await this.headCheck.request();
      await this.syncSchedules();
      await Promise.race([this.uploadDraftNow().catch(() => {}), sleep(TAKE_UPLOAD_WAIT_MS)]);
    } else this.log.warn('publish.refused', { kind: publish.kind, name: publish.name, source: publish.source, code: result.code });
    // A publish the hub ended before the commit is gone there; nothing is told.
    if (!result.ok && result.code === 'ended') return { ok: false, message: result.message };
    const done = result.ok ? { ok: true, commit: result.commit } : { ok: false, code: result.code, message: result.message };
    for (let attempt = 0; attempt < 3 && !this.stopped; attempt++) {
      try {
        await this.hub.publishDone(publish.id, done);
        break;
      } catch (error) {
        if (error instanceof HubError && !error.retryable) {
          this.log.warn('publish.done-rejected', { id: publish.id, error: errorText(error) });
          break;
        }
        await sleep(1000 * (attempt + 1));
      }
    }
    return result.ok ? { ok: true, message: '' } : { ok: false, message: result.message };
  }

  /** A widget file with the value of a secret in it is left out of the snapshots. */
  private readonly guard = (text: string): string | null => this.store?.foundIn(text) ?? null;

  /**
   * The board's files at the newest commit, for the person's download, answered
   * on the hub's path for `id`; what could not be read is said there instead. Edits from the page that
   * wait for their commit are committed first, so that the newest commit holds them.
   */
  private async exportFiles(id: string): Promise<TriggerResult> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, message: 'export needs the id the hub waits for' };
    let body: Buffer;
    let counts = { files: 0, left: 0, bytes: 0 };
    try {
      await this.editor.flush().catch(() => {});
      const built = await buildExport(this.git, this.guard);
      body = exportBody(built);
      counts = { files: built.files.length, left: built.left.length + built.leftMore, bytes: body.length };
    } catch (error) {
      body = exportFailedBody(errorText(error));
    }
    try {
      await this.hub.putExport(id, body);
      this.log.info('export.sent', counts);
      return { ok: true, message: '' };
    } catch (error) {
      this.log.warn('export.refused', { error: errorText(error).slice(0, 200) });
      return { ok: false, message: errorText(error) };
    }
  }

  /** Checks the agent CLIs again and sends the report when it changed. */
  private refreshAgents(reason: string): void {
    if (!this.monitor || this.stopped) return;
    this.log.info('agents.refresh', { reason });
    const asked = this.clock.monotonic();
    void this.monitor.check().then(
      (report) => {
        this.access?.noteReport(report, asked);
        this.mark('agents');
      },
      () => {},
    );
  }

  // ---------------------------------------------------------------- triggers

  private onEvent(event: SseEvent): void {
    const taken = takeTrigger(event, { seen: this.triggers, carryOut: (trigger) => this.handle(trigger), log: this.log, needsType: false });
    if (!taken) return;
    const { id, type } = taken.trigger;
    // A query and the database's view are answered on their own path, once; a
    // job reports through its events. None of these four gets a trigger result.
    if (OWN_ANSWER.has(type)) return;
    void taken.result.then((result) => answerTrigger(() => this.hub.postTriggerResult(id, result), { id, log: this.log, retryMinMs: this.timings.retryMinMs, stopped: () => this.stopped }));
  }

  private async handle(trigger: Trigger): Promise<TriggerResult> {
    const started = Date.now();
    // Work the hub gives after a yes to `sleep` means it is not stopped after all (what only reads
    // or sets something for later does not).
    if (trigger.type !== 'sleep' && !QUIET.has(trigger.type)) this.awakeAgain(`the hub asked for ${String(trigger.type).slice(0, 40)}`);
    // What it carries out for the hub keeps it from saying yes, a query aside.
    const counted = trigger.type !== 'sleep' && !QUERIES.has(trigger.type);
    if (counted) this.working++;
    try {
      return await this.carryOut(trigger, started);
    } finally {
      if (counted) this.working--;
    }
  }

  private async carryOut(trigger: Trigger, started: number): Promise<TriggerResult> {
    // Ids and names only: a login-code trigger carries the encrypted code, a run its prompt.
    const field = (key: string) => (typeof trigger[key] === 'string' && ID.test(trigger[key] as string) ? (trigger[key] as string) : undefined);
    const edit = trigger.type === 'board-edit' ? (['layout', 'page', 'theme'].filter((k) => trigger[k] !== undefined).join(',') || '?') : undefined;
    this.log.info('trigger.received', {
      id: trigger.id, type: trigger.type, sha: field('sha'), widget: field('widget'), run: field('run'), login: field('login'), connect: field('connect'), agent: field('agent'), check: field('check'),
      until: trigger.type === 'access-set' ? String(trigger.signedInUntil).slice(0, 40) : trigger.type === 'pause' ? String(trigger.until ?? null).slice(0, 40) : undefined,
      mode: field('mode'), origin: field('origin'), model: field('model'), effort: field('effort'), edit, name: trigger.type.startsWith('secret-') ? field('name') : undefined,
      job: field('job'), entry: field('entry'),
    });
    let result: TriggerResult;
    try {
      switch (trigger.type) {
        case 'restore':
          if (typeof trigger.sha !== 'string') {
            result = { ok: false, message: 'restore needs "sha"' };
            break;
          }
          // With "widget", that widget's folder only; a name that is not a widget's is refused.
          if (trigger.widget !== undefined && (typeof trigger.widget !== 'string' || !WIDGET_NAME.test(trigger.widget))) {
            result = { ok: false, message: 'restore needs "widget" to be a widget name' };
            break;
          }
          // Edits from the page get their own commit first, so the history says what they were.
          await this.editor.flush();
          result = await this.withGitLock(() => this.restore(trigger.sha as string, trigger.widget as string | undefined));
          break;
        case 'board-edit':
          result = await this.editor.apply(trigger);
          break;
        case 'refresh':
          result = typeof trigger.widget === 'string' ? await this.scheduler.runNow(trigger.widget) : { ok: false, message: 'refresh needs "widget"' };
          break;
        case 'sync':
          result = await this.syncNow();
          break;
        case 'sleep':
          result = await this.getReadyToSleep();
          break;
        case 'agent-run':
          result = this.chat ? await this.startRun(this.chat, trigger, started) : NO_AGENTS;
          break;
        case 'run-cancel':
          result = this.chat ? await this.chat.cancel(trigger.run) : NO_AGENTS;
          break;
        case 'agent-check':
          result = this.checks ? this.checks.start(trigger) : NO_AGENTS;
          break;
        case 'login-start':
          result = this.startLogin(trigger.login, trigger.agent);
          break;
        case 'login-code':
          result = this.loginCode(trigger);
          break;
        case 'login-cancel':
          result = await this.cancelLogin(trigger.login);
          break;
        case 'logout':
          result = this.access ? await this.access.signOutRequested(trigger.agent) : NO_AGENTS;
          break;
        case 'access-set':
        case 'pause':
        case 'resume':
          result = this.access ? await this.access.handleTrigger(trigger) : NO_AGENTS;
          break;
        case 'secret-set':
          result = this.store ? await this.store.setEncrypted(trigger.name, { ephemeralKey: trigger.ephemeralKey, iv: trigger.iv, ciphertext: trigger.ciphertext }) : NO_SECRETS;
          break;
        case 'secret-delete':
          result = this.store ? await this.store.remove(trigger.name) : NO_SECRETS;
          break;
        case 'mail-set':
          result = this.mail ? await this.mail.set(trigger.server, { ephemeralKey: trigger.ephemeralKey, iv: trigger.iv, ciphertext: trigger.ciphertext }) : NO_MAIL;
          break;
        case 'mail-test':
          result = this.mail ? await this.mail.test() : NO_MAIL;
          break;
        case 'mail-delete':
          result = this.mail ? await this.mail.remove() : NO_MAIL;
          break;
        case 'connect-start':
          result = await this.startConnect(trigger.connect, trigger.widget);
          break;
        case 'connect-code':
          result = this.connectCode(trigger);
          break;
        case 'connect-cancel':
          result = await this.cancelConnect(trigger.connect);
          break;
        case 'db-query':
        case 'db-info':
          result = await this.answerDatabase(trigger);
          break;
        case 'job-start':
          result = await this.jobs.start(trigger);
          break;
        case 'job-stop':
          result = await this.jobs.stop(trigger.id);
          break;
        case 'library-take':
          result = await this.take(trigger);
          break;
        case 'library-update-check':
          result = await this.checkUpdate(trigger);
          break;
        case 'library-update':
          result = await this.update(trigger);
          break;
        case 'playbook-set':
          result = await this.setPlaybook(trigger);
          break;
        case 'publish':
          result = await this.publish(trigger);
          break;
        case 'project-apply':
          result = await this.applyProject(trigger);
          break;
        case 'project-remove':
          result = await this.projects.remove(typeof trigger.name === 'string' ? trigger.name : '');
          break;
        case 'project-settings':
          result = this.projectsRefused ? { ok: true, message: '' } : this.projects.setValues(trigger);
          break;
        case 'export':
          result = await this.exportFiles(trigger.id);
          break;
        default:
          result = TablesAndKept.TRIGGERS.has(trigger.type) ? await this.tablesAndKept.trigger(trigger) : { ok: false, message: `unknown trigger type "${String(trigger.type)}"` };
      }
    } catch (error) {
      result = { ok: false, message: errorText(error) };
    }
    // The hub takes 2,000 characters of a message; a code goes only with a whole one.
    if (result.messageSaid && result.message.length >= 2000) result = { ok: result.ok, message: result.message };
    const fields = { id: trigger.id, type: trigger.type, ok: result.ok, ms: Date.now() - started, message: result.message.slice(0, 200) || undefined };
    if (result.ok) this.log.info('trigger.done', fields);
    else this.log.warn('trigger.failed', fields);
    return result;
  }

  // ------------------------------------------------------------ projects

  /** The secrets store for scripts, jobs and connect scripts: never a secret that reads a repository. */
  private projectsSecrets(): { beginRun(declared: readonly string[], what: Record<string, string>, outDir?: string): Promise<SecretRun>; redact(text: string): string } | null {
    const store = this.store;
    if (!store) return null;
    return {
      beginRun: (declared, what, outDir) => store.beginRun(declared.filter((n) => !this.projects.fetchSecretNames().has(n)), what, outDir),
      redact: (text) => store.redact(text),
    };
  }

  /**
   * Where a script or job of a widget that names `project` runs: as the project's
   * user, with its environment, in its turn (taken here; `release` gives it back and ends every
   * process of that user). A sentence when it cannot run now.
   */
  private projectPlace(project: string, kind: 'script' | 'job', secrets: readonly string[]): { refused: string } | (ProjectPlace & { user: ExecUser | null; secretsOutDir: string | null; settings: Record<string, string> }) {
    if (this.projectsRefused) return { refused: this.projectsRefused };
    const place = this.projects.scriptPlace(project);
    if ('refused' in place) return place;
    const release = this.projects.takeTurn(project, kind);
    if (!release) return { refused: `the project ${project} is busy (its job runs, or the runner fetches or builds it); it runs again at its next turn` };
    return {
      spawn: place.user ? this.exec.spawner(place.user) : plainSpawn,
      env: this.projects.envFor(project, this.scriptEnv),
      // Its settings, never under a name the script declares as a secret.
      settings: this.projects.settingsEnv(project, secrets),
      user: place.user,
      secretsOutDir: this.projectOutDir(place.slot),
      release,
    };
  }

  /**
   * Why a program of a widget that names `project` waits for the person: a required setting of the
   * project has no value (the log names the settings, never a value); null when none is missing.
   */
  private settingsWait(project: string): Waiting | null {
    if (this.projectsRefused) return null;
    const missing = this.projects.settingsMissing(project);
    if (missing.length === 0) return null;
    this.log.info('projects.settings-missing', { project, settings: missing.map((s) => s.env).join(',') });
    return { waits: missingSentence(project, missing), why: 'a required setting of its project is not set' };
  }

  /**
   * The folder of the BOARD_SECRETS_OUT of a refresh script of a widget that names `project`,
   * made before the script takes the project's turn (projectLaunch checks that it is still the
   * project's); null for a private folder of the runner's.
   */
  private projectSecretsOutDir(project: string): string | null {
    if (this.projectsRefused) return null;
    const place = this.projects.scriptPlace(project);
    return 'refused' in place ? null : this.projectOutDir(place.slot);
  }

  /** A project's refresh script, which waits in the turn of scripts like every other. */
  private projectLaunch(spec: ScriptSpec, env: Record<string, string>, launch: Launch): ScriptHandle {
    const place = this.projectPlace(spec.project!, 'script', spec.secrets);
    const refused = (error: string): ScriptHandle => ({ done: Promise.resolve({ code: null, signal: null, stderr: '', error }), started: Promise.resolve(null), kill: () => {} });
    if ('refused' in place) return refused(place.refused);
    // Its BOARD_SECRETS_OUT was made before it took the turn: in the folder of the slot the project
    // had then. Only a file in its user's own folder is one the script can write and no other user can.
    const out = env.BOARD_SECRETS_OUT;
    if (out && place.secretsOutDir && path.dirname(out) !== place.secretsOutDir) {
      void place.release();
      return refused(`the project ${spec.project} changed its place while its script was prepared; it runs again at its next turn`);
    }
    let inner: ScriptHandle;
    try {
      // In three layers: its settings, then the secrets and the platform's own, then the project's place.
      inner = launch({ ...spec, ...(place.user ? { user: place.user } : {}) }, layered(place.settings, env, place.env) as Record<string, string>);
    } catch (error) {
      void place.release();
      throw error;
    }
    // The script's end is its program's. The end of every process of the
    // project's user follows it and holds the project's turn, never the scheduler's slot.
    void inner.done.then(() => place.release(), () => place.release());
    return { done: inner.done, started: inner.started, kill: () => inner.kill() };
  }

  private projectJob(spec: JobSpec): null | { refused: string | Sentence } | ProjectPlace {
    if (!spec.project) return null;
    // A required setting without a value: not started, as a refresh script is not.
    const waiting = this.settingsWait(spec.project);
    if (waiting) return { refused: say('refresh.not_started', { reason: waiting.waits }) };
    return this.projectPlace(spec.project, 'job', spec.secrets);
  }

  /** The secrets any widget declares (its refresh, connect and jobs), read as work. */
  private async declaredSecrets(): Promise<Set<string>> {
    const out = new Set<string>();
    const widgets = await this.git.files.list('widgets').catch(() => []);
    const names = widgets.filter((w) => w.type === 'dir' && WIDGET_NAME.test(w.name)).map((w) => w.name);
    const read = await this.git.files.batch(names.map((n) => ({ op: 'read', path: `widgets/${n}/widget.json` })));
    for (const r of read) {
      if (!r?.ok || r.type !== 'file') continue;
      try {
        const m = JSON.parse(Buffer.from(String(r.data), 'base64').toString('utf8')) as Record<string, any>;
        const lists = [m?.refresh?.secrets, m?.connect?.secrets, ...Object.values(m?.jobs && typeof m.jobs === 'object' ? m.jobs : {}).map((j: any) => j?.secrets)];
        for (const list of lists) if (Array.isArray(list)) for (const n of list) if (typeof n === 'string') out.add(n);
      } catch {
        // not JSON: declares nothing
      }
    }
    return out;
  }

  private async handleProjectAction(run: RunPlace, method: string, pathname: string, body: unknown): Promise<SocketAnswer> {
    const json = (status: number, data: unknown): SocketAnswer => ({ status, contentType: 'application/json', body: Buffer.from(JSON.stringify(data)) });
    const refused = (message: string) => json(400, { error: { code: 'project_refused', message } });
    if (method === 'GET' && pathname === '/runner/projects') {
      return json(200, { projects: this.projects.list(), slots: PROJECT_SLOTS, ...(this.projectsRefused ? { refused: this.projectsRefused } : {}) });
    }
    if (this.projectsRefused) return refused(this.projectsRefused);
    // What a package's contract declares and offers: any run may read it, as it may list.
    const shown = /^\/runner\/projects\/([a-z][a-z0-9_]{0,31})\/(settings|commands)$/.exec(pathname);
    if (method === 'GET' && shown) {
      const result = shown[2] === 'settings' ? await this.projects.settingsShown(shown[1]!) : await this.projects.commandsShown(shown[1]!);
      return result.ok ? json(200, { text: result.text, ...('names' in result ? { names: result.names } : {}) }) : refused(result.error);
    }
    const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    if (method === 'POST' && pathname === '/runner/projects/add') {
      // The person's own message of this builder run, never a suggestion passed on.
      const result = await this.projects.requestAdd(this.chat?.activeBuilderPrompt(run.run) ?? '', obj);
      return result.ok ? json(202, { text: result.text }) : refused(result.error);
    }
    const match = /^\/runner\/projects\/([a-z][a-z0-9_]{0,31})\/(env|update|diff)$/.exec(pathname);
    if (method === 'POST' && match) {
      const result = match[2] === 'env' ? await this.projects.buildEnv(match[1]!) : match[2] === 'diff' ? await this.projects.diff(match[1]!, obj) : await this.projects.requestUpdate(match[1]!, obj);
      return result.ok ? json(match[2] === 'update' ? 202 : 200, { text: result.text }) : refused(result.error);
    }
    return json(404, { error: { code: 'not_found', message: `no such project path: ${method} ${pathname.slice(0, 80)}` } });
  }

  /** A project's service went; that project fails for now. */
  projectServiceGone(user: string): void {
    const slot = Number(/^project(\d+)$/.exec(user)?.[1]);
    if (Number.isInteger(slot)) this.projects.serviceGone(slot);
  }

  /** The trigger `project-apply`: the person said yes to a request; its answer goes on its own path. */
  private async applyProject(trigger: Trigger): Promise<TriggerResult> {
    if (!ID.test(trigger.id)) return { ok: false, message: 'a trigger needs a valid "id"' };
    const t = trigger as unknown as Record<string, unknown>;
    const common = {
      id: trigger.id,
      kind: t.kind === 'update' ? ('update' as const) : ('add' as const),
      name: String(t.name ?? ''),
      hosts: Array.isArray(t.hosts) ? (t.hosts as string[]) : [],
      purpose: typeof t.purpose === 'string' ? t.purpose : '',
    };
    const secret = t.fetchSecret && typeof t.fetchSecret === 'object' ? (t.fetchSecret as Record<string, unknown>) : null;
    // The hub's row says which kind it is; a row of neither is not carried out.
    const apply: ApplyTrigger | null =
      t.source === 'packages'
        ? { ...common, source: 'packages', package: String(t.package ?? ''), lock: String(t.lock ?? ''), lockSha256: String(t.lockSha256 ?? ''), fromLockSha256: typeof t.fromLockSha256 === 'string' ? t.fromLockSha256 : null }
        : t.source === 'repository'
          ? {
              ...common,
              source: 'repository',
              url: String(t.url ?? ''),
              commit: String(t.commit ?? ''),
              fromCommit: typeof t.fromCommit === 'string' ? t.fromCommit : null,
              fetchSecret: secret ? { name: String(secret.name), host: String(secret.host) } : null,
            }
          : null;
    const result = this.projectsRefused
      ? { ok: false, message: this.projectsRefused }
      : apply
        ? await this.projects.apply(apply)
        : { ok: false, message: 'the request is not one this runner can carry out' };
    await this.projects.answer(trigger.id, result);
    return { ok: result.ok, message: result.message.slice(0, 300) };
  }

  // ------------------------------------------------------------ the database

  /**
   * `db-query` and `db-info`: run as board_ro with the trigger's limits, and answered once with
   * POST /api/workspace/db-answers/:id. The runner runs nothing else for the hub.
   */
  private async answerDatabase(trigger: Trigger): Promise<TriggerResult> {
    if (!ID.test(trigger.id)) return { ok: false, message: 'a trigger needs a valid "id"' };
    const answer = trigger.type === 'db-query' ? await this.database.query(trigger.sql, trigger.params, trigger.limits) : await this.database.info();
    const failed = 'error' in answer ? answer.error.code : undefined;
    for (let attempt = 0; attempt < 2 && !this.stopped; attempt++) {
      try {
        await this.hub.postDbAnswer(trigger.id, answer);
        break;
      } catch (error) {
        if (error instanceof HubError && !error.retryable) {
          this.log.warn('db.answer-rejected', { id: trigger.id, error: errorText(error) });
          break;
        }
        if (attempt === 1) this.log.warn('db.answer-failed', { id: trigger.id, error: errorText(error) });
        else await new Promise((r) => setTimeout(r, 500));
      }
    }
    return { ok: !failed, message: failed ?? '' };
  }

  // ------------------------------------------------------------ sign-in and sign-out

  /** `login-start`: the sign-in reports through its steps; the trigger only says it was taken on. */
  private startLogin(login: unknown, agent: unknown): TriggerResult {
    if (!this.agents || !this.cli) return NO_AGENTS;
    if (typeof login !== 'string' || !ID.test(login)) return { ok: false, message: 'login-start needs a valid "login"' };
    const outbox = this.stepOutbox<LoginStep>('logins', login, this.timings.login.limitMs);
    if (!isAgentName(agent)) {
      outbox.push({ step: 'done', ...answer(false, say('login.no_such_agent', { agent: String(agent).slice(0, 40) })) });
      return { ok: true, message: '' };
    }
    // Refused while the runner stops, as a connection is: its stop ends only the sign-in it finds.
    if (this.stopped || this.login?.active) {
      outbox.push({ step: 'done', ...answer(false, say(this.stopped ? 'login.restarting' : 'login.busy')) });
      this.log.info('login.refused', { login, agent, reason: this.stopped ? 'stopping' : 'busy' });
      return { ok: true, message: '' };
    }
    const adapter = this.agents.adapters[agent];
    const cli = this.cli;
    const user = AGENT_USER[agent];
    const session = new LoginSession({
      id: login,
      adapter,
      env: withoutRunnerKeys(this.agents.cliEnv, this.hub.token),
      cwd: this.exec.ids ? this.exec.home(user) : this.agents.home,
      spawn: this.exec.spawner(user),
      send: (step) => outbox.push(step),
      // Where the adapter asks the CLI once more, a sign-in is done only then.
      verify: async () => {
        const signedIn = (await adapter.status(cli)).signedIn;
        return signedIn && adapter.confirmSignIn ? adapter.confirmSignIn(cli) : signedIn;
      },
      log: this.log,
      timings: this.timings.login,
    });
    this.login = session;
    void session.ended.then(({ ok }) => {
      this.endedLogins.push(login);
      if (this.endedLogins.length > 50) this.endedLogins.shift();
      // The hub sends the new time for this login; until then it is not removed.
      if (ok) this.access?.noteNewLogin(agent);
      this.refreshAgents('sign-in'); // a fresh agents report once the sign-in has ended
    });
    session.start();
    return { ok: true, message: '' };
  }

  /** The steps of a sign-in or a connection, delivered one by one, in order. */
  private stepOutbox<T extends LoginStep | ConnectStep>(kind: 'logins' | 'connects', id: string, giveUpMs: number): Outbox<T> {
    const what = kind === 'logins' ? 'login' : 'connect';
    return new Outbox<T>({
      send: ([step]) => this.hub.postStep(kind, id, step as T),
      batch: false,
      retryMinMs: this.timings.retryMinMs,
      retryMaxMs: this.timings.retryMaxMs,
      giveUpMs,
      log: this.log,
      what: `${what}.step`,
      fields: { [what]: id },
    });
  }

  // ------------------------------------------------------------ connecting a service

  /** `connect-start`: like `login-start`, the connection reports through its steps. */
  private async startConnect(connect: unknown, widget: unknown): Promise<TriggerResult> {
    if (typeof connect !== 'string' || !ID.test(connect)) return { ok: false, message: 'connect-start needs a valid "connect"' };
    const outbox = this.stepOutbox<ConnectStep>('connects', connect, this.timings.connect.limitMs);
    const refuse = (message: Sentence, reason: string) => {
      outbox.push({ step: 'done', ...answer(false, message) });
      this.log.info('connect.refused', { connect, reason });
      return { ok: true, message: '' };
    };
    if (this.stopped) return refuse(say('connect.workspace_restarting'), 'stopping');
    if (this.connect?.active) return refuse(say('connect.busy'), 'busy');
    const spec = await readConnect(this.dir, typeof widget === 'string' ? widget : '', this.git.files);
    // What is wrong with the widget's connect script is said for its developer, as it is.
    if ('error' in spec) return refuse(plain(spec.error), 'no-script');
    // A connect script that declares the database
    // waits for it, as a refresh script and a job do.
    if (spec.database) {
      const ready = await this.ensureDatabase();
      if (!ready.ok) return refuse(say('connect.no_database', { reason: ready.error ?? 'it could not be made' }), 'no-database');
    }
    if (this.connect?.active) return refuse(say('connect.busy'), 'busy');
    // A project's connect script runs as the project's user, in its turn.
    let project: (ProjectPlace & { settings: Record<string, string> }) | null = null;
    if (spec.project) {
      // A required setting of the project without a value: not started, as its refresh script is not.
      const waiting = this.settingsWait(spec.project);
      if (waiting) return refuse(say('refresh.not_started', { reason: waiting.waits }), 'project-settings');
      const place = this.projectPlace(spec.project, 'script', spec.secrets);
      if ('refused' in place) return refuse(plain(place.refused), 'project');
      project = place;
    }
    const session = new ConnectSession({
      id: connect,
      spec,
      // In three layers: the project's settings, then the platform's own and the secrets, then its place.
      env: { ...(project?.settings ?? {}), ...this.scriptEnv, BOARD_SOCKET: this.socket.path, BOARD_TIME_ZONE: this.scheduler.timeZone, BOARD_LANGUAGE: this.scheduler.language },
      place: project?.env ?? {},
      spawn: project?.spawn ?? this.exec.spawner('script'),
      onStarted: (pid) => {
        this.scripts.set(pid, { widget: spec.widget, kind: 'connect' });
        void session.ended.then(() => this.scripts.delete(pid));
      },
      secrets: this.projectsSecrets(),
      // A project's connect script writes its BOARD_SECRETS_OUT in the folder of the project's user.
      ...(project ? { secretsOutDir: project.secretsOutDir ?? null } : {}),
      turn: this.scriptSlot ? () => this.scriptSlot!.acquire(true) : undefined,
      send: (step) => outbox.push(step),
      log: this.log,
      timings: this.timings.connect,
    });
    if (project) void session.ended.finally(() => project.release());
    this.connect = session;
    void session.ended.then(() => {
      this.endedConnects.push(connect);
      if (this.endedConnects.length > 50) this.endedConnects.shift();
    });
    session.start();
    return { ok: true, message: '' };
  }

  /** `connect-code`: the encrypted line goes to the connection it belongs to and nowhere else. */
  private connectCode(trigger: Trigger): TriggerResult {
    const session = this.connect;
    if (!session || session.id !== trigger.connect || !session.active) return answer(false, say('connect.no_such_connection'));
    return session.submitCode({ ephemeralKey: trigger.ephemeralKey, iv: trigger.iv, ciphertext: trigger.ciphertext });
  }

  private async cancelConnect(connect: unknown): Promise<TriggerResult> {
    const session = this.connect;
    if (session && session.id === connect && session.active) {
      await session.cancel();
      return { ok: true, message: '' };
    }
    if (typeof connect === 'string' && this.endedConnects.includes(connect)) return { ok: true, message: 'the connection had already ended' };
    return { ok: false, message: 'no such connection in this workspace' };
  }

  /** `login-code`: the encrypted code goes to the sign-in it belongs to and nowhere else. */
  private loginCode(trigger: Trigger): TriggerResult {
    const session = this.login;
    if (!session || session.id !== trigger.login || !session.active) return answer(false, say('login.no_such_sign_in'));
    return session.submitCode({ ephemeralKey: trigger.ephemeralKey, iv: trigger.iv, ciphertext: trigger.ciphertext });
  }

  private async cancelLogin(login: unknown): Promise<TriggerResult> {
    const session = this.login;
    if (session && session.id === login && session.active) {
      await session.cancel();
      return { ok: true, message: '' };
    }
    if (typeof login === 'string' && this.endedLogins.includes(login)) return { ok: true, message: 'the sign-in had already ended' };
    return { ok: false, message: 'no such sign-in in this workspace' };
  }

  /**
   * `agent-run`. A run of an agent that is paused or whose time is up is not started; it
   * ends at once with the error kind `unavailable` and a message that says which. `received` is
   * when the trigger arrived, from which the run's timing lines count.
   */
  private async startRun(chat: Chat, trigger: Trigger, received: number): Promise<TriggerResult> {
    const agent = trigger.agent;
    if (this.access && isAgentName(agent)) {
      await this.access.whenKnown(agent);
      // Decided and started in one step, so that a pause handled meanwhile either refuses the run
      // or finds it going and stops it.
      const refusal = this.access.refusalSentence(agent);
      if (refusal) return chat.refuse(trigger, failure('unavailable', refusal));
    }
    return chat.start(trigger, received);
  }

  private async restore(sha: string, widget?: string): Promise<TriggerResult> {
    // A board of the shape from before folders that the restore brought back gets folders at once.
    const run = async () => {
      const result = await (widget === undefined ? restore(this.git, sha) : restoreWidget(this.git, widget, sha));
      if (result.ok) await foldersInBoard(this.git, this.log);
      return result;
    };
    // An assistant run going on meanwhile must not take the restored files for its own changes.
    const result = this.chat ? await this.chat.asRepoWriter(run) : await run();
    if (result.ok) await this.headCheck.request(); // upload the new HEAD without waiting for the watcher
    return { ok: result.ok, message: result.message, ...(result.messageSaid ? { messageSaid: result.messageSaid } : {}) };
  }

  /** `sync`: uploads both snapshots and the history again, and answers once they arrived. */
  private async syncNow(): Promise<TriggerResult> {
    this.offersKnown = null;
    this.tileRunsKnown = null;
    this.sites.forget();
    delete this.uploaded.secrets;
    delete this.uploaded.mailbox;
    delete this.uploaded.draft;
    delete this.uploaded.published;
    delete this.uploaded.history;
    const failures: string[] = [];
    for (const kind of KINDS) {
      try {
        await this.upload(kind);
      } catch (error) {
        failures.push(`${kind}: ${errorText(error)}`);
        this.mark(kind);
      }
    }
    return failures.length ? { ok: false, message: failures.join('; ').slice(0, 500) } : { ok: true, message: '' };
  }

  withGitLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.gitLock.then(fn, fn);
    this.gitLock = run.catch(() => {});
    return run;
  }
}
