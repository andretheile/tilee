import type { SourceStore } from './sources.ts';
import type { PublishHub } from './publish.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountFiles } from './account-files.ts';
import type { AccountStore } from './accounts.ts';
import type { ArrangedBoards } from './arranged.ts';
import type { AskHub } from './asks.ts';
import type { TileNewsHub } from './tile-news.ts';
import type { AgentAccessStore } from './agent-access.ts';
import type { CheckHub } from './checks.ts';
import type { CodeHub } from './codes.ts';
import type { MailHub } from './mail.ts';
import type { ChannelHub } from './channels.ts';
import type { Devices } from './devices.ts';
import type { DeviceWaits } from './device-waits.ts';
import type { AssetStore } from './assets.ts';
import type { GivenFileStore } from './given-files.ts';
import type { PictureLane } from './picture-lane.ts';
import type { AgentStore } from './agents.ts';
import type { BoardSource } from './boards.ts';
import type { ChatStore } from './chat-store.ts';
import type { ChatHub } from './chat.ts';
import type { TileChatStore } from './tile-chats.ts';
import type { ConnectHub } from './connects.ts';
import type { LoginHub } from './logins.ts';
import type { ModelSettings } from './models.ts';
import type { NowLines, NowZone, TileLines } from './now.ts';
import type { FinishedLines } from './now-done.ts';
import type { InvitationHub } from './invitations.ts';
import type { OnboardingHub } from './onboarding.ts';
import type { OperatorTexts } from './operator-texts.ts';
import type { PageStore } from './pages.ts';
import type { ProvisionHub } from './provisioning.ts';
import type { AccountDeletions } from './deletions.ts';
import type { PushStore } from './push.ts';
import type { JobHub } from './jobs.ts';
import type { UploadStore } from './uploads.ts';
import type { NotesHub } from './notes-api.ts';
import type { TablesAndKeptHub } from './tables-and-kept.ts';
import type { QueryHub } from './queries.ts';
import type { UsageStore } from './usage.ts';
import type { LineTells } from './line-tells.ts';
import type { FitHub } from './fits.ts';
import type { RoutineHub } from './routines.ts';
import { isAccountId } from './account-ids.ts';
import type { HubConfig } from './config.ts';
import type { EmbedIndex } from './embed.ts';
import type { LibraryStore } from './library.ts';
import type { GalleryHub } from './galleries.ts';
import type { GalleryProposals } from './gallery-proposals.ts';
import type { BusyNowFile } from './busy.ts';
import type { CopyJudge, TakeWaits } from './library-api.ts';
import type { PlaybookStore } from './playbooks.ts';
import type { EventBus } from './events.ts';
import type { EventsOut } from './events-out.ts';
import type { ConcurrencyLimit, FailureLimiter, OpenCounts, RateLimiter } from './limiter.ts';
import type { RuntimeErrorLog } from './runtime-errors.ts';
import type { SecretReports } from './secret-reports.ts';
import type { MailboxStore } from './mailboxes.ts';
import type { SessionStreams } from './session-streams.ts';
import type { LiveStreams } from './sse.ts';
import type { Sealer, UrlSigner } from './secrets.ts';
import type { PeopleStore } from './people.ts';
import type { EntryShares } from './entry-shares.ts';
import type { HandleMisses } from './handle-misses.ts';
import type { OtherServers } from './other-servers.ts';
import type { SharingStore, Visitor } from './sharing.ts';
import type { BoardView, DataBy, PublicEvent, WorkspaceStatus } from './shared/types.ts';
import type { SnapshotStore } from './snapshots.ts';
import type { DataStore } from './store.ts';
import type { TriggerHub } from './triggers.ts';
import type { ConnectorStore } from './connectors.ts';
import type { WorkspaceRecords } from './workspace-records.ts';
import type { HubWorkers } from './workers.ts';
import type { SleepHub } from './sleep.ts';
import type { LoadMonitor } from './load.ts';
import type { HubBoards } from './hub-board.ts';
import type { SiteParts } from './site-server.ts';
import type { Passkeys } from './passkeys.ts';
import type { Identities } from './identities.ts';
import type { PairingNotices } from './pairing.ts';
import type { RunnerUploads } from './runner-uploads.ts';
import type { TileExports } from './export.ts';
import type { ProjectHub } from './projects.ts';
import type { ProjectSettingsStore } from './project-settings.ts';
import type { NoticeStore } from './notices.ts';
import type { TileLibraries } from './tile-libraries.ts';
import type { OauthStore } from './oauth-store.ts';
import type { ClientDocuments } from './oauth-clients.ts';
import type { RunWaits } from './mcp-waits.ts';

/**
 * What the page streams of one owner hear. Each stream passes a `widget` or
 * `data` signal on only when the access check admits its visitor, and answers `changed` by working
 * out its own view again.
 */
export type PageSignal =
  | { kind: 'changed' }
  | { kind: 'widget'; name: string; revision: string }
  | { kind: 'data'; name: string; data: unknown; updatedAt: string; by: DataBy };

/** The parts that exist only in server mode. */
export interface ServerParts {
  db: DatabaseSync;
  accounts: AccountStore;
  /** Passkeys: their credentials, challenges and limits; null while PASSKEYS is off. */
  passkeys: Passkeys | null;
  /** Sign-in through identity providers: the providers, the identities, the flows' cookies and limits; null without OIDC_FILE. */
  identities: Identities | null;
  records: WorkspaceRecords;
  snapshots: SnapshotStore;
  triggers: TriggerHub;
  /** The account's connectors: their tokens, the tiles' files for them, the person's yes, their secrets' names. */
  connectors: ConnectorStore;
  /** The connectors' trigger streams, keyed by the connector's id (connectors-api.ts). */
  connectorTriggers: TriggerHub;
  signer: UrlSigner;
  /** Lists, audiences, public links and their log. */
  sharing: SharingStore;
  /** The switch per tile, each person's answer and the marks. */
  people: PeopleStore;
  /** Questions to the people who have a tile, their answers, and the timer that ends them. */
  asks: AskHub;
  /** When each person last looked at a tile others may change, and what these changed since. */
  tileNews: TileNewsHub;
  /** Sealed addresses of shared and public widget documents. */
  sealer: Sealer;
  /** Event streams of the public pages, keyed by the hash of the link's token. */
  publicBus: EventBus<PublicEvent>;
  /** Those streams open per link and client address. */
  publicClients: OpenCounts;
  /** Sign-in attempts per client address, any handle: 30 in 15 minutes. */
  signInAttempts: RateLimiter;
  /** Failed sign-ins per handle and address: 5 in 15 minutes. */
  signInFailures: FailureLimiter;
  /** Password hashes running at once in the whole hub: at most 2. */
  passwordChecks: ConcurrencyLimit;
  /** How often a connected runner's token is checked (the admin CLI revokes from another process). */
  tokenCheckMs: number;
  /** The runner's agent reports and the agent that answers the chat. */
  agents: AgentStore;
  /** The model and thinking level per agent and kind of run. */
  models: ModelSettings;
  /** How long each agent is available: "Stay signed in" and the pause. */
  access: AgentAccessStore;
  /** "Check": whether each agent is kept from its own login. */
  checks: CheckHub;
  /** Guided sign-ins in progress, in memory only. */
  logins: LoginHub;
  /** Chat messages, runs, the two queues (one per mode) and run tokens. */
  chat: ChatHub;
  /** What is kept of the chat, for whoever only reads it. */
  chatStore: ChatStore;
  /** The tile chats: which tiles have a chat of their own, and their Telegram topics. */
  tileChats: TileChatStore;
  /** Routines and their scheduler. */
  routines: RoutineHub;
  /** What must fit: the person's rules, and the check that holds them against their tiles (fits.ts). Set once the hub's context exists. */
  fits: FitHub;
  /** The board's order for a day, which the routine that arranges the board sent (arranged.ts). */
  arranged: ArrangedBoards;
  /** A tile's lines on the phone: the switches, and the timer that sends them. */
  lineTells: LineTells;
  /** The users' background pictures. */
  assets: AssetStore;
  /** Files and pictures handed from a workspace to its person. */
  givenFiles: GivenFileStore;
  /** The lane in which pictures are drawn anew, each by a process of its own. */
  pictures: PictureLane;
  /** Page settings and allowed embed hosts. */
  pages: PageStore;
  /** Signals for the open page streams, keyed by the page's owner. */
  pageBus: EventBus<PageSignal>;
  /** Those streams open per page and client address. */
  pageClients: OpenCounts;
  /** At most this many page accounts per user (MAX_PAGE_ACCOUNTS). */
  maxPageAccounts: number;
  /** The runners' reports of their secrets: names and times, and their keys. */
  secretReports: SecretReports;
  /** The mailbox each person connected, as the hub keeps it (server's name and dates); null while MAILBOXES is off. */
  mailboxes: MailboxStore | null;
  /** Connect scripts in progress, in memory only. */
  connects: ConnectHub;
  /** Push addresses. */
  push: PushStore;
  /** The runners' reports of the file space and the database. */
  usage: UsageStore;
  /** Widgets' queries and the owner's look at the database, asked of the runner. */
  queries: QueryHub;
  /** Tables an assistant's run may write, and the kept originals. */
  tablesAndKept: TablesAndKeptHub;
  /** What the person's assistants know: the questions to the runner, and the person's wishes. */
  notes: NotesHub;
  /** Single notes people show to others: who sees which. */
  entryShares: EntryShares;
  /** The one count of handles that nobody has, for every way to name a person. */
  handleMisses: HandleMisses;
  /** Jobs and the builder's requests to start one. */
  jobs: JobHub;
  /** Files attached to chat messages, until the runner has them. */
  uploads: UploadStore;
  /** Administrators, and the timer of invitations that run out. */
  invitations: InvitationHub;
  /** The administrators' streams: the `invitations` event, under ADMIN_STREAM. */
  adminBus: EventBus;
  /** The first visit of an account, and where its workspace is. */
  onboarding: OnboardingHub;
  /** The jobs that make workspaces; null without PROVISIONER_SOCKET. */
  provisioning: ProvisionHub | null;
  /** Workspaces that sleep; acts only with a provisioner. */
  sleep: SleepHub;
  /** The vectors of every account's published widgets, with EMBED_URL only. */
  embed: EmbedIndex | null;
  /** Both searches of an account together: 30 a minute. */
  searchLimiter: RateLimiter;
  /** The library's entries, prepared copies and the gallery's starters. */
  library: LibraryStore;
  /** The galleries the hub follows, with what it has of each. */
  galleries: GalleryHub;
  /** Proposals to the product's gallery through the hub's account at its host; null without the account. */
  proposals: GalleryProposals | null;
  /** Takes that wait for their runner's answer. */
  takes: TakeWaits;
  /** The tiles' instructions for the assistant that the person switched off, and the switches under way. */
  playbooks: PlaybookStore;
  /** Boards that live on the hub: each account's queue of edits, their limits, their history. */
  hubBoards: HubBoards;
  /** What only this process knows is in progress, written for `hub admin busy`. */
  busyNow: BusyNowFile;
  /** The scans of copies, kept and counted per account. */
  judge: CopyJudge;
  /** The relay and the queue of mails; null while mail is not set up. */
  mail: MailHub | null;
  /** Where the account is told outside the board, Telegram, mail and its devices. */
  channels: ChannelHub;
  /** Notifications on the account's devices (web push); null while the server has them off. */
  devices: Devices | null;
  /** The notification when something starts to wait for the person (device-waits.ts); null with `devices`. */
  deviceWaits: DeviceWaits | null;
  /** Codes that prove an address; null while mail is not set up. */
  codes: CodeHub | null;
  /**
   * The operator's texts, each read at start, null without its file (operator-texts.ts): the privacy
   * notice (PRIVACY_FILE), the imprint (IMPRINT_FILE) and the terms of use (TERMS_FILE), whose hash
   * is what an acceptance keeps.
   */
  texts: OperatorTexts;
  /** The accounts' sites, the owner's addresses and the host names of their own. */
  sites: SiteParts;
  /** Sources that publish into an account from outside, with their tokens' hashes. */
  sources: SourceStore;
  /** Publishes on their way into a workspace, their files on disk. */
  publishes: PublishHub;
  /** What a person is told of a workspace of their own and a managed one on request. */
  pairing: PairingNotices;
  /** The runner's uploads on their way in, and what one account's uploads keep. */
  runnerUploads: RunnerUploads;
  /** A person's downloads of their tiles: the hour's counts, those being made, the runners' answers waited for. */
  tileExports: TileExports;
  /** External repository projects and owner-approved update proposals. */
  projects: ProjectHub;
  /** The values of the projects' settings, the person's (project-settings.ts). */
  projectSettings: ProjectSettingsStore;
  /** Accounts being deleted, from their mark on. Set once the hub's context exists. */
  deletions: AccountDeletions;
  /** What each account saw and dismissed of its notices, and their list (notices.ts). */
  notices: NoticeStore;
  /** Apps with access: the apps, grants, codes and tokens of the hub's authorization server; null while MCP is off. */
  oauth: OauthStore | null;
  /** The apps' metadata documents, fetched while a person looks at an app's request; null while MCP is off. */
  oauthClients: ClientDocuments | null;
  /** The tool calls of apps that wait for a run of the assistant to end; null while MCP is off. */
  mcpWaits: RunWaits | null;
  /** Other Tilee servers, and the tiles shared with people there; null while SERVERS is off. Set once the hub's context exists. */
  others: OtherServers | null;
  /** What a monitoring program beside the hub reads; null without EVENTS_TOKEN_FILE. */
  events: EventsOut | null;
}

/**
 * Whether the user's workspace runs with separate users, by the administrator's mark and the
 * runner's report: only then does it have secrets, Connect,
 * "Check", a database for widgets and jobs.
 */
export function isProtected(server: ServerParts, user: string): boolean {
  return server.secretReports.state(user).available;
}

/** Everything the two HTTP apps need. */
export interface HubContext {
  config: HubConfig;
  /** Every account's own file: what its tiles hold (`store`) and its chat. */
  accountFiles: AccountFiles;
  store: DataStore;
  bus: EventBus;
  runtimeErrors: RuntimeErrorLog;
  /** The open event streams, and the one way to answer with one. */
  live: LiveStreams;
  /** The event streams opened with a session, which end with it. */
  sessionStreams: SessionStreams;
  /** The watched folder (local mode) or the uploaded snapshots (server mode). */
  boards: BoardSource;
  /** The Now zone, as data in both modes. */
  nowZone: NowZone;
  /** The lines the tiles on a person's board say for Now from their page, kept for that person. */
  nowLines: NowLines;
  /** The lines a person's own tiles say for Now from a script or a job: the tile's. */
  tileLines: TileLines;
  /** What people finished from Today a moment ago, so that they can undo it; in memory. */
  finishedLines: FinishedLines;
  /** Null in local mode. */
  server: ServerParts | null;
  /** The worker threads of the hub's heavy work beside its main loop. */
  workers: HubWorkers;
  /** The main loop's delay and the counts `hub admin load` prints. */
  load: LoadMonitor;
  /** The scripts tiles name at the two code hosts, which the hub fetches and serves. */
  libraries: TileLibraries;
}

/** The workspace repo of a user, or null for a user that does not exist. Local mode only. */
export function workspaceFor(config: HubConfig, user: string): string | null {
  if (!isAccountId(user)) return null;
  return Object.hasOwn(config.workspaces, user) ? (config.workspaces[user] ?? null) : null;
}

/**
 * Address of a widget document. In server mode it carries the view and a token that expires after
 * 12 hours; in local mode it is the plain address, without either.
 */
export function widgetUrl(ctx: HubContext, user: string, name: string, view: BoardView = 'draft'): string {
  const base = `${ctx.config.widgetOrigin}/w/${encodeURIComponent(user)}/${name}/`;
  if (!ctx.server) return base;
  return `${base}?v=${view}&t=${ctx.server.signer.sign(user, name, view)}`;
}

/**
 * Address of `owner`'s published widget document, made for `viewer`. The
 * widget origin checks the viewer's access again on every request, so it stops working the moment
 * the share ends. Server mode only.
 */
export function sharedWidgetUrl(server: ServerParts, config: HubConfig, viewer: string, owner: string, name: string): string {
  return `${config.widgetOrigin}/s/${server.sealer.seal('shared', { o: owner, w: name, u: viewer })}/`;
}

/** Address of a publicly shared widget document; it names no user. */
export function publicWidgetUrl(server: ServerParts, config: HubConfig, linkHash: string): string {
  return `${config.widgetOrigin}/p/${server.sealer.seal('public', { h: linkHash })}/`;
}

/** How a sealed page address names its visitor: `a` (nobody), `u:<id>`, or `s:<list ids>` for a stand-in. */
export function visitorCode(visitor: Visitor): string {
  if (visitor.kind === 'anonymous') return 'a';
  if (visitor.kind === 'user') return `u:${visitor.id}`;
  return `s:${visitor.lists.join(',')}`;
}

export function visitorFromCode(code: string | undefined): Visitor | null {
  if (code === 'a') return { kind: 'anonymous' };
  if (code?.startsWith('u:') && isAccountId(code.slice(2))) return { kind: 'user', id: code.slice(2) };
  if (code?.startsWith('s:')) {
    const lists = code.slice(2) ? code.slice(2).split(',') : [];
    if (lists.every((id) => /^[A-Za-z0-9_-]{16}$/.test(id))) return { kind: 'stand-in', lists };
  }
  return null;
}

/**
 * Address of a widget document on `owner`'s page, sealed for one visitor. The
 * widget origin checks again on every request that the page is on and the visitor may see it.
 */
export function pageWidgetUrl(server: ServerParts, config: HubConfig, visitor: Visitor, owner: string, name: string): string {
  return `${config.widgetOrigin}/v/${server.sealer.seal('page', { o: owner, w: name, v: visitorCode(visitor) })}/`;
}

/** The page of an account: `{PUBLIC_ORIGIN}/<handle>`. */
export function pageUrl(config: HubConfig, handle: string): string {
  return `${config.publicOrigin}/${handle}`;
}

/** The public link itself: `{PUBLIC_ORIGIN}/p/<token>`. */
export function publicLinkUrl(config: HubConfig, token: string): string {
  return `${config.publicOrigin}/p/${token}`;
}

/** The address of one of the owner's pictures on the widget origin, signed for an hour or more. */
export function assetUrl(server: ServerParts, config: HubConfig, user: string, name: 'background', version: string): string {
  return `${config.widgetOrigin}/a/${encodeURIComponent(user)}/${name}?v=${version}&t=${server.signer.signAsset(user, name, version)}`;
}

/** Runtime errors are recorded per view; local mode has only one. */
export function errorScope(user: string, view: BoardView): string {
  return view === 'draft' ? user : `${user}@${view}`;
}

export function workspaceStatus(server: ServerParts, user: string): WorkspaceStatus {
  const online = server.triggers.isOnline(user);
  const status: WorkspaceStatus = { online, lastSeen: online ? new Date().toISOString() : server.records.lastSeen(user) };
  // Only on a server with a provisioner, so that nothing changes elsewhere.
  const sleep = server.sleep?.status(user);
  if (sleep) status.sleep = sleep;
  // The page says where the workspace runs; left out for one the server runs.
  if (server.secretReports.ownMachine(user)) status.ownMachine = true;
  return status;
}
