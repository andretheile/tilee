// Wires the hub together: data store, the Now zone, event bus, workspace watchers (local mode) or
// accounts, snapshots, runner connections, agents, sign-ins, chat and routines (server mode), and
// the two listeners.

import { ChannelHub } from './channels.ts';
import { Devices } from './devices.ts';
import { DeviceWaits } from './device-waits.ts';
import { loadOrCreateVapidKey, WebPush, type PushNet } from './web-push.ts';
import { PUBLIC_ONLY, systemLookup } from './net-guard.ts';
import type { TelegramTimes } from './telegram.ts';
import http from 'node:http';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getRequestListener } from '@hono/node-server';
import type { Hono } from 'hono';
import { AccountFiles } from './account-files.ts';
import { AccountStore, notSuspended, openHubDb, retiredHandleKey } from './accounts.ts';
import { idOf, withHandles } from './account-ids.ts';
import { registerAccountCheck } from './account-stands.ts';
import { AccountDeletions, type DeletionStep, type DeletionTimes } from './deletions.ts';
import { Passkeys } from './passkeys.ts';
import { Identities } from './identities.ts';
import { strandedAccounts } from './identity-store.ts';
import type { OidcRequestLimits } from './oidc.ts';
import { AgentAccessStore } from './agent-access.ts';
import { CheckHub, probeOrigins } from './checks.ts';
import { UploadStore } from './uploads.ts';
import { AgentStore } from './agents.ts';
import { AssetStore } from './assets.ts';
import { Front } from './front.ts';
import { FitHub } from './fits.ts';
import { GivenFileStore } from './given-files.ts';
import { PictureLane } from './picture-lane.ts';
import { createShellApp } from './api.ts';
import type { Env } from './auth.ts';
import { folderBoards, snapshotBoards } from './boards.ts';
import { ChatHub } from './chat.ts';
import { ChatStore } from './chat-store.ts';
import { TileChatStore } from './tile-chats.ts';
import { RefreshWakes } from './refresh-wakes.ts';
import { repeat, type Repeated } from './repeat.ts';
import { reported, say } from './said.ts';
import { BusyNowFile, runInProgress, type InProgress } from './busy.ts';
import { ConnectHub } from './connects.ts';
import { DEFAULT_UPLOADS_LIMIT_MB, devicePushOn, LOCAL_USER, serverName, type HubConfig } from './config.ts';
import { PairingNotices } from './pairing.ts';
import { RunnerUploads } from './runner-uploads.ts';
import { TileExports, type ExportBounds } from './export.ts';
import { isProtected, workspaceStatus, type HubContext, type PageSignal, type ServerParts } from './context.ts';
import { isApiPath, shellDecision } from './hosts.ts';
import { EmbedClient, EmbedIndex } from './embed.ts';
import { searchLimiter } from './embed-api.ts';
import { Gallery, LibraryStore } from './library.ts';
import { CopyJudge, librarySource, TakeWaits } from './library-api.ts';
import { PlaybookStore } from './playbooks.ts';
import { GalleryHub, type GalleryFetchOptions } from './galleries.ts';
import type { HOST_LIMITS } from './gallery-host.ts';
import { GalleryProposals } from './gallery-proposals.ts';
import { openLocalLibraryDb, tilePages, TileLibraries, type LibraryBounds, type LibraryFetch } from './tile-libraries.ts';
import { DEFAULT_GALLERIES } from './gallery-settings.ts';
import { boardCameToHub, bringBackBoards, HubBoards, isHubNativeBoard } from './hub-board.ts';
import { EventBus } from './events.ts';
import { ConcurrencyLimit, FailureLimiter, OpenCounts, RateLimiter } from './limiter.ts';
import { LoginHub } from './logins.ts';
import { ModelSettings } from './models.ts';
import { LineTells } from './line-tells.ts';
import { NowLines, NowZone, TileLines } from './now.ts';
import { FinishedLines } from './now-done.ts';
import { ADMIN_STREAM, InvitationHub } from './invitations.ts';
import { addressKey } from './addresses.ts';
import { CodeHub } from './codes.ts';
import { MAIL_STATUS_FILE, MailHub, mailNotices, wakeFailedNotice, type MailTimes } from './mail.ts';
import { adminMail } from './mail-texts.ts';
import { OnboardingHub } from './onboarding.ts';
import { PageStore } from './pages.ts';
import { servedPageBuild, withPageBuild } from './page-build.ts';
import { isPublicDocument, MANIFEST_PATH, shellFiles, withHomeScreen } from './static.ts';
import { createProvisionerApp, listenOnSocket } from './provisioner-api.ts';
import { ProvisionHub, type ProvisionTimes } from './provisioning.ts';
import { PushStore } from './push.ts';
import { JobHub } from './jobs.ts';
import { AssistantGrantStore } from './assistant-grants.ts';
import { checkShown, NotesHub } from './notes-api.ts';
import { EntryShares } from './entry-shares.ts';
import { HandleMisses } from './handle-misses.ts';
import { OtherServers, type OtherServersOptions } from './other-servers.ts';
import { TablesAndKeptHub } from './tables-and-kept.ts';
import { QueryHub } from './queries.ts';
import { UsageStore } from './usage.ts';
import { RoutineHub } from './routines.ts';
import { ArrangedBoards } from './arranged.ts';
import { AskHub } from './asks.ts';
import { TileNewsHub } from './tile-news.ts';
import { RuntimeErrorLog } from './runtime-errors.ts';
import { SecretReports } from './secret-reports.ts';
import { MailboxStore } from './mailboxes.ts';
import { SessionStreams } from './session-streams.ts';
import { sdkSource } from './sdk.ts';
import { LiveStreams } from './sse.ts';
import { loadOrCreateSecret, Sealer, UrlSigner } from './secrets.ts';
import { PeopleStore } from './people.ts';
import { SharingStore } from './sharing.ts';
import { folderByKey, isFolder, folderOf, hasPinnedWidget, parseWidgetRef, tileConversation, type BoardView, type PublicEvent } from './shared/types.ts';
import { SnapshotStore } from './snapshots.ts';
import { DataStore } from './store.ts';
import { TriggerHub } from './triggers.ts';
import { ConnectorStore } from './connectors.ts';
import { WorkspaceWatcher } from './watcher.ts';
import { createWidgetApp } from './widget-server.ts';
import { createSiteParts } from './site-server.ts';
import { WorkspaceRecords } from './workspace-records.ts';
import { SleepHub, type SleepTimes } from './sleep.ts';
import { heldNow, holdReason } from './workspace-hold.ts';
import { HubWorkers, type KindLimit, type TaskKind } from './workers.ts';
import { LOAD_FILE, LoadMonitor, type LoadCounts } from './load.ts';
import { EventsOut, type EventsOutOptions } from './events-out.ts';
import { createMetricsServer, HubMetrics } from './metrics.ts';
import { eventsTokenHash, METRICS_DEFAULT_HOST, metricsTokenHash } from './metrics-settings.ts';
import { logOperatorTexts, readOperatorTexts } from './operator-texts.ts';
import { BODY_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, uploadTimeout } from './http.ts';
import { SourceStore } from './sources.ts';
import { PublishHub } from './publish.ts';
import { PUBLISH_SITE_BODY_MAX_BYTES } from './publish-api.ts';
import { ProjectHub } from './projects.ts';
import { ProjectSettingsStore } from './project-settings.ts';
import { proposedTo } from './proposed-api.ts';
import { adminNoticesChanged, noticesChanged } from './notice-events.ts';
import { libraryChanged } from './library-events.ts';
import { NoticeStore } from './notices.ts';
import { sharedWidget } from './shares.ts';
import { tileRunInfos } from './connectors-api.ts';
import { OauthStore } from './oauth-store.ts';
import { ClientDocuments, hostName, type ClientFetchOptions } from './oauth-clients.ts';
import { RunWaits } from './mcp-waits.ts';

export interface Hub {
  readonly config: HubConfig;
  readonly context: HubContext;
  readonly shellApp: Hono<Env>;
  readonly widgetApp: Hono;
  readonly metrics: HubMetrics;
  /** Bound host and port of the internal `/metrics` listener when enabled and started; null otherwise. */
  metricsAddress(): { host: string; port: number } | null;
  /** Starts watching workspaces (local mode) and listening on both ports. */
  start(): Promise<void>;
  close(): Promise<void>;
}

export interface HubOptions {
  /** The times of deleting an account (tests shorten them). */
  deletionTimes?: Partial<DeletionTimes>;
  /** Tests only: told after each step of a deletion; `stop` stops this hub's work on it there. */
  deletionAfterStep?: (user: string, step: DeletionStep) => 'stop' | void;
  /** The downloads' bounds in time and memory (tests make them small). */
  exportBounds?: Partial<ExportBounds>;
  /** How long a trigger may wait for the runner's answer (tests shorten it). */
  triggerTimeoutMs?: number;
  /** What draws a new account's number (tests give each handle one of its own). */
  newAccountId?: (handle: string, draw: number) => string;
  /** How often a connected runner's token is checked (tests shorten it). */
  tokenCheckMs?: number;
  /** After how long without an event a run is given up (tests shorten it). */
  runStaleMs?: number;
  /** How often the hub looks for such runs (tests shorten it). */
  runSweepMs?: number;
  /** How long a sign-in may run, and how long the hub then waits for the runner (tests shorten both). */
  loginLimitMs?: number;
  loginGraceMs?: number;
  /** How long a check of an agent may take before it is given up (tests shorten it). */
  checkTimeoutMs?: number;
  /** Where the hub logs that a sign-in or a connection started and ended, and that a chat run went to the runner (tests listen). */
  log?: (line: string) => void;
  /** How long a connect script may run, and how long the hub then waits for the runner (tests shorten both). */
  connectLimitMs?: number;
  connectGraceMs?: number;
  /** The clock of the routines and the Now zone (tests move it instead of waiting). */
  now?: () => number;
  /** How often the hub looks for routines that are due; 0 starts no timer (tests call tick()). */
  routineTickMs?: number;
  /** How often the hub looks for a tile's lines due on the phone; 0 starts no timer (tests call tick()). */
  lineTellTickMs?: number;
  /** How often the hub looks for questions whose time is up; 0 starts no timer (tests call tick()). */
  askTickMs?: number;
  /** Tests only: the times of the check of what must fit; `timer` false starts none (tests call tick()). */
  fits?: { gatherMs?: number; mostMs?: number; timer?: boolean };
  /** How often the devices' outbox is looked at besides when something is queued; 0 starts no timer (tests call pump()). */
  deviceTickMs?: number;
  /**
   * How the hub reaches the push services. Tests only, in code: an address policy, a lookup, an
   * authority and a check of the address for their stand-in. Without it the hub posts to the known
   * push services at public addresses only; no setting of the environment reaches this.
   */
  pushNet?: PushNet;
  /** Tests only: the bound, the gathering and the slow look of the notification when something waits (0: no timer). */
  deviceWaits?: { boundMs?: number; gatherMs?: number; lookEveryMs?: number };
  /** How long the hub waits for a whole request with a body of JSON (tests shorten it). */
  bodyTimeoutMs?: number;
  /** How long it waits for a whole request that takes a file (tests shorten it). */
  uploadTimeoutMs?: number;
  /** How often the hub looks for jobs that outlived their limit; 0 starts no timer (tests call sweep()). */
  jobSweepMs?: number;
  /** How often the hub deletes files attached to a message that waited too long; 0 starts no timer (tests call sweep()). */
  uploadSweepMs?: number;
  /** The limits of files attached to a chat message, per file and waiting per user (tests make them smaller). */
  uploadMaxBytes?: number;
  uploadsWaitingMaxBytes?: number;
  /** Limits and retention for files given from a workspace (tests shorten/shrink them). */
  givenFileMaxBytes?: number;
  givenFileTtlMs?: number;
  givenSweepMs?: number;
  /** How long a given file's body has to arrive (tests make it short). */
  giveBodyMs?: number;
  /** The drawing process's code, and its time (tests). */
  pictureChildUrl?: URL;
  pictureTimeoutMs?: number;
  /** How long the runner has to take a widget and a site (tests). */
  publishAnswerMs?: { widget: number; site: number };
  /** How long a body has to arrive whole (tests). */
  publishBodyMs?: { widget: number; data: number; site: number };
  /** How long the hub waits for the answer to a widget's query (tests shorten it). */
  queryWaitMs?: number;
  /** The limits of the jobs that make workspaces (tests shorten them). */
  provisionTimes?: Partial<ProvisionTimes>;
  /** How often the hub looks for jobs the admin CLI queued; 0 starts no timer (tests call sync()). */
  provisionSyncMs?: number;
  /** How the hub reaches the embedding service (tests give a stand-in), and whether its index runs by itself. */
  embedFetch?: typeof fetch;
  embedTimers?: boolean;
  /** Where the gallery's starters and ideas are (tests give their own). */
  galleryDir?: string;
  galleryIdeas?: string;
  /** The build's copy of the product's gallery of shared ideas (tests give their own). */
  galleryShared?: string;
  /**
   * How the hub fetches galleries. Tests only, in code: an address
   * policy, a lookup and an authority for their stand-in, and shorter times. Without it the hub
   * fetches from public addresses only, with the name server's answers and the system's authorities;
   * no setting of the environment reaches this.
   */
  galleryFetch?: GalleryFetchOptions;
  /**
   * How the hub reaches other Tilee servers. Tests only, in code, like galleryFetch: without it the hub
   * talks to servers at public addresses only, with the system's authorities.
   */
  otherServers?: Partial<OtherServersOptions>;
  /** Tests only, in code: how long what is counted is counted together. */
  events?: Partial<EventsOutOptions>;
  /** Tests only, in code: the fetch and the bounds of the requests to the gallery's host (their stand-in is at GALLERY_API_URL). */
  galleryHost?: { fetch?: typeof fetch; limits?: Partial<typeof HOST_LIMITS> };
  /**
   * How the hub fetches a tile's libraries. `hosts` (main.ts): the two
   * code hosts at their own addresses, public addresses only. A test gives its stand-in in code: the
   * two base addresses, an address policy, a lookup and an authority. Without it nothing is fetched,
   * so that no test ever reaches the real hosts; no setting of the environment reaches this.
   */
  libraryFetch?: LibraryFetch;
  /** Tests only: smaller bounds for a tile's libraries, and when their collector runs after start() and how often. */
  libraryBounds?: Partial<LibraryBounds>;
  libraryCollect?: { firstMs?: number; everyMs?: number };
  /** The times of the mail queue (tests shorten them). */
  mailTimes?: Partial<MailTimes>;
  /** Further authorities the SMTP client trusts: the tests' stand-in relay. */
  mailCa?: string | Buffer | (string | Buffer)[];
  /** The times of Telegram's loop (tests shorten them). */
  telegramTimes?: Partial<TelegramTimes>;
  /** How long a channel's message waits for a runner that is not connected (tests shorten it). */
  telegramOfflineWaitMs?: number;
  /** Whether the hub checks the relay when it starts; tests may leave it to themselves. */
  mailCheck?: boolean;
  /** How a code's challenge looks its address up after the answer (tests may run it at once). */
  codesLater?: (task: () => void) => void;
  /** The limits of the workers' tasks (tests make them smaller). */
  workerLimits?: Partial<Record<TaskKind, Partial<KindLimit>>>;
  /** Tests only: the workers' tasks on the main loop, and the boards' events handed on at once (hub/test/main-loop.test.ts measures the difference). */
  workersInline?: boolean;
  /** The times of workspaces that sleep (tests shorten them, and tickMs 0 starts no timer). */
  sleepTimes?: Partial<SleepTimes>;
  /** When the collector of snapshot files first runs after start(), and how often after (tests shorten both). */
  snapshotCollect?: { firstMs?: number; everyMs?: number };
  /** How the hub reaches the identity providers of OIDC_FILE (tests count and break requests). */
  oidcFetch?: typeof fetch;
  /** The timeout and byte cap of a request to an identity provider (tests make them smaller). */
  oidcLimits?: Partial<OidcRequestLimits>;
  /**
   * How the hub fetches an app's metadata document (apps with access, oauth-clients.ts). Tests only,
   * in code: an address policy, a lookup and an authority for their stand-in. Without it the hub
   * fetches from public addresses only; no setting of the environment reaches this.
   */
  clientMetadataFetch?: ClientFetchOptions;
}

/** A revoked or replaced workspace token ends its runner's trigger stream within this time. */
export const TOKEN_CHECK_MS = 2000;

/** Sign-in attempts per client address in the window, and password hashes at once. */
export const SIGN_IN_ATTEMPTS = 30;
const SIGN_IN_WINDOW_MS = 15 * 60 * 1000;
/** How often the hub looks whether an idea that brought instructions for the assistant was hidden meanwhile. */
const PLAYBOOK_SWEEP_MS = 30_000;
/** How often the authorization server of apps with access takes away its expired codes, tokens and apps. */
const OAUTH_SWEEP_MS = 10 * 60_000;
/** How often the hub goes through every account's data file for what is no longer kept (DataStore.sweep), also those nobody writes to. */
const FILES_SWEEP_MS = 6 * 60 * 60_000;
export const PASSWORD_CHECKS = 2;

function createServerParts(config: HubConfig, db: DatabaseSync, bus: EventBus, options: HubOptions, files: AccountFiles, store: DataStore, workers: HubWorkers): ServerParts {
  const secret = loadOrCreateSecret(config.dataDir);
  // A retired handle is taken, for every way an account is made.
  const accounts = new AccountStore(db, Date.now, retiredHandleKey(secret), options.newAccountId);
  accounts.prune();
  const log = options.log ?? ((line: string) => console.error(line));
  // Only persons are administrators. Said once, at start.
  for (const handle of config.admins) {
    const account = accounts.byHandle(handle);
    if (account?.kind === 'page') log(`ADMINS names "${handle}", a page account: ignored, only persons are administrators`);
    else if (!account) log(`ADMINS names "${handle}", which has no account yet`);
  }
  // The first time a runner is heard from, its workspace is there.
  const records = new WorkspaceRecords(db, Date.now, (user) => parts.onboarding.workspaceChanged(user));
  // Mail and codes, only while mail is set up; the privacy notice, read once.
  const mail = config.mail
    ? new MailHub({
        settings: config.mail,
        db,
        appName: config.appName,
        publicOrigin: config.publicOrigin,
        refKey: addressKey(secret),
        log,
        now: options.now,
        times: options.mailTimes,
        ca: options.mailCa,
        statusFile: path.join(config.dataDir, MAIL_STATUS_FILE),
      })
    : null;
  if (mail && !config.privacyFile) log('mail.no-privacy-notice: mail is set up and PRIVACY_FILE is not, so no page that asks for an address links a privacy notice');
  // A server open to anyone without an imprint,
  // or without terms of use, starts, and says so at every start. An account made
  // before a text's addresses were reserved keeps its handle, the address is the text's, and the start
  // names the account.
  logOperatorTexts(config, accounts, log);
  /** Work nobody waits for: a failure is logged, by its kind alone. */
  const unasked = (name: string, work: Promise<unknown>) => void work.catch((error: unknown) => (options.log ?? console.error)(`${name} ${(error as Error).name}`));
  /** Of what this account shows of its notes, what is no longer in them goes. */
  const lookAtShown = (user: string) => unasked('shown.check', checkShown(parts, user));
  const triggers = new TriggerHub({
    timeoutMs: options.triggerTimeoutMs,
    onOutcome: (user, outcome, record, timedOut) => {
      switch (record.type) {
        // Sign-ins and runs report their own progress, as `login` and `chat` events.
        case 'login-start':
          parts.logins.startAnswered(user, record, outcome.ok, reported(outcome.message, outcome.messageSaid), timedOut);
          return;
        case 'login-cancel':
        case 'connect-cancel':
          return;
        // A connection reports its own progress too, as `connect` events.
        case 'connect-start':
          parts.connects.startAnswered(user, record, outcome.ok, reported(outcome.message, outcome.messageSaid), timedOut);
          return;
        // How long an agent is available: the runner also reads it whenever it
        // reconnects, so there is nothing for the page to show about one answer.
        case 'access-set':
        case 'pause':
        case 'resume':
          if (!outcome.ok || timedOut) (options.log ?? console.error)(`${record.type} for @${user}/${record.agent ?? ''}: ${outcome.message || 'not answered'}`);
          return;
        case 'agent-run':
        case 'run-cancel':
          parts.chat.triggerAnswered(user, record, outcome.ok, reported(outcome.message, outcome.messageSaid), timedOut);
          return;
        // The runner is ready to sleep, or in the middle of something.
        case 'sleep':
          parts.sleep.answered(user, outcome.ok, outcome.message, timedOut);
          return;
        // A take and an update tell the page (a take writes no data).
        case 'library-take':
        case 'library-update':
          parts.takes.answered(user, outcome);
          return;
        // The update's dialog waits for this answer itself (library-api.ts).
        case 'library-update-check':
        // As does the page's form of a script (scripts-api.ts).
        case 'script-read':
          return;
        // A switch of a tile's instructions for the assistant: settled by its answer, which the page hears too.
        case 'playbook-set':
          parts.playbooks.answered(user, outcome, record, timedOut);
          bus.publish(user, { event: 'trigger', data: outcome });
          return;
        // The mailbox's paths wait for the answer and give it to the page; other pages hear that it changed.
        case 'mail-set':
        case 'mail-test':
        case 'mail-delete':
          if (parts.mailboxes?.answered(user, record, outcome, timedOut)) bus.publish(user, { event: 'mailbox', data: {} });
          return;
        // A check reports by itself; a refusal ends it.
        case 'agent-check':
          parts.checks.answered(user, record, outcome.ok, reported(outcome.message, outcome.messageSaid), timedOut);
          return;
        default:
          bus.publish(user, { event: 'trigger', data: outcome });
      }
    },
    onPresence: (user, online) => {
      // A runner that connects is awake, whatever the hub believed.
      parts.sleep.presence(user, online);
      bus.publish(user, { event: 'workspace', data: workspaceStatus(parts, user) });
      // A workspace that went offline is a notice while it lasts.
      noticesChanged(bus, user);
      // Waiting messages go out once the runner is back; a sign-in cannot go on without it. The
      // switches off of instructions for the assistant that waited for it go first, and its runs wait for them.
      if (online) {
        parts.playbooks.runnerBack(user);
        void parts.chat.dispatch(user);
        // A channel's message that waited for the runner goes on.
        parts.channels.runnerBack(user);
        // What a source published while the workspace slept goes now.
        parts.publishes.dispatch(user);
        // What it deleted meanwhile, nobody else sees any more.
        lookAtShown(user);
      }
      else {
        parts.logins.workspaceOffline(user);
        parts.connects.workspaceOffline(user);
        // The runner's key went with it: a new runner makes a new one.
        parts.secretReports.offline(user);
        // Queries it was asked are not answered any more; widgets get their last answers.
        parts.queries.offline(user);
      }
    },
  });
  // The connectors' streams: a refresh's outcome goes to the account's pages as the workspace's
  // does, with the connector's id; that one connected or went away is the `connectors` event.
  const connectors = new ConnectorStore(db, config.dataDir, options.now);
  const connectorTriggers = new TriggerHub({
    timeoutMs: options.triggerTimeoutMs,
    onOutcome: (id, outcome) => {
      // That it asked for its tiles again is nothing for a page.
      if (outcome.type === 'tiles') return;
      const row = connectors.byId(id);
      if (row) bus.publish(row.user, { event: 'trigger', data: { ...outcome, connector: id } });
    },
    onPresence: (id, online) => {
      connectors.presence(id, online);
      const row = connectors.byId(id);
      if (row) bus.publish(row.user, { event: 'connectors', data: {} });
    },
  });
  const models = new ModelSettings(db);
  const access = new AgentAccessStore(db, options.now);
  const tileChats = new TileChatStore({ db, now: options.now, changed: (user) => bus.publish(user, { event: 'tile-chats', data: {} }) });
  /** The user's board, as far as this process holds it: where a tile's folder is. */
  const pinnedOf = (user: string) => parts.snapshots.current(user, 'draft')?.snapshot.board.pinned ?? [];
  /** The tiles' playbooks the working board holds, as far as this process holds it. */
  const playbooksOf = (user: string) => parts.snapshots.current(user, 'draft')?.snapshot.playbooks ?? {};
  const chatStore = new ChatStore(files);
  const chat = new ChatHub({
    store: chatStore,
    triggers,
    models,
    onSettings: (user) => {
      bus.publish(user, { event: 'models', data: {} });
      // `/web` may change the assistant's level, which "Check"'s third point is about.
      bus.publish(user, { event: 'agents', data: {} });
    },
    publish: (user, event) => bus.publish(user, { event: 'chat', data: event }),
    onUnderway: () => busyNow.changed(),
    onRunEnded: (user, run) => {
      parts.routines.runEnded(user, run);
      // An answer to a channel's message goes back there, a routine's result where its `tell` says.
      parts.channels.runEnded(user, run);
      // An app's tool call that waits for this run goes on.
      parts.mcpWaits?.ended(user, run.id);
      const ran = run.startedAt === null ? 0 : (options.now ?? Date.now)() - Date.parse(run.startedAt);
      events?.tell('run.ended', { account: user, cause: run.routine ? 'routine' : 'chat', outcome: run.status, seconds: Math.max(0, Math.round(ran / 1000)) });
      // It may have deleted a note that somebody else sees.
      lookAtShown(user);
    },
    proposals: (user, run) => parts.routines.proposedBy(user, run).length,
    // A builder's answer says when it changed a tile that is in this server's gallery.
    offered: (user, widget) => {
      const entry = parts.library.entryOf(user, widget);
      return entry !== null && entry.removedAt === null;
    },
    // A run its widget asked for also only while that is still allowed.
    routineAllowed: (user, routine, run) => parts.routines.mayStart(user, routine, run),
    // A runner from before such runs would let one change the notes, which the person was told it cannot.
    routineBeyond: (user, routine) => (parts.routines.get(user, routine)?.tidies && !parts.triggers.knows(user, 'notes-look') ? say('chat.runner_before_look') : null),
    // A routine runs only once allowed, so its level is what the user allowed.
    routineInternet: (user, routine) => parts.routines.get(user, routine)?.internet ?? null,
    internetLevels: (user, agent) => parts.agents.agent(user, agent)?.internetLevels ?? null,
    listedModels: (user, agent) => parts.agents.agent(user, agent)?.models ?? [],
    // While a check of an agent is going, the user's runs wait, and while the
    // workspace gets ready to sleep or its stop is under way.
    // And the assistant's runs while instructions for it that the person switched off are still in the workspace.
    held: (user, mode) => parts.checks.going(user) !== null || parts.sleep.holds(user) || (mode === 'assistant' && parts.playbooks.holds(user)),
    // The hub's own check before a run starts: paused, or its time is up.
    unavailable: (user, agent) => access.unavailable(user, agent)?.message ?? null,
    // Every run is told the person's language, when they chose one.
    language: (user) => accounts.language(user),
    // An administrator switched the person's builder off (builder-switch.ts).
    builderOff: (person) => !accounts.hasBuilder(person),
    // The files of a message that are still here for the runner to fetch.
    uploads: (user, attachments) => parts.uploads.present(user, attachments),
    // `first` is true until the account's first chat message.
    onUserMessage: (user) => parts.onboarding.messageSent(user),
    tileConversations: (user) => tileChats.list(user).map((t) => tileConversation(t.widget)),
    // A routine of a tile in a folder runs in the folder's chat, one of a tile on its own in its tile chat.
    tileChatFor: (user, widget) => {
      const folder = folderOf(pinnedOf(user), widget)?.folder;
      if (folder && tileChats.get(user, folder)) return folder;
      return tileChats.get(user, widget) ? widget : null;
    },
    // A tile's chat has its own notes, a folder's its own and those of the tiles in it now, the board's
    // every one, and it can pass something on to each that is or could be opened. A routine uses those of the chat it answers in; one of a tile that answers in the
    // board's chat, since the tile has none, the tile's or its folder's all the same.
    // The one that goes through the notes, to suggest what to tidy, looks at every one and changes none.
    notesFor: (user, chat, routine) => {
      const pinned = pinnedOf(user);
      const its = !chat && routine ? parts.routines.get(user, routine) : null;
      if (its?.tidies) return { own: null, read: 'all', look: true };
      const widget = its?.widget ?? null;
      const key = chat ?? (widget && !parseWidgetRef(widget) ? (folderOf(pinned, widget)?.folder ?? widget) : null);
      if (!key) {
        const chats = [...tileChats.list(user).map((t) => t.widget), ...pinned.map((entry) => (isFolder(entry) ? entry.folder : entry.widget))];
        return { own: null, read: 'all', make: [...new Set(chats)].filter((w) => !parseWidgetRef(w)) };
      }
      const tiles = folderByKey(pinned, key)?.subTiles.map((sub) => sub.widget) ?? [];
      return { own: key, read: tiles.filter((w) => w !== key && !parseWidgetRef(w)) };
    },
    wishFor: (user, set) => parts.notes.wish(user, set),
    // A tile chat's key is a tile's name or a folder's key: a folder's chat is about the folder's own tiles.
    tileChatContext: (user, key) => {
      const row = tileChats.get(user, key);
      if (!row) return null;
      const pinned = pinnedOf(user);
      // The playbooks the workspace has of the chat's widgets: the agent is told where they are.
      const playbooks = (widgets: readonly string[]) => widgets.filter((w) => Object.hasOwn(playbooksOf(user), w));
      const folder = folderByKey(pinned, key);
      if (folder) {
        const widgets = folder.subTiles.map((sub) => sub.widget).filter((w) => !parseWidgetRef(w));
        return { title: row.title, folder: true, widgets, playbooks: playbooks(widgets), introduced: row.introducedSession };
      }
      // A tile no longer on the board is not named to the agent.
      return { title: row.title, folder: false, widgets: hasPinnedWidget(pinned, key) ? [key] : null, playbooks: playbooks([key]), introduced: row.introducedSession };
    },
    // Without a topic of its own in Telegram, a tile chat's reports arrive where the board's assistant answers.
    phoneChats: (user) =>
      tileChats
        .list(user)
        .filter((chat) => chat.threadId === null || !parts.channels.topicsOn())
        .map((chat) => ({ conversation: tileConversation(chat.widget), key: chat.widget, title: chat.title })),
    settledAsks: (user, since, tiles, most) => parts.asks.settledSince(user, since, tiles, most),
    tileChatIntroduced: (user, widget, session) => tileChats.introduced(user, widget, session),
    tileChatGone: (user, files) => {
      for (const id of files) parts.uploads.delete(user, id);
    },
    log: options.log,
    staleMs: options.runStaleMs,
    sweepMs: options.runSweepMs,
    // With apps with access, every run is told the hub's own MCP endpoint, so that it does not load it.
    ownMcp: config.mcp?.resource ?? null,
  });
  const agents = new AgentStore(db);
  const usage = new UsageStore(db, options.now);
  const adminBus = new EventBus();
  /** What is in progress only in this process's memory, of every account: it keeps a workspace awake, and `hub admin busy` tells it. */
  const inProgress = (only?: string): InProgress[] => [
    ...Array.from(chat.underway(only), ({ user, run }) => runInProgress(user, run)),
    ...parts.logins.inProgress().map((l) => ({ user: l.user, kind: 'sign-in' as const, what: l.agent, since: l.startedAt })),
    ...parts.connects.inProgress().map((c) => ({ user: c.user, kind: 'connection' as const, what: c.widget, since: c.startedAt })),
    ...parts.takes.all().map((t) => ({ user: t.user, kind: 'take' as const, what: t.entry, since: t.since })),
    ...parts.publishes.inProgress().map((p) => ({ user: p.user, kind: 'publish' as const, what: `${p.kind} ${p.name}`, since: p.since })),
  ];
  const busyNow = new BusyNowFile({ dataDir: config.dataDir, read: inProgress, log });
  const invitations = new InvitationHub({
    accounts,
    admins: config.admins,
    publish: () => {
      adminBus.publish(ADMIN_STREAM, { event: 'invitations', data: {} });
      // Terms not accepted, a workspace that could not be made or waits to be removed: the administrators' group.
      adminNoticesChanged(adminBus);
    },
  });
  // The values of the projects' settings; a `time_zone` and a `language` setting are the account's
  // (an account that never chose a language gets English, as its mails do).
  const projectSettings = new ProjectSettingsStore({
    db,
    triggers,
    account: (user) => ({ timeZone: parts.routines.timezone(user), language: accounts.language(user) ?? 'en' }),
    now: options.now,
  });
  const events = config.eventsTokenFile ? new EventsOut(config.dataDir, { log, ...options.events }) : null;
  // The authorization server of apps with access: its apps, grants, codes and tokens, only while MCP is on.
  const oauth = config.mcp ? new OauthStore(db, options.now) : null;
  const parts: ServerParts = {
    db,
    accounts,
    // Only where the administrator switched passkeys on.
    passkeys: config.passkeys
      ? new Passkeys({ db, accounts, appName: config.appName, publicOrigin: config.publicOrigin, algorithms: config.passkeys.algorithms, now: options.now, log, secret })
      : null,
    // Only where the administrator named a file of providers.
    identities: config.oidc
      ? new Identities({ db, providers: config.oidc.providers, publicOrigin: config.publicOrigin, secret, fetch: options.oidcFetch, now: options.now, requestLimits: options.oidcLimits, log })
      : null,
    records,
    // A stored snapshot is read and validated in a worker.
    snapshots: new SnapshotStore(config.dataDir, {
      load: (target) => workers.run('snapshot-load', target),
      maxCacheBytes: config.snapshotCacheBytes,
      log,
    }),
    assets: new AssetStore(config.dataDir),
    givenFiles: new GivenFileStore({
      db,
      dataDir: config.dataDir,
      // One limit for all that an account's workspace keeps on the hub.
      limitBytes: config.uploadsLimitBytes ?? DEFAULT_UPLOADS_LIMIT_MB * 1024 * 1024,
      othersBytes: async (user) => {
        const usage = await parts.runnerUploads.usage(user);
        return usage.total - usage.of({ kind: 'given' });
      },
      maxFileBytes: options.givenFileMaxBytes,
      ttlMs: options.givenFileTtlMs,
      arrivingBytes: config.givenArrivingBytes,
      bytesPerDay: config.givenBytesPerDay,
      bodyMs: options.giveBodyMs,
      now: options.now,
      sweepMs: options.givenSweepMs,
    }),
    pictures: new PictureLane({ log: options.log ?? ((line) => console.error(line)), childUrl: options.pictureChildUrl, timeoutMs: options.pictureTimeoutMs }),
    signer: new UrlSigner(secret),
    // Whether pages exist is read on every check, so that "off" means off everywhere.
    sharing: new SharingStore(db, Date.now, () => config.pages, (owner, change) => events?.shareChanged(owner, change)),
    // A yes that ends leaves no name on the tile's data.
    people: new PeopleStore(db, { yesEnded: (owner, widget, persons) => unasked('data.forget-writers', store.forgetWriters(owner, widget, persons)) }),
    sealer: new Sealer(secret),
    publicBus: new EventBus<PublicEvent>(),
    publicClients: new OpenCounts(),
    pages: new PageStore(db, Date.now, () => config.pages),
    pageBus: new EventBus<PageSignal>(),
    pageClients: new OpenCounts(),
    maxPageAccounts: config.maxPageAccounts,
    // The sign-in limits, bounded by refusing, never by forgetting (limiter.ts): at most
    // 10,000 addresses and 50,000 handle-and-address pairs inside their window at once, no network
    // more than its share of them.
    signInAttempts: new RateLimiter(SIGN_IN_ATTEMPTS, SIGN_IN_WINDOW_MS, Date.now, 10_000),
    signInFailures: new FailureLimiter(5, SIGN_IN_WINDOW_MS, Date.now, 50_000),
    passwordChecks: new ConcurrencyLimit(PASSWORD_CHECKS),
    tokenCheckMs: options.tokenCheckMs ?? TOKEN_CHECK_MS,
    triggers,
    connectors,
    connectorTriggers,
    agents,
    models,
    access,
    chat,
    chatStore,
    tileChats,
    routines: new RoutineHub({
      db,
      accounts,
      agents,
      access,
      chat,
      triggers,
      publish: (user) => {
        bus.publish(user, { event: 'routines', data: {} });
        // The board carries the routine of each widget.
        bus.publish(user, { event: 'board', data: {} });
        // A routine that waits for a yes or for more, or whose run failed, is a notice.
        noticesChanged(bus, user);
      },
      // A routine due while its workspace sleeps runs as always, after the wake.
      sleeping: (user) => parts.sleep.wakeIfAsleep(user, 'routine'),
      // The day's order goes with the arranging routine's mark, and then the page hears of it.
      arrangeEnded: (user) => unasked('arranged.drop', parts.arranged.drop(user).then((dropped) => dropped && bus.publish(user, { event: 'board', data: {} }))),
      now: options.now,
      tickMs: options.routineTickMs,
      log: options.log ?? ((line) => console.error(line)),
    }),
    arranged: new ArrangedBoards({ store, timezone: (user) => accounts.timezone(user) ?? 'UTC', now: options.now }),
    // Made with the context, below.
    lineTells: null as unknown as LineTells,
    asks: null as unknown as AskHub,
    fits: null as unknown as FitHub,
    tileNews: null as unknown as TileNewsHub,
    // Made with the context below, where the server has notifications on devices on.
    devices: null,
    deviceWaits: null,
    checks: new CheckHub({
      db,
      triggers,
      // "Check"'s third point follows the assistant's level of internet.
      internet: (user) => models.internetForRun(user, 'assistant'),
      // The addresses that can be seen from outside, with a public name or two.
      probe: probeOrigins(config.publicOrigin, config.widgetOrigin),
      now: options.now,
      timeoutMs: options.checkTimeoutMs,
      log: options.log,
      changed: (user, ended) => {
        bus.publish(user, { event: 'agents', data: {} });
        // Runs that waited for the check go now.
        if (ended) void chat.dispatch(user);
      },
    }),
    logins: new LoginHub({
      triggers,
      publish: (user, event) => bus.publish(user, { event: 'login', data: event }),
      onSignedIn: (user, agent) => {
        unasked('chat.signed-in', chat.signedIn(user, agent));
        // A sign-in that ends well ends the first visit, with a greeting.
        parts.onboarding.signedIn(user, agent);
        // The end of a guided sign-in is when the hub learns of it; the
        // runner's report follows. The only signed-in agent answers the chat at once.
        parts.agents.chooseIfOnly(user, { alsoSignedIn: agent });
        // The time of "Stay signed in" starts at the end of a guided sign-in.
        // Also for a sign-in made while the agent was already signed in: it is a new sign-in.
        triggers.send(user, { type: 'access-set', agent, ...access.startCounting(user, agent) });
        bus.publish(user, { event: 'agents', data: {} });
      },
      limitMs: options.loginLimitMs,
      graceMs: options.loginGraceMs,
      log: options.log,
      changed: () => busyNow.changed(),
    }),
    secretReports: new SecretReports(db),
    // Only where the administrator switched mailboxes on.
    mailboxes: config.mailboxes ? new MailboxStore(db, options.now) : null,
    connects: new ConnectHub({
      triggers,
      publish: (user, event) => bus.publish(user, { event: 'connect', data: event }),
      limitMs: options.connectLimitMs,
      graceMs: options.connectGraceMs,
      log: options.log,
      changed: () => busyNow.changed(),
    }),
    push: new PushStore(db),
    usage,
    queries: new QueryHub({
      triggers,
      store,
      // A database for widgets needs separate users and a runner that has one, which it says by
      // reporting its usage.
      available: (owner) =>
        // A board kept on the hub has no workspace, and so no database yet.
        accounts.user(owner)?.workspaceMode === 'hub'
          ? { ok: false, reason: 'no_workspace' }
          : !isProtected(parts, owner)
            ? { ok: false, reason: 'not_protected' }
            : usage.get(owner)
              ? { ok: true }
              : { ok: false, reason: 'no_database' },
      now: options.now,
      waitMs: options.queryWaitMs,
      // A viewer's query without a stored answer may wake a sleeping workspace, for others than its account at most once in 10 minutes.
      wake: async (owner, own) => parts.sleep.viewerMayWake(owner, own) && (await parts.sleep.awake(owner, own ? 'query' : 'viewer')),
      // What everyone but the owner can tell, where the workspace sleeps.
      sleeps: (owner) => parts.sleep.possible(owner),
    }),
    tablesAndKept: new TablesAndKeptHub({ store: new AssistantGrantStore(db, options.now), triggers, publish: (user, event) => {
        bus.publish(user, { event, data: {} });
        // A table the assistant asks for is a notice.
        if (event === 'assistant-grants') noticesChanged(bus, user);
      }, now: options.now }),
    notes: new NotesHub({ db, now: options.now }),
    entryShares: new EntryShares({
      db,
      store,
      accounts,
      now: options.now,
      changed: (owner, people) => {
        for (const user of new Set([owner, ...people])) bus.publish(user, { event: 'shown-notes', data: {} });
        // Being shown something is asked in the bell, until there is an answer or nothing left to look at.
        for (const person of people) noticesChanged(bus, person);
      },
    }),
    handleMisses: new HandleMisses(serverName(config), (handle) => idOf(db, handle)),
    jobs: new JobHub({
      db,
      triggers,
      publish: (user) => bus.publish(user, { event: 'jobs', data: {} }),
      notices: (user) => noticesChanged(bus, user),
      now: options.now,
      sweepMs: options.jobSweepMs,
    }),
    uploads: new UploadStore({
      db,
      dataDir: config.dataDir,
      now: options.now,
      sweepMs: options.uploadSweepMs,
      maxBytes: options.uploadMaxBytes,
      waitingMaxBytes: options.uploadsWaitingMaxBytes,
    }),
    invitations,
    adminBus,
    onboarding: new OnboardingHub({
      db,
      accounts,
      agents,
      chat,
      online: (user) => triggers.isOnline(user),
      lastSeen: (user) => records.lastSeen(user),
      publish: (user, view) => bus.publish(user, { event: 'onboarding', data: view }),
      invitationsChanged: () => invitations.changed(),
      // The state of the account's latest create job, once there is one.
      setup: (user) => parts.provisioning?.setup(user) ?? null,
    }),
    provisioning: null,
    // Set right below, once provisioning is known.
    sleep: null as unknown as SleepHub,
    // Only with EMBED_URL. It reads the published snapshots and its own table.
    embed: config.embedUrl
      ? new EmbedIndex({
          db,
          snapshots: { get: (user, view) => parts.snapshots.get(user, view) },
          client: new EmbedClient(config.embedUrl, options.embedFetch),
          users: () => accounts.users().map((u) => u.id),
          log,
          timers: options.embedTimers,
          // The library's entries and starters, compared for every asker.
          library: librarySource(() => parts),
          workers,
        })
      : null,
    searchLimiter: searchLimiter(),
    library: new LibraryStore({ db, gallery: new Gallery({ appName: config.appName, dir: options.galleryDir, ideasFile: options.galleryIdeas, log }), now: options.now }),
    // The galleries the hub follows; the build's copy is read at start(), and
    // their rounds run from start() until close().
    galleries: new GalleryHub({
      db,
      settings: config.galleries ?? DEFAULT_GALLERIES,
      workers,
      buildDir: options.galleryShared,
      fetch: options.galleryFetch,
      log,
      now: options.now,
      changed: () => {
        libraryChanged(bus, parts, 'ideas');
        // An idea the gallery no longer lists takes the instructions for the assistant it brought out of every workspace.
        void parts.playbooks.sweep().catch((error: unknown) => log(`playbooks.sweep ${(error as Error).name}`));
      },
    }),
    proposals: config.galleryAccount
      ? new GalleryProposals({
          db,
          settings: config.galleryAccount,
          judge: (input) => parts.galleries.judgeFolder(input),
          judgeProject: (input) => parts.galleries.judgeProjectFolder(input),
          hubHost: new URL(config.publicOrigin).host,
          admins: () => config.admins.flatMap((handle) => accounts.byHandle(handle)?.id ?? []),
          publish: (users) => {
            for (const user of users) {
              bus.publish(user, { event: 'library', data: {} });
              // A proposal answered is a notice of its person's, one waiting of the administrators'.
              noticesChanged(bus, user);
            }
          },
          entryExists: (id) => parts.library.entry(id) !== null,
          log,
          now: options.now,
          fetch: options.galleryHost?.fetch,
          hostLimits: options.galleryHost?.limits,
        })
      : null,
    takes: new TakeWaits({ changed: () => busyNow.changed() }),
    playbooks: new PlaybookStore({
      db,
      triggers,
      draft: async (user) => (await parts.snapshots.get(user, 'draft'))?.snapshot ?? null,
      // The page reads them again, and its board, whose tiles' menus say which have them; and the
      // notices, which say what the hub switched off by itself.
      changed: (user) => {
        bus.publish(user, { event: 'playbooks', data: {} });
        noticesChanged(bus, user);
      },
      // The runs that waited for a switch off go now.
      released: (user) => void parts.chat.dispatch(user),
      language: (user) => accounts.language(user) ?? 'en',
      standing: (entry) => parts.galleries.store.standing(entry),
      wake: (user) => void parts.sleep.awake(user, 'setting'),
      now: options.now,
    }),
    hubBoards: new HubBoards(config.dataDir, options.now),
    busyNow,
    judge: new CopyJudge(workers),
    mail,
    // Channels. Telegram polls and sends from start() until close().
    channels: new ChannelHub({
      db,
      accounts,
      secret,
      appName: config.appName,
      telegram: config.telegram ?? null,
      mail,
      server: () => parts,
      publish: (user) => {
        bus.publish(user, { event: 'channels', data: {} });
        // A tile's menu offers its lines to the phone while Telegram is paired.
        bus.publish(user, { event: 'board', data: {} });
      },
      log,
      now: options.now,
      times: options.telegramTimes,
      offlineWaitMs: options.telegramOfflineWaitMs,
    }),
    codes: mail ? new CodeHub({ secret, accounts, mail, log, registration: () => config.registration, now: options.now, later: options.codesLater }) : null,
    texts: readOperatorTexts(config),
    // What a person is told of a workspace of their own and a managed one on request.
    pairing: new PairingNotices({
      accounts,
      mail: () => mail,
      chat: () => parts.chat,
      changed: (user) => bus.publish(user, { event: 'workspace', data: workspaceStatus(parts, user) }),
      log,
      now: options.now,
    }),
    // Runner uploads on their way in, and what an account's uploads keep.
    runnerUploads: new RunnerUploads({
      dataDir: config.dataDir,
      db,
      limitBytes: config.uploadsLimitBytes ?? DEFAULT_UPLOADS_LIMIT_MB * 1024 * 1024,
      onRefused: (user, holds, limit) => parts.pairing.uploadsRefused(user, holds, limit),
      givenBytes: (user) => parts.givenFiles.usedBytes(user),
    }),
    // A person's downloads of their tiles.
    tileExports: new TileExports(options.now, options.exportBounds),
    // The sites the runners upload, kept beside the snapshots.
    sites: createSiteParts(config.dataDir, secret),
    // Sources, and what they publish on its way into the workspaces.
    sources: new SourceStore(db, accounts, options.now),
    publishes: new PublishHub({
      dataDir: config.dataDir,
      triggers,
      holds: (user) => parts.sleep.holds(user),
      answerMs: options.publishAnswerMs,
      arrivingBytes: config.publishArrivingBytes,
      largestBodyBytes: PUBLISH_SITE_BODY_MAX_BYTES,
      bodyMs: options.publishBodyMs,
      changed: () => busyNow.changed(),
      log,
    }),
    // External repository projects and owner-approved update requests.
    projects: new ProjectHub({
      db,
      triggers,
      publish: (user) => {
        bus.publish(user, { event: 'projects', data: {} });
        noticesChanged(bus, user);
      },
      settings: projectSettings,
      now: options.now,
    }),
    projectSettings,
    // Set in createHub, once the context it works on exists.
    deletions: null as unknown as AccountDeletions,
    notices: new NoticeStore(db, { tileRuns: tileRunInfos, sharedTile: sharedWidget, hubNative: isHubNativeBoard, proposed: proposedTo }, options.now),
    // Apps with access, only while MCP is on.
    oauth,
    oauthClients:
      config.mcp && oauth
        ? new ClientDocuments({
            store: oauth,
            settings: config.mcp,
            fetch: options.clientMetadataFetch,
            log,
            now: options.now,
            // The page's, the tiles' and the sites' own hosts, where any account can publish a file.
            ownHost: (name) => [config.publicOrigin, config.widgetOrigin].some((origin) => hostName(new URL(origin).hostname) === name) || parts.sites.hosts.named(name),
          })
        : null,
    mcpWaits: config.mcp ? new RunWaits() : null,
    others: null,
    events,
  };
  // Nothing is in progress yet; a file a hub before this one left behind is replaced.
  busyNow.write();
  if (config.passkeyAlgorithmsIgnored) log('passkeys.off PASSKEY_ALGORITHMS is set and ignored: PASSKEYS is off');
  // A hub that starts under another address says so in its log and to
  // the administrator (ADMIN_MAIL), once for each change.
  const moved = parts.passkeys?.started() ?? null;
  if (moved) {
    if (mail?.settings.adminMail) {
      mail.queueText('passkeys-address', mail.settings.adminMail, adminMail('passkeys-address', { app: config.appName, old: moved.changedFrom, new: parts.passkeys!.rpId, passkeys: String(moved.passkeys), accounts: String(moved.accounts) }));
    } else log('mail.no-admin-mail passkeys-address');
  }
  // Persons without a password and no sign-in that signs in now cannot get in: said once, at start,
  // as a count and nothing of the accounts.
  const stranded = strandedAccounts(db, (identity) => parts.identities?.available(identity) ?? false);
  if (stranded > 0) log(`oidc.stranded accounts=${stranded}`);
  // At start, the index's vectors of entries and starters that are gone (withdrawn or hidden while the index was away) go.
  const cleared = parts.library.clearLeftovers();
  if (cleared > 0) log(`library.vectors-cleared ${cleared}`);
  // Without PROVISIONER_SOCKET nothing of the provisioning is active: no job is queued, none is looked at.
  if (config.provisionerSocket) {
    parts.provisioning = new ProvisionHub({
      db,
      accounts,
      appName: config.appName,
      publicOrigin: config.publicOrigin,
      changed: (user) => parts.onboarding.workspaceChanged(user),
      // The account's workspace could not be made, or was made after all: a notice of its own and of the administrators.
      failedChanged: (user) => {
        noticesChanged(bus, user);
        adminNoticesChanged(adminBus);
      },
      mark: (user) => parts.secretReports.setMarked(user, true),
      online: (user) => triggers.isOnline(user),
      notify: mailNotices(log, mail, accounts),
      log,
      now: options.now,
      times: options.provisionTimes,
      syncMs: options.provisionSyncMs,
      // What a start or a stop did, and every inventory, go to the sleeping workspaces.
      sleepJobEnded: (user, row, ok, code) => parts.sleep.jobEnded(user, row, ok, code),
      inventoryArrived: (machine, inventory) => parts.sleep.inventory(machine, inventory),
      // No job of a workspace while its archive is written or read.
      held: (user) => {
        const hold = heldNow(config.dataDir, user);
        return hold ? holdReason(hold) : null;
      },
      // A request for a managed workspace that ended without one.
      requestEnded: (user, why, move) => {
        // The board is the hub's again; the mark went with the move. In the
        // account's queue, which this call joins at once, before any edit that comes after it.
        parts.hubBoards.cameToHub(user, move);
        parts.pairing.requestEnded(user, why);
      },
      // A removal of a deleted account's workspace ended.
      removeEnded: (row, ok, code) => parts.deletions.removeEnded(row, ok, code),
    });
  }
  const refreshWakes = new RefreshWakes({
    draft: (user) => parts.snapshots.get(user, 'draft'),
    status: (user) => records.refreshStatus(user),
    timeZone: (user) => parts.routines.timezone(user),
    now: options.now ?? Date.now,
  });
  parts.snapshots.whenStored((user, view) => {
    if (view === 'draft') refreshWakes.forget(user);
  });
  // Workspaces that sleep. Without a provisioner it never acts, and everything
  // behaves as without sleeping (status() is undefined, awake() answers whether the runner is connected).
  parts.sleep = new SleepHub({
    db,
    dataDir: config.dataDir,
    triggers,
    provisioning: parts.provisioning,
    times: { afterMs: config.sleepAfterMs ?? 30 * 60_000, refreshEveryMs: config.sleepRefreshEveryMs ?? 60 * 60_000, ...options.sleepTimes },
    inProgress,
    runWaits: (user) => chat.firstWaiting(user),
    checking: (user) => parts.checks.going(user) !== null,
    refreshWakes,
    awakeAgain: (user) => {
      void chat.dispatch(user);
      parts.publishes.dispatch(user);
    },
    publish: (user) => {
      bus.publish(user, { event: 'workspace', data: workspaceStatus(parts, user) });
      // A wake that failed is a notice until the next one.
      noticesChanged(bus, user);
    },
    notify: mailNotices(log, mail, accounts),
    wakeFailedNotice: (handle, code, message) => wakeFailedNotice(config.appName, handle, code, message),
    log,
    now: options.now,
  });
  return parts;
}

interface ViteLike {
  middlewares: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;
  close(): Promise<void>;
}

export function createHub(config: HubConfig, given: HubOptions = {}): Hub {
  const db = config.mode === 'server' ? openHubDb(config.dataDir) : null;
  // Inside the hub a line names an account by its id; whoever reads the log knows it by its handle.
  const write = given.log ?? ((line: string) => console.error(line));
  const options: HubOptions = { ...given, log: db ? (line) => write(withHandles(db, line)) : write };
  // Events are handed on in slices; all at once with the work inline (tests).
  const bus = new EventBus({ slices: !options.workersInline });
  const files = new AccountFiles(config.dataDir, { limitBytes: config.dataLimitBytes, now: options.now });
  const store = new DataStore(files);
  // The numbers for Prometheus, counted as things happen (the workers' times, the listeners' answers).
  let metricsRef: HubMetrics | null = null;
  // Started with the hub (start), or as a task needs one before; ended with it.
  const workers = new HubWorkers({
    size: config.workers,
    limits: options.workerLimits,
    log: options.log,
    inline: options.workersInline,
    onTaskDuration: (kind, ms) => metricsRef?.recordWorkerTaskDuration(kind, ms),
  });
  const server = db ? createServerParts(config, db, bus, options, files, store, workers) : null;
  // What `hub admin load` reads, every account's counts together. All of
  // it is in memory but the workspaces' states, which are read from the database when a report is made.
  const memoryCounts = (): Omit<LoadCounts, 'sleep'> => {
    const triggers = server?.triggers.counts() ?? { runners: 0, waiting: 0 };
    return {
      streams: { board: bus.count(), pages: server?.pageBus.count() ?? 0, public: server?.publicBus.count() ?? 0, admin: server?.adminBus.count() ?? 0 },
      runners: triggers.runners,
      triggers: triggers.waiting,
      index: server?.embed ? { accounts: server.embed.pending, working: server.embed.working } : null,
      mail: server?.mail ? server.mail.waiting : null,
      workers: workers.size,
      tasks: workers.stats(),
      // The picture lane, a queue of its own beside the workers.
      pictures: server ? server.pictures.stats() : null,
      files: server ? { ...server.givenFiles.answers } : null,
    };
  };
  const load = new LoadMonitor({
    file: path.join(config.dataDir, LOAD_FILE),
    log: options.log ?? ((line) => console.error(line)),
    // How many workspaces are awake, asleep and waking.
    counts: () => ({ ...memoryCounts(), sleep: server?.provisioning ? server.sleep.counts() : null }),
  });
  // A scrape reads memory only; the workspaces' states as the load report last
  // read them, on its 10-second timer (none before the hub's start).
  const metrics = new HubMetrics({
    counts: () => ({ loop: load.watch.delay(), ...memoryCounts(), sleep: load.last()?.sleep ?? null }),
    snapshots: server ? () => server.snapshots.stats() : undefined,
    hubBoards: server ? () => server.hubBoards.stats() : undefined,
  });
  metricsRef = metrics;
  // The hub's database in server mode; a file of its own in local mode, opened when first needed.
  const libraries = new TileLibraries({
    mode: config.tileLibraries ?? 'hub',
    db: server ? () => server.db : () => openLocalLibraryDb(config.dataDir),
    ownsDb: !server,
    dir: path.join(config.dataDir, 'tile-libraries'),
    workers,
    fetch: options.libraryFetch,
    log: options.log ?? ((line) => console.error(line)),
    bounds: options.libraryBounds,
    ...(server
      ? {
          storedView: async (user: string, view: BoardView) => {
            const loaded = await server.snapshots.get(user, view);
            return loaded ? { digest: loaded.digest, html: tilePages(loaded) } : null;
          },
          // Nothing is fetched for an account suspended or being deleted.
          paused: (user: string) => server.accounts.suspended(user),
          // What only such accounts name is neither served nor kept.
          active: notSuspended,
          // A suspension, or a mark of deletion, made by any
          // process, starts a collector's round, which drops what only such accounts name.
          suspensions: () => {
            const marks = server.db
              .prepare(
                "SELECT (SELECT COUNT(*) FROM users WHERE suspended_at IS NOT NULL) AS n, (SELECT COALESCE(MAX(suspended_at), '') FROM users WHERE suspended_at IS NOT NULL) AS at, (SELECT COUNT(*) FROM account_deletions) AS d, (SELECT COALESCE(MAX(started_at), '') FROM account_deletions) AS dat",
              )
              .get() as { n: number; at: string; d: number; dat: string };
            return `${marks.n} ${marks.at} ${marks.d} ${marks.dat}`;
          },
        }
      : {}),
  });
  server?.snapshots.whenStored((user, view, current) => libraries.stored(user, view, current.digest, tilePages(current)));
  // What the working board holds settles the switches of the tiles' instructions for the assistant.
  server?.snapshots.whenStored((user, view, current) => {
    if (view === 'draft') server.playbooks.draftStored(user, current.snapshot);
  });
  const context: HubContext = {
    config,
    accountFiles: files,
    store,
    nowZone: new NowZone(store, options.now),
    nowLines: new NowLines(store, options.now),
    tileLines: new TileLines(store, options.now),
    finishedLines: new FinishedLines(options.now),
    bus,
    runtimeErrors: new RuntimeErrorLog(),
    live: new LiveStreams(),
    // Local mode has one user and no sessions: its streams always hold.
    sessionStreams: new SessionStreams(server ? (hash) => server.accounts.sessionActs(hash) : () => ({ person: LOCAL_USER, account: LOCAL_USER })),
    boards: server ? snapshotBoards(server.snapshots) : folderBoards(config),
    server,
    workers,
    load,
    libraries,
  };
  // The provisioner's way back to the hub (a request that ended) reaches the board.
  server?.hubBoards.whenBoardComesToHub((user, move) => boardCameToHub(context, user, move));
  // Accounts being deleted. A hub that stopped in the middle of one goes on from
  // where it was, and an account a restored backup brought back is deleted again.
  // A tile's lines on the phone, one timer for all accounts.
  // Notifications on devices (web push), where the server has them on: the hub's key from its data
  // folder, made at its first start; sent from start() until close().
  if (server && devicePushOn(config)) {
    const log = options.log ?? ((line: string) => console.error(line));
    server.devices = new Devices({
      db: server.db,
      accounts: server.accounts,
      push: new WebPush(loadOrCreateVapidKey(config.dataDir), config.publicOrigin, options.pushNet ?? { policy: PUBLIC_ONLY, lookup: systemLookup() }),
      secret: loadOrCreateSecret(config.dataDir),
      publicOrigin: config.publicOrigin,
      server: () => server,
      waiting: (user) => server.notices.waiting(context, user, server.invitations.isAdmin(user)),
      publish: (user) => {
        bus.publish(user, { event: 'channels', data: {} });
        // A tile's menu offers its lines to the phone while a phone channel is there.
        bus.publish(user, { event: 'board', data: {} });
      },
      noneLeft: (user) => {
        server.channels.devicesGone(user);
        server.deviceWaits?.forget(user);
      },
      allowed: (user) => server.deviceWaits?.changed(user),
      log,
      now: options.now,
      tickMs: options.deviceTickMs,
    });
  }
  // When something starts to wait for a person with a device: every `notices` event is heard here.
  if (server?.devices) {
    const waits = new DeviceWaits({
      db: server.db,
      context: () => context,
      tell: (user, message) => server.channels.tellWaits(user, message),
      log: options.log ?? ((line: string) => console.error(line)),
      now: options.now,
      boundMs: options.deviceWaits?.boundMs,
      gatherMs: options.deviceWaits?.gatherMs,
      lookEveryMs: options.deviceWaits?.lookEveryMs,
    });
    server.deviceWaits = waits;
    bus.watch((user, event) => {
      if (event.event === 'notices') waits.changed(user);
    });
  }
  if (server) server.lineTells = new LineTells({ db: server.db, context, now: options.now, tickMs: options.lineTellTickMs, log: options.log ?? ((line) => console.error(line)) });
  if (server) server.asks = new AskHub({ db: server.db, context, now: options.now, tickMs: options.askTickMs, log: options.log ?? ((line) => console.error(line)) });
  // What must fit: every write of a tile's data is heard here, and what else decides which tiles a person has.
  if (server) {
    const fits = new FitHub({ db: server.db, context: () => context, now: options.now, log: options.log ?? ((line) => console.error(line)), ...options.fits });
    server.fits = fits;
    bus.watch((user, event) => {
      if (event.event === 'data') fits.dataChanged(user, event.data.name);
      else if (event.event === 'board' || event.event === 'widget' || event.event === 'shares' || event.event === 'shared' || event.event === 'shared-widget') fits.changed(user);
    });
  }
  if (server && config.servers) {
    server.others = new OtherServers(context, { net: { policy: PUBLIC_ONLY, lookup: systemLookup() }, now: options.now, log: options.log ?? ((line) => console.error(line)), ...options.otherServers });
  }
  if (server) server.tileNews = new TileNewsHub({ db: server.db, context, now: options.now });
  if (server) server.deletions = new AccountDeletions(context, { log: options.log ?? ((line) => console.error(line)), now: options.now, times: options.deletionTimes, afterStep: options.deletionAfterStep });
  // Every write into an account's folders asks whether it still stands.
  const unregisterAccountCheck = server ? registerAccountCheck(config.dataDir, (user) => server.accounts.stands(user)) : () => {};
  // When an account is deleted, a download being made for it ends, and the hour's count goes.
  if (server) server.deletions.alsoForget((user) => server.tileExports.forget(user));
  // When an account is deleted, the fetches of tile libraries waiting for it are let go.
  server?.deletions.alsoForget((user) => libraries.forget(user));
  server?.deletions.alsoForget((user) => server.fits.forget(user));
  server?.deletions.alsoForget((user) => server.others?.forgetAccount(user));
  const shellApp = createShellApp(context);
  const widgetApp = createWidgetApp(context);
  server?.deletions.alsoForget((user) => {
    widgetApp.documents.forget(user);
    front?.forget(user);
  });
  const watchers: WorkspaceWatcher[] = [];
  const servers: http.Server[] = [];
  let metricsServer: http.Server | null = null;
  let front: Front | null = null;
  let vite: ViteLike | null = null;
  // The four once-only rounds started at start(): each runs until its controller is aborted at close().
  let telegramRun: AbortController | null = null;
  let snapshotRun: AbortController | null = null;
  let galleryRun: AbortController | null = null;
  let libraryRun: AbortController | null = null;
  /** The sweeps the hub makes itself, for parts that have no timer of their own, from start() until close(). */
  const sweeps: Repeated[] = [];

  const listen = (httpServer: http.Server, port: number, host = config.host): Promise<void> =>
    new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.off('error', reject);
        resolve();
      });
    });

  return {
    config,
    context,
    shellApp,
    widgetApp,
    metrics,

    metricsAddress() {
      if (!metricsServer || !metricsServer.listening) return null;
      const addr = metricsServer.address();
      if (!addr || typeof addr === 'string') return null;
      return { host: addr.address, port: addr.port };
    },

    async start() {
      // Checked before anything starts, whoever made the config: the
      // listener for Prometheus on any address but a loopback one needs the token file.
      const metricsHost = config.metricsHost ?? METRICS_DEFAULT_HOST;
      const metricsHash = config.metricsPort !== undefined && config.metricsPort !== null ? metricsTokenHash(metricsHost, config.metricsTokenFile) : null;
      const events = server?.events && config.eventsTokenFile ? { events: server.events, tokenHash: eventsTokenHash(config.eventsTokenFile, metricsHash) } : null;
      // Fails loudly here, not on the first widget request, if the SDK file is broken.
      sdkSource();
      // Before anything asks of a run: those that waited or went when the hub stopped.
      await server?.chat.load();
      workers.start();
      load.start();
      // Whether pictures can be drawn here, said once in the log (and by `hub admin load`).
      void server?.pictures.check();
      // A board that came back to the hub and was not brought back yet.
      bringBackBoards(context);
      // Server mode never reads a workspace folder.
      for (const [user, dir] of server ? [] : Object.entries(config.workspaces)) {
        const watcher = new WorkspaceWatcher(dir, {
          board: () => context.bus.publish(user, { event: 'board', data: {} }),
          widget: (name, revision) => {
            // A changed widget starts clean.
            context.runtimeErrors.dropWidget(user, name);
            context.bus.publish(user, { event: 'widget', data: { name, revision } });
          },
        });
        await watcher.start();
        watchers.push(watcher);
      }

      // How long the hub waits for a request's body. Its headers have BODY_TIMEOUT_MS at the web front.
      // Node's server gives every request at most the time of an upload of a file (UPLOAD_TIMEOUT_MS),
      // checked every second; a request with a body that is not a file has BODY_TIMEOUT_MS from its
      // headers on (bodyDeadline). Each ends in a 408 of the hub's. A stream is not affected: its request
      // has no body and is complete with its headers.
      const bodyTimeout = options.bodyTimeoutMs ?? BODY_TIMEOUT_MS;
      front = new Front({ program: config.frontProgram, host: config.host, page: config.port, tiles: config.widgetPort, headersMs: bodyTimeout, shell: shellFiles(config), log: options.log ?? ((line) => console.error(line)) });
      const listener = front.listener(shellApp);
      const uploadLimit = Math.max(options.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS, bodyTimeout);
      const serverOptions: http.ServerOptions = {
        requestTimeout: uploadLimit,
        headersTimeout: bodyTimeout,
        connectionsCheckingInterval: Math.max(50, Math.min(1000, Math.floor(bodyTimeout / 2))),
      };
      const honoShell = (req: http.IncomingMessage, res: http.ServerResponse): void => {
        bodyDeadline(req, res, bodyTimeout, uploadLimit);
        void listener(req, res);
      };
      const shellServer = http.createServer(serverOptions, (req, res) => {
        res.once('finish', () => metrics.recordHttpResponse('shell', res.statusCode));
        const url = req.url ?? '/';
        const pathname = url.split('?')[0] ?? '/';
        // With apps with access or other servers, the documents under /.well-known/ are the hub's, also in dev mode.
        if (!vite || isApiPath(pathname) || pathname === MANIFEST_PATH || ((config.mcp || config.servers) && pathname.startsWith('/.well-known/'))) {
          void honoShell(req, res);
          return;
        }
        // Dev mode: Vite serves the pages, so the Host rules of the shell app apply here first.
        const decision = shellDecision(config, req.headers.host, url);
        if (decision.kind === 'unknown-host') {
          res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`Unknown host "${decision.host}"`);
        } else if (decision.kind === 'redirect') {
          res.writeHead(307, { Location: decision.location }).end();
        } else {
          // Like the built shell (static.ts): no page of a board is for search engines.
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
          vite.middlewares(req, res, () => void honoShell(req, res));
        }
      });
      const widgetListener = front.listener(widgetApp);
      const widgetServer = http.createServer(serverOptions, (req, res) => {
        res.once('finish', () => metrics.recordHttpResponse('widget', res.statusCode));
        void widgetListener(req, res);
      });
      for (const s of [shellServer, widgetServer]) s.on('clientError', answerClientError);
      servers.push(shellServer, widgetServer);

      // The third listener, the provisioner's Unix socket, before the
      // two TCP ones, so that a hub that cannot listen there refuses to start before anything is up.
      const provisioning = server?.provisioning;
      if (server && provisioning && config.provisionerSocket) {
        const socketApp = createProvisionerApp(context, provisioning, server.tokenCheckMs);
        const socketListener = getRequestListener(socketApp.fetch);
        const socketServer = http.createServer(serverOptions, (req, res) => {
          bodyDeadline(req, res, bodyTimeout, uploadLimit);
          void socketListener(req, res);
        });
        socketServer.on('clientError', answerClientError);
        await listenOnSocket(socketServer, config.provisionerSocket, options.log ?? ((line) => console.error(line)));
        servers.push(socketServer);
      }

      // The listener for Prometheus and for who reads the events, apart from both origins.
      if (config.metricsPort !== undefined && config.metricsPort !== null) {
        const mServer = createMetricsServer(metrics, serverOptions, metricsHash, events);
        mServer.on('clientError', answerClientError);
        await listen(mServer, config.metricsPort, metricsHost);
        metricsServer = mServer;
        servers.push(mServer);
      }

      if (config.dev) vite = await startVite(config);

      // The relay is checked at start, without sending anything; the
      // hub starts whatever the answer (mail.ready, or mail.unreachable and mail down for 5 minutes).
      if (server?.mail && options.mailCheck !== false) void server.mail.check();

      // The gallery's account: whose token it is and whether it may write, asked once at start (at
      // most once a minute, whichever process asks), so that `hub admin galleries` can say it.
      server?.proposals?.checkAccount();

      // Telegram is polled and sent to by the hub's one process, until close(); the offset in the
      // database says where it goes on after a restart.
      if (server?.channels.telegramSetUp) {
        telegramRun = new AbortController();
        server.channels.start(telegramRun.signal);
      }

      // Notifications on devices are sent by the hub's one process, until close().
      server?.devices?.start();
      server?.deviceWaits?.start();

      // Other servers are talked to by the hub's one process, until close().
      server?.others?.start();
      server?.events?.start();

      // The collector of snapshot files runs by itself; what it removes no view links.
      if (server) {
        snapshotRun = new AbortController();
        void server.snapshots.collectEvery(snapshotRun.signal, options.snapshotCollect);
      }

      // The build's copy of the product's gallery, judged in the workers; then the galleries with an
      // address are fetched by themselves.
      if (server) {
        void server.galleries.loadBuild();
        galleryRun = new AbortController();
        server.galleries.start(galleryRun.signal);
        // An administrator hides an idea from another process (hub admin): the instructions for the
        // assistant it brought are switched off within PLAYBOOK_SWEEP_MS, and at the start.
        const hidden = repeat({ name: 'playbooks.sweep', everyMs: PLAYBOOK_SWEEP_MS, work: () => server.playbooks.sweep(), log: options.log });
        void hidden.now();
        sweeps.push(hidden);
      }

      // Apps with access: expired codes, tokens and apps go at the start and every OAUTH_SWEEP_MS.
      const oauth = server?.oauth;
      if (oauth) {
        oauth.sweep();
        sweeps.push(repeat({ name: 'oauth.sweep', everyMs: OAUTH_SWEEP_MS, work: () => oauth.sweep(), log: options.log }));
      }

      // The pass over every account's data file, at the start and every FILES_SWEEP_MS: earlier and proposed
      // contents past their days, and copies of notes that nobody sees any more, which a hub that stopped in
      // between left behind.
      const sweepFiles = async () => {
        const { showing } = await context.accountFiles.sweep();
        for (const owner of showing) await server?.entryShares.sweep(owner);
      };
      const files = repeat({ name: 'files.sweep', everyMs: FILES_SWEEP_MS, work: sweepFiles, log: options.log });
      void files.now();
      sweeps.push(files);

      // The collector of a tile's libraries, and the round that tries again what failed for a while.
      if (libraries.mode === 'hub') {
        libraryRun = new AbortController();
        libraries.start(libraryRun.signal, options.libraryCollect);
      }

      await front.start(shellServer, widgetServer);
    },

    async close() {
      metricsServer = null;
      context.server?.deletions.close();
      context.server?.others?.close();
      const channelsClosed = context.server?.channels.close();
      telegramRun?.abort();
      telegramRun = null;
      snapshotRun?.abort();
      snapshotRun = null;
      galleryRun?.abort();
      galleryRun = null;
      context.server?.galleries.close();
      libraryRun?.abort();
      libraryRun = null;
      libraries.close();
      for (const sweep of sweeps.splice(0)) sweep.close();
      // The tool calls of apps that wait for a run end now, before the chat closes.
      context.server?.mcpWaits?.close();
      context.server?.triggers.close();
      context.server?.connectorTriggers.close();
      // The downloads' waits and sends end before the database closes.
      context.server?.tileExports.close();
      context.server?.logins.close();
      context.server?.checks.close();
      context.server?.connects.close();
      context.server?.chat.close();
      context.server?.routines.close();
      context.server?.lineTells.close();
      context.server?.asks.close();
      context.server?.fits.close();
      context.server?.devices?.close();
      context.server?.deviceWaits?.close();
      context.server?.queries.close();
      context.server?.jobs.close();
      context.server?.uploads.close();
      context.server?.givenFiles.close();
      await context.server?.pictures.close();
      context.server?.publishes.close();
      context.server?.invitations.close();
      context.server?.provisioning?.close();
      context.server?.sleep.close();
      context.server?.embed?.close();
      context.server?.codes?.close();
      // The tries that run end, or wait a moment for the relay, before the database closes.
      const mailClosed = context.server?.mail?.close();
      context.server?.busyNow.close();
      await context.live.endAll();
      await front?.close();
      front = null;
      await Promise.all(watchers.map((w) => w.close()));
      watchers.length = 0;
      await vite?.close();
      vite = null;
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              if (!server.listening) return resolve();
              server.close(() => resolve());
              server.closeAllConnections();
            }),
        ),
      );
      servers.length = 0;
      await context.server?.events?.close();
      await load.close();
      await workers.close();
      await mailClosed;
      await channelsClosed;
      await context.accountFiles.close();
      unregisterAccountCheck();
      if (context.server) {
        try {
          context.server.db.close();
        } catch {
          // Already closed.
        }
      }
    },
  };
}

/**
 * A request with a body that is not a file (http.ts, uploadTimeout) gets `timeoutMs` for it, from its
 * headers on: after that it is answered as Node answers its own request timeout (answerClientError),
 * which also ends the connection, so the handler waiting for the body stops there.
 */
function bodyDeadline(req: http.IncomingMessage, res: http.ServerResponse, bodyTimeoutMs: number, uploadLimitMs: number): void {
  const declared = req.headers['content-length'];
  const hasBody = (declared !== undefined && declared !== '0') || req.headers['transfer-encoding'] !== undefined;
  // A file has the time of its path (http.ts, UPLOAD_PATHS); the longest is Node's own limit.
  const upload = uploadTimeout(req.method, req.url);
  const timeoutMs = upload === null ? bodyTimeoutMs : Math.min(upload, uploadLimitMs);
  if (!hasBody || req.complete || (upload !== null && timeoutMs >= uploadLimitMs)) return;
  const timer = setTimeout(() => {
    if (req.complete) return;
    answerClientError(Object.assign(new Error('the request body took too long'), { code: 'ERR_HTTP_REQUEST_TIMEOUT' }), req.socket);
  }, timeoutMs);
  timer.unref();
  const clear = (): void => clearTimeout(timer);
  req.once('end', clear);
  req.once('close', clear);
  res.once('close', clear);
}

/**
 * A request the HTTP server gave up on before the hub saw it whole: Node's own answer, except that
 * a body that took too long gets the hub's JSON error, so that the page shows it as an answer of the
 * hub and not as a hub that is down (shell/src/reach.ts).
 */
function answerClientError(error: Error & { code?: string }, socket: import('node:stream').Duplex): void {
  const response = (socket as { _httpMessage?: { headersSent?: boolean } })._httpMessage;
  if (error.code !== 'ECONNRESET' && socket.writable && !response?.headersSent) {
    if (error.code === 'ERR_HTTP_REQUEST_TIMEOUT') {
      const body = JSON.stringify({ error: { code: 'request_timeout', message: 'the request took too long to arrive (30 seconds, 3 minutes for a picture, 15 minutes for a file); try again, on a better connection if you can' } });
      socket.write(`HTTP/1.1 408 Request Timeout\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    } else if (error.code === 'HPE_HEADER_OVERFLOW') {
      socket.write('HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n');
    } else {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    }
  }
  socket.destroy(error);
}

/** Dev mode: the shell is served by Vite inside the hub; only its hot reload has a port of its own, the one after the tiles'. */
async function startVite(config: HubConfig): Promise<ViteLike> {
  const { createServer } = await import('vite');
  return createServer({
    root: config.shellSourceDir,
    configFile: `${config.shellSourceDir}/vite.config.ts`,
    appType: 'spa',
    // The page knows its build here too (page-build.ts).
    plugins: [
      {
        name: 'page-build',
        // `originalUrl`: the address asked for, before Vite's fallback made it /index.html.
        transformIndexHtml: async (html: string, { path, originalUrl }: { path: string; originalUrl?: string }) => {
          const build = await servedPageBuild(config);
          const page = withHomeScreen(html, config.appName, isPublicDocument((originalUrl ?? path).split('?')[0] ?? '/'));
          return build ? withPageBuild(page, build) : page;
        },
      },
    ],
    server: {
      middlewareMode: true,
      ws: { port: config.widgetPort + 1 },
      // Hosts are checked before Vite sees a request (shellDecision); this keeps the HMR socket working on PUBLIC_ORIGIN.
      allowedHosts: [new URL(config.publicOrigin).hostname],
    },
  });
}
