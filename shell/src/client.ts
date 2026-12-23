// The shell's connection to the hub: the board, the live event stream and a cache of widget data.
// In server mode also the account (sign-in state), the two views of the board, the history, the
// triggers the owner started (restore, refresh), and sharing: the owner's lists and audiences, and
// what other users share with them. Data of someone else's widget is cached under its reference
// (`@owner/name`), which can never clash with a widget name of the user's own. Also the two
// conversations of the chat, the Now zone's dismissal, routines and the time zone.

import {
  CONVERSATIONS,
  conversationMode,
  DEFAULT_CONVERSATION,
  parseWidgetRef,
  tileOfConversation,
  TILE_CHATS_MAX,
  widgetRef,
  saidOf,
  type Said,
  type AccountUser,
  type AgentAccess,
  type AgentName,
  type AgentsResponse,
  type AppGrantsResponse,
  type Ask,
  type AskPeopleResponse,
  type AskRequest,
  type AsksResponse,
  type AskStop,
  type AskStopsResponse,
  type AuthorizationAnswer,
  type AuthorizationDecision,
  type AuthorizationView,
  type AssetsResponse,
  type StorageResponse,
  type Audience,
  type ChatCommandResponse,
  type AudienceUpdate,
  type BoardResponse,
  type NowDoneResponse,
  type NowLine,
  type NowLineInput,
  type BoardView,
  type AddressStarted,
  type CodeCurrent,
  type CodeResent,
  type CodeStarted,
  type CodeVerified,
  type HandleCheck,
  type OperatorText,
  type OperatorTextResponse,
  type TermsResponse,
  type SigninOptions,
  type VisitorGalleryResponse,
  type PasskeyInfo,
  type PasskeyOptionsResponse,
  type PasskeysResponse,
  type ConfirmReturn,
  type IdentitiesResponse,
  type IdentityInfo,
  type OidcStartResponse,
  type SignupIdentityResponse,
  type ChatEvent,
  type ChatMessage,
  type ChangedResponse,
  type CheckDetails,
  type ChatResponse,
  type ConnectEvent,
  type ConnectInfo,
  type ConnectStep,
  type ConnectsResponse,
  type FitRuleInfo,
  type FitRulesResponse,
  type ChatMode,
  type Conversation,
  type TileChat,
  type TileChatsResponse,
  type PlaybookInfo,
  type PlaybooksResponse,
  type CurrentRun,
  type DataBy,
  type DataResponse,
  type EmbedHostsResponse,
  type HistoryResponse,
  type EarlierContentsResponse,
  type InternetSettings,
  type NewAccountsResponse,
  type AdminAccountsResponse,
  type AdminDeletionPreview,
  type LinkInfo,
  type NewInvitationResponse,
  type OnboardingResponse,
  type UserWorkspaceMode,
  type WorkspacePairingResponse,
  type WorkspaceTokenCreatedResponse,
  type ListsResponse,
  type LoginEvent,
  type LoginInfo,
  type LoginStep,
  type MeResponse,
  type Notice,
  type NoticesResponse,
  NOTICE_SEEN_MAX,
  type TermsToAccept,
  type ModelsResponse,
  type OwnedList,
  type PageAccount,
  type PageAccountsResponse,
  type PageSettings,
  type ProjectsResponse,
  type ProjectSettingsBody,
  type ProjectSettingsResponse,
  type AssistantWish,
  type AssistantWishesResponse,
  type NoteChange,
  type NotePageResponse,
  type NoteReadersResponse,
  type MemoryTileResponse,
  type NotePageShown,
  type NotesFromOthersResponse,
  type NotesListResponse,
  type NotesOutline,
  type PageSettingsResponse,
  type PinnedEntry,
  type PostMessageResponse,
  type IntakeReading,
  type ProposedContents,
  type ProposedLookResponse,
  type ProposedResponse,
  type UploadsResponse,
  type PublicJwk,
  type PushAddressesResponse,
  type SourcesResponse,
  type GivenFilesResponse,
  type ChannelsResponse,
  type DeviceAllowedResponse,
  type TelegramPairingResponse,
  type ManagerRemoved,
  type ManagerRemovedResponse,
  type MadeSourceResponse,
  type JobsResponse,
  type DbResponse,
  type AssistantGrantsResponse,
  type KeptResponse,
  type QueryAnswer,
  type PeopleAnswer,
  type PeopleAnswersResponse,
  type PeopleState,
  type TileMark,
  type TileNews,
  type QueryParam,
  type PutDataResponse,
  type RefreshStatus,
  type Routine,
  type RoutineInput,
  type RoutinesResponse,
  type RunKind,
  type RunSetting,
  type SecretsResponse,
  type MailboxAnswer,
  type MailboxResponse,
  type ConnectorsResponse,
  type ConnectorTokenResponse,
  type TileRunResponse,
  type ShareLogEntry,
  type SharedResponse,
  type SharePersonBody,
  type SharesResponse,
  type ShownAnswer,
  type ShownNotesResponse,
  type ShareAccess,
  type StaySignedIn,
  type ThemeFile,
  type TriggerOutcome,
  type WidgetHistoryResponse,
  type WorkspaceStatus,
  type AccountSettingsResponse,
  type WakeResponse,
  type GalleryIdea,
  type GalleryIdeasResponse,
  type LibraryEntryFull,
  type LibraryListResponse,
  type ContributionRequest,
  type ContributionStanding,
  type AdminProposal,
  type AdminProposalFull,
  type ProposalRequest,
  type ProposalsResponse,
  type ProposalView,
  type ContributionResponse,
  type PreparedOffer,
  type PreparedSendRequest,
  type CopyStanding,
  type TakeRequest,
  type TakeResponse,
  type TileUpdate,
  type TileUpdateRequest,
  LIBRARY_CONSENT_VERSION,
  SECRET_VALUE_MAX_BYTES,
  hasPinnedWidget,
  type PinnedTile,
} from '@tilee/hub/shared';
import { withoutTile } from './folders.ts';
import { errorText, secretNameText } from './i18n/errors.ts';
import { languageMeant, rememberLanguage, setLanguage, t, type Language } from './i18n/index.ts';
import { firstFree } from './layout.ts';
import { tilesNewOnBoard } from './new-tiles.ts';
import { sameSaid, withFinished, type TodayDone } from './today.ts';
import { saidText, toldText, type Told } from './i18n/said.ts';
import { readingWords, type FileReading } from './file-reading.ts';
import { EncryptionError, encryptLoginCode, encryptMailbox, encryptSecretValue } from './login-crypto.ts';
import { readReports, reportsKey, writeReports, type KeptReports } from './chat-reports.ts';
import { heardPageBuild } from './page-build.ts';
import { hubDown, hubFetch, hubFetchWatched, hubGet, reconnectPause, UnreachableError, whenBack } from './reach.ts';
import { settingsPlace } from './settings-place.ts';
import { shownConnect, shownTitle } from './tile-names.ts';
import { wall } from './wall.ts';
import { rememberDevice, setIconBadge, thisDevice, unsubscribeHere } from './device-push.ts';
import type { NotesNews } from './notes-reader.ts';

export { UnreachableError };

export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline';

/** `unknown` until the first answer; a local hub is always `signed-in`. */
type Auth = 'unknown' | 'signed-in' | 'signed-out';

/** A restore, refresh or agent sign-out the owner asked for, until the runner answers or it times out. */
export interface TriggerState {
  id: string;
  type: 'restore' | 'refresh' | 'logout' | 'playbook-set';
  widget?: string;
  sha?: string;
  agent?: AgentName;
  status: 'pending' | 'ok' | 'failed';
  message: string;
  /** The code of the runner's `message`, shown in the page's language. */
  messageSaid?: Said | null;
}

/** A widget's History: loading, loaded, without versions yet, or failed. */
interface WidgetHistoryView {
  name: string;
  data: WidgetHistoryResponse | null;
  /** The hub has no history of this widget yet (a widget not committed, or one whose history the workspace has not reported). */
  missing: boolean;
  error: string | null;
}

/** A tile's earlier contents: loading (neither), loaded, or failed. */
interface WidgetContentsView {
  name: string;
  data: EarlierContentsResponse | null;
  error: string | null;
}

/**
 * A guided sign-in as the dialog shows it. It begins with the question how long
 * the agent stays signed in (`choose`); nothing has started in the workspace then.
 */
export interface LoginView {
  /** Null until the hub has answered the start. */
  id: string | null;
  agent: AgentName;
  phase: 'choose' | 'starting' | 'waiting' | 'link' | 'need-code' | 'sending-code' | 'checking' | 'done' | 'error';
  /** "Stay signed in": the user's last choice for this agent, preselected. */
  stay: StaySignedIn;
  url: string | null;
  userCode: string | null;
  /** The runner's one-time key, while it waits for the pasted code. */
  publicKey: PublicJwk | null;
  /** Why the last code did not work, shown next to the field; read in the page's language when shown. */
  codeError: Told | null;
  ok: boolean | null;
  message: string;
  /** The code of `message`. */
  messageSaid?: Said | null;
}

/**
 * A widget's connect script as its dialog shows it: the guided sign-in's phases, with what the script
 * said (`note`, `label`) in place of a vendor's code.
 */
export interface ConnectView {
  /** Null until the hub has answered the start. */
  id: string | null;
  widget: string;
  /** The button's text from widget.json, such as "Connect Strava". */
  title: string;
  /** The widget's own title. */
  widgetTitle: string;
  phase: 'starting' | 'waiting' | 'link' | 'need-code' | 'sending-code' | 'checking' | 'done' | 'error';
  url: string | null;
  /** What the script said about the link, as it said it. */
  note: string | null;
  /** What the script asks the user to paste. */
  label: string | null;
  /** The runner's one-time key, while the script waits for the pasted value. */
  publicKey: PublicJwk | null;
  /** Why the last pasted value did not work; read in the page's language when shown. */
  codeError: Told | null;
  ok: boolean | null;
  message: string;
  /** The code of `message`. */
  messageSaid?: Said | null;
}

/** The workspace did not store a secret, or did not delete it, and said why. */
class RefusedError extends Error {
  /** The code of the workspace's reason. */
  readonly said: Said | null;

  constructor(message: string, said: Said | null = null) {
    super(message);
    this.said = said;
  }
}

/** One conversation of the chat as the panel shows it. */
export interface ChatView {
  messages: ChatMessage[];
  /** The running run, with its answer so far and its activity lines. */
  run: CurrentRun | null;
  queued: number;
  /** The user asked to stop the running run. */
  stopping: string | null;
}

/** A run of the person's that ended while the chat was closed: in which conversation, and whether it left an answer. */
export interface ChatEnded {
  conversation: Conversation;
  ok: boolean;
}

/** A line of Today the person just hid, for as long as it can be undone: a placed entry, a tile's own line, or the assistant's note. */
export type TodayHidden =
  | { kind: 'placed'; widget: string }
  | { kind: 'line'; widget: string; text: string }
  /** Put off: it is back at `until`, the person's next midnight. */
  | { kind: 'later'; widget: string; text: string; until: string }
  | { kind: 'note'; at: string };

/** Where the First steps card is shown from: its heading, the first step (the tiles, also once done), or its offer to connect an AI. */
export type FirstStepsPart = 'card' | 'tiles' | 'ai';

/** What went wrong in a tile's frame: it stopped (its document failed), or its script threw. */
export interface TileTrouble {
  stopped: boolean;
  message: string;
}

export interface ClientState {
  board: BoardResponse | null;
  loadError: string | null;
  connection: Connection;
  auth: Auth;
  /** The view asked for: the owner's own draft, or the published board. */
  view: BoardView;
  me: AccountUser | null;
  /** Loaded when the history panel is first opened, then kept current. */
  history: HistoryResponse | null;
  historyError: string | null;
  /** The history of the widget whose History is open, kept current while it is. */
  widgetHistory: WidgetHistoryView | null;
  /** The earlier contents of the tile whose History is open. */
  widgetContents: WidgetContentsView | null;
  triggers: readonly TriggerState[];
  /** Server mode: the audience of each of the user's shared widgets (for badges). */
  shares: SharesResponse | null;
  /** Server mode: loaded when the lists or a share dialog are first opened, then kept current. */
  lists: ListsResponse | null;
  /** Server mode: what others share with the user; loaded with the "Shared with me" view. */
  shared: SharedResponse | null;
  /** Server mode: the questions about tiles that the user asked, is asked, or that others ask about their tiles. */
  asks: AsksResponse | null;
  /** What the user wants no more questions from, loaded with the settings. */
  askStops: AskStop[] | null;
  /** The user's answers to tiles that know their people, loaded with the settings. */
  peopleAnswers: PeopleAnswersResponse['answers'] | null;
  /** Server mode: the changes of tiles the assistant proposed, as each stands. */
  proposed: ProposedResponse | null;
  /** A file that a tile's own reader reads for this page, and what came of it, in a window (FileReading.tsx). */
  fileReading: FileReading | null;
  /** What the user's frames marked in their name lately. */
  markNotice: MarkNoticeState | null;
  sharedError: string | null;
  /** Server mode: the owner's audience changes, loaded with the lists view. */
  shareLog: ShareLogEntry[] | null;
  /** Server mode: the agents the runner reported, the one that answers the chat, a sign-in in progress. */
  agents: AgentsResponse | null;
  /** Server mode: the guided sign-in the dialog shows, if any. */
  login: LoginView | null;
  /**
   * Server mode: the conversations (the assistant, the builder and the chats of tiles), loaded when
   * the chat is first opened, then kept current.
   */
  chats: PerConversation<ChatView | null>;
  chatError: string | null;
  /** The conversation the chat panel shows; the assistant by default. */
  chatTab: Conversation;
  /** Something happened in a conversation while another one was shown. */
  chatUnseen: PerConversation<boolean>;
  /**
   * The conversations holding a routine's report that this browser has not shown yet, with the
   * report's time: the Chat button's dot (chat-reports.ts).
   */
  chatReports: Readonly<Partial<Record<Conversation, string>>>;
  /**
   * The runs going in conversations this page has not loaded (it was loaded again while the agent
   * worked): the Chat button says so too.
   */
  chatRuns: Readonly<Partial<Record<Conversation, string>>>;
  /** The last run of the person's that ended while the chat was closed, until the chat opens: what the Chat button says. */
  chatEnded: ChatEnded | null;
  /** The line of Today hidden last, while "Undo" stands: the hub does not know of it yet. */
  todayHidden: TodayHidden | null;
  /** The lines of Today finished there a moment ago. */
  todayDone: readonly TodayDone[];
  /** Why the last press on a line of Today changed nothing, for some seconds. */
  todayError: unknown;
  /** Why the chat of a tile or a folder asked for from its menu (chatAbout) could not be opened. */
  chatAboutError: string | null;
  /** Server mode: the chats of tiles, loaded with the chat, then kept current. */
  tileChats: TileChat[] | null;
  /** The tiles' instructions for the assistant, once asked for (loadPlaybooks): read again whenever they or the board change. */
  playbooks: PlaybookInfo[] | null;
  /** Runs waiting in each mode's one queue (the assistant's: the board's chat and the tile chats together). */
  chatQueued: Record<ChatMode, number>;
  /** Server mode: loaded when the routines panel is first opened, then kept current. */
  routines: RoutinesResponse | null;
  routinesError: string | null;
  /** Server mode: what must fit, the person's rules and the proposals that wait; loaded with the chat or its entry in the settings, then kept current. */
  fits: FitRulesResponse | null;
  fitsError: string | null;
  /** Server mode: the account's time zone; null until it is known or set. */
  timezone: string | null;
  /** Server mode: the user's background picture. */
  assets: AssetsResponse | null;
  /** A theme the Look panel shows before anything is sent. */
  themePreview: ThemeFile | null;
  /** A theme or layout sent from the page, shown until the board has it, or taken back if it fails. */
  pendingTheme: PendingEdit<ThemeFile> | null;
  pendingLayout: PendingEdit<PinnedEntry[]> | null;
  /** Why an edit from the page did not happen, or what the workspace said about one it made. */
  /** Read in the page's language when it is shown (Told). */
  editNotice: { edit: EditKind | 'data'; message: Told; tone?: 'info' } | null;
  /** The tiles (by their data key) with a change that waits because the hub cannot be reached; until it is stored. */
  waitingTiles: readonly string[];
  /** What others changed since the person last looked, by tile, as it was when this visit began; less what they put away. */
  tileNews: Readonly<Record<string, TileNews>>;
  /** Server mode: the model and thinking level per kind of run, once loaded. */
  models: ModelsResponse | null;
  /** Server mode: while the session acts for a page account, the person signed in. */
  actor: AccountUser | null;
  /** Server mode: the page's settings, once loaded. */
  pageSettings: PageSettingsResponse | null;
  /** Server mode: the page accounts the person manages, once loaded. */
  pageAccounts: PageAccountsResponse | null;
  /** The page's own arrangement sent from the page (null: back to the board's order), until the board has it. */
  pendingPage: PendingEdit<PinnedTile[] | null> | null;
  /**
   * A chat message per conversation that the hub has not confirmed: it waits for the server to be
   * back, or for the workspace after a restart, and goes by itself with the key it had (reach.ts).
   */
  outbox: PerConversation<Outgoing | null>;
  /** The last message the outbox delivered by itself, so that the chat can clear its input. */
  delivered: { conversation: Conversation; text: string; at: number } | null;
  /** Server mode: the secrets' names, what widgets want, and the runner's key, once loaded. */
  secrets: SecretsResponse | null;
  /** Server mode, MAILBOXES: the mailbox as the hub keeps it and the runner's key, while the Mailbox settings are open. */
  mailbox: MailboxResponse | null;
  /** Server mode: the person's connectors, their tiles and secrets, while a part of the page keeps them. */
  connectors: ConnectorsResponse | null;
  /** Server mode: counts the `connectors` events, so that an open yes card loads its tile again. */
  connectorsStamp: number;
  /** Server mode: what may have changed the assistants' notes last (a run of one ended, the person changed them), so that what shows them asks again. */
  notesNews: NotesNews | null;
  /** Server mode: counts the `shown-notes` events, so that what shows others' notes, or who sees the person's own, asks again. */
  shownNotesStamp: number;
  /** Server mode, MCP: the apps the person let in and the board's address for them, once Apps with access was opened. */
  apps: AppGrantsResponse | null;
  /** Server mode: a widget's connect script the dialog shows, if any. */
  connect: ConnectView | null;
  /** Server mode: the user's push addresses, once loaded. */
  pushAddresses: PushAddressesResponse | null;
  /** Server mode: the sources that may publish into the account, once loaded. */
  sources: SourcesResponse | null;
  /** Server mode: external repository projects and pending updates, once loaded. */
  projects: ProjectsResponse | null;
  /** Server mode: the files given to the person from the workspace, once loaded. */
  givenFiles: GivenFilesResponse | null;
  /** Server mode: where the account is told outside the board, once loaded. */
  channels: ChannelsResponse | null;
  /** Server mode: the widgets' jobs, the one that runs, and the builder's requests. */
  jobs: JobsResponse | null;
  /** Server mode: stored widget data and the workspace's file space and database. */
  storage: StorageResponse | null;
  /**
   * Server mode: the account's first visit and where its workspace is, loaded
   * with the board. The page shows nothing of the board before it is known.
   */
  onboarding: OnboardingResponse | null;
  /**
   * Server mode: /welcome is shown instead of the board, from the load that found the first visit
   * ahead until the person goes to the board; `connected` is the agent a sign-in on it connected,
   * which the page then says.
   */
  welcome: { connected: AgentName | null } | null;
  /** Server mode: the person who signed in is an administrator. */
  admin: boolean;
  /** Server mode, administrators: registration, the places and the invitations, loaded with the entry New accounts. */
  newAccounts: NewAccountsResponse | null;
  /** Server mode, administrators from their own board: every account and what waits about them, loaded with the entry Accounts. */
  adminAccounts: AdminAccountsResponse | null;
  /**
   * A guided sign-in of this agent ended well in this page a moment ago: until the runner reports it
   * as signed in, the chat says it is getting the agent ready.
   */
  justSignedIn: { agent: AgentName; at: number } | null;
  /** Server mode: the confirmed address of the person who signed in, or null. */
  address: string | null;
  /**
   * Server mode: the person who signed in has not accepted the terms of use the server has now,
   * because there were none when the account was made (`new`) or they changed since (`changed`); null
   * otherwise, and on a server without terms.
   */
  terms: TermsToAccept | null;
  /** Server mode: how this account's workspace runs (`hub`, `provisioned`, or `byo`). */
  workspaceMode: UserWorkspaceMode | null;
  /** Server mode: workspace pairing and managed-slot status, loaded in Settings → Workspace. */
  workspacePairing: WorkspacePairingResponse | null;
  /** Server mode: whether mail is set up and what the sign-in page offers, once loaded. */
  mailOptions: SigninOptions | null;
  /** Server mode: the person's passkeys, loaded with the Passkeys tab. */
  passkeys: PasskeysResponse | null;
  /**
   * Server mode: the person's sign-ins through other services, loaded once the server is known to
   * offer such sign-ins, or for an account without a password; null until then.
   */
  identities: IdentityInfo[] | null;
  /** Server mode: the person who signed in has no password and confirms through a sign-in instead (`noPassword` of /api/me). */
  noPassword: boolean;
  /**
   * Server mode: an administrator switched the builder off for the person who signed in (`noBuilder`
   * of /api/me): no Builder tab, and nothing that only leads to the builder. Follows the `builder` event.
   */
  noBuilder: boolean;
  /**
   * After a sign-in with the password, the person's passkeys that no longer sign in here, for the
   * notice that says why; null when there are none, or once it is closed.
   */
  passkeyNotice: PasskeyInfo[] | null;
  /**
   * Server mode: counts the `library` events, and every reconnection of the stream, so that an open
   * gallery and open offer cards load again.
   */
  libraryStamp: number;
  /** Server mode: the last `offers` event: a prepared copy changed or went away. */
  offersStamp: { widget: string; n: number } | null;
  /** Server mode: counts the `assistant-grants` and `kept` events, so that an open Database view loads them again. */
  tablesAndKeptStamp: number;
  /**
   * The copies for others this page asked the builder for, by widget: the run of the request, and
   * whether it ended. The tile's Share dialog says the builder works meanwhile.
   */
  copyAsks: Readonly<Record<string, { run: string; ended: boolean }>>;
  /** A tile's Share dialog was asked for at its copies for others (a notice): the board, or the gallery, opens it. */
  shareAsked: { widget: string; n: number } | null;
  /**
   * Text for the builder's input, from the gallery or an offer card: the board
   * opens the chat on the builder with it there, and nothing is sent.
   */
  chatDraft: { text: string; n: number; to: ChatMode } | null;
  /** Files for the message of a conversation, from a tile's menu or dropped on a tile (takeFiles): the chat attaches them, and nothing is sent. */
  chatFiles: { conversation: Conversation; files: readonly File[]; text: string; n: number } | null;
  /** The message the chat is asked to bring into view (showAnswer), until it did. */
  chatShow: { conversation: Conversation; message: string } | null;
  /** Counts the asks of a tile's or a folder's menu to show the chat (chatAbout). */
  chatAsked: number;
  /** The tiles that came onto the board since the page was loaded, until the person has seen them there (show-new-tiles.ts). */
  newTiles: readonly string[];
  /** The tile the board scrolls to and marks as soon as it stands there. */
  tileToShow: string | null;
  /**
   * The First steps card was asked for (the account menu, a sentence for an account without an AI):
   * the board shows it, at its top or at its offer to connect an AI, with the focus there.
   */
  firstStepsAsked: { part: FirstStepsPart; n: number } | null;
  /**
   * The AI the person chose on the First steps card while the workspace it signs in to is being made:
   * the card starts its sign-in once the workspace is there. For this page only.
   */
  aiChosen: AgentName | null;
  /**
   * The entry or starter a take of this page waits for (an account has one take at a time): every
   * button that takes waits meanwhile.
   */
  taking: string | null;
  /** Server mode: the account's notices as the hub lists them, once loaded (NoticesPanel.tsx). */
  notices: Notice[] | null;
  /** Server mode: the keys of the page's own problems the account put away, as the hub keeps them. */
  noticesPageDismissed: readonly string[];
  /** Server mode: how many entries wait for the person, as the hub counts them: the number on the bell and on the icon. */
  noticesWaiting: number;
  /** Counts the asks of a part of the page (a tile's mark) to open the notices. */
  noticesAsked: number;
  /** The tiles of this page that stopped or ran into an error, with why: the notices list them among the problems. */
  tileTrouble: Readonly<Record<string, TileTrouble>>;
}

/** A chat message on its way. */
export interface Outgoing {
  text: string;
  key: string;
  /** What it waits for before it goes again by itself; null while it is being sent. */
  waiting: 'server' | 'workspace' | null;
  /** The files it carries: the hub's ids, with the previews this page made. */
  attachments?: OutgoingAttachment[];
}

/** A file a message carries: the id of its upload, and a picture's preview. */
interface OutgoingAttachment {
  id: string;
  preview: string | null;
}

/** The embed hosts the shell's policy allows for this load; null when no policy says (dev mode). */
export function loadedFrameHosts(): Set<string> | null {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="board-frame-hosts"]');
  if (!meta) return null;
  return new Set(meta.content.split(' ').filter(Boolean));
}

/**
 * Goes to another page with a full load, so that the shell's policy is made for it: between the
 * board and a page, and after the frame hosts changed.
 */
export function loadPage(url: string): void {
  window.location.assign(url);
}

/** What an edit from the page changes: the layout, the look, or the page's arrangement. */
export type EditKind = 'layout' | 'theme' | 'page';

/** An edit on its way to the workspace. */
export interface PendingEdit<T> {
  value: T;
  /** Null until the hub has accepted it. */
  trigger: string | null;
  /** The runner wrote it; it stays until the board shows it. */
  written: boolean;
}

/** JSON with sorted keys, to compare what the page sent with what the board has now. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/**
 * The board as the page shows it: the owner's draft with the edits on their way, and the theme the
 * Look panel previews. The published view shows what was committed, and nothing else.
 */
export function boardWithEdits(state: ClientState): BoardResponse | null {
  const board = state.board;
  if (!board || board.view === 'published') return board;
  const theme = state.themePreview ?? state.pendingTheme?.value ?? board.theme;
  const pinned = state.pendingLayout?.value ?? board.board.pinned;
  const pending = state.pendingPage;
  if (theme === board.theme && pinned === board.board.pinned && !pending) return board;
  const next = { ...board, theme, board: { ...board.board, pinned } };
  if (pending) {
    if (pending.value === null) delete next.board.page;
    else next.board.page = { pinned: pending.value };
  }
  return next;
}

/**
 * The workspace sleeps, falls asleep or is waking, and no wake has failed. The
 * hub holds what is sent for it meanwhile and carries it out once the runner has connected, so the
 * page says "Waking your workspace…" and what waits says so beside itself. Never on a server without
 * sleeping (no `sleep`).
 */
export function isWaking(workspace: WorkspaceStatus | null | undefined): boolean {
  if (!workspace?.sleep || workspace.online) return false;
  return workspace.sleep.state !== 'awake' && workspace.sleep.failed === null;
}

/**
 * An edit from the page of this kind (the look, the layout, the page's arrangement) is on its way and
 * waits for the workspace's wake: the hub holds it until the runner has connected.
 */
export function editWaits(state: ClientState, edit: EditKind): boolean {
  const pending = edit === 'theme' ? state.pendingTheme : edit === 'page' ? state.pendingPage : state.pendingLayout;
  return pending !== null && pending.trigger === null && isWaking(state.board?.workspace);
}

/** The mark of a request whose wake failed, among a HubError's details (#call). */
const NOT_WOKEN = 'pageNotWoken';

/**
 * The request waited for the workspace's wake, and the wake failed (the hub answered
 * `workspace_offline` on a server with sleeping). The page says that, not "offline".
 */
export function notWoken(error: unknown): boolean {
  return error instanceof HubError && error.code === 'workspace_offline' && error.details[NOT_WOKEN] === true;
}

/** The mark of a request to a workspace that has never connected, among a HubError's details (#call): why it is not there. */
const NOT_THERE = 'pageNotThere';

/**
 * Why the account's workspace is not there although it is meant to be: the server is still making it,
 * could not make it, or the board waits for the one on the person's own computer. Null for one that
 * has connected before, and for a board on the hub.
 */
function whyNotThere(state: ClientState): 'making' | 'failed' | 'waiting' | null {
  const workspace = state.board?.workspace;
  if (workspace?.online || workspace?.lastSeen) return null;
  if (state.workspaceMode === 'byo') return 'waiting';
  const setup = state.onboarding?.workspace.state;
  if (state.workspaceMode !== 'provisioned' || !setup || setup === 'ready') return null;
  return setup === 'failed' ? 'failed' : 'making';
}

function notThereSentence(why: unknown): string | null {
  switch (why) {
    case 'making':
      return t('Your workspace is still being set up. Try again in a moment.');
    case 'failed':
      return t("Your workspace couldn't be set up yet, so this has to wait. The person who runs this server has been told.");
    case 'waiting':
      return t('Your board waits for the workspace on your own computer, and nothing on it can change until then. Start it there, or keep your board here in {place}.', { place: settingsPlace('workspace') });
    default:
      return null;
  }
}

/** Why there is no workspace to reach yet, in a sentence; null once it has connected before. */
export const neverConnected = (state: ClientState): string | null => notThereSentence(whyNotThere(state));

/** What a control says when the workspace is not connected (`workspace_offline`): start it, unless it was never there. */
export const offlineSentence = (error: HubError): string => notThereSentence(error.details[NOT_THERE]) ?? t('Your workspace is offline. Start it, then try again.');

/** What a control says after notWoken. */
export const notWokenSentence = () => t('Your workspace could not be woken. Try again in a moment.');

/** The last wake failed, and why ("Try again"); null otherwise. */
export function wakeFailure(workspace: WorkspaceStatus | null | undefined): 'start' | 'full' | null {
  if (!workspace?.sleep || workspace.online || workspace.sleep.state === 'awake') return null;
  return workspace.sleep.failed;
}

/**
 * Whether what needs the runner can be sent now: its runner is connected, or the workspace sleeps and
 * the hub wakes it for what is sent, also after a wake that failed, which a request tries again.
 * Without sleeping this is `online`.
 */
export function canReach(workspace: WorkspaceStatus | null | undefined): boolean {
  if (!workspace) return false;
  return workspace.online || Boolean(workspace.sleep && workspace.sleep.state !== 'awake');
}

/** The board with these refreshes in place of what it has of them. */
function withRefreshes(board: BoardResponse, statuses: Record<string, RefreshStatus>): BoardResponse {
  const widgets = { ...board.widgets };
  for (const [name, refresh] of Object.entries(statuses)) {
    const widget = widgets[name];
    if (widget?.refresh) widgets[name] = { ...widget, refresh };
  }
  return { ...board, widgets };
}

/** After the runner wrote an edit, how long the page waits for the board to show it. */
const EDIT_SETTLE_MS = 15_000;

/** One value per conversation: the assistant's and the builder's always, a tile chat's once it is known. */
type PerConversation<T> = Record<ChatMode, T> & Partial<Record<Conversation, T>>;

const NO_CHATS: PerConversation<ChatView | null> = { assistant: null, builder: null };
const NOTHING_UNSEEN: PerConversation<boolean> = { assistant: false, builder: false };

/** The first line of a request the assistant passes to the builder: words for the agent, in English. */
export const SUGGESTION_PREFIX = 'Suggested by the assistant:'; // i18n-ignore

/** A key for one message, the same each time it is sent (32 random url-safe characters). */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The time zone of this browser, or null when it does not say. */
export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

export interface DataEntry {
  data: unknown;
  updatedAt: string | null;
  /** Who changed it last; null for a script, an agent, or nobody this viewer may be told. */
  by?: DataBy;
}

/**
 * A write based on an older version: the hub answered 409 `changed` with the data that is stored now,
 * for `board.update` to try again on.
 */
export class ChangedError extends Error {
  readonly current: DataEntry;

  constructor(message: string, current: DataEntry) {
    super(message);
    this.current = current;
  }
}

/** A write that a later one of the same tile holds too: only the later one is sent. */
export class ReplacedError extends Error {
  constructor() {
    super(t('A newer change replaced this one.'));
  }
}

/** What a tile's frame says with a write (putData). */
export interface WriteHow {
  /** The write of the same frame, as putData returned it, whose data this one was made of and holds too. */
  after?: Promise<string>;
  /** Hears `true` once the write waits because the hub cannot be reached, `false` once it is sent again. */
  waits?: (waiting: boolean) => void;
}

/** One write of a tile's data on its way. */
interface DataWrite {
  readonly name: string;
  readonly data: unknown;
  base: string | null | undefined;
  after: DataWrite | null;
  readonly waits: ((waiting: boolean) => void) | undefined;
  /** Counts up over all writes: which one is the newer. */
  readonly n: number;
  /** Whose board the page showed when it was made; it is never sent for another account. */
  readonly account: string | null;
  /** The person pressed or typed just before: it is their change, not one the tile's page makes by itself. */
  readonly pressed: boolean;
  /** It was sent at least once, so it may have arrived. */
  sent: boolean;
  /** It has waited for the hub. */
  waited: boolean;
  /** Its outcome is known: `stored` is its version, `current` what a refused one met. */
  ended: boolean;
  stored: string | null;
  current: DataEntry | null;
  /** Resolves once it ended, or stands in the tile's line. */
  readonly placed: Promise<void>;
  readonly place: () => void;
  readonly resolve: (updatedAt: string) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * How long a tile still counts as waiting after a write refused for newer data: board.update tries
 * again on it within moments (a frame out of sight has its timers held back by up to a second).
 */
const RERUN_MS = 2500;

type DataListener = (entry: DataEntry) => void;

/**
 * What changed of a tile that knows its people, for its open frames: all of it
 * (`people` null once it no longer knows them here), or one key's marks.
 */
export type PeopleChange = { kind: 'all'; people: PeopleState | null } | { kind: 'key'; key: string; marks: TileMark[] };

/** The person's own mark under `key`, set or cleared; `all`, everyone's (the owner). */
export type MarkChange = { key: string; value: unknown } | { key: string; keys?: string[]; clear: 'mine' | 'all' };

/** What a mark change answered: the key's marks, and for several keys each one's. */
export interface MarkAnswer {
  marks: TileMark[];
  keys?: Record<string, TileMark[]>;
}

/**
 * What the person's frames marked in their name lately, per tile, which the page says outside the
 * frames (MarkNotice). Gathered: one line per tile, counted.
 */
export interface MarkNoticeState {
  /** When the last of it happened, by the page's clock (ms). */
  at: number;
  tiles: { key: string; title: string; set: number; cleared: number; clearedAll: number }[];
}

/** Where a widget frame gets its data from: the board client, or a public page. */
export interface DataSource {
  ensureData(key: string): Promise<DataEntry>;
  subscribeData(key: string, listener: (entry: DataEntry) => void): () => void;
  /**
   * One of the widget's named queries, asked on the hub's path for where the widget is shown. Rejects
   * with a HubError that carries the hub's code.
   */
  query?(key: string, name: string, params: QueryParam[]): Promise<QueryAnswer>;
  /**
   * Calls `fn(true)` each time the runner of the widget's workspace is connected again after it was
   * not, and `fn(false)` each time it goes away, where this page knows it (the account's own page,
   * for its own widgets). Null where it does not (another person's widget, a page, a public link): a
   * frame that was given an answer with `stale: true` then asks again on its own clock.
   */
  whenWorkspaceBack?(key: string, fn: (online: boolean) => void): (() => void) | null;
  /**
   * The people and marks of a tile that knows its people, for the person looking; null where it does
   * not (any refusal). Only the board client has these: a page and a public link never ask.
   */
  ensurePeople?(key: string): Promise<PeopleState | null>;
  subscribePeople?(key: string, listener: (change: PeopleChange) => void): () => void;
  /** Sets or clears a mark for the person looking; the key's marks after it, or a HubError. */
  mark?(key: string, change: MarkChange): Promise<MarkAnswer>;
  /**
   * Takes a tile's lines for Now (checked by nowLinesOf). Only the board client has it, and it takes
   * the lines of the tiles on the person's board alone, their own and those shared with them.
   */
  setNowLines?(key: string, lines: readonly NowLineInput[]): void;
  /** A write of a frame that is gone by now was refused: the person is told outside the tile. */
  changeLost?(key: string, error: unknown): void;
}

/** Asks a widget's query at `url`; the hub's answer, or a HubError with its code. */
export async function askQuery(url: string, params: QueryParam[]): Promise<QueryAnswer> {
  let res: Response;
  try {
    res = await hubFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ params }) });
  } catch {
    throw new HubError(t("Can't reach the hub."), 'unreachable', 0, true);
  }
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as QueryAnswer;
}

/** The address of a widget's data: the user's own, or one someone shares (`@owner/name`). */
function dataPath(key: string): string {
  const ref = parseWidgetRef(key);
  if (ref) return `/api/shared/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}/data`;
  return `/api/data/${encodeURIComponent(key)}`;
}

const EMPTY: DataEntry = { data: null, updatedAt: null, by: null };
/** How long a line hidden from Today, or finished there, can be brought back. */
const TODAY_UNDO_MS = 8000;
/** How long the board waits for a tile it is to scroll to. */
const SHOW_TILE_MS = 10_000;
/** A tile's lines for Now go to the hub at most this often. */
const NOW_LINES_GAP_MS = 2000;
/** A tile's lines as text to compare, without whether the person dismissed one. */
const linesJson = (lines: readonly NowLineInput[]) => JSON.stringify(lines.map(({ text, from, until, due, done }) => ({ text, from, until, due, done })));
/** After a tile's data changed, the board is asked once more which of its lines are done. */
const LINES_FOLLOW_MS = 200;
/** Marks within this long of each other are told in one notice. */
const MARK_NOTICE_GATHER_MS = 10_000;
const ERROR_REPORTS_PER_WINDOW = 5;
const ERROR_REPORT_WINDOW_MS = 30_000;
/** Widget URLs are valid for 12 hours in server mode; fetch fresh ones well before. */
const URL_REFRESH_MS = 60 * 60 * 1000;
/**
 * The board is asked for once more after an event that a request may have missed (see #boardMoved); one
 * such follow-up starts at most this often. So a burst of events costs two requests, and a steady stream
 * of them (an agent that writes a tile's file again and again) not a steady stream of requests.
 */
const BOARD_AGAIN_MS = 1000;
/** The page asks for its notices again this often while it is open, besides the `notices` events. */
const NOTICES_EVERY_MS = 60 * 60 * 1000;
/** Out of sight for this long, the page begins a new visit when it shows again: what others changed meanwhile is news. */
const NEW_VISIT_MS = 10 * 60 * 1000;
/**
 * After a `notices` event the page waits a random time of up to this long before it asks: a change in
 * the library reaches every open page at once, and their requests spread over this time.
 */
const NOTICES_SPREAD_MS = 3000;
/** After the event stream was down, what the page holds beside what the person sees loads again within this time. */
const RESYNC_REST_MS = 2000;
/** Messages the chat keeps in memory; the hub keeps the last 500 and sends the last 100. */
const CHAT_KEEP = 300;
const ACTIVITY_KEEP = 20;

/**
 * An error from the hub, with its code (`bad_credentials`, `workspace_offline`, ...). `own` marks one
 * the page made with its own sentence as the message, which errorSentence shows as it is.
 */
export class HubError extends Error {
  readonly code: string;
  readonly status: number;
  readonly own: boolean;
  /** The code of `message`, where the hub's message is a sentence for a person (such as `agent_unavailable`). */
  readonly said: Said | null;
  /** The answer's other fields, beside `error` (a wrong code's `triesLeft`). */
  readonly details: Record<string, unknown>;

  constructor(message: string, code: string, status: number, own = false, details: Record<string, unknown> = {}, said: Said | null = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.own = own;
    this.details = details;
    this.said = said;
  }
}

/** What to tell the user when a sign-in step failed. */
function loginErrorText(error: unknown): string {
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'too_many_logins':
        return t('Too many sign-ins were started. Wait 10 minutes, then try again.');
      case 'not_installed':
        return t('This agent is not installed in your workspace.');
      case 'not_waiting_for_code':
        return t('The sign-in is not waiting for a code right now.');
      case 'code_too_large':
        return t('That is too long to be a sign-in code. Copy only the code.');
      case 'unknown_login':
        return t('This sign-in has ended. Start it again.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof EncryptionError) return error.message;
  return t("Can't reach the hub. Check your connection and try again.");
}

/** What to tell the user when starting a connect script, or a step of it, failed. */
function connectErrorText(error: unknown): string {
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'workspace_not_protected':
        return t('Your workspace needs an update before a tile can connect a service: it cannot keep secrets yet. Ask your administrator to update it.');
      case 'too_many_connects':
        return t('Too many connections were started. Wait 10 minutes, then try again.');
      case 'no_connect_script':
        return t('This tile has no connect script now. Ask your agent to add one.');
      case 'not_waiting_for_code':
        return t('The connection is not waiting for anything to be pasted right now.');
      case 'code_too_large':
        return t('That is too long. Paste only what the site showed.');
      case 'unknown_connect':
      case 'connect_ended':
        return t('This connection has ended. Start it again.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof EncryptionError) return error.message;
  return t("Can't reach the hub. Check your connection and try again.");
}

/**
 * What to tell the user when a secret was not set, or with `deleting` not deleted. The workspace's
 * reason for refusing is its own sentence, shown in the page's language.
 */
export function secretErrorText(error: unknown, deleting = false): string {
  if (error instanceof RefusedError) {
    // The workspace's reason in the page's language.
    const reason = saidText(error.message, error.said);
    return deleting ? t('Not deleted: {reason}', { reason }) : t('Not stored: {reason}', { reason });
  }
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return t('Your workspace is offline. Start it, then enter the value again.');
      case 'workspace_starting':
        return t('Your workspace is starting. Try again in a moment.');
      case 'workspace_not_protected':
        return t('Your workspace needs an update before it can keep secrets. Nothing was sent.');
      case 'too_many_secrets':
        return t('Your workspace keeps at most 50 secrets. Delete one first.');
      case 'secret_too_large':
        return t('That value is larger than 8 KB, which is the most a secret may have.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof Error) return error.message;
  return t("Can't reach the hub. Check your connection and try again.");
}

/** What to tell the person when the hub did not relay a mailbox's sign-in, its test or its removal. */
export function mailboxErrorText(error: unknown): string {
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'workspace_starting':
        return t('Your workspace is starting. Try again in a moment.');
      case 'workspace_not_protected':
        return t('Your workspace needs an update before it can keep a mailbox. Nothing was sent.');
      case 'no_workspace':
        return t('Your board has no workspace, and a mailbox is read in one.');
      case 'mailbox_not_for_page_account':
        return t('A mailbox is for your own account only. Switch back to your own account first.');
      case 'no_mailbox':
        return t('No mailbox is connected.');
      case 'invalid_server':
        return t('The mail server is a host name, such as imap.example.org.');
      case 'mailbox_too_large':
        return t('The user name and the password may have at most 4 KB together.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof EncryptionError) return error.message;
  if (error instanceof Error) return error.message;
  return t("Can't reach the hub. Check your connection and try again.");
}

/** As secretErrorText, for a secret of the connector `name`: its own words where they differ. */
export function connectorSecretErrorText(error: unknown, name: string, deleting = false): string {
  if (error instanceof HubError && error.code === 'connector_offline') {
    return deleting ? t('Your connector “{name}” is not connected. Start it, then delete the secret again.', { name }) : t('Your connector “{name}” is not connected. Start it, then enter the value again.', { name });
  }
  if (error instanceof HubError && error.code === 'too_many_secrets') return t('A connector keeps at most 50 secrets. Delete one first.');
  return secretErrorText(error, deleting);
}

/**
 * An error as one sentence for the page: the page's own sentence for its code (i18n/errors.ts); for a
 * code the page does not know, the hub's message, which is English.
 */
export function errorSentence(error: unknown): string {
  // Never a status code of a proxy: the server is restarting (reach.ts).
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    if (error.own) return error.message;
    if (error.code === 'workspace_offline' && error.details[NOT_THERE]) return offlineSentence(error);
    const own = errorText(error.code, error.message);
    if (own) return own;
    const text = error.message.replace(/^[a-z_]+: /, '');
    return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');
  }
  return t("Can't reach the hub. Check your connection and try again.");
}

/** An error kept in the state for a panel: the page's own sentence for its code, else its message as it is. */
function errorWords(error: unknown): string {
  if (error instanceof HubError && !error.own) return errorText(error.code, error.message) ?? error.message;
  return error instanceof Error ? error.message : String(error);
}

/** True when an update stamped `next` should replace one stamped `current`. */
function isNewer(next: string | null, current: string | null): boolean {
  if (next === null) return false;
  if (current === null) return true;
  return Date.parse(next) > Date.parse(current);
}

/** Hands `file` to the browser as a download named `name`; its address is let go a minute later. */
function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function errorFrom(res: Response): Promise<HubError> {
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string; messageSaid?: unknown } & Record<string, unknown> };
    if (body.error?.message) {
      // The error's own fields beside its code and message (the place of a wrong home address) are details too.
      const { error, ...others } = body;
      const { message, code, messageSaid, ...own } = error;
      return new HubError(message!, code ?? 'error', res.status, false, { ...own, ...others }, saidOf(messageSaid));
    }
  } catch {
    // Not JSON.
  }
  return new HubError(t('The hub answered {status}', { status: String(res.status) }), 'error', res.status, true);
}

/** The answers of a step that asks for the password again: a 401 that says nothing of the session. */
const PASSWORD_STEP_REFUSALS = new Set(['bad_credentials', 'confirmation_required']);

/**
 * fetch with a JSON body; throws HubError for an error answer of the hub, and UnreachableError when
 * the hub did not answer (reach.ts). A read waits for the hub quietly. A write that is safe to send
 * twice (PUT, PATCH, DELETE: they set a state) is sent again once the hub is back, unless `again`
 * is false; a POST is not, because it could have arrived: its caller decides.
 */
async function send<T>(method: string, url: string, body?: unknown, again = method !== 'POST'): Promise<T> {
  const init: RequestInit = {
    method,
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  let res: Response;
  let repeated = false;
  for (;;) {
    try {
      res = method === 'GET' ? await hubGet(url, init) : await hubFetch(url, init);
      break;
    } catch (error) {
      if (!(error instanceof UnreachableError) || !again) throw error;
      await whenBack();
      repeated = true;
    }
  }
  // A deletion that arrived the first time finds nothing the second time: it is done.
  if (repeated && method === 'DELETE' && res.status === 404) return {} as T;
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as T;
}

// --- an account just deleted -------------------------------------------------------------

/** The handle of the account this page deleted, until the page loads again or someone signs in. */
let deletedAccount: string | null = null;

/** The account this page just deleted: the sign-in page says once that it was deleted. */
export function justDeleted(): string | null {
  return deletedAccount;
}

// --- what the hub tells every page about itself ------------------------------------------

let signinOptionsKnown: SigninOptions | null = null;
let signinOptionsAsking: Promise<SigninOptions> | null = null;
let signinOptionsTried = false;
const signinOptionsListeners = new Set<() => void>();

/**
 * `GET /api/signin/options`. A request already on its way is shared by whoever asks meanwhile, so
 * that a page and its foot that ask together ask once; every answer is kept for the foot.
 */
function askSigninOptions(): Promise<SigninOptions> {
  signinOptionsTried = true;
  signinOptionsAsking ??= send<SigninOptions>('GET', '/api/signin/options')
    .then((answer) => {
      signinOptionsKnown = answer;
      for (const listener of signinOptionsListeners) listener();
      return answer;
    })
    .finally(() => {
      signinOptionsAsking = null;
    });
  return signinOptionsAsking;
}

/** Asks for the sign-in options once in this page's life, unless some part of the page asked already. */
export function askSigninOptionsOnce(): void {
  if (!signinOptionsTried) askSigninOptions().catch(() => {});
}

/** The last answer of `GET /api/signin/options` in this page's life, or null before one. */
export const knownSigninOptions = (): SigninOptions | null => signinOptionsKnown;

export function subscribeSigninOptions(listener: () => void): () => void {
  signinOptionsListeners.add(listener);
  return () => signinOptionsListeners.delete(listener);
}

/** When a view loads again: always, in server mode only, or only where the page holds it already. */
type Reload = 'always' | 'server' | 'loaded';

/**
 * How a view loads: a GET of the hub's `path` whose answer is the state's value (and, with `error`,
 * the state key that holds the words of a refusal, null after an answer); or the client's own loader.
 * `event` is the event after which it loads again, `on` when; `resync` when a resync loads it again,
 * after the event stream was down (none: never).
 */
type Load = ({ path: string; error?: 'sharedError' | 'routinesError' | 'fitsError' } | { load: 'loadTileChats' | 'loadHistory' | 'loadWidgetHistory' | 'loadWidgetContents' }) & {
  event?: string;
  on?: Reload;
  resync?: Reload;
};

/** What the page loads, by its key in the state. A resync loads again what an event would have. */
const LOADS = {
  // The background picture, changed in this or another tab.
  assets: { path: '/api/assets', event: 'assets', on: 'always', resync: 'server' },
  // Sharing: the `shares` event and a resync load these three again (#reloadSharing).
  shares: { path: '/api/shares' },
  lists: { path: '/api/lists' },
  shareLog: { path: '/api/shares/log' },
  // The `shared` and `people` events load it again with more.
  shared: { path: '/api/shared', error: 'sharedError', resync: 'loaded' },
  // Changes of tiles proposed, taken over or answered, here or in another tab; a tile that changed since moves them too (#proposedMoved).
  proposed: { path: '/api/proposed', event: 'proposed', on: 'always', resync: 'server' },
  // Questions about tiles: one asked, answered, settled or gone, here or by anyone they concern.
  asks: { path: '/api/asks', event: 'asks', on: 'always', resync: 'server' },
  // A tile chat opened or removed, here or in another tab.
  tileChats: { load: 'loadTileChats', event: 'tile-chats', on: 'loaded', resync: 'loaded' },
  history: { load: 'loadHistory', event: 'history', on: 'loaded', resync: 'loaded' },
  widgetHistory: { load: 'loadWidgetHistory', event: 'history', on: 'loaded', resync: 'loaded' },
  // Its earlier contents: a `data` event of that tile loads them again.
  widgetContents: { load: 'loadWidgetContents', resync: 'loaded' },
  // The model settings, changed in the settings or with a chat command.
  models: { path: '/api/agents/models', event: 'models', on: 'loaded', resync: 'loaded' },
  routines: { path: '/api/routines', error: 'routinesError', event: 'routines', on: 'loaded', resync: 'loaded' },
  // What must fit: a rule proposed, watched, switched or deleted, or a check that found something else.
  fits: { path: '/api/rules', error: 'fitsError', event: 'rules', on: 'loaded', resync: 'loaded' },
  storage: { path: '/api/me/storage', event: 'storage', on: 'loaded', resync: 'loaded' },
  // Jobs and the allowance.
  jobs: { path: '/api/jobs', event: 'jobs', on: 'always', resync: 'server' },
  // The page's settings, changed in this or another tab.
  pageSettings: { path: '/api/me/page', event: 'page', on: 'loaded', resync: 'loaded' },
  pageAccounts: { path: '/api/page-accounts' },
  pushAddresses: { path: '/api/push-addresses', event: 'push-addresses', on: 'loaded', resync: 'loaded' },
  // Notifications: paired, unpaired or switched, also by the bot.
  channels: { path: '/api/channels', event: 'channels', on: 'loaded', resync: 'loaded' },
  // Files given to the person: given, removed, or gone with their widget.
  givenFiles: { path: '/api/files', event: 'given-files', on: 'loaded', resync: 'loaded' },
  // Publishing: a source made or ended, or one that published.
  sources: { path: '/api/sources', event: 'sources', on: 'loaded', resync: 'loaded' },
  // External repository projects and update proposals.
  projects: { path: '/api/projects', event: 'projects', on: 'loaded', resync: 'loaded' },
} satisfies { [K in keyof ClientState]?: Load };

type LoadKey = keyof typeof LOADS;
const LOAD: Readonly<Record<LoadKey, Load>> = LOADS;
const LOAD_KEYS = Object.keys(LOAD) as LoadKey[];

/** The client's state before anything is known: at the page's start, and after signing out. */
function firstState(): ClientState {
  return {
    board: null,
    loadError: null,
    connection: 'connecting',
    auth: 'unknown',
    view: 'draft',
    me: null,
    history: null,
    historyError: null,
    widgetHistory: null,
    widgetContents: null,
    triggers: [],
    shares: null,
    lists: null,
    shared: null,
    asks: null,
    askStops: null,
    peopleAnswers: null,
    proposed: null,
    fileReading: null,
    markNotice: null,
    sharedError: null,
    shareLog: null,
    agents: null,
    login: null,
    chats: NO_CHATS,
    chatError: null,
    chatTab: DEFAULT_CONVERSATION,
    chatUnseen: NOTHING_UNSEEN,
    chatReports: {},
    chatRuns: {},
    chatEnded: null,
    todayHidden: null,
    todayDone: [],
    todayError: null,
    chatAboutError: null,
    tileChats: null,
    playbooks: null,
    chatQueued: { assistant: 0, builder: 0 },
    routines: null,
    routinesError: null,
    fits: null,
    fitsError: null,
    timezone: null,
    assets: null,
    themePreview: null,
    pendingTheme: null,
    pendingLayout: null,
    editNotice: null,
    waitingTiles: [],
    tileNews: {},
    models: null,
    actor: null,
    pageSettings: null,
    pageAccounts: null,
    pendingPage: null,
    outbox: { assistant: null, builder: null },
    delivered: null,
    secrets: null,
    mailbox: null,
    connectors: null,
    connectorsStamp: 0,
    notesNews: null,
    shownNotesStamp: 0,
    apps: null,
    connect: null,
    pushAddresses: null,
    sources: null,
    projects: null,
    givenFiles: null,
    channels: null,
    jobs: null,
    storage: null,
    onboarding: null,
    welcome: null,
    admin: false,
    newAccounts: null,
    adminAccounts: null,
    justSignedIn: null,
    address: null,
    terms: null,
    workspaceMode: null,
    workspacePairing: null,
    mailOptions: null,
    passkeys: null,
    identities: null,
    noPassword: false,
    noBuilder: false,
    passkeyNotice: null,
    libraryStamp: 0,
    offersStamp: null,
    copyAsks: {},
    shareAsked: null,
    tablesAndKeptStamp: 0,
    chatDraft: null,
    chatFiles: null,
    chatShow: null,
    chatAsked: 0,
    newTiles: [],
    tileToShow: null,
    firstStepsAsked: null,
    aiChosen: null,
    taking: null,
    notices: null,
    noticesPageDismissed: [],
    noticesWaiting: 0,
    noticesAsked: 0,
    tileTrouble: {},
  };
}

/** What others changed, by tile, as the hub told it with the board. */
function newsOf(board: BoardResponse): Record<string, TileNews> {
  return Object.fromEntries(Object.entries(board.widgets).flatMap(([key, { news }]) => (news?.line ? [[key, news.line]] : [])));
}

export class BoardClient implements DataSource {
  #state: ClientState = firstState();
  readonly #listeners = new Set<() => void>();
  /** This load has decided whether /welcome is shown: only the first answer does. */
  #welcomeDecided = false;
  /** This load has opened the chat by itself once, for the first visit. */
  #firstChatTaken = false;
  /** The chat panel is open (Chat.tsx): the conversation it shows is read. */
  #chatShown = false;
  /** The account whose unread reports the state holds, and what this browser keeps of them. */
  #reportsOf: string | null = null;
  #kept: KeptReports = { reports: {}, seen: {} };
  /** What was typed into the chat and not sent, per conversation, kept while the chat is closed. */
  #keptChatText: Partial<Record<Conversation, string>> = {};
  /** Steps of a sign-in that arrived before the hub's answer to starting it. */
  readonly #earlyLogin = new Map<string, LoginEvent[]>();
  /** Set while a start is on its way and the user cancelled it already. */
  #cancelStarting = false;
  readonly #data = new Map<string, DataEntry>();
  readonly #dataListeners = new Map<string, Set<DataListener>>();
  /** The people and marks of tiles that know their people, by data key; null for a refusal. */
  readonly #people = new Map<string, PeopleState | null>();
  readonly #peopleListeners = new Map<string, Set<(change: PeopleChange) => void>>();
  readonly #inflight = new Map<string, Promise<DataEntry>>();
  readonly #errorReports = new Map<string, number[]>();
  /** Counts the data writes, and the newest one stored per tile: a replacing write never overtakes a newer one. */
  #writeCount = 0;
  readonly #writeStored = new Map<string, number>();
  /** Every data write without an outcome yet; those of a tile that go in turn stand in its line, oldest first. */
  readonly #writes = new Set<DataWrite>();
  readonly #lines = new Map<string, DataWrite[]>();
  /** The titles of the tiles that wrote: one that is gone from the board can still be named (changeLost). */
  readonly #writeTitles = new Map<string, string>();
  /** The writes by the promise their frame was given (WriteHow, `after`). */
  readonly #writeOf = new WeakMap<Promise<string>, DataWrite>();
  /** Trigger outcomes that arrived before the request that started them returned. */
  readonly #earlyOutcomes = new Map<string, TriggerOutcome>();
  /** Loads of a widget's history started. */
  #widgetHistoryLoads = 0;
  #widgetContentsLoads = 0;
  /** Who waits for the outcome of a trigger: setting or deleting a secret. */
  readonly #outcomeWaiters = new Map<string, (outcome: TriggerOutcome) => void>();
  /** Steps of a connection that arrived before the hub's answer to starting it. */
  readonly #earlyConnect = new Map<string, ConnectEvent[]>();
  #cancelConnectStart = false;
  /** How many parts of the page keep the secrets' list (the Secrets settings, a tile's set-up card). */
  #secretsHolders = 0;
  /** Whether the Mailbox settings are open. */
  #mailboxOpen = false;
  /** How many parts of the page keep the connectors' list (their settings, the Secrets settings, a tile's set-up card). */
  #connectorsHolders = 0;
  #events: EventSource | null = null;
  #retry: number | undefined;
  /** The wait before the second half of a resync (#resyncRest). */
  #restSoon: number | undefined;
  #urlTimer: number | undefined;
  #wasLive = false;
  /**
   * A stream failed before any was live: what the hub sent meanwhile went past this page, which
   * loaded its state before. Chromium, for one, fails a request in flight with
   * ERR_NETWORK_CHANGED when the machine's network changes (a phone between networks).
   */
  #missedFirst = false;
  #boardRequest = 0;
  /** The next answer for the person's own board begins a visit and is asked what others changed; never a wall's (wall.ts). */
  #visitDue = !wall;
  #hiddenSince: number | null = null;
  /** When this page last ran, by a look each minute: a gap is the computer's sleep, which no page is told of. */
  #ranAt = Date.now();
  #ranLook: number | undefined;
  /** The tiles the hub is about to be told the person looked at. */
  #lookedAt: string[] = [];
  /** The refreshes the stream told of since the last request for the board began: its answer may be older than they are. */
  #refreshedSince: Record<string, RefreshStatus> = {};
  /**
   * How many other events changed the board so far: those that say it is another one (#boardMoved), and
   * those that changed `state.board` in place (a widget's revision, the workspace). An answer of
   * `refreshBoard` replaces the whole board, so one whose request began before such an event may not
   * have it: the board is asked for once more (#askBoardAgain).
   */
  #boardHeard = 0;
  /** How many of them the last answer is known to have. */
  #boardHas = 0;
  /** The newest request for the board has no outcome yet; when it began. */
  #boardAsking = false;
  #boardAskedAt = 0;
  /** How many requests for the board failed since the last answer. */
  #boardFailed = 0;
  #boardAgain: number | undefined;
  /** When the last follow-up began. */
  #boardAgainAt = 0;
  #running = false;
  /** A request for the notices is on its way; `#noticesAgain`: one more is asked for after it. */
  #noticesLoading = false;
  #noticesAgain = false;
  /** The wait after a `notices` event, and the hourly ask. */
  #noticesSoon: number | undefined;
  #noticesHourly: number | undefined;

  // --- store protocol for useSyncExternalStore -------------------------------------------

  readonly getState = (): ClientState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<ClientState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of [...this.#listeners]) listener();
  }

  get #server(): boolean {
    return this.#state.board?.mode === 'server';
  }

  // --- lifecycle -------------------------------------------------------------------------

  start(): void {
    if (this.#running) return;
    this.#running = true;
    // The event stream opens once the board has loaded: before that the user may not be signed in.
    void this.refreshBoard();
    this.#noticesHourly = window.setInterval(() => void this.loadNotices(), NOTICES_EVERY_MS);
    this.#ranAt = Date.now();
    this.#ranLook = window.setInterval(() => {
      if (this.#sleptLong() && this.#state.auth === 'signed-in') void this.refreshBoard();
    }, 60_000);
    this.#hiddenSince = document.visibilityState === 'visible' ? null : Date.now();
    document.addEventListener('visibilitychange', this.#onVisibility);
    window.addEventListener('storage', this.#onStorage);
  }

  stop(): void {
    this.#running = false;
    this.settleToday(true);
    this.#forgetDone();
    window.clearTimeout(this.#retry);
    window.clearTimeout(this.#urlTimer);
    window.clearTimeout(this.#boardAgain);
    window.clearTimeout(this.#noticesSoon);
    this.#noticesSoon = undefined;
    window.clearInterval(this.#noticesHourly);
    window.clearInterval(this.#ranLook);
    document.removeEventListener('visibilitychange', this.#onVisibility);
    window.removeEventListener('storage', this.#onStorage);
    this.#disconnect();
  }

  /** Another tab of this browser showed a report, or got one: the dot follows it. */
  readonly #onStorage = (event: StorageEvent): void => {
    if (this.#reportsOf !== null && event.key === reportsKey(this.#reportsOf)) this.#takeReports(this.#reportsOf);
  };

  /** The tab shows again: what changed while it was hidden may have changed the notices, and after a while it is news. */
  readonly #onVisibility = (): void => {
    if (document.visibilityState !== 'visible') {
      this.#hiddenSince ??= Date.now();
      this.settleToday(true);
      return;
    }
    const away = this.#hiddenSince === null ? 0 : Date.now() - this.#hiddenSince;
    this.#hiddenSince = null;
    if (!wall && away >= NEW_VISIT_MS) {
      this.#visitDue = true;
      if (this.#state.auth === 'signed-in') void this.refreshBoard();
    }
    void this.loadNotices();
  };

  /** Whether the computer slept for long since the last look; what others changed meanwhile is news, as after a while out of sight. */
  #sleptLong(): boolean {
    const now = Date.now();
    const slept = !wall && now - this.#ranAt >= NEW_VISIT_MS;
    this.#ranAt = now;
    if (slept) this.#visitDue = true;
    return slept;
  }

  /**
   * A wall found that the hub answers while its stream is gone, or may be dead without the browser
   * knowing (Wall.tsx): the stream opens anew, or the board that never came is asked for again.
   */
  readonly reconnect = (): void => {
    if (!this.#running) return;
    if (this.#state.auth === 'unknown') return void this.refreshBoard();
    window.clearTimeout(this.#retry);
    this.#set({ connection: 'reconnecting' });
    this.#connect();
  };

  #disconnect(): void {
    window.clearTimeout(this.#restSoon);
    this.#events?.close();
    this.#events = null;
  }

  #connect(): void {
    if (!this.#running || this.#state.auth === 'signed-out') return;
    this.#events?.close();
    const events = new EventSource('/api/events');
    this.#events = events;

    events.onopen = () => {
      const resync = this.#wasLive || this.#missedFirst;
      this.#wasLive = true;
      this.#missedFirst = false;
      this.#set({ connection: 'live' });
      // Anything may have changed while the stream was down, also before it was ever up.
      if (resync) this.#resync();
      else {
        // The first time the stream is up: what the hub said between the page's first reads and now
        // went past it. The board changes the most then (the page's own first requests make the
        // hub tell it), and so does the data its tiles read; the rest loads again with the next event.
        void this.refreshBoard();
        this.#reloadData();
      }
    };
    events.onerror = () => {
      if (!this.#wasLive) this.#missedFirst = true;
      if (events.readyState === EventSource.CLOSED) {
        // The browser gave up: the hub is down, or it refused the stream because the session
        // ended (signed out elsewhere, or a new password). Asking for the board tells which: a 401
        // shows the sign-in page, and only a client that is still signed in reconnects.
        this.#set({ connection: 'offline' });
        window.clearTimeout(this.#retry);
        void this.refreshBoard().then(() => {
          if (!this.#running || this.#state.auth !== 'signed-in' || this.#events !== events) return;
          this.#retry = window.setTimeout(() => this.#connect(), reconnectPause());
        });
      } else {
        this.#set({ connection: this.#wasLive ? 'reconnecting' : 'connecting' });
      }
    };
    const on = <T>(name: string, handle: (data: T) => void) =>
      events.addEventListener(name, (event) => handle(JSON.parse((event as MessageEvent<string>).data) as T));

    // Which build of the page the hub serves (page-build.ts).
    on<{ id: string }>('build', ({ id }) => heardPageBuild(id));
    on('board', () => {
      this.#boardMoved();
      // What the widgets want follows the draft, and so do their instructions for the assistant.
      void this.loadSecrets();
      if (this.#state.playbooks) void this.loadPlaybooks().catch(() => {});
    });
    on<{ name: string; revision: string; view?: BoardView }>('widget', ({ name, revision, view }) => {
      const board = this.#state.board;
      if (view !== undefined && view !== board?.view) return;
      const widget = board?.widgets[name];
      if (!board || !widget || widget.revision === revision) return;
      this.#boardHeard++;
      this.#set({ board: { ...board, widgets: { ...board.widgets, [name]: { ...widget, revision } } } });
    });
    on<{ name: string; data: unknown; updatedAt: string; by?: DataBy }>('data', ({ name, data, updatedAt, by }) => {
      this.#apply(name, { data, updatedAt, by: by ?? null });
      this.#linesFollow(name);
      this.#proposedMoved(name);
      if (this.#state.widgetContents?.name === name) void this.loadWidgetContents();
    });
    on<WorkspaceStatus>('workspace', (workspace) => {
      this.#setWorkspace(workspace);
      // Another tab, or the hub, may have changed how this account's workspace
      // runs (a token made or ended, a request that ended): the Workspace tab asks again.
      if (this.#state.workspacePairing !== null) void this.loadWorkspacePairing().catch(() => {});
      if (workspace.online) this.#flushOutbox();
      // The runner's key belongs to the runner that is connected: ask for the current one.
      void this.loadSecrets();
    });
    on<{ widgets: Record<string, RefreshStatus> }>('refresh', ({ widgets: statuses }) => {
      Object.assign(this.#refreshedSince, statuses);
      const board = this.#state.board;
      if (board) this.#set({ board: withRefreshes(board, statuses) });
    });
    on<TriggerOutcome>('trigger', (outcome) => this.#settleTrigger(outcome));

    // Sharing.
    on('shares', () => this.#reloadSharing());
    on('shared', () => {
      // Something was shared or unshared: forget cached data of other people's widgets, so a
      // widget shared again starts from what the hub says now.
      for (const key of [...this.#data.keys()]) if (key.startsWith('@')) this.#data.delete(key);
      this.#boardMoved();
      if (this.#state.shared) void this.loadShared();
      // Whoever left a tile's people hears its people anew (none).
      for (const key of [...this.#people.keys()]) if (key.startsWith('@')) void this.#reloadPeople(key);
    });
    // One key's marks changed, or something else of a tile that knows its people.
    on<{ ref: string; key?: string; marks?: TileMark[] }>('people', ({ ref, key, marks }) => {
      if (key !== undefined && marks) {
        this.#applyMarks(ref, key, marks);
        return;
      }
      void this.#reloadPeople(ref);
      this.#boardMoved();
      if (this.#state.shared) void this.loadShared();
      if (this.#state.peopleAnswers) void this.loadPeopleAnswers();
    });
    on<{ ref: string; revision: string }>('shared-widget', ({ ref, revision }) => {
      const { board, shared } = this.#state;
      const widget = board?.widgets[ref];
      if (board && widget) this.#boardHeard++;
      this.#set({
        board: board && widget ? { ...board, widgets: { ...board.widgets, [ref]: { ...widget, revision } } } : board,
        shared: shared ? { widgets: shared.widgets.map((w) => (w.ref === ref ? { ...w, revision } : w)) } : shared,
      });
    });
    on<{ ref: string; data: unknown; updatedAt: string; by?: DataBy }>('shared-data', ({ ref, data, updatedAt, by }) => {
      this.#apply(ref, { data, updatedAt, by: by ?? null });
      this.#linesFollow(ref);
      this.#proposedMoved(ref);
    });

    // Agents, sign-in and chat.
    on('agents', () => void this.loadAgents());
    on<LoginEvent>('login', (event) => this.#loginEvent(event));
    on<ChatEvent>('chat', (event) => this.#chatEvent(event));
    // The tiles' instructions for the assistant: switched, under way, written again or gone; the
    // board says which tiles have them.
    on('playbooks', () => {
      this.#boardMoved();
      if (this.#state.playbooks) void this.loadPlaybooks().catch(() => {});
    });

    on<IntakeReading>('intake', (reading) => this.#readingMoved(reading));

    // The Now zone, as data: the board carries it.
    on('now', () => this.#boardMoved());
    // Secrets and connect scripts.
    on('secrets', () => {
      void this.loadSecrets();
      // The runner's key comes with its report of the secrets.
      void this.loadMailbox();
    });
    on('mailbox', () => void this.loadMailbox());
    // A connector was made, removed, connected or went away, or its tiles, their yes or its secrets
    // changed: its list, and the board's word on the tiles that run there.
    on('connectors', () => {
      this.#set({ connectorsStamp: this.#state.connectorsStamp + 1 });
      void this.loadConnectors();
      if (Object.values(this.#state.board?.widgets ?? {}).some((w) => w.runsAt)) this.#boardMoved();
    });
    on('shown-notes', () => this.#set({ shownNotesStamp: this.#state.shownNotesStamp + 1 }));
    on<ConnectEvent>('connect', (event) => this.#connectEvent(event));
    // The first visit and the workspace; for administrators, new accounts and the accounts.
    on<OnboardingResponse>('onboarding', (view) => {
      this.#onboardingHeard++;
      this.#onboardingEvent(view);
    });
    on('invitations', () => this.#reloadAdmin());
    // An administrator switched the builder of the person signed in off or on.
    on('builder', () => void this.#builderChanged());
    // The library and the gallery: an entry was offered or withdrawn, or one of the account's
    // prepared copies changed.
    on('library', () => this.#set({ libraryStamp: this.#state.libraryStamp + 1 }));
    on<{ widget: string }>('offers', ({ widget }) => this.#set({ offersStamp: { widget, n: (this.#state.offersStamp?.n ?? 0) + 1 } }));
    // The assistant's tables, or the kept originals, changed.
    on('assistant-grants', () => this.#set({ tablesAndKeptStamp: this.#state.tablesAndKeptStamp + 1 }));
    on('kept', () => this.#set({ tablesAndKeptStamp: this.#state.tablesAndKeptStamp + 1 }));
    // The account's notices may have changed: the page asks for them again.
    on('notices', () => this.#loadNoticesSoon());
    // The views that an event only loads again.
    for (const key of LOAD_KEYS) {
      const { event, on: when } = LOAD[key];
      if (event)
        on(event, () => {
          if (this.#due(key, when)) void this.#load(key);
        });
    }
  }

  /** Whether a view loads again now, by its word in LOADS. */
  #due(key: LoadKey, when: Reload | undefined): boolean {
    return when === 'always' || (when === 'server' && this.#server) || (when === 'loaded' && Boolean(this.#state[key]));
  }

  /** Loads a view of LOADS. Until a GET works the view shows "Loading…" or what it had; the next event or resync tries again. */
  async #load(key: LoadKey): Promise<void> {
    const load = LOAD[key];
    if ('load' in load) return this[load.load]();
    try {
      const value = await this.#call<unknown>('GET', load.path);
      this.#set({ [key]: value, ...(load.error ? { [load.error]: null } : {}) } as Partial<ClientState>);
    } catch (failure) {
      if (load.error) this.#set({ [load.error]: errorWords(failure) } as Partial<ClientState>);
    }
  }

  /**
   * Loads again what may have changed while the stream was down. At once what the person may have
   * before them: the board, what its tiles read, the chats, and the views they opened. What every page
   * holds besides follows after a moment (#resyncRest): many pages come back together after a restart,
   * and each one's board should not wait behind the others' notices.
   */
  #resync(): void {
    // The stream is back before the next look, and the board that is loaded now begins the visit.
    this.#sleptLong();
    void this.refreshBoard();
    this.#reloadData();
    for (const key of [...this.#people.keys()]) void this.#reloadPeople(key);
    if (this.#state.peopleAnswers) void this.loadPeopleAnswers();
    if (this.#server) void this.loadAgents();
    for (const conversation of this.#conversations()) if (this.#state.chats[conversation]) void this.loadChat(conversation);
    // A run that went in a conversation not loaded yet may have ended meanwhile: loading it tells.
    for (const conversation of Object.keys(this.#state.chatRuns) as Conversation[]) if (!this.#state.chats[conversation]) void this.loadChat(conversation);
    for (const key of LOAD_KEYS) if (LOAD[key].resync === 'loaded' && this.#due(key, 'loaded')) void this.#load(key);
    if (this.#state.playbooks) void this.loadPlaybooks().catch(() => {});
    void this.#askReading();
    void this.loadSecrets();
    void this.loadMailbox();
    void this.loadConnectors();
    if (this.#state.workspacePairing !== null) void this.loadWorkspacePairing().catch(() => {});
    this.#reloadAdmin();
    // Whatever shows the library, a connector's tiles, or the assistant's tables and the kept originals loads them again.
    const { libraryStamp, connectorsStamp, tablesAndKeptStamp } = this.#state;
    this.#set({ libraryStamp: libraryStamp + 1, connectorsStamp: connectorsStamp + 1, tablesAndKeptStamp: tablesAndKeptStamp + 1 });
    window.clearTimeout(this.#restSoon);
    this.#restSoon = window.setTimeout(() => this.#resyncRest(), Math.random() * RESYNC_REST_MS);
  }

  /** The other half of #resync: what every page of the server keeps current, whether the person looks at it or not. */
  #resyncRest(): void {
    for (const key of LOAD_KEYS) if (LOAD[key].resync !== 'loaded' && this.#due(key, LOAD[key].resync)) void this.#load(key);
    this.#reloadSharing();
    if (this.#server) void this.#builderChanged();
    if (this.#server) void this.loadConnect();
    if (this.#server) void this.loadOnboarding();
    this.#loadNoticesSoon();
  }

  #reloadSharing(): void {
    if (!this.#server) return;
    void this.loadShares();
    if (this.#state.lists) void this.loadLists();
    if (this.#state.shareLog) void this.loadShareLog();
  }

  /** The session ended or never existed: forget everything that belongs to the user. */
  #signedOut(): void {
    this.#disconnect();
    // A tile's change that still waits is never sent for whoever signs in next; the person is told.
    const lost = this.#state.waitingTiles.length > 0;
    for (const write of [...this.#writes]) this.#end(write, new ReplacedError());
    window.clearTimeout(this.#todayTimer);
    this.#forgetDone();
    window.clearTimeout(this.#urlTimer);
    window.clearTimeout(this.#boardAgain);
    window.clearTimeout(this.#noticesSoon);
    this.#noticesSoon = undefined;
    window.clearTimeout(this.#proposedSoon);
    this.#data.clear();
    this.#people.clear();
    this.#wasLive = false;
    this.#missedFirst = false;
    // The first state; the two stamps go on counting, so that an open view still sees the next change.
    this.#set({ ...firstState(), auth: 'signed-out', libraryStamp: this.#state.libraryStamp, tablesAndKeptStamp: this.#state.tablesAndKeptStamp });
    if (lost) this.#set({ editNotice: { edit: 'data', message: () => t('Your last changes in a tile were not saved: this browser was signed out before they could be sent.') } });
    this.#visitDue = !wall;
    this.#welcomeDecided = false;
    this.#firstChatTaken = false;
    this.#keptChatText = {};
  }

  // --- board -----------------------------------------------------------------------------

  async refreshBoard(): Promise<void> {
    const request = ++this.#boardRequest;
    this.#boardAsking = true;
    this.#boardAskedAt = Date.now();
    this.#refreshedSince = {};
    const view = this.#state.view;
    // This answer is the newest word on everything an event changed before the request began.
    const heard = this.#boardHeard;
    const visit = this.#visitDue && view === 'draft';
    window.clearTimeout(this.#boardAgain);
    try {
      // While the server restarts this waits quietly; the banner says so (reach.ts).
      const res = await hubGet(`/api/board${view === 'published' ? '?view=published' : visit ? '?visit=1' : ''}`, { headers: { Accept: 'application/json' } });
      if (res.status === 401) {
        if (request === this.#boardRequest) this.#signedOut();
        return;
      }
      if (!res.ok) throw await errorFrom(res);
      const answer = (await res.json()) as BoardResponse;
      if (request !== this.#boardRequest) return;
      const board = withRefreshes(answer, this.#refreshedSince);
      const firstLoad = this.#state.auth !== 'signed-in';
      const newTiles = tilesNewOnBoard(this.#state.board, board, this.#state.newTiles);
      this.#set({ board, loadError: null, auth: 'signed-in', newTiles, ...(visit && { tileNews: newsOf(board) }) });
      if (visit) this.#visitDue = false;
      this.#boardHas = heard;
      this.#boardFailed = 0;
      // An event that changed the board while this answer was on its way may be missing from it: ask once more.
      if (this.#boardHas !== this.#boardHeard) this.#askBoardAgain();
      if (board.mode === 'server' && board.user) this.#reportsOnBoard(board.user, board.arranged?.at ?? null);
      this.#reconcileEdits();
      this.#flushOutbox();
      if (firstLoad || !this.#events) this.#connect();
      if (board.mode === 'server') {
        if (firstLoad || !this.#state.assets) void this.loadAssets();
        if (!this.#state.me) void this.#loadMe();
        if (firstLoad || !this.#state.shares) void this.loadShares();
        if (firstLoad || !this.#state.agents) void this.loadAgents();
        if (firstLoad) void this.loadConnect();
        if (firstLoad || !this.#state.jobs) void this.loadJobs();
        if (firstLoad || !this.#state.onboarding) void this.loadOnboarding();
        if (firstLoad) void this.loadNotices();
        if (firstLoad || !this.#state.proposed) void this.#load('proposed');
        if (firstLoad || !this.#state.asks) void this.#load('asks');
        window.clearTimeout(this.#urlTimer);
        this.#urlTimer = window.setTimeout(() => void this.refreshBoard(), URL_REFRESH_MS);
      }
    } catch (error) {
      if (request === this.#boardRequest) {
        this.#set({ loadError: errorWords(error) });
        this.#boardFailed++;
        // What the events told of is still to come, and no later event may say so again.
        if (this.#boardHas !== this.#boardHeard) this.#askBoardAgain();
      }
    } finally {
      if (request === this.#boardRequest) this.#boardAsking = false;
    }
  }

  /**
   * The hub said that the board is another one: it is asked for until an answer has what this event told
   * of. At once for a single event; one that comes while a request is on its way, or less than
   * BOARD_AGAIN_MS after one began, is a follow-up, and one follow-up is for all that came until then.
   * What the person does themselves calls refreshBoard, which waits for nothing.
   */
  #boardMoved(): void {
    this.#boardHeard++;
    // The request on its way asks once more when it has its outcome.
    if (this.#boardAsking) return;
    if (Date.now() - this.#boardAskedAt < BOARD_AGAIN_MS) this.#askBoardAgain();
    else void this.refreshBoard();
  }

  /**
   * A follow-up: at once, unless the last one began less than BOARD_AGAIN_MS ago. After a failure the
   * pause is twice as long, and twice that after the next, up to about a minute.
   */
  #askBoardAgain(): void {
    window.clearTimeout(this.#boardAgain);
    this.#boardAgain = window.setTimeout(
      () => {
        this.#boardAgainAt = Date.now();
        void this.refreshBoard();
      },
      Math.max(0, this.#boardAgainAt + BOARD_AGAIN_MS * 2 ** Math.min(this.#boardFailed, 6) - Date.now()),
    );
  }

  /** Server mode: show the owner's draft (the default) or the published board. */
  setView(view: BoardView): void {
    if (view === this.#state.view) return;
    this.#set({ view });
    void this.refreshBoard();
  }

  // --- account ---------------------------------------------------------------------------

  async #loadMe(): Promise<void> {
    try {
      const { user, timezone, actor, admin, language: chosen, address, workspaceMode, terms, noPassword, noBuilder } = await send<MeResponse>('GET', '/api/me');
      this.#set({ me: user, timezone, actor: actor ?? null, admin: admin === true, address: address ?? null, terms: terms ?? null, workspaceMode: workspaceMode ?? null, noPassword: noPassword === true });
      this.#setNoBuilder(noBuilder === true);
      // Whether mail is set up, for the account menu's address; the sign-ins through other services
      // where the server offers them, or where the account has nothing else to confirm with.
      void this.signinOptions().then(
        (mailOptions) => {
          this.#set({ mailOptions });
          if ((mailOptions.providers?.length ?? 0) > 0 || noPassword) void this.loadIdentities().catch(() => {});
        },
        () => {},
      );
      // The account's language; while it has none, the page's (this browser's choice, else its
      // languages) is saved to it the first time a page learns it: the one it should be in, also when
      // the German texts did not come and it is in English for now. The hub saves it only while the
      // account still has none, and answers the one it has: one set meanwhile stays, and is shown.
      if (chosen) setLanguage(chosen);
      else
        void this.#call<MeResponse>('PUT', '/api/me', { language: languageMeant(), ifNone: true }).then(
          (now) => {
            if (now.language) setLanguage(now.language);
          },
          () => {},
        );
      // On first sign-in the time zone is unset: this browser's is the best guess.
      const guess = browserTimeZone();
      if (timezone === null && guess) void this.setTimezone(guess).catch(() => {});
    } catch {
      // The menu shows the handle until this works.
    }
  }

  /**
   * Whether the person has the builder, as /api/me says now. Off: the chat shows the assistant. On
   * again: the builder's conversation, where the panel had loaded the chats, is read again.
   */
  #setNoBuilder(noBuilder: boolean): void {
    const was = this.#state.noBuilder;
    if (was === noBuilder) return;
    this.#set({ noBuilder, ...(noBuilder && this.#state.chatTab === 'builder' ? { chatTab: DEFAULT_CONVERSATION } : {}) });
    if (!noBuilder && this.#state.chats.assistant) void this.loadChat('builder');
  }

  /** The `builder` event: an administrator switched the person's builder off or on. */
  async #builderChanged(): Promise<void> {
    try {
      const { noBuilder } = await send<MeResponse>('GET', '/api/me');
      this.#setNoBuilder(noBuilder === true);
    } catch {
      // The next load of the page says it.
    }
  }

  /**
   * The switch of the settings: the page changes at once, the choice is kept in this browser, and in
   * server mode it is saved to the account. In local mode the browser keeps it alone.
   */
  async chooseLanguage(next: Language): Promise<void> {
    rememberLanguage(next);
    setLanguage(next);
    if (this.#state.board?.mode === 'server') await this.#call<MeResponse>('PUT', '/api/me', { language: next });
  }

  /** The workspace as the hub says it is now, wherever the page keeps it. */
  #setWorkspace(workspace: WorkspaceStatus): void {
    const { board, history } = this.#state;
    if (board) this.#boardHeard++;
    this.#set({
      board: board ? { ...board, workspace } : board,
      history: history ? { ...history, workspace } : history,
    });
  }

  /**
   * "Try again" after a wake that failed. The hub answers at once; what follows comes as `workspace`
   * events, which may also come before this answer, so the answer's state is not put over them.
   */
  async wakeWorkspace(): Promise<void> {
    await this.#call<WakeResponse>('POST', '/api/wake');
  }

  /**
   * The account lets its workspace sleep, or switches that off; switched off, a sleeping one wakes.
   * Only the choice is taken from the answer: where the workspace is comes as `workspace` events.
   */
  async setSleep(on: boolean): Promise<void> {
    const answer = await this.#call<AccountSettingsResponse>('PATCH', '/api/account', { sleep: on });
    const current = this.#state.board?.workspace;
    const sleep = current?.sleep ?? answer.workspace.sleep;
    if (current && sleep) this.#setWorkspace({ ...current, sleep: { ...sleep, on: answer.sleep } });
  }

  /** Sets the account's time zone, which the schedules of routines use. */
  async setTimezone(timezone: string): Promise<void> {
    const me = await this.#call<MeResponse>('PUT', '/api/me', { timezone });
    this.#set({ me: me.user, timezone: me.timezone });
    if (this.#state.routines) void this.loadRoutines();
  }

  async #signedIn(user: AccountUser): Promise<void> {
    deletedAccount = null;
    // Another account may have been signed in here before: its first visit is not this one's.
    this.#visitDue = !wall;
    this.#welcomeDecided = false;
    this.#firstChatTaken = false;
    this.#keptChatText = {};
    this.#set({ me: user, auth: 'unknown', view: 'draft', onboarding: null, welcome: null, admin: false, noBuilder: false, newAccounts: null, adminAccounts: null, justSignedIn: null, terms: null, workspaceMode: null, workspacePairing: null, aiChosen: null });
    await this.refreshBoard();
    void this.#loadMe();
  }

  /**
   * `login` is a handle or an e-mail address. Where the server has passkeys (`passkeys`, from the
   * sign-in page's options), the person's passkeys that no longer sign in here are looked up
   * afterwards, for the notice that says why.
   */
  async signIn(login: string, password: string, passkeys = false): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/session', { login, password });
    await this.#signedIn(user);
    if (passkeys) void this.#passkeysThatNoLongerFit();
  }

  async #passkeysThatNoLongerFit(): Promise<void> {
    try {
      const unfit = (await this.loadPasskeys()).passkeys.filter((passkey) => !passkey.fits);
      if (unfit.length > 0) this.#set({ passkeyNotice: unfit });
    } catch {
      // Nothing to say then; the settings show it when they open.
    }
  }

  /** Closes the notice of the passkeys that no longer sign in here. */
  closePasskeyNotice(): void {
    this.#set({ passkeyNotice: null });
  }

  // --- passkeys --------------------------------------------------------------------------

  /**
   * A challenge for a passkey sign-in, carried by this browser's cookie (the same one again while it
   * has time left); the options for the browser, and when the challenge ends.
   */
  async passkeySignInOptions(): Promise<{ options: Record<string, unknown>; expiresAt: number }> {
    const answer = await send<PasskeyOptionsResponse>('POST', '/api/signin/passkey/options', undefined, false);
    const expiresAt = Date.parse(answer.expiresAt ?? '');
    return { options: answer.options, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 4 * 60_000 };
  }

  /** Signs in with what the browser's passkey answered. */
  async passkeySignIn(response: unknown): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/signin/passkey', { response }, false);
    await this.#signedIn(user);
  }

  async loadPasskeys(): Promise<PasskeysResponse> {
    const list = await this.#call<PasskeysResponse>('GET', '/api/passkeys');
    this.#set({ passkeys: list });
    return list;
  }

  /**
   * The password again, then the options for the browser. Sent as the address path's password
   * is: a wrong password (401 `bad_credentials`) is said on the page and signs nobody out.
   */
  async passkeyRegistrationOptions(password: string): Promise<Record<string, unknown>> {
    return (await send<PasskeyOptionsResponse>('POST', '/api/passkeys/registration', { password }, false)).options;
  }

  async addPasskey(name: string, response: unknown): Promise<PasskeyInfo> {
    const { passkey } = await this.#call<{ passkey: PasskeyInfo }>('POST', '/api/passkeys', { name, response }, false);
    void this.loadPasskeys().catch(() => {});
    return passkey;
  }

  async renamePasskey(id: string, name: string): Promise<void> {
    await this.#call<{ passkey: PasskeyInfo }>('PATCH', `/api/passkeys/${encodeURIComponent(id)}`, { name });
    void this.loadPasskeys().catch(() => {});
  }

  async removePasskey(id: string): Promise<void> {
    await this.#call('DELETE', `/api/passkeys/${encodeURIComponent(id)}`);
    const list = this.#state.passkeys;
    if (list) this.#set({ passkeys: { ...list, passkeys: list.passkeys.filter((passkey) => passkey.id !== id) } });
    void this.loadPasskeys().catch(() => {});
  }

  // --- sign-in through another service ---------------------------------------------------

  /**
   * Starts a sign-in through `provider`, from the sign-in page, the sign-up or an invitation's page
   * (`invite`): the provider's address, which the page goes to. The flow's cookie came with it.
   */
  async startProviderSignIn(provider: string, invite?: string): Promise<string> {
    const body = invite === undefined ? { purpose: 'signin' } : { purpose: 'signin', invite };
    return (await send<OidcStartResponse>('POST', `/api/signin/oidc/${encodeURIComponent(provider)}`, body, false)).url;
  }

  /** The sign-in through another service that waits in this browser for its account; null when none waits. */
  async signupIdentity(): Promise<SignupIdentityResponse | null> {
    try {
      return await send<SignupIdentityResponse>('GET', '/api/signup/identity');
    } catch (error) {
      if (error instanceof HubError && (error.code === 'no_identity' || error.code === 'oidc_off')) return null;
      throw error;
    }
  }

  // --- apps with access (MCP) -------------------------------------------------------------

  /**
   * What the consent page shows for an app's request: `query` is the page's own query string as the
   * app sent it, without its "?", passed on unchanged. A request the hub cannot ask about is an
   * answer too (`ok: false`), not an error.
   */
  async authorizationView(query: string): Promise<AuthorizationView> {
    return this.#call<AuthorizationView>('GET', `/api/oauth/authorization?${query}`);
  }

  /**
   * The person's answer to an app's request, with the password again (or none, after a confirmation
   * through a sign-in): where the browser goes next, back to the app. Sent once: a POST that may have
   * arrived is not sent again. A wrong password (401 `bad_credentials`) signs nobody out.
   */
  async decideAuthorization(decision: AuthorizationDecision): Promise<AuthorizationAnswer> {
    return this.#call<AuthorizationAnswer>('POST', '/api/oauth/authorization', decision, false);
  }

  async loadAppGrants(): Promise<AppGrantsResponse> {
    const apps = await this.#call<AppGrantsResponse>('GET', '/api/oauth/grants');
    this.#set({ apps });
    return apps;
  }

  /** Ends an app's access at once: its tokens stop working. */
  async removeAppGrant(id: string): Promise<void> {
    await this.#call('DELETE', `/api/oauth/grants/${encodeURIComponent(id)}`);
    const apps = this.#state.apps;
    if (apps) this.#set({ apps: { ...apps, grants: apps.grants.filter((grant) => grant.id !== id) } });
    void this.loadAppGrants().catch(() => {});
  }

  async loadIdentities(): Promise<IdentityInfo[]> {
    const { identities } = await this.#call<IdentitiesResponse>('GET', '/api/me/identities');
    this.#set({ identities });
    return identities;
  }

  /**
   * Adding a sign-in through `provider`: the password again (none for an account without one, which
   * confirmed first), then the provider's address, which the page goes to. A wrong password (401
   * `bad_credentials`) is said on the page and signs nobody out.
   */
  async addIdentity(provider: string, password: string): Promise<string> {
    return (await this.#call<OidcStartResponse>('POST', `/api/me/identities/${encodeURIComponent(provider)}`, { password }, false)).url;
  }

  async removeIdentity(id: string): Promise<void> {
    await this.#call('DELETE', `/api/me/identities/${encodeURIComponent(id)}`);
    const list = this.#state.identities;
    if (list) this.#set({ identities: list.filter((identity) => identity.id !== id) });
    void this.loadIdentities().catch(() => {});
  }

  /**
   * An account without a password confirms through `provider` where the password is asked again:
   * the provider's address, which the page goes to; the hub sends the person back to `back`'s place.
   */
  async confirmWith(provider: string, back: ConfirmReturn): Promise<string> {
    return (await this.#call<OidcStartResponse>('POST', `/api/me/confirm/${encodeURIComponent(provider)}`, { return: back }, false)).url;
  }

  // --- deleting an account ---------------------------------------------------------------

  /**
   * The person's own account, with the password and the handle typed again; `pageAccounts` names the
   * page accounts whose last manager the person is, which go with it. Sent as the passkeys' password
   * step is: a wrong password (401 `bad_credentials`) is said in the form and signs nobody out. Once
   * it went, the page is signed out, and the sign-in page says so once (justDeleted).
   */
  async deleteAccount(password: string, handle: string, pageAccounts: readonly string[]): Promise<void> {
    await send<{ deleted: true }>('DELETE', '/api/me', { password, handle, pageAccounts }, false);
    deletedAccount = handle;
    this.#signedOut();
  }

  /** A page account whose only manager the person is, alone, with the password and its handle typed again. */
  async deletePageAccount(account: string, password: string, handle: string): Promise<void> {
    await send<{ deleted: true }>('DELETE', `/api/page-accounts/${encodeURIComponent(account)}`, { password, handle }, false);
    await this.loadPageAccounts();
  }


  // --- self-service workspace pairing ----------------------------------------------------

  async loadWorkspacePairing(): Promise<WorkspacePairingResponse> {
    const workspacePairing = await this.#call<WorkspacePairingResponse>('GET', '/api/me/workspace');
    this.#set({ workspacePairing, workspaceMode: workspacePairing.mode });
    return workspacePairing;
  }

  /** Every token, the first one too, asks for the password. */
  async createWorkspaceToken(password: string): Promise<WorkspaceTokenCreatedResponse> {
    const created = await this.#call<WorkspaceTokenCreatedResponse>('POST', '/api/me/workspace/token', { password }, false);
    this.#set({ workspaceMode: created.mode });
    void this.loadWorkspacePairing().catch(() => {});
    return created;
  }

  async revokeWorkspaceToken(password: string): Promise<void> {
    const answer = await this.#call<{ ok: true; mode: UserWorkspaceMode }>('DELETE', '/api/me/workspace/token', { password }, false);
    this.#set({ workspaceMode: answer.mode });
    void this.loadWorkspacePairing().catch(() => {});
  }

  async requestManagedWorkspace(): Promise<void> {
    await this.#call<{ ok: true; mode: UserWorkspaceMode }>('POST', '/api/me/workspace/request-managed', {}, false);
    this.#set({ workspaceMode: 'provisioned' });
    void this.loadWorkspacePairing().catch(() => {});
    void this.loadOnboarding().catch(() => {});
  }

  // --- mail and codes --------------------------------------------------------------------

  /** What the pages without a session are offered: addresses, codes, the operator's texts, registration. */
  signinOptions(): Promise<SigninOptions> {
    return askSigninOptions();
  }

  /** The gallery for a visitor without an account, on a hub with open registration; the same answer for everyone. */
  visitorGallery(lang: Language): Promise<VisitorGalleryResponse> {
    return send<VisitorGalleryResponse>('GET', `/api/visitors/gallery?lang=${lang}`);
  }

  /** One of the operator's texts as its file has it (Markdown): the privacy notice, the imprint or the terms of use. */
  async operatorText(text: OperatorText): Promise<string> {
    return (await send<OperatorTextResponse>('GET', `/api/${text}`)).text;
  }

  /**
   * The hash of the terms of use the server has now, which an acceptance sends
   * back, so that the hub keeps the text the page showed or nothing.
   */
  async termsHash(): Promise<string> {
    return (await send<TermsResponse>('GET', '/api/terms')).hash;
  }

  /** The terms of use as the server has them now: their text, and the hash an acceptance sends back. */
  terms(): Promise<TermsResponse> {
    return send<TermsResponse>('GET', '/api/terms');
  }

  /** Asks for a code to `address`; its mail is in the page's language. */
  startCode(body: { purpose: 'signup'; invite?: string; address: string } | { purpose: 'reset'; address: string }): Promise<CodeStarted> {
    return send<CodeStarted>('POST', '/api/codes', { ...body, language: languageMeant() });
  }

  /** The code this browser holds, so that a reloaded page goes on; null when it holds none. */
  async currentCode(): Promise<CodeCurrent | null> {
    try {
      return await send<CodeCurrent>('GET', '/api/codes/current');
    } catch (error) {
      if (error instanceof HubError && error.status === 404) return null;
      throw error;
    }
  }

  resendCode(): Promise<CodeResent> {
    return send<CodeResent>('POST', '/api/codes/current/resend');
  }

  verifyCode(code: string): Promise<CodeVerified> {
    return send<CodeVerified>('POST', '/api/codes/current/verify', { code });
  }

  async endCode(): Promise<void> {
    await send('DELETE', '/api/codes/current');
  }

  checkHandle(handle: string): Promise<HandleCheck> {
    return send<HandleCheck>('GET', `/api/signup/handle?handle=${encodeURIComponent(handle)}`);
  }

  /**
   * The account, after the right code; the new account gets the page's language. `terms`
   * is the ticked box of the terms of use, sent only where the page showed it: the hash of the text
   * the page has (termsHash).
   */
  async signUp(account: { handle: string; name: string; password?: string; terms?: string }): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/signup', { ...account, language: languageMeant() });
    await this.#signedIn(user);
  }

  /** A new password after the right code; this browser is signed in. */
  async setNewPassword(password: string): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/password-reset', { password });
    await this.#signedIn(user);
  }

  /** The password, then a code to the new address. */
  startAddress(address: string, password: string): Promise<AddressStarted> {
    return send<AddressStarted>('POST', '/api/me/address', { address, password, language: languageMeant() });
  }

  resendAddress(): Promise<CodeResent> {
    return send<CodeResent>('POST', '/api/me/address/resend');
  }

  /**
   * The person who signed in accepts the terms of use whose hash the page has (termsHash), from the
   * board's notice; theirs, also while the session acts for a page account. 409 `terms_changed` where
   * the server has another text now.
   */
  async acceptTerms(hash: string): Promise<void> {
    const { terms } = await this.#call<MeResponse>('POST', '/api/me/terms', { terms: hash });
    this.#set({ terms: terms ?? null });
  }

  async verifyAddress(code: string): Promise<string> {
    const { address } = await send<{ address: string }>('POST', '/api/me/address/verify', { code });
    this.#set({ address });
    return address;
  }

  async signOut(): Promise<void> {
    // What a tile still has to send goes first: afterwards it could be sent for nobody.
    await this.#changesSent();
    // A browser no longer signed in gets nothing more of the account on its lock screen: this device
    // leaves the account's list first, while the session still may say so. Nothing of it keeps the
    // person from signing out.
    await this.#forgetThisDevice();
    try {
      await send('DELETE', '/api/session');
    } finally {
      this.#signedOut();
    }
  }

  /** This browser's device of the signed-in account, removed at the hub and in the browser; the icon's number cleared. Never throws. */
  async #forgetThisDevice(): Promise<void> {
    try {
      for (const account of new Set([this.#state.board?.user, this.#state.me?.id].filter((a): a is string => Boolean(a)))) {
        const id = thisDevice(account);
        if (id === null) continue;
        try {
          await send('DELETE', `/api/channels/device/${encodeURIComponent(id)}`);
        } catch {
          // Gone already, or the hub not reached: the browser's own subscription still ends below.
        }
        await unsubscribeHere();
        rememberDevice(account, null);
      }
    } catch {
      // Signing out goes on.
    }
    setIconBadge(0);
  }

  inviteInfo(code: string): Promise<LinkInfo> {
    return send<LinkInfo>('GET', `/api/invites/${encodeURIComponent(code)}`);
  }

  /** `terms` as for signUp. */
  async acceptInvite(code: string, account: { handle: string; name: string; password?: string; terms?: string }): Promise<void> {
    // The new account gets the language its invitation's page was in.
    const { user } = await send<MeResponse>('POST', `/api/invites/${encodeURIComponent(code)}/accept`, { ...account, language: languageMeant() });
    await this.#signedIn(user);
  }

  resetInfo(code: string): Promise<LinkInfo> {
    return send<LinkInfo>('GET', `/api/password-resets/${encodeURIComponent(code)}`);
  }

  async resetPassword(code: string, password: string): Promise<void> {
    const { user } = await send<MeResponse>('POST', `/api/password-resets/${encodeURIComponent(code)}`, { password });
    await this.#signedIn(user);
  }

  // --- history and triggers --------------------------------------------------------------

  async loadHistory(): Promise<void> {
    try {
      const history = await send<HistoryResponse>('GET', '/api/history');
      this.#set({ history, historyError: null });
    } catch (error) {
      if (error instanceof HubError && error.status === 401) this.#signedOut();
      else this.#set({ historyError: errorWords(error) });
    }
  }

  /** Asks the runner to restore the board to `sha`. Resolves once the hub accepted the request. */
  async restore(sha: string): Promise<string> {
    const { trigger } = await this.#call<{ trigger: string }>('POST', '/api/history/restore', { sha });
    this.#addTrigger({ id: trigger, type: 'restore', sha, status: 'pending', message: '' });
    return trigger;
  }

  // --- a widget's own history ------------------------------------------------------------

  /** Opens the History of widget `name`: it loads now, and again with every `history` event while it is open. */
  openWidgetHistory(name: string): Promise<void> {
    this.#set({ widgetHistory: { name, data: null, missing: false, error: null } });
    return this.loadWidgetHistory();
  }

  closeWidgetHistory(name: string): void {
    if (this.#state.widgetHistory?.name === name) this.#set({ widgetHistory: null });
  }

  async loadWidgetHistory(): Promise<void> {
    const name = this.#state.widgetHistory?.name;
    if (!name) return;
    // Only the last load counts: an earlier answer that arrives later is older.
    const load = ++this.#widgetHistoryLoads;
    const settle = (view: Omit<WidgetHistoryView, 'name'>) => {
      if (load === this.#widgetHistoryLoads && this.#state.widgetHistory?.name === name) this.#set({ widgetHistory: { name, ...view } });
    };
    try {
      const data = await send<WidgetHistoryResponse>('GET', `/api/widgets/${encodeURIComponent(name)}/history`);
      settle({ data, missing: false, error: null });
    } catch (error) {
      if (error instanceof HubError && error.status === 401) this.#signedOut();
      else if (error instanceof HubError && error.code === 'unknown_widget') settle({ data: null, missing: true, error: null });
      else settle({ data: this.#state.widgetHistory?.data ?? null, missing: false, error: errorWords(error) });
    }
  }

  // --- what was in a tile before -----------------------------------------------------------

  /** Opens the earlier contents of the person's tile `name`: they load now, and again when its data changes. */
  openWidgetContents(name: string): Promise<void> {
    this.#set({ widgetContents: { name, data: null, error: null } });
    return this.loadWidgetContents();
  }

  closeWidgetContents(name: string): void {
    if (this.#state.widgetContents?.name === name) this.#set({ widgetContents: null });
  }

  async loadWidgetContents(): Promise<void> {
    const name = this.#state.widgetContents?.name;
    if (!name) return;
    // Only the last load counts, as for the versions.
    const load = ++this.#widgetContentsLoads;
    const settle = (data: EarlierContentsResponse | null, error: string | null) => {
      if (load === this.#widgetContentsLoads && this.#state.widgetContents?.name === name) this.#set({ widgetContents: { name, data, error } });
    };
    try {
      settle(await this.#call<EarlierContentsResponse>('GET', `/api/widgets/${encodeURIComponent(name)}/contents`), null);
    } catch (error) {
      settle(this.#state.widgetContents?.data ?? null, errorWords(error));
    }
  }

  /** Puts earlier contents of the tile back, over the version `base` the person looks at. `otherVersion`: also in another form than the tile reads now. */
  async putBackContents(name: string, id: number, base: string, otherVersion: boolean): Promise<void> {
    await this.#call<PutDataResponse>('POST', `/api/widgets/${encodeURIComponent(name)}/contents/${id}/restore`, { base, ...(otherVersion ? { otherVersion } : {}) });
  }

  /** Undoes what `run` changed in `tile`, one of the person's or `@owner/name`. */
  async undoContents(tile: string, run: string, otherVersion: boolean): Promise<void> {
    const ref = parseWidgetRef(tile);
    const at = ref ? `/api/shared/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}` : `/api/widgets/${encodeURIComponent(tile)}`;
    await this.#call<PutDataResponse>('POST', `${at}/contents/undo`, { run, ...(otherVersion ? { otherVersion } : {}) });
  }

  // --- changes of tiles that the assistant proposed ----------------------------------------

  #proposedLoads: Promise<void> | null = null;

  /** How they stand now; an answer that shows one the page does not know yet asks for it. Several asks at once are one. */
  loadProposed(): Promise<void> {
    this.#proposedLoads ??= this.#load('proposed').finally(() => (this.#proposedLoads = null));
    return this.#proposedLoads;
  }

  /** One that waits, with the contents it would put into the tile. */
  lookAtProposed(id: number): Promise<ProposedLookResponse> {
    return this.#call<ProposedLookResponse>('GET', `/api/proposed/${id}`);
  }

  /** The user takes it over: only a press of theirs calls this (Proposed.tsx). */
  takeProposed(id: number): Promise<void> {
    return this.#answerProposed(id, 'take');
  }

  /** Puts back what was in the tile before one that was taken over. */
  undoProposed(id: number, otherVersion: boolean): Promise<void> {
    return this.#answerProposed(id, 'undo', otherVersion ? { otherVersion } : {});
  }

  /** The user does not want it. */
  refuseProposed(id: number): Promise<void> {
    return this.#answerProposed(id, 'close', { answer: 'no' });
  }

  /**
   * Its tile changed since: the user asks for it to be read once more. What the tile's own reader made, it
   * reads again itself, and what comes of that takes the place of this one.
   */
  async readProposedAgain(made: ProposedContents): Promise<void> {
    if (!made.reader) return this.askProposedAgain(made);
    await this.readFile({ tile: made.tile, name: made.from, given: null, again: made }, () => Promise.resolve({ proposal: made.id }));
  }

  /**
   * The assistant reads it once more, in fixed words that quote nothing of what was read. What a routine
   * proposed, the routine reads again; else the chat it came from does, or the assistant's when that one
   * is gone. The chat then shows it.
   */
  async askProposedAgain({ id, tile, conversation, routine }: ProposedContents): Promise<void> {
    if (routine) await this.runRoutine(routine);
    const at = routine || conversationMode(conversation) !== 'assistant' || (conversation !== 'assistant' && !this.#state.tileChats?.some((c) => c.conversation === conversation)) ? 'assistant' : conversation;
    if (!routine) {
      const text = t('The tile {name} changed before I took your change over. Read it from the same source again, and propose it for the tile as it is now.', { name: tile });
      const answer = await this.#call<PostMessageResponse | ChatCommandResponse>('POST', '/api/chat/messages', { text, conversation: at, key: newKey() }, false);
      const chat = this.#state.chats[at];
      if (chat && !chat.messages.some((m) => m.id === answer.message.id)) this.#setChat(at, { ...chat, messages: [...chat.messages, answer.message].slice(-CHAT_KEEP) }, false);
    }
    await this.#answerProposed(id, 'close', { answer: 'again' });
    this.setChatTab(at);
    this.#set({ chatAsked: this.#state.chatAsked + 1 });
  }

  /** An answer to one, and how they all stand then; also after a refusal, which means that it stands otherwise than the page showed. */
  async #answerProposed(id: number, how: 'take' | 'undo' | 'close', body?: unknown): Promise<void> {
    try {
      this.#set({ proposed: await this.#call<ProposedResponse>('POST', `/api/proposed/${id}/${how}`, body) });
    } catch (failure) {
      await this.#load('proposed');
      throw failure;
    } finally {
      this.#loadNoticesSoon();
    }
  }

  // --- a file that a tile's own reader reads ------------------------------------------------

  /** Those this page started and has not heard the end of, by their ids: also one whose window was closed. */
  #readings = new Map<string, FileReading>();
  /** What the hub said of one before its id was known here. */
  #readingsHeard = new Map<string, IntakeReading>();

  /**
   * The tile's own reader reads a file, without the assistant: `source` says how the hub has it (an upload,
   * or a proposal made from it before). The window shows that it is read, then the proposal or why there is none.
   */
  async readFile(what: Pick<FileReading, 'tile' | 'name' | 'given' | 'again'>, source: () => Promise<{ upload: string } | { proposal: number }>): Promise<void> {
    const asked: FileReading = { ...what, n: ++this.#readingsAsked, reading: null, error: null };
    this.#set({ fileReading: asked });
    try {
      const reading = await this.#call<IntakeReading>('POST', `/api/widgets/${encodeURIComponent(what.tile)}/intake`, await source(), false);
      this.#readings.set(reading.id, asked);
      const heard = this.#readingsHeard.get(reading.id);
      this.#readingsHeard.clear();
      this.#readingMoved(heard ?? reading);
    } catch (failure) {
      this.#readingShown({ ...asked, error: failure });
    }
  }
  #readingsAsked = 0;

  /** Closes the window. What is still read goes on: its proposal then waits in the notices, and anything else is said on the board. */
  closeReading(): void {
    this.#set({ fileReading: null });
  }

  /** The person's way on when the reader did not take the file: the assistant looks at it, in the tile's chat. */
  async askAboutReading({ tile, given, again }: FileReading): Promise<void> {
    this.closeReading();
    if (given) await this.takeFiles(tile, given.chat, [given.file]);
    else if (again) await this.askProposedAgain(again);
  }

  #readingMoved(reading: IntakeReading): void {
    const asked = this.#readings.get(reading.id);
    if (!asked) return void this.#readingsHeard.set(reading.id, reading);
    if (reading.state !== 'reading') this.#readings.delete(reading.id);
    // The tile holds all of it by now: the one that waited for the tile as it was has nothing left to do.
    if (reading.state === 'same' && asked.again) void this.refuseProposed(asked.again.id).catch(() => {});
    if (reading.state === 'proposed') void this.loadProposed();
    this.#readingShown({ ...asked, reading });
  }

  #readingShown(now: FileReading): void {
    if (this.#state.fileReading?.n === now.n) return this.#set({ fileReading: now });
    if (readingWords(now) !== null) this.#set({ editNotice: { edit: 'data', message: () => readingWords(now) ?? '', tone: 'info' } });
  }

  /** The page may have missed how they ended. One the hub no longer knows came to nothing. */
  async #askReading(): Promise<void> {
    for (const [id, { tile, name }] of [...this.#readings]) {
      try {
        this.#readingMoved(await this.#call<IntakeReading>('GET', `/api/intakes/${id}`));
      } catch (failure) {
        if (failure instanceof HubError && failure.status === 404) this.#readingMoved({ id, tile, name, state: 'failed', why: 'away' });
      }
    }
  }

  #proposedSoon: number | undefined;

  /** The contents of a tile changed: what was proposed for it, or taken over in it, may stand otherwise now. */
  #proposedMoved(tile: string): void {
    if (!this.#state.proposed?.proposed.some((one) => one.tile === tile && (one.state === 'open' || one.undo))) return;
    window.clearTimeout(this.#proposedSoon);
    this.#proposedSoon = window.setTimeout(() => void this.#load('proposed'), 200);
  }

  /** Deletes the tile's earlier contents; what is in it now stays. */
  async deleteWidgetContents(name: string): Promise<void> {
    await this.#call<{ deleted: number }>('DELETE', `/api/widgets/${encodeURIComponent(name)}/contents`);
    await this.loadWidgetContents();
  }

  /**
   * Asks the runner to put widget `name` back as it was in commit `sha`, one of its versions; for a
   * removed widget the commit that removed it ("Bring back"). Resolves with the trigger's id once the
   * hub accepted the request.
   */
  async restoreWidget(name: string, sha: string): Promise<string> {
    const { trigger } = await this.#call<{ trigger: string }>('POST', `/api/widgets/${encodeURIComponent(name)}/history/restore`, { sha });
    this.#addTrigger({ id: trigger, type: 'restore', widget: name, sha, status: 'pending', message: '' });
    return trigger;
  }

  // --- the tiles' instructions for the assistant -------------------------------------------

  /** Every tile's instructions for the assistant, as the hub gives them to their owner only. */
  async loadPlaybooks(): Promise<void> {
    const { playbooks } = await this.#call<PlaybooksResponse>('GET', '/api/playbooks');
    this.#set({ playbooks });
  }

  /**
   * Switches a tile's instructions off, or on again by the SHA-256 of the text shown. The hub's
   * refusal is thrown; the runner's answer comes as a trigger of the tile.
   */
  async setPlaybook(widget: string, on: boolean, sha?: string): Promise<void> {
    const { playbook, trigger } = await this.#call<{ playbook: PlaybookInfo; trigger: string | null }>('PUT', `/api/playbooks/${encodeURIComponent(widget)}`, on ? { on, sha } : { on });
    const list = this.#state.playbooks ?? [];
    this.#set({ playbooks: list.some((p) => p.widget === widget) ? list.map((p) => (p.widget === widget ? playbook : p)) : [...list, playbook] });
    if (trigger) this.#addTrigger({ id: trigger, type: 'playbook-set', widget, status: 'pending', message: '' });
  }

  /** Asks the runner to run a widget's refresh script now. */
  async refreshWidget(widget: string): Promise<string> {
    const { trigger } = await this.#call<{ trigger: string }>('POST', `/api/workspace/refresh/${encodeURIComponent(widget)}`);
    this.#addTrigger({ id: trigger, type: 'refresh', widget, status: 'pending', message: '' });
    return trigger;
  }

  /** A refresh request the hub refused (for example while the workspace is offline), shown like a failed one. */
  noteRefreshFailure(widget: string, message: string): void {
    this.#addTrigger({ id: `refused-${Date.now()}`, type: 'refresh', widget, status: 'failed', message });
  }

  /** Hides a finished trigger's notice. */
  dismissTrigger(id: string): void {
    this.#set({ triggers: this.#state.triggers.filter((t) => t.id !== id) });
  }

  #addTrigger(trigger: TriggerState): void {
    const early = this.#earlyOutcomes.get(trigger.id);
    this.#earlyOutcomes.delete(trigger.id);
    const next = early ? { ...trigger, status: early.ok ? ('ok' as const) : ('failed' as const), message: early.message, messageSaid: early.messageSaid ?? null } : trigger;
    // One entry per widget, agent or kind: a new request replaces the notice of the previous one.
    const others = this.#state.triggers.filter((t) => !(t.type === next.type && t.widget === next.widget && t.agent === next.agent));
    this.#set({ triggers: [...others, next] });
  }

  #settleTrigger(outcome: TriggerOutcome): void {
    const waiter = this.#outcomeWaiters.get(outcome.id);
    if (waiter) {
      this.#outcomeWaiters.delete(outcome.id);
      waiter(outcome);
      return;
    }
    if (outcome.type === 'secret-set' || outcome.type === 'secret-delete') {
      this.#earlyOutcomes.set(outcome.id, outcome);
      return;
    }
    // The answer to a pasted value for a connect script, as for a sign-in code below.
    if (outcome.type === 'connect-code') {
      const connect = this.#state.connect;
      if (!connect || connect.id !== outcome.connect) return;
      if (!outcome.ok) {
        const codeError: Told = outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('The workspace could not use what you pasted.');
        const phase = connect.phase === 'sending-code' || connect.phase === 'checking' ? 'waiting' : connect.phase;
        this.#set({ connect: { ...connect, phase, codeError } });
      } else if (connect.phase === 'sending-code') {
        this.#set({ connect: { ...connect, phase: 'checking', codeError: null } });
      }
      return;
    }
    // The answer to a pasted code: the runner could not use it (it then asks again with a fresh
    // key, or ends the sign-in), or it typed the code into the CLI.
    if (outcome.type === 'login-code') {
      const login = this.#state.login;
      if (!login || login.id !== outcome.login) return;
      if (!outcome.ok) {
        const codeError: Told = outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('The workspace could not use the code.');
        // A fresh need-code may already have arrived: then the field stays.
        const phase = login.phase === 'sending-code' || login.phase === 'checking' ? 'waiting' : login.phase;
        this.#set({ login: { ...login, phase, codeError } });
      } else if (login.phase === 'sending-code') {
        this.#set({ login: { ...login, phase: 'checking', codeError: null } });
      }
      return;
    }
    if (outcome.type === 'logout') void this.loadAgents();
    if (outcome.type === 'board-edit') {
      if (!this.#editAnswered(outcome)) this.#earlyOutcomes.set(outcome.id, outcome);
      return;
    }
    const known = this.#state.triggers.some((t) => t.id === outcome.id);
    if (!known) {
      this.#earlyOutcomes.set(outcome.id, outcome);
      return;
    }
    this.#set({
      triggers: this.#state.triggers.map((t) =>
        t.id === outcome.id ? { ...t, status: outcome.ok ? 'ok' : 'failed', message: outcome.message, messageSaid: outcome.messageSaid ?? null } : t,
      ),
    });
  }

  // --- editing the board from the page ---------------------------------------------------

  /** Shows a theme at once, before anything is sent; null goes back to the board's own. */
  previewTheme(theme: ThemeFile | null): void {
    this.#set({ themePreview: theme });
  }

  /** Sends a theme; the board shows it until the runner has written it, or goes back if it fails. */
  saveTheme(theme: ThemeFile): Promise<void> {
    return this.#sendEdit('theme', theme, '/api/theme', theme);
  }

  /** Sends the whole pinned list, as arranged on the page. */
  saveLayout(pinned: PinnedEntry[]): Promise<void> {
    return this.#sendEdit('layout', pinned, '/api/layout', { pinned });
  }

  /** Sends the page's own arrangement; null goes back to the board's order. */
  savePageLayout(pinned: PinnedTile[] | null): Promise<void> {
    return this.#sendEdit('page', pinned, '/api/layout', { page: pinned === null ? null : { pinned } });
  }

  /**
   * Puts someone else's widget on the board: a tile with its reference in the first free place, at
   * its own size, as an edit of the layout. No agent run.
   */
  putOnBoard(ref: string, size: { w: number; h: number }): Promise<void> {
    const board = boardWithEdits(this.#state);
    const pinned = board?.board.pinned ?? [];
    if (hasPinnedWidget(pinned, ref)) return Promise.resolve();
    return this.saveLayout([...pinned, { widget: ref, ...firstFree(pinned, size) }]);
  }

  /**
   * Removes a widget from a board that lives on the hub, its folder with it. Its data stays 7 days,
   * and the board's history can bring it back. Rejects with the hub's error.
   */
  async removeWidget(name: string): Promise<TriggerOutcome> {
    const { outcome } = await this.#call<{ trigger: string; outcome: TriggerOutcome }>('DELETE', `/api/widgets/${encodeURIComponent(name)}`);
    await this.refreshBoard();
    return outcome;
  }

  /**
   * Takes a widget's tile off the board, on its own or out of its folder; the widget itself stays
   * where it is. A folder left without a tile goes.
   */
  takeOffBoard(ref: string): Promise<void> {
    const pinned = boardWithEdits(this.#state)?.board.pinned ?? [];
    return this.saveLayout(withoutTile(pinned, ref));
  }

  /**
   * Has the board scroll to a tile that has just come onto it and mark it, as soon as it stands there
   * (show-new-tiles.ts). The page that asks goes to the board itself. A tile that does not come within
   * SHOW_TILE_MS is let go: the page is not to move long after the press.
   */
  showTile(widget: string): void {
    window.clearTimeout(this.#showTimer);
    this.#set({ tileToShow: widget, newTiles: [...this.#state.newTiles.filter((name) => name !== widget), widget] });
    this.#showTimer = window.setTimeout(() => this.tileShown(widget), SHOW_TILE_MS);
  }

  /** The board has gone to the tile it was to show. */
  tileShown(widget: string): void {
    if (this.#state.tileToShow === widget) this.#set({ tileToShow: null });
  }

  /** The person has seen these tiles on the board: they are no longer marked as new. */
  tilesSeen(widgets: readonly string[]): void {
    this.#set({ newTiles: this.#state.newTiles.filter((name) => !widgets.includes(name)) });
  }

  #showTimer: number | undefined;

  dismissEditNotice(): void {
    this.#set({ editNotice: null });
  }

  #pending(edit: EditKind): PendingEdit<unknown> | null {
    return edit === 'theme' ? this.#state.pendingTheme : edit === 'page' ? this.#state.pendingPage : this.#state.pendingLayout;
  }

  #setPending(edit: EditKind, pending: PendingEdit<unknown> | null, patch: Partial<ClientState> = {}): void {
    if (edit === 'theme') this.#set({ pendingTheme: pending as PendingEdit<ThemeFile> | null, ...patch });
    else if (edit === 'page') this.#set({ pendingPage: pending as PendingEdit<PinnedTile[] | null> | null, ...patch });
    else this.#set({ pendingLayout: pending as PendingEdit<PinnedEntry[]> | null, ...patch });
  }

  async #sendEdit(edit: EditKind, value: ThemeFile | PinnedEntry[] | null, url: string, body: unknown): Promise<void> {
    const pending: PendingEdit<unknown> = { value, trigger: null, written: false };
    this.#setPending(edit, pending, { editNotice: null, ...(edit === 'theme' ? { themePreview: null } : {}) });
    try {
      let answer: { trigger: string; outcome?: TriggerOutcome } | null = null;
      while (!answer) {
        try {
          answer = await this.#call<{ trigger: string; outcome?: TriggerOutcome }>('PUT', url, body, false);
        } catch (error) {
          if (!(error instanceof UnreachableError)) throw error;
          // The change stays on the page and goes once the server is back; a newer one replaces it.
          this.#set({ editNotice: { edit, message: () => t('The server is restarting. Your change is not saved yet; it is sent when the server is back.'), tone: 'info' } });
          await whenBack();
          if (this.#pending(edit) !== pending) return;
          if (this.#state.editNotice?.edit === edit) this.#set({ editNotice: null });
        }
      }
      const { trigger, outcome } = answer;
      // A later edit of the same kind replaced this one: its outcome no longer matters.
      if (this.#pending(edit) !== pending) return;
      const sent = { ...pending, trigger };
      this.#setPending(edit, sent);
      const early = outcome ?? this.#earlyOutcomes.get(trigger);
      if (early) {
        this.#earlyOutcomes.delete(trigger);
        this.#editAnswered(early);
      }
    } catch (error) {
      if (this.#pending(edit) !== pending) return;
      this.#editFailed(edit, error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? () => t('Your workspace is offline.') : () => errorSentence(error));
    }
  }

  /** The runner's answer to a board-edit; false when no edit of this page has that trigger. */
  #editAnswered(outcome: TriggerOutcome): boolean {
    for (const edit of ['layout', 'theme', 'page'] as const) {
      const pending = this.#pending(edit);
      if (!pending || pending.trigger !== outcome.id) continue;
      if (!outcome.ok) {
        this.#editFailed(edit, outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('The workspace did not write it.'));
        return true;
      }
      const written = { ...pending, written: true };
      this.#setPending(edit, written);
      // The runner uploads the draft before it answers: the draft is the confirmation, also when the
      // runner kept or left out a tile. A commit may come later.
      if (outcome.message) this.#set({ editNotice: { edit, message: { text: outcome.message, said: outcome.messageSaid }, tone: 'info' } });
      void this.refreshBoard().then(() => {
        if (this.#pending(edit) === written) this.#setPending(edit, null);
      });
      window.setTimeout(() => {
        if (this.#pending(edit) === written) this.#setPending(edit, null);
      }, EDIT_SETTLE_MS);
      return true;
    }
    return false;
  }

  /** The edit did not happen: the board goes back to what it has, and says so. */
  #editFailed(edit: EditKind, why: Told): void {
    // Read in the page's language when shown, the runner's reason too.
    const message = () => {
      const reason = toldText(why);
      return edit === 'layout'
        ? t('The new arrangement was not saved. {reason}', { reason })
        : edit === 'page'
          ? t("The page's arrangement was not saved. {reason}", { reason })
          : t('The new look was not saved. {reason}', { reason });
    };
    this.#setPending(edit, null, { editNotice: { edit, message } });
  }

  /** An edit the runner wrote is done once the board shows it. */
  #reconcileEdits(): void {
    const board = this.#state.board;
    if (!board) return;
    const { pendingTheme, pendingLayout, pendingPage } = this.#state;
    if (pendingTheme?.written && sameValue(pendingTheme.value, board.theme)) this.#set({ pendingTheme: null });
    if (pendingLayout?.written && sameValue(pendingLayout.value, board.board.pinned)) this.#set({ pendingLayout: null });
    if (pendingPage?.written && sameValue(pendingPage.value, board.board.page?.pinned ?? null)) this.#set({ pendingPage: null });
  }

  // --- the background picture ------------------------------------------------------------

  loadAssets(): Promise<void> {
    return this.#load('assets');
  }

  /** Uploads a picture as it is; the hub decides by its bytes what it is. */
  async uploadBackground(file: Blob): Promise<void> {
    const res = await hubFetch('/api/assets/background', {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' },
      body: file,
    });
    if (!res.ok) {
      const error = await errorFrom(res);
      if (error.status === 401) this.#signedOut();
      throw error;
    }
    await this.loadAssets();
  }

  async removeBackground(): Promise<void> {
    await this.#call('DELETE', '/api/assets/background');
    this.#set({ assets: { background: null } });
  }

  // --- taking one's tiles along ----------------------------------------------------------

  /**
   * The account's tiles as one zip file, which the browser saves. The runner reads a board in a
   * workspace, so a sleeping workspace is woken first; `from: 'hub'` takes what the hub holds
   * instead, which the page offers when the workspace cannot be reached. Resolves with where the
   * archive came from and how many files were left out of it; a refusal throws its HubError (409
   * `workspace_unreachable` with its `reason` in `details`).
   */
  async downloadTiles(from?: 'hub'): Promise<{ from: 'workspace' | 'hub'; left: number }> {
    const sleeping = this.#sleeping() || wakeFailure(this.#state.board?.workspace) !== null;
    if (from !== 'hub' && this.#state.workspaceMode !== 'hub' && sleeping) await this.#untilAwake();
    const res = await hubFetch('/api/me/export', {
      method: 'POST',
      headers: { Accept: 'application/zip, application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(from ? { from } : {}),
    });
    if (!res.ok) {
      const error = await errorFrom(res);
      if (error.status === 401) this.#signedOut();
      throw error;
    }
    const file = await res.blob();
    // The hub names it after the handle and the day; the page keeps nothing of it.
    const name = /filename="([\w.-]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'tiles.zip'; // i18n-ignore: a file name
    saveFile(file, name);
    return { from: res.headers.get('x-export-from') === 'hub' ? 'hub' : 'workspace', left: Number(res.headers.get('x-export-left')) || 0 };
  }

  // --- sharing (server mode) -------------------------------------------------------------

  /**
   * Runs a request; a 401 signs the client out, and the error is thrown again for the caller. A
   * `workspace_offline` of a request that waited for the workspace's wake (it slept when it was sent,
   * or its wake failed meanwhile) is marked as one whose wake failed (notWoken), and one to a workspace
   * that has never connected with why it is not there (offlineSentence).
   */
  async #call<T>(method: string, url: string, body?: unknown, again?: boolean): Promise<T> {
    const sleeping = this.#sleeping();
    try {
      return await send<T>(method, url, body, again);
    } catch (error) {
      if (error instanceof HubError && error.status === 401 && !PASSWORD_STEP_REFUSALS.has(error.code)) this.#signedOut();
      if (error instanceof HubError && error.code === 'workspace_offline' && (sleeping || wakeFailure(this.#state.board?.workspace) !== null)) {
        throw new HubError(error.message, error.code, error.status, error.own, { ...error.details, [NOT_WOKEN]: true }, error.said);
      }
      const notThere = whyNotThere(this.#state);
      if (error instanceof HubError && error.code === 'workspace_offline' && notThere) {
        throw new HubError(error.message, error.code, error.status, error.own, { ...error.details, [NOT_THERE]: notThere }, error.said);
      }
      throw error;
    }
  }

  /** The workspace sleeps or wakes: what needs its runner waits for the wake. */
  #sleeping(): boolean {
    const workspace = this.#state.board?.workspace;
    return Boolean(workspace?.sleep && !workspace.online && workspace.sleep.state !== 'awake');
  }

  /**
   * Waits until the workspace's runner is connected, while the workspace wakes,
   * for what the page must do with the runner there (a secret's value is encrypted for the key of the
   * runner that is connected). Starts a new wake when the last one failed. Rejects as a request whose
   * wake failed, when this one fails too or does not end within its time.
   */
  #untilAwake(timeoutMs = 65_000): Promise<void> {
    if (this.#state.board?.workspace?.online) return Promise.resolve();
    const failed = wakeFailure(this.#state.board?.workspace) !== null;
    if (failed) void this.wakeWorkspace().catch(() => {});
    return new Promise((resolve, reject) => {
      let retried = !failed;
      const notWokenError = () => new HubError('the workspace could not be woken', 'workspace_offline', 409, false, { [NOT_WOKEN]: true }); // i18n-ignore
      const check = () => {
        const workspace = this.#state.board?.workspace;
        if (workspace?.online) return done(resolve);
        // The new wake has begun once the failure is gone; a failure after that is this wake's.
        if (wakeFailure(workspace) === null) retried = true;
        else if (retried) return done(() => reject(notWokenError()));
      };
      const timer = window.setTimeout(() => done(() => reject(notWokenError())), timeoutMs);
      const unsubscribe = this.subscribe(check);
      const done = (settle: () => void) => {
        window.clearTimeout(timer);
        unsubscribe();
        settle();
      };
      check();
    });
  }

  loadShares(): Promise<void> {
    return this.#load('shares');
  }

  loadLists(): Promise<void> {
    return this.#load('lists');
  }

  loadShared(): Promise<void> {
    return this.#load('shared');
  }

  loadShareLog(): Promise<void> {
    return this.#load('shareLog');
  }

  /** Whether a widget is in the published snapshot, which is what can be shared. */
  async isPublished(name: string): Promise<boolean> {
    return (await this.publishedNames()).has(name);
  }

  /** The names of the widgets in the published board: what can be shared. */
  async publishedNames(): Promise<Set<string>> {
    const board = await this.#call<BoardResponse>('GET', '/api/board?view=published');
    return new Set(Object.keys(board.widgets));
  }

  /** The audience of one of the user's widgets, from the last known state. */
  audienceOf(name: string): Audience {
    return this.#state.shares?.widgets[name] ?? { lists: [], instance: false, public: null, page: false };
  }

  #setAudience(name: string, audience: Audience): void {
    const shares = { ...(this.#state.shares?.widgets ?? {}) };
    if (audience.lists.length === 0 && !audience.persons?.length && !audience.instance && !audience.public && !audience.page) delete shares[name];
    else shares[name] = audience;
    this.#set({ shares: { widgets: shares } });
  }

  async setAudience(name: string, update: AudienceUpdate): Promise<void> {
    const audience = await this.#call<Audience>('PUT', `/api/shares/${encodeURIComponent(name)}`, update);
    this.#setAudience(name, audience);
  }

  /** Shares a tile with one person, by their exact handle, or changes what they may do; whom else it is shared with stays. */
  async sharePerson(name: string, handle: string, access: ShareAccess): Promise<Audience> {
    const audience = await this.#call<Audience>('PUT', `/api/shares/${encodeURIComponent(name)}/people/${encodeURIComponent(handle)}`, { access } satisfies SharePersonBody);
    this.#setAudience(name, audience);
    return audience;
  }

  /** Stops sharing a tile with one person; a list they are on still shows it to them. */
  async stopPerson(name: string, handle: string): Promise<void> {
    this.#setAudience(name, await this.#call<Audience>('DELETE', `/api/shares/${encodeURIComponent(name)}/people/${encodeURIComponent(handle)}`));
  }

  /** The user no longer wants what `owner` shares with them one by one; a list of theirs is left by itself (removeMember). */
  async leaveOwner(owner: string): Promise<void> {
    await this.#call('DELETE', `/api/shared/${encodeURIComponent(owner)}`);
    await this.loadLists();
  }

  /** Shares several of one's own tiles with the same people, lists (and everyone on the server) in one go, each besides what it has; a folder's Share. */
  async shareTiles(names: string[], to: { lists: { id: string; access: ShareAccess }[]; persons: { id: string; access: ShareAccess }[]; instance: false | ShareAccess }): Promise<void> {
    const { widgets } = await this.#call<SharesResponse>('POST', '/api/shares', { widgets: names, ...to });
    for (const [name, audience] of Object.entries(widgets)) this.#setAudience(name, audience);
  }

  async createPublicLink(name: string): Promise<string> {
    const { url } = await this.#call<{ url: string }>('POST', `/api/shares/${encodeURIComponent(name)}/public-link`);
    this.#setAudience(name, { ...this.audienceOf(name), public: { url, createdAt: new Date().toISOString() } });
    return url;
  }

  async revokePublicLink(name: string): Promise<void> {
    await this.#call('DELETE', `/api/shares/${encodeURIComponent(name)}/public-link`);
    this.#setAudience(name, { ...this.audienceOf(name), public: null });
  }

  async createList(name: string): Promise<OwnedList> {
    const list = await this.#call<OwnedList>('POST', '/api/lists', { name });
    await this.loadLists();
    return list;
  }

  async renameList(id: string, name: string): Promise<void> {
    await this.#call('PATCH', `/api/lists/${encodeURIComponent(id)}`, { name });
    await Promise.all([this.loadLists(), this.loadShares()]);
  }

  async deleteList(id: string): Promise<void> {
    await this.#call('DELETE', `/api/lists/${encodeURIComponent(id)}`);
    await Promise.all([this.loadLists(), this.loadShares()]);
  }

  async addMember(id: string, handle: string): Promise<void> {
    await this.#call('PUT', `/api/lists/${encodeURIComponent(id)}/members/${encodeURIComponent(handle.trim().toLowerCase())}`);
    await this.loadLists();
  }

  /** Removes a member from one of the user's lists, or, with the user's own handle, leaves a list. */
  async removeMember(id: string, handle: string): Promise<void> {
    await this.#call('DELETE', `/api/lists/${encodeURIComponent(id)}/members/${encodeURIComponent(handle)}`);
    await this.loadLists();
  }

  // --- agents and the guided sign-in (server mode) ---------------------------------------

  async loadAgents(): Promise<void> {
    try {
      const agents = await this.#call<AgentsResponse>('GET', '/api/agents');
      // The runner reported the agent of a sign-in that just ended well: it is ready, and a later
      // report that it is signed out is what it says again.
      const fresh = this.#state.justSignedIn;
      const reported = fresh ? agents.agents[fresh.agent] : undefined;
      this.#set({ agents, ...(reported?.installed && reported.signedIn !== false ? { justSignedIn: null } : {}) });
      // A sign-in that runs, but that this page does not show (it was reloaded): show it again.
      const shown = this.#state.login;
      if (agents.login && !shown) this.#set({ login: this.#viewOf(agents.login) });
      // The one it shows, with what it did not hear while its stream was down: the link and the
      // latest step, each only when it is new to the page (a need-code by its fresh key).
      else if (agents.login && shown && shown.id === agents.login.id && shown.phase !== 'done' && shown.phase !== 'error') {
        let view = shown;
        const { link, step } = agents.login;
        if (link && view.url !== link.url) view = this.#withStep(view, link);
        if (step?.step === 'need-code' && JSON.stringify(view.publicKey) !== JSON.stringify(step.publicKey)) view = this.#withStep(view, step);
        if (view !== shown) this.#set({ login: view });
      }
    } catch {
      // The panel shows "Loading…" until this works; the next `agents` event tries again.
    }
  }

  #viewOf(info: LoginInfo): LoginView {
    const view: LoginView = {
      id: info.id,
      agent: info.agent,
      phase: 'waiting',
      stay: this.#state.agents?.agents[info.agent]?.access?.staySignedIn ?? 'always',
      url: null,
      userCode: null,
      publicKey: null,
      codeError: null,
      ok: null,
      message: '',
    };
    const linked = info.link ? this.#withStep(view, info.link) : view;
    return info.step ? this.#withStep(linked, info.step) : linked;
  }

  #withStep(view: LoginView, step: LoginStep): LoginView {
    switch (step.step) {
      case 'link':
        return { ...view, phase: view.phase === 'need-code' ? 'need-code' : 'link', url: step.url, userCode: step.userCode };
      case 'need-code': {
        // Every need-code carries a fresh key, and the page encrypts with the latest. One after a
        // code the CLI took means the CLI did not accept it.
        const codeError: Told | null = view.phase === 'checking' ? () => t('That code did not work. Copy the newest code from the sign-in page and paste it again.') : view.codeError;
        return { ...view, phase: 'need-code', publicKey: step.publicKey, codeError };
      }
      case 'done':
        return { ...view, phase: 'done', ok: step.ok, message: step.message, messageSaid: step.messageSaid ?? null, publicKey: null };
    }
  }

  #loginEvent(event: LoginEvent): void {
    const login = this.#state.login;
    if (!login) return;
    if (login.id === null) {
      // The start has not come back yet: keep the step for when it does.
      if (login.agent === event.agent) this.#earlyLogin.set(event.login, [...(this.#earlyLogin.get(event.login) ?? []), event]);
      return;
    }
    if (login.id !== event.login || login.phase === 'done' || login.phase === 'error') return;
    const view = this.#withStep(login, event);
    this.#set({ login: view });
    if (event.step === 'done') this.#signInDone(view);
  }

  /**
   * After a sign-in: the runner sends a fresh report. The hub chooses the only signed-in agent itself,
   * never one whose CLI cannot say whether it is signed in; the page only shows what it chose, and
   * never chooses by itself.
   */
  #signInDone(view: LoginView): void {
    // Until the runner's report says so, the chat says it is getting the agent ready; on /welcome
    // the page says the agent is connected.
    if (view.ok) {
      const { welcome } = this.#state;
      this.#set({ justSignedIn: { agent: view.agent, at: Date.now() }, welcome: welcome ? { connected: view.agent } : welcome });
      // Begun on the First steps card: on to the first request, without a press in between.
      if (this.#loginFromCard) {
        this.closeLogin();
        if (this.#state.noBuilder) this.askAssistant(this.keptChatText(DEFAULT_CONVERSATION) ?? '');
        else this.tellBuilder();
      }
    }
    void this.loadAgents();
  }

  /** The sign-in that runs was begun on the First steps card: once it ends well, the chat opens. */
  #loginFromCard = false;

  /**
   * "Continue with …" on the First steps card: the sign-in, which needs the workspace. Without one the
   * server is asked for it first, and the choice waits (`aiChosen`) until it is there. How long the
   * agent stays signed in is not asked here: the choice of before holds, or "Always".
   */
  async connectAi(agent: AgentName): Promise<void> {
    if (this.#state.workspaceMode === 'hub') await this.requestManagedWorkspace();
    if (this.#state.board?.workspace?.online || this.#sleeping()) this.signInFromCard(agent);
    else this.#set({ aiChosen: agent });
  }

  /** The sign-in the First steps card begins, at once or as soon as the workspace is there. */
  signInFromCard(agent: AgentName): void {
    this.#set({ aiChosen: null });
    this.#loginFromCard = true;
    void this.beginLogin(agent, this.#state.agents?.agents[agent]?.access?.staySignedIn ?? 'always');
  }

  /** The person put the card away, or the workspace was not made: no sign-in starts by itself. */
  dropChosenAi(): void {
    if (this.#state.aiChosen) this.#set({ aiChosen: null });
  }

  /**
   * Opens the sign-in dialog for `agent` at its first question, "Stay signed in", with the user's
   * last choice for it. Nothing starts in the workspace before `beginLogin`.
   */
  startLogin(agent: AgentName): void {
    const stay = this.#state.agents?.agents[agent]?.access?.staySignedIn ?? 'always';
    this.#set({ login: { id: null, agent, phase: 'choose', stay, url: null, userCode: null, publicKey: null, codeError: null, ok: null, message: '' } });
  }

  /** Starts the guided sign-in for `agent`, after the user chose how long it stays signed in; the dialog follows `state.login`. */
  async beginLogin(agent: AgentName, stay: StaySignedIn): Promise<void> {
    this.#cancelStarting = false;
    this.#earlyLogin.clear();
    const starting: LoginView = { id: null, agent, phase: 'starting', stay, url: null, userCode: null, publicKey: null, codeError: null, ok: null, message: '' };
    this.#set({ login: starting });
    try {
      // The choice first, so that the hub counts from it when the sign-in ends.
      if (this.#state.agents?.agents[agent]?.access?.staySignedIn !== stay) await this.setStaySignedIn(agent, stay);
      if (this.#cancelStarting || this.#state.login !== starting) return;
      const { login: id } = await this.#call<{ login: string }>('POST', `/api/agents/${encodeURIComponent(agent)}/login`);
      if (this.#cancelStarting || this.#state.login !== starting) {
        void this.#call('POST', `/api/agents/logins/${encodeURIComponent(id)}/cancel`).catch(() => {});
        return;
      }
      let view: LoginView = { ...starting, id, phase: 'waiting' };
      for (const event of this.#earlyLogin.get(id) ?? []) view = this.#withStep(view, event);
      this.#earlyLogin.clear();
      this.#set({ login: view });
      if (view.phase === 'done') this.#signInDone(view);
    } catch (error) {
      if (this.#state.login !== starting) return;
      if (error instanceof HubError && error.code === 'login_in_progress') {
        // Another tab or an earlier visit started one: show that one.
        this.#set({ login: null });
        await this.loadAgents();
        if (this.#state.login) return;
      }
      this.#set({ login: { ...starting, phase: 'error', ok: false, message: loginErrorText(error) } });
    }
  }

  /** Encrypts the pasted code for the runner and sends it. */
  async submitLoginCode(code: string): Promise<void> {
    const login = this.#state.login;
    if (!login?.id || !login.publicKey || login.phase !== 'need-code') return;
    this.#set({ login: { ...login, phase: 'sending-code', codeError: null } });
    try {
      const encrypted = await encryptLoginCode(code, login.id, login.publicKey);
      await this.#call('POST', `/api/agents/logins/${encodeURIComponent(login.id)}/code`, encrypted);
      // The runner answers the trigger; the outcome arrives as a `trigger` event.
    } catch (error) {
      const current = this.#state.login;
      if (current?.id !== login.id || current.phase !== 'sending-code') return;
      this.#set({ login: { ...current, phase: 'need-code', codeError: () => loginErrorText(error) } });
    }
  }

  /** Cancels the sign-in in progress, or closes the dialog of one that ended or never started. */
  closeLogin(): void {
    const login = this.#state.login;
    this.#loginFromCard = false;
    this.#set({ login: null });
    if (!login || login.phase === 'done' || login.phase === 'error' || login.phase === 'choose') return;
    if (!login.id) {
      this.#cancelStarting = true;
      return;
    }
    void this.#call('POST', `/api/agents/logins/${encodeURIComponent(login.id)}/cancel`).catch(() => {});
  }

  /** Chooses the agent that answers the chat; the choice shows at once and is undone if refused. */
  async setActiveAgent(agent: AgentName): Promise<void> {
    const before = this.#state.agents;
    if (before) this.#set({ agents: { ...before, active: agent, activeChosenBy: 'user' } });
    try {
      await this.#call('PUT', '/api/agents/active', { agent });
    } catch (error) {
      const agents = this.#state.agents;
      if (agents && before && agents.active === agent) this.#set({ agents: { ...agents, active: before.active, activeChosenBy: before.activeChosenBy } });
      throw error;
    }
  }

  // --- how long an agent is available ----------------------------------------------------

  #setAccess(agent: AgentName, access: AgentAccess): void {
    const agents = this.#state.agents;
    const current = agents?.agents[agent];
    if (agents && current) this.#set({ agents: { ...agents, agents: { ...agents.agents, [agent]: { ...current, access } } } });
  }

  /** "Stay signed in": from now while it is signed in ("Extend" is the same choice again), and for later sign-ins. */
  async setStaySignedIn(agent: AgentName, staySignedIn: StaySignedIn): Promise<void> {
    const { access } = await this.#call<{ access: AgentAccess }>('PUT', `/api/agents/${encodeURIComponent(agent)}/access`, { staySignedIn });
    this.#setAccess(agent, access);
  }

  /** Stops the agent now, for `hours` or until resumed; a run that is going stops. */
  async pauseAgent(agent: AgentName, hours: number | null): Promise<void> {
    const { access } = await this.#call<{ access: AgentAccess }>('POST', `/api/agents/${encodeURIComponent(agent)}/pause`, { hours }, false);
    this.#setAccess(agent, access);
  }

  async resumeAgent(agent: AgentName): Promise<void> {
    const { access } = await this.#call<{ access: AgentAccess }>('POST', `/api/agents/${encodeURIComponent(agent)}/resume`, undefined, true);
    this.#setAccess(agent, access);
  }

  // --- "Check": whether an agent is kept from its own login ------------------------------

  /** Starts a check of `agent`; the agents panel follows it in `separation.checking`. Not sent twice. */
  async startCheck(agent: AgentName): Promise<void> {
    await this.#call<{ check: string }>('POST', `/api/agents/${encodeURIComponent(agent)}/check`, undefined, false);
    await this.loadAgents();
  }

  /** The last check of `agent` with its steps, or null when it has none. */
  async checkDetails(agent: AgentName): Promise<CheckDetails | null> {
    try {
      return await this.#call<CheckDetails>('GET', `/api/agents/${encodeURIComponent(agent)}/check`);
    } catch (error) {
      if (error instanceof HubError && error.code === 'no_check') return null;
      throw error;
    }
  }

  /** Runs the CLI's own sign-out in the workspace. */
  async signOutAgent(agent: AgentName): Promise<void> {
    const { trigger } = await this.#call<{ trigger: string }>('POST', `/api/agents/${encodeURIComponent(agent)}/logout`);
    this.#addTrigger({ id: trigger, type: 'logout', agent, status: 'pending', message: '' });
  }

  // --- the first visit -------------------------------------------------------------------

  /**
   * The account's first visit and its workspace. The first answer of this load decides whether the
   * page shows /welcome; later ones only follow what changed.
   */
  async loadOnboarding(): Promise<void> {
    let onboarding: OnboardingResponse;
    try {
      onboarding = await this.#askOnboarding(() => this.#call<OnboardingResponse>('GET', '/api/onboarding'));
    } catch {
      if (this.#state.onboarding || this.#state.auth === 'signed-out') return;
      // No answer yet (the hub busy, or not reached): asked again, and the board waits for it.
      window.setTimeout(() => void this.loadOnboarding(), 2000);
      return;
    }
    if (!this.#welcomeDecided) {
      this.#welcomeDecided = true;
      this.#set({ onboarding, welcome: onboarding.state === 'agent' ? { connected: null } : null });
    } else {
      this.#onboardingEvent(onboarding);
    }
  }

  /** How many times the hub's events told of the first visit and the workspace (`onboarding`). */
  #onboardingHeard = 0;

  /**
   * An answer about the first visit. Where an event came while it was on its way, the event knows more
   * of the workspace: a workspace that could not be made does not go back to being made.
   */
  async #askOnboarding(ask: () => Promise<OnboardingResponse>): Promise<OnboardingResponse> {
    const heard = this.#onboardingHeard;
    const answer = await ask();
    const now = this.#state.onboarding;
    return heard === this.#onboardingHeard || !now ? answer : { ...answer, workspace: now.workspace };
  }

  #onboardingEvent(onboarding: OnboardingResponse): void {
    const { welcome, login } = this.#state;
    this.#set({ onboarding });
    // Finished elsewhere (another tab, another device): this page goes to the board, unless it is in
    // the middle of a sign-in or says that one ended well.
    const signingIn = login !== null && login.phase !== 'choose' && login.phase !== 'done' && login.phase !== 'error';
    if (welcome && welcome.connected === null && onboarding.state === 'done' && !signingIn) this.leaveWelcome();
  }

  /** Keeps the person's choice of the AI, so that a reload or another device comes back to it. */
  async chooseOnboardingAgent(agent: AgentName): Promise<void> {
    const onboarding = await this.#askOnboarding(async () => (await this.#call<{ onboarding: OnboardingResponse }>('PUT', '/api/onboarding', { agent })).onboarding);
    this.#set({ onboarding });
  }

  /** Goes on without an AI: the first visit is over, and the board shows. */
  async skipOnboarding(): Promise<void> {
    try {
      const onboarding = await this.#askOnboarding(async () => (await this.#call<{ onboarding: OnboardingResponse }>('PUT', '/api/onboarding', { skip: true })).onboarding);
      this.#set({ onboarding });
    } catch (error) {
      if (!(error instanceof HubError && error.code === 'onboarding_done')) throw error;
    }
    this.leaveWelcome();
  }

  /** From /welcome to the board. */
  leaveWelcome(): void {
    const { login } = this.#state;
    const ended = login !== null && (login.phase === 'done' || login.phase === 'error' || login.phase === 'choose');
    this.#set({ welcome: null, ...(ended ? { login: null } : {}) });
    if (window.location.pathname === '/welcome') {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new Event('shell:navigate'));
    }
  }

  /**
   * Whether the chat opens by itself as this load shows the board: settled once per load, while `first`
   * is true. Not while something else on the page comes first (`later`); opened by the person it is on
   * the builder then too, whose greeting waits there. Never for a person who went on without an AI,
   * whom nobody there could answer.
   */
  takeFirstChat(later: boolean): boolean {
    if (this.#firstChatTaken || !this.#state.onboarding?.first || this.#state.onboarding.skipped || this.#state.noBuilder) return false;
    this.#firstChatTaken = true;
    this.setChatTab('builder');
    return !later;
  }

  /** What the administrator's entries hold, again, where they were loaded. */
  #reloadAdmin(): void {
    if (this.#state.newAccounts) void this.loadNewAccounts().catch(() => {});
    if (this.#state.adminAccounts) void this.loadAdminAccounts().catch(() => {});
  }

  // --- new accounts, for administrators --------------------------------------------------

  async loadNewAccounts(): Promise<void> {
    const newAccounts = await this.#call<NewAccountsResponse>('GET', '/api/admin/new-accounts');
    this.#set({ newAccounts });
  }

  /** Makes an invitation; its link is in this answer only. */
  async makeInvitation(note: string): Promise<NewInvitationResponse> {
    const made = await this.#call<NewInvitationResponse>('POST', '/api/admin/invitations', { note }, false);
    void this.loadNewAccounts().catch(() => {});
    return made;
  }

  /** Whether persons who join from now on start with the builder. */
  async setNewAccountsBuilder(builder: boolean): Promise<void> {
    this.#set({ newAccounts: await this.#call<NewAccountsResponse>('PUT', '/api/admin/new-accounts', { builder }) });
  }

  async withdrawInvitation(id: string): Promise<void> {
    await this.#call('DELETE', `/api/admin/invitations/${encodeURIComponent(id)}`);
    await this.loadNewAccounts();
  }

  // --- every account on the hub, for administrators --------------------------------------

  /** Every account, newest first, with its address, and the workspaces to remove and the terms. */
  async loadAdminAccounts(): Promise<void> {
    const adminAccounts = await this.#call<AdminAccountsResponse>('GET', '/api/admin/accounts');
    this.#set({ adminAccounts });
  }

  /** "Try again" for a workspace that could not be made: in the account's row, and in the bell. */
  async retryWorkspace(handle: string): Promise<void> {
    await this.#call('POST', `/api/admin/workspaces/${encodeURIComponent(handle)}/retry`, undefined, false);
    if (this.#state.adminAccounts) await this.loadAdminAccounts();
  }

  /** Switches a person's builder on or off; the answer is the list again. */
  async setAccountBuilder(handle: string, on: boolean): Promise<void> {
    this.#set({ adminAccounts: await this.#call<AdminAccountsResponse>('PUT', `/api/admin/accounts/${encodeURIComponent(handle)}/builder`, { on }) });
  }

  /** An administrator removed the workspace of a deleted account on the server. */
  async workspaceRemoved(handle: string): Promise<void> {
    this.#set({ adminAccounts: await this.#call<AdminAccountsResponse>('DELETE', `/api/admin/workspace-removals/${encodeURIComponent(handle)}`) });
  }

  /** What a deletion of the account takes with it, or why the hub refuses it. */
  adminDeletionPreview(handle: string): Promise<AdminDeletionPreview> {
    return this.#call<AdminDeletionPreview>('GET', `/api/admin/accounts/${encodeURIComponent(handle)}/deletion`);
  }

  /** Deletes another account, with the handle typed again, the administrator's password and the page accounts that go with it. */
  async adminDeleteAccount(handle: string, password: string, typed: string, pageAccounts: readonly string[]): Promise<void> {
    // Not #call: a wrong password is a 401 that must not sign the administrator out.
    await send('DELETE', `/api/admin/accounts/${encodeURIComponent(handle)}`, { handle: typed, password, pageAccounts }, false);
  }

  // --- chat (server mode) ----------------------------------------------------------------

  async loadChat(conversation: Conversation): Promise<void> {
    try {
      const chat = await this.#call<ChatResponse>('GET', `/api/chat?conversation=${encodeURIComponent(conversation)}`);
      const before = this.#state.chats[conversation];
      const stopping = before?.stopping ?? null;
      const went = before ? (before.run?.origin === 'routine' ? undefined : before.run?.id) : this.#state.chatRuns[conversation];
      const view: ChatView = {
        messages: chat.messages,
        run: chat.run,
        queued: chat.queued,
        stopping: stopping && chat.run?.id === stopping ? stopping : null,
      };
      this.#set({ chats: { ...this.#state.chats, [conversation]: view }, chatQueued: { ...this.#state.chatQueued, [conversationMode(conversation)]: chat.queuedInMode }, chatError: null });
      this.#runKnown(conversation, null);
      // The run this page last heard of ended while it was cut off: its last message tells how.
      if (went !== undefined && chat.run?.id !== went) {
        const last = chat.messages.filter((m) => m.run === went && m.role !== 'user' && !m.routine).at(-1);
        if (last && last.notice !== 'cancelled') this.#runEnded(conversation, !(last.notice === 'failed' || last.notice === 'auth' || last.notice === 'unavailable'));
      }
    } catch (error) {
      // A tile chat removed meanwhile (in another tab, say) is no error here: the list says it went.
      if (error instanceof HubError && error.code === 'unknown_tile_chat') return;
      this.#set({ chatError: errorWords(error) });
    }
  }

  /** Every conversation the chat shows: the assistant, the builder, and the tile chats known here. */
  #conversations(): Conversation[] {
    return [...CONVERSATIONS, ...(this.#state.tileChats ?? []).map((c) => c.conversation)];
  }

  /** Every conversation, for the chat panel: the tile chats first, then each one's messages. */
  async loadChats(): Promise<void> {
    await this.loadTileChats();
    await Promise.all(this.#conversations().map((c) => this.loadChat(c)));
  }

  /**
   * The tile chats. One that is new here is loaded when the panel is open; one that went (removed
   * here or in another tab) leaves the state, and the panel goes back to the assistant if it showed it.
   */
  async loadTileChats(): Promise<void> {
    let tileChats: TileChat[];
    try {
      tileChats = (await this.#call<TileChatsResponse>('GET', '/api/chat/tiles')).tileChats;
    } catch (error) {
      this.#set({ chatError: errorWords(error) });
      return;
    }
    const open = new Set<Conversation>([...CONVERSATIONS, ...tileChats.map((c) => c.conversation)]);
    const keep = <T>(record: PerConversation<T>): PerConversation<T> =>
      Object.fromEntries(Object.entries(record).filter(([c]) => open.has(c as Conversation))) as PerConversation<T>;
    const before = new Set((this.#state.tileChats ?? []).map((c) => c.conversation));
    this.#set({
      tileChats,
      chats: keep(this.#state.chats),
      chatUnseen: keep(this.#state.chatUnseen),
      chatReports: Object.fromEntries(Object.entries(this.#state.chatReports).filter(([c]) => open.has(c as Conversation))),
      chatRuns: Object.fromEntries(Object.entries(this.#state.chatRuns).filter(([c]) => open.has(c as Conversation))),
      chatEnded: this.#state.chatEnded && open.has(this.#state.chatEnded.conversation) ? this.#state.chatEnded : null,
      outbox: keep(this.#state.outbox),
      chatTab: open.has(this.#state.chatTab) ? this.#state.chatTab : DEFAULT_CONVERSATION,
    });
    for (const conversation of Object.keys(this.#keptChatText) as Conversation[]) if (!open.has(conversation)) delete this.#keptChatText[conversation];
    // The panel has been opened: a tile chat that is new here is loaded like the others.
    if (this.#state.chats.assistant) for (const c of tileChats) if (!before.has(c.conversation) && !this.#state.chats[c.conversation]) void this.loadChat(c.conversation);
  }

  /** Opens the chat of a tile (or finds the one that is open) and shows it. The hub's refusal is thrown. */
  async openTileChat(widget: string, title?: string): Promise<TileChat> {
    const { tileChat } = await this.#call<{ tileChat: TileChat }>('POST', '/api/chat/tiles', { widget, ...(title ? { title } : {}) });
    await this.loadTileChats();
    if (!this.#state.chats[tileChat.conversation]) await this.loadChat(tileChat.conversation);
    this.setChatTab(tileChat.conversation);
    return tileChat;
  }

  /**
   * Removes a tile chat: its messages, its runs (waiting or running) and its agent session end on the
   * hub. The hub's refusal is thrown; the list is read again either way.
   */
  async removeTileChat(widget: string): Promise<void> {
    try {
      await this.#call('DELETE', `/api/chat/tiles/${encodeURIComponent(widget)}`);
    } finally {
      await this.loadTileChats();
    }
  }

  /** Shows a conversation in the panel; its dot goes. */
  setChatTab(conversation: Conversation): void {
    this.#set({ chatTab: conversation, chatUnseen: { ...this.#state.chatUnseen, [conversation]: false }, chatAboutError: null });
    if (this.#chatShown) this.#readReports(conversation);
  }

  /**
   * Opens the chat of a tile, or of a folder by its key, as the list in the chat's head does, and has
   * the board show the chat on it (chatAsked). A chat that cannot be opened: the chat shows why.
   */
  async chatAbout(widget: string, title: string): Promise<void> {
    const known = this.#state.tileChats?.find((c) => c.widget === widget);
    try {
      if (known) this.setChatTab(known.conversation);
      else await this.openTileChat(widget, title);
    } catch (error) {
      // Said under the assistant's chats, where the list of tile chats is.
      this.setChatTab('assistant');
      this.#set({ chatAboutError: errorWords(error) });
    }
    this.#set({ chatAsked: this.#state.chatAsked + 1 });
  }

  /**
   * Opens the chat about a tile (for a tile in a folder the folder's, `chat`) with `files` attached and a
   * request in its input for the user to send. Where the account has no room for one more tile chat, the
   * assistant's; there and in a folder's chat the request names the tile.
   */
  async takeFiles(tile: string, chat: { key: string; title: string }, files: readonly File[]): Promise<void> {
    const chats = this.#state.tileChats ?? [];
    if (chats.length >= TILE_CHATS_MAX && !chats.some((c) => c.widget === chat.key)) {
      this.setChatTab('assistant');
      this.#set({ chatAsked: this.#state.chatAsked + 1 });
    } else await this.chatAbout(chat.key, chat.title);
    const conversation = this.#state.chatTab;
    const about = this.#state.tileChats?.find((c) => c.conversation === conversation)?.widget;
    const text = about === tile ? t('Take this into the tile.') : t('Take this into the tile {name}.', { name: tile });
    this.#set({ chatFiles: { conversation, files, text, n: (this.#state.chatFiles?.n ?? 0) + 1 } });
  }

  /** The chat took the files for its input: they are given once. */
  takeChatFiles(): ClientState['chatFiles'] {
    const given = this.#state.chatFiles;
    if (given) this.#set({ chatFiles: null });
    return given;
  }

  /** The chat panel opened or closed (Chat.tsx): opened, the conversation it shows is read. */
  noteChatShown(shown: boolean): void {
    this.#chatShown = shown;
    if (!shown) return;
    this.#readReports(this.#state.chatTab);
    if (this.#state.chatEnded) this.#set({ chatEnded: null });
  }

  /** A run of the person's ended: the Chat button says so until the chat opens, unless it is open now. */
  #runEnded(conversation: Conversation, ok: boolean): void {
    if (!this.#chatShown) this.#set({ chatEnded: { conversation, ok } });
  }

  /** The run going in a conversation this page has not loaded, or none. */
  #runKnown(conversation: Conversation, run: string | null): void {
    const { [conversation]: known, ...others } = this.#state.chatRuns;
    if ((known ?? null) !== run) this.#set({ chatRuns: run === null ? others : { ...others, [conversation]: run } });
  }

  /** The state holds the account's unread reports as this browser keeps them. */
  #takeReports(handle: string): void {
    this.#reportsOf = handle;
    this.#kept = readReports(handle);
    this.#set({ chatReports: this.#kept.reports });
  }

  /**
   * The board loaded: the account's reports as this browser keeps them. A day's order the arranging
   * routine sent after the board's conversation was last shown here came with its report there: that
   * report is unread too, also when it came while no page was open.
   */
  #reportsOnBoard(handle: string, arranged: string | null): void {
    if (this.#reportsOf !== handle) this.#takeReports(handle);
    if (arranged && arranged > (this.#kept.seen.assistant ?? '') && arranged > (this.#kept.reports.assistant ?? '')) this.#noteReport('assistant', arranged);
  }

  /** A routine's report arrived in a conversation: unread unless the open chat shows it. */
  #noteReport(conversation: Conversation, at: string): void {
    if (this.#reportsOf === null) return;
    if (this.#chatShown && this.#state.chatTab === conversation) return this.#readReports(conversation);
    this.#kept = { ...this.#kept, reports: { ...this.#kept.reports, [conversation]: at } };
    writeReports(this.#reportsOf, this.#kept);
    this.#set({ chatReports: this.#kept.reports });
  }

  /** A conversation was shown: its report is read. */
  #readReports(conversation: Conversation): void {
    if (this.#reportsOf === null) return;
    const { [conversation]: read, ...reports } = this.#kept.reports;
    this.#kept = { reports, seen: { ...this.#kept.seen, [conversation]: new Date().toISOString() } };
    writeReports(this.#reportsOf, this.#kept);
    if (read !== undefined) this.#set({ chatReports: reports });
  }

  #setChat(conversation: Conversation, chat: ChatView, noteworthy: boolean): void {
    const unseen = noteworthy && conversation !== this.#state.chatTab;
    this.#set({
      chats: { ...this.#state.chats, [conversation]: chat },
      chatUnseen: unseen ? { ...this.#state.chatUnseen, [conversation]: true } : this.#state.chatUnseen,
    });
  }

  #chatEvent(event: ChatEvent): void {
    const conversation = event.conversation ?? 'builder';
    // A routine's answer is a report for the person, unless its routine keeps a tile current: that
    // tile shows what it brought.
    if ('message' in event && event.message.role === 'agent' && event.message.routine) {
      const routine = event.message.routine.id;
      const ofTile = Object.values(this.#state.board?.widgets ?? {}).some((w) => w.routine?.id === routine);
      if (!ofTile) this.#noteReport(conversation, event.message.at);
    }
    // A run asked for a copy for others ended: the Share dialog stops saying the builder works.
    if ('run' in event && typeof event.run === 'object' && event.run.status !== 'queued' && event.run.status !== 'running') {
      const run = event.run.id;
      const asked = Object.entries(this.#state.copyAsks).find(([, ask]) => ask.run === run && !ask.ended);
      if (asked) this.#set({ copyAsks: { ...this.#state.copyAsks, [asked[0]]: { run, ended: true } } });
    }
    // Whatever an assistant wrote down is in its files when its run has ended: a tile's or a folder's in
    // its own notes and in no others, the board's perhaps in anybody's.
    if ('run' in event && typeof event.run === 'object' && event.run.status !== 'queued' && event.run.status !== 'running') this.#set({ notesNews: { set: tileOfConversation(conversation) ?? undefined } });
    const chat = this.#state.chats[conversation];
    if ('run' in event && typeof event.run === 'object' && event.run.origin !== 'routine') {
      const { status } = event.run;
      // The person asks for more: what ended before is no longer the news.
      if ((status === 'queued' || status === 'running') && this.#state.chatEnded?.conversation === conversation) this.#set({ chatEnded: null });
      if (status === 'done' || status === 'failed') this.#runEnded(conversation, status === 'done');
    }
    if (!chat) {
      if ('event' in event) this.#runKnown(conversation, event.run);
      else if ('run' in event) this.#runKnown(conversation, event.run.status === 'running' ? event.run.id : null);
      // A tile chat this page has not loaded yet (opened in another tab, say): it shows a dot.
      if ('message' in event && conversation !== this.#state.chatTab && this.#state.chats.assistant) {
        this.#set({ chatUnseen: { ...this.#state.chatUnseen, [conversation]: true } });
        void this.loadTileChats();
      }
      return;
    }
    // Three shapes: { message }, { run }, and { run: "<id>", event }.
    if ('message' in event) {
      if (chat.messages.some((m) => m.id === event.message.id)) return;
      this.#setChat(conversation, { ...chat, messages: [...chat.messages, event.message].slice(-CHAT_KEEP) }, true);
      return;
    }
    if ('event' in event) {
      const run = chat.run;
      if (run?.id !== event.run) return;
      const progress = event.event;
      if (progress.type === 'text') {
        this.#setChat(conversation, { ...chat, run: { ...run, text: run.text + progress.text } }, false);
      } else if (progress.label !== run.activity.at(-1)) {
        // Each line keeps its code, so that it reads in the page's language.
        const said = run.activitySaid ?? run.activity.map(() => null);
        this.#setChat(
          conversation,
          { ...chat, run: { ...run, activity: [...run.activity, progress.label].slice(-ACTIVITY_KEEP), activitySaid: [...said, progress.labelSaid ?? null].slice(-ACTIVITY_KEEP) } },
          false,
        );
      }
      return;
    }
    const { run } = event;
    const queued = typeof event.queued === 'number' ? event.queued : chat.queued;
    if (typeof event.queuedInMode === 'number') this.#set({ chatQueued: { ...this.#state.chatQueued, [conversationMode(conversation)]: event.queuedInMode } });
    if (run.status === 'running') {
      const current = chat.run?.id === run.id ? chat.run : { ...run, text: '', activity: [], activitySaid: [] };
      // A routine that starts by itself is news in a conversation the user is not looking at.
      this.#setChat(conversation, { ...chat, run: { ...current, ...run }, queued }, chat.run?.id !== run.id && run.origin === 'routine');
    } else {
      const ended = chat.run?.id === run.id;
      this.#setChat(conversation, { ...chat, run: ended ? null : chat.run, queued, stopping: ended ? null : chat.stopping }, false);
    }
  }

  /** Sends a message to one conversation; it waits in line when that conversation is busy. */
  /**
   * Sends a message. Its key makes it safe to send again after a lost answer: the hub stores and
   * runs a message with the same key once. When the server does not answer, the message stays in
   * the outbox and goes by itself once the server (and after a restart the workspace) is back; the
   * error is still thrown, so that the chat can say so (reach.ts).
   */
  async sendMessage(text: string, conversation: Conversation, attachments: OutgoingAttachment[] = []): Promise<void> {
    const current = this.#state.outbox[conversation];
    const same = current?.text === text && (current.attachments ?? []).map((a) => a.id).join() === attachments.map((a) => a.id).join();
    const pending: Outgoing = same ? { ...current, waiting: null } : { text, key: newKey(), waiting: null, ...(attachments.length > 0 ? { attachments } : {}) };
    this.#setOutbox(conversation, pending);
    try {
      await this.#postMessage(text, conversation, pending.key, pending.attachments ?? []);
      if (this.#state.outbox[conversation]?.key === pending.key) this.#setOutbox(conversation, null);
    } catch (error) {
      if (this.#state.outbox[conversation]?.key !== pending.key) throw error;
      if (error instanceof UnreachableError) {
        this.#setOutbox(conversation, { ...pending, waiting: 'server' });
        void whenBack().then(() => this.#afterBack(conversation, pending.key));
      } else if (current?.waiting === 'workspace' && error instanceof HubError && error.code === 'workspace_offline') {
        this.#setOutbox(conversation, { ...pending, waiting: 'workspace' });
      } else {
        this.#setOutbox(conversation, null);
      }
      throw error;
    }
  }

  /** The user changed or dropped the message that waits: it no longer goes by itself. */
  dropOutbox(conversation: Conversation): void {
    if (this.#state.outbox[conversation]) this.#setOutbox(conversation, null);
  }

  #setOutbox(conversation: Conversation, outgoing: Outgoing | null): void {
    this.#set({ outbox: { ...this.#state.outbox, [conversation]: outgoing } });
  }

  /** The server answers again: a waiting message goes once the workspace is there too. */
  #afterBack(conversation: Conversation, key: string): void {
    const pending = this.#state.outbox[conversation];
    if (pending?.key !== key) return;
    this.#setOutbox(conversation, { ...pending, waiting: 'workspace' });
    this.#flushOutbox();
  }

  #flushing = false;

  /** Sends the messages that wait for the workspace, while it is online; called again when it comes online. */
  #flushOutbox(): void {
    if (this.#flushing || !this.#state.board?.workspace?.online) return;
    const waiting = this.#conversations().filter((c) => this.#state.outbox[c]?.waiting === 'workspace');
    if (waiting.length === 0) return;
    this.#flushing = true;
    void (async () => {
      for (const conversation of waiting) {
        const pending = this.#state.outbox[conversation];
        if (!pending) continue;
        try {
          await this.sendMessage(pending.text, conversation, pending.attachments ?? []);
          this.#set({ delivered: { conversation, text: pending.text, at: Date.now() } });
        } catch {
          // It waits again (the server or the workspace), or it was refused and the chat shows why.
        }
      }
    })().finally(() => {
      this.#flushing = false;
    });
  }

  async #postMessage(text: string, conversation: Conversation, key: string, attachments: OutgoingAttachment[]): Promise<void> {
    // The files it carries, by the ids of their uploads, and the previews of its pictures.
    const files =
      attachments.length > 0
        ? {
            attachments: attachments.map((a) => a.id),
            previews: Object.fromEntries(attachments.flatMap((a) => (a.preview ? [[a.id, a.preview]] : []))),
          }
        : {};
    // A chat command the hub answers itself comes back with its answer.
    const answer = await this.#call<PostMessageResponse | ChatCommandResponse>('POST', '/api/chat/messages', { text, conversation, key, ...files });
    // Usually the `chat` events were first; this covers a stream that is reconnecting.
    for (const message of 'notice' in answer && answer.notice ? [answer.message, answer.notice] : [answer.message]) {
      const chat = this.#state.chats[conversation];
      if (chat && !chat.messages.some((m) => m.id === message.id)) {
        this.#setChat(conversation, { ...chat, messages: [...chat.messages, message].slice(-CHAT_KEEP) }, false);
      }
    }
  }

  // --- the model and thinking level ------------------------------------------------------

  /** Whether files can be attached to a message now, and the limits. */
  async uploads(): Promise<UploadsResponse> {
    return this.#call<UploadsResponse>('GET', '/api/chat/uploads');
  }

  loadModels(): Promise<void> {
    return this.#load('models');
  }

  /** Sets one kind's model and thinking level for an agent; null fields are the defaults. */
  async setModel(agent: AgentName, kind: RunKind, setting: RunSetting): Promise<void> {
    const { settings } = await this.#call<{ settings: ModelsResponse['settings'] }>('PUT', '/api/agents/models', { agent, [kind]: setting });
    const models = this.#state.models;
    if (models) this.#set({ models: { ...models, settings } });
  }

  /**
   * Sets how much internet the assistant or routines have, or the whole list of sites. The hub checks
   * the names; a refusal comes back as a HubError with its sentence.
   */
  async setInternet(patch: Partial<InternetSettings>): Promise<InternetSettings> {
    const { internet } = await this.#call<{ internet: InternetSettings }>('PUT', '/api/agents/models', { internet: patch });
    const models = this.#state.models;
    if (models) this.#set({ models: { ...models, internet } });
    return internet;
  }

  /**
   * Passes the assistant's suggestion to the builder: the request, after a line that says where it
   * came from, as a message in the builder conversation, which then shows.
   */
  async sendSuggestion(request: string): Promise<void> {
    await this.sendMessage(`${SUGGESTION_PREFIX}\n\n${request}`, 'builder');
    this.setChatTab('builder');
  }

  async cancelRun(id: string, conversation: Conversation): Promise<void> {
    const chat = this.#state.chats[conversation];
    if (chat?.run?.id === id) this.#setChat(conversation, { ...chat, stopping: id }, false);
    try {
      await this.#call('POST', `/api/chat/runs/${encodeURIComponent(id)}/cancel`);
    } catch (error) {
      const current = this.#state.chats[conversation];
      if (current?.stopping === id) this.#setChat(conversation, { ...current, stopping: null }, false);
      // A run that just ended needs no stopping.
      if (!(error instanceof HubError && error.code === 'run_ended')) throw error;
    }
  }

  async newConversation(conversation: Conversation): Promise<void> {
    await this.#call('POST', '/api/chat/new', { conversation });
  }

  // --- the Now zone ----------------------------------------------------------------------

  #todayTimer: number | undefined;

  /**
   * Hides a line of Today. The board leaves it out at once and offers "Undo" for TODAY_UNDO_MS; only
   * then is the hub told, as neither a placed entry nor the assistant's note could be put back there
   * as it was. One hidden before it is told now, and so is this one when the page goes out of sight.
   */
  hideInToday(hidden: TodayHidden): void {
    this.settleToday();
    this.#set({ todayHidden: hidden, todayError: null });
    this.#todayTimer = window.setTimeout(() => this.settleToday(), TODAY_UNDO_MS);
  }

  /** The line hidden last stands in Today again. */
  undoToday(): void {
    window.clearTimeout(this.#todayTimer);
    this.#set({ todayHidden: null });
  }

  /** "Undo" waits while the person is on it (`true`), and goes a while after they left it. */
  holdToday(held: boolean): void {
    this.#todayHeld = held;
    for (const { line } of this.#state.todayDone) this.#leaveLater(line);
    if (!this.#state.todayHidden) return;
    window.clearTimeout(this.#todayTimer);
    if (!held) this.#todayTimer = window.setTimeout(() => this.settleToday(), TODAY_UNDO_MS);
  }

  // Finishing a line. The hub makes the change at once, so that everyone who sees the tile sees it;
  // "Undo" asks it to take the change back.

  /** The person is on "Undo", or at the keyboard in Today. */
  #todayHeld = false;
  /** When each finished line leaves Today. */
  readonly #doneTimers = new Map<string, number>();
  #todayErrorTimer: number | undefined;

  #setDone(line: NowLine, change: Partial<Pick<TodayDone, 'state' | 'undo'>> | null): void {
    const others = (one: TodayDone) => !sameSaid(one.line, line);
    const { todayDone } = this.#state;
    this.#set({ todayDone: change ? todayDone.map((one) => (others(one) ? one : { ...one, ...change })) : todayDone.filter(others) });
  }

  /** The finished line leaves in a while; not while the person is on "Undo", nor before the hub answered. */
  #leaveLater(line: NowLine): void {
    const key = `${line.widget} ${line.text}`;
    window.clearTimeout(this.#doneTimers.get(key));
    this.#doneTimers.delete(key);
    const one = this.#state.todayDone.find((each) => sameSaid(each.line, line));
    if (!one || one.state === 'sending' || one.state === 'undoing' || (this.#todayHeld && one.state === 'done')) return;
    this.#doneTimers.set(
      key,
      window.setTimeout(() => {
        this.#doneTimers.delete(key);
        this.#setDone(line, null);
      }, TODAY_UNDO_MS),
    );
  }

  #forgetDone(): void {
    for (const timer of this.#doneTimers.values()) window.clearTimeout(timer);
    this.#doneTimers.clear();
    window.clearTimeout(this.#todayErrorTimer);
    window.clearTimeout(this.#linesSoon);
  }

  #todayFailed(error: unknown): void {
    window.clearTimeout(this.#todayErrorTimer);
    this.#set({ todayError: error });
    this.#todayErrorTimer = window.setTimeout(() => this.#set({ todayError: null }), TODAY_UNDO_MS);
  }

  /** The person finishes a line of Today: the hub changes the tile as the tile's line says. */
  async finishInToday(line: NowLine): Promise<void> {
    const { board, todayDone } = this.#state;
    if (todayDone.some((one) => sameSaid(one.line, line) && one.state !== 'back')) return;
    const at = withFinished(board?.nowLines ?? [], todayDone).findIndex((one) => sameSaid(one, line));
    this.#set({ todayError: null, todayDone: [...todayDone.filter((one) => !sameSaid(one.line, line)), { line, at: Math.max(0, at), state: 'sending', undo: null }] });
    try {
      const { undo } = await this.#call<NowDoneResponse>('POST', '/api/now-lines/done', { widget: line.widget, text: line.text });
      this.#setDone(line, { state: 'done', undo });
      this.#leaveLater(line);
    } catch (error) {
      this.#setDone(line, null);
      this.#todayFailed(error);
      void this.refreshBoard();
    }
  }

  /** Takes back what finishing the line changed in its tile, and nothing else. */
  async unfinishInToday(line: NowLine): Promise<void> {
    const one = this.#state.todayDone.find((each) => sameSaid(each.line, line));
    if (one?.state !== 'done' || one.undo === null) return;
    this.#setDone(line, { state: 'undoing' });
    this.#leaveLater(line);
    try {
      await this.#call('POST', '/api/now-lines/undo', { undo: one.undo });
      // The tile says the line again by itself, a moment later where its page runs: until then it stands here.
      this.#setDone(line, { state: 'back', undo: null });
      this.#leaveLater(line);
    } catch (error) {
      this.#setDone(line, null);
      this.#todayFailed(error);
    }
    void this.refreshBoard();
  }

  #linesSoon: number | undefined;

  /** The tile's data changed: which of its lines are done is the hub's to say. */
  #linesFollow(key: string): void {
    if (!this.#state.board?.nowLines.some((line) => line.widget === key && line.done)) return;
    window.clearTimeout(this.#linesSoon);
    this.#linesSoon = window.setTimeout(() => void this.refreshBoard(), LINES_FOLLOW_MS);
  }

  /** The hub learns of the line hidden last; `leaving`: in a request that outlives the page. */
  settleToday(leaving = false): void {
    window.clearTimeout(this.#todayTimer);
    const { todayHidden: hidden, board } = this.#state;
    if (!hidden) return;
    // The assistant wrote another note meanwhile: that one stays.
    if (hidden.kind === 'note' && board?.nowNote && board.nowNote.at !== hidden.at) {
      this.#set({ todayHidden: null });
      return;
    }
    // The board leaves the line out by itself from here on, until the hub's answer does.
    if (board) {
      const gone =
        hidden.kind === 'note'
          ? { nowNote: null }
          : hidden.kind === 'placed'
            ? { board: { ...board.board, now: board.board.now.filter((e) => e.widget !== hidden.widget) } }
            : {
                nowLines: board.nowLines.map((line) =>
                  sameSaid(line, hidden) ? { ...line, ...(hidden.kind === 'later' ? { later: hidden.until } : { dismissed: true as const }) } : line,
                ),
              };
      this.#set({ todayHidden: null, board: { ...board, ...gone } });
    } else this.#set({ todayHidden: null });
    const [method, url, body] =
      hidden.kind === 'note'
        ? (['DELETE', '/api/now-note'] as const)
        : hidden.kind === 'placed'
          ? (['DELETE', `/api/now/${encodeURIComponent(hidden.widget)}`] as const)
          : (['POST', hidden.kind === 'later' ? '/api/now-lines/later' : '/api/now-lines/dismiss', { widget: hidden.widget, text: hidden.text }] as const);
    if (leaving) {
      void fetch(url, { method, keepalive: true, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }).catch(() => {});
      return;
    }
    void this.#call(method, url, body)
      .catch(() => {})
      .finally(() => void this.refreshBoard());
  }

  // --- the tiles' own lines in Now ---------------------------------------------------------

  /** Per tile: the lines last sent (as JSON), when, and what waits to be sent after them. */
  readonly #nowLines = new Map<string, { sent: string | null; at: number; waiting: readonly NowLineInput[] | null; timer: number | undefined }>();

  /**
   * A tile's lines for Now, from its frame: of a tile on the person's board, their own or one someone
   * shares with them (kept for the person alone); lines the hub has already from the page (not those
   * its script said, nor those of a rule of the person's) are not sent again, and a tile's lines go at most once every NOW_LINES_GAP_MS (the
   * latest wins), so that a tile that says something new at every turn costs the hub little.
   */
  setNowLines(key: string, lines: readonly NowLineInput[]): void {
    const board = this.#state.board;
    if (!board || !Object.hasOwn(board.widgets, key)) return;
    let entry = this.#nowLines.get(key);
    if (!entry) {
      entry = { sent: linesJson(board.nowLines.filter((line) => line.widget === key && !line.script && !line.rule)), at: 0, waiting: null, timer: undefined };
      this.#nowLines.set(key, entry);
    }
    if (entry.timer === undefined && linesJson(lines) === entry.sent) return;
    entry.waiting = lines;
    if (entry.timer !== undefined) return;
    const one = entry;
    one.timer = window.setTimeout(() => {
      one.timer = undefined;
      const next = one.waiting;
      one.waiting = null;
      if (!next) return;
      const json = linesJson(next);
      if (json === one.sent) return;
      one.sent = json;
      one.at = Date.now();
      void this.#call('PUT', '/api/now-lines', { widget: key, lines: next }).catch(() => {
        // Not taken (the hub cannot be reached): said again at the tile's next turn.
        one.sent = null;
      });
    }, Math.max(0, one.at + NOW_LINES_GAP_MS - Date.now()));
  }

  /** A tile's lines in Today also to the person's phone (Telegram), or not; the board shows the switch at once. */
  async setPhone(widget: string, on: boolean): Promise<void> {
    const board = this.#state.board;
    if (board?.phone) {
      const others = board.phone.on.filter((w) => w !== widget);
      this.#set({ board: { ...board, phone: { ...board.phone, on: on ? [...others, widget] : others } } });
    }
    try {
      await this.#call(on ? 'PUT' : 'DELETE', `/api/tile-phone/${encodeURIComponent(widget)}`);
    } finally {
      void this.refreshBoard();
    }
  }

  // --- what others changed in a tile (hub/src/tile-news.ts) --------------------------------

  /** Whether this page tells the person what others changed in a tile, and so tells the hub when they looked. */
  #tellsNews(key: string): boolean {
    return !wall && this.#state.board?.widgets[key]?.news?.on === true;
  }

  /** The person had the tile in view: what others changed up to now is no news at the next visit. Its line stays for this one. */
  tileSeen(key: string): void {
    if (!this.#tellsNews(key)) return;
    this.#lookedAt.push(key);
    if (this.#lookedAt.length > 1) return;
    // Those of one moment go together. If it does not arrive, the next visit says once more what it said now.
    queueMicrotask(() => {
      const tiles = this.#lookedAt;
      this.#lookedAt = [];
      void hubFetch('/api/tile-news/looked', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tiles }) }).catch(() => {});
    });
  }

  /** The person opened the tile, or put its line away. */
  tileOpened(key: string): void {
    this.tileSeen(key);
    this.#dropNews(key);
  }

  #dropNews(key: string): void {
    if (!Object.hasOwn(this.#state.tileNews, key)) return;
    const { [key]: _, ...tileNews } = this.#state.tileNews;
    this.#set({ tileNews });
  }

  /** The person's own switch in the tile's menu: whether they are told what others change in it. The board shows it at once. */
  async setTileNews(key: string, on: boolean): Promise<void> {
    const board = this.#state.board;
    const info = board?.widgets[key];
    if (board && info) this.#set({ board: { ...board, widgets: { ...board.widgets, [key]: { ...info, news: { on } } } } });
    this.#dropNews(key);
    try {
      await this.#call('PUT', '/api/tile-news/switch', { tile: key, on });
    } finally {
      void this.refreshBoard();
    }
  }

  // --- routines (server mode) ------------------------------------------------------------

  loadRoutines(): Promise<void> {
    return this.#load('routines');
  }

  async createRoutine(input: RoutineInput): Promise<Routine> {
    const routine = await this.#call<Routine>('POST', '/api/routines', input);
    await this.loadRoutines();
    return routine;
  }

  async updateRoutine(id: string, patch: Partial<RoutineInput>): Promise<Routine> {
    const routine = await this.#call<Routine>('PATCH', `/api/routines/${encodeURIComponent(id)}`, patch);
    // Marking one that arranges the board, or goes through the notes, takes the mark from the others: the whole list again.
    if (patch.arranges !== undefined || patch.tidies !== undefined) {
      await this.loadRoutines();
      return routine;
    }
    const routines = this.#state.routines;
    if (routines) this.#set({ routines: { ...routines, routines: routines.routines.map((r) => (r.id === id ? routine : r)) } });
    return routine;
  }

  /**
   * Today's order of the board goes (`DELETE /api/arranged`): the board shows the person's own order
   * at once, and follows the hub's `board` event.
   */
  async dropArranged(): Promise<void> {
    const board = this.#state.board;
    if (board?.arranged) {
      const { arranged: _, ...rest } = board;
      this.#set({ board: rest });
    }
    try {
      await this.#call('DELETE', '/api/arranged');
    } finally {
      void this.refreshBoard();
    }
  }

  async deleteRoutine(id: string): Promise<void> {
    await this.#call('DELETE', `/api/routines/${encodeURIComponent(id)}`);
    const routines = this.#state.routines;
    if (routines) this.#set({ routines: { ...routines, routines: routines.routines.filter((r) => r.id !== id) } });
  }

  /** Runs a routine now; its answer comes in the assistant conversation. */
  async runRoutine(id: string): Promise<void> {
    await this.#call('POST', `/api/routines/${encodeURIComponent(id)}/run`);
    await this.loadRoutines();
  }

  // --- what must fit (server mode) -------------------------------------------------------

  loadFits(): Promise<void> {
    return this.#load('fits');
  }

  /** The person's "Watch this" at a proposed rule: from now on the hub watches it, in place of the one it was proposed for. */
  watchRule(id: string): Promise<void> {
    return this.#changeRule(id, { watch: true });
  }

  /** Switches a watched rule on or off. */
  switchRule(id: string, on: boolean): Promise<void> {
    return this.#changeRule(id, { on });
  }

  async #changeRule(id: string, patch: { watch: true } | { on: boolean }): Promise<void> {
    await this.#call<FitRuleInfo>('PATCH', `/api/rules/${encodeURIComponent(id)}`, patch);
    await this.loadFits();
  }

  /** Deletes a rule, or turns a proposed one down. */
  async deleteRule(id: string): Promise<void> {
    await this.#call('DELETE', `/api/rules/${encodeURIComponent(id)}`);
    const { fits } = this.#state;
    if (fits) this.#set({ fits: { ...fits, rules: fits.rules.filter((rule) => rule.id !== id) } });
  }

  // --- the page --------------------------------------------------------------------------

  /**
   * How much of the limit the account's widget data takes, with the workspace's file space and
   * database; null when it cannot be read.
   */
  async storage(): Promise<StorageResponse | null> {
    await this.loadStorage();
    return this.#state.storage;
  }

  loadStorage(): Promise<void> {
    return this.#load('storage');
  }

  // --- the database and jobs -------------------------------------------------------------

  /** What is in the workspace's database, asked of the runner; the hub says why when it cannot. */
  async loadDatabase(): Promise<DbResponse> {
    return this.#call<DbResponse>('GET', '/api/db');
  }

  /** The tables the assistant may write, the questions, and what the workspace confirmed. */
  async loadAssistantGrants(): Promise<AssistantGrantsResponse> {
    return this.#call<AssistantGrantsResponse>('GET', '/api/db/assistant-grants');
  }

  /** The person's yes, to exactly what the question showed: its rights and the table's identity. */
  async approveAssistantGrant(table: string, shown: { privileges: string[]; oid: number; digest: string }): Promise<{ synced: boolean }> {
    return this.#call('POST', `/api/db/assistant-grants/${encodeURIComponent(table)}/approve`, shown);
  }

  async declineAssistantGrant(table: string): Promise<void> {
    await this.#call('POST', `/api/db/assistant-grants/${encodeURIComponent(table)}/decline`);
  }

  async revokeAssistantGrant(table: string): Promise<{ synced: boolean }> {
    return this.#call('DELETE', `/api/db/assistant-grants/${encodeURIComponent(table)}`);
  }

  /** A page of the kept originals, whether or not the workspace has a database. */
  async loadKept(offset: number, limit: number): Promise<KeptResponse> {
    return this.#call<KeptResponse>('GET', `/api/kept?offset=${offset}&limit=${limit}`);
  }

  async removeKept(refs: string[]): Promise<{ removed: string[]; failed: Array<{ ref: string; message: string }> }> {
    return this.#call('POST', '/api/kept/remove', { refs });
  }

  async verifyKept(): Promise<void> {
    await this.#call('POST', '/api/kept/verify', {});
  }

  // --- what the assistants know --------------------------------------------------------------

  /** One set of notes: a tile's or a folder's by its key, the board's for null. None of it is kept here, but for the page the person changed last (`notesNews`). */
  async loadNotes(set: string | null): Promise<NotesOutline> {
    return (await this.#call<NotesListResponse>('POST', '/api/notes/list', { set })).outline;
  }

  async loadNotePage(set: string | null, path: string): Promise<NotePageResponse> {
    return this.#call<NotePageResponse>('POST', '/api/notes/page', { set, path });
  }

  /** Changes a page; refused with `notes_changed` when it is another one now, which the error's details then hold. */
  async changeNotes(set: string | null, change: NoteChange): Promise<NotePageResponse> {
    const changed = await this.#call<NotePageResponse>('POST', '/api/notes/change', { set, change });
    this.#set({ notesNews: 'path' in change ? { set, page: { path: change.path, now: changed } } : { set } });
    return changed;
  }

  /**
   * `person` sees these notes of a page, in the words it has here (`shown`): exactly these, or with
   * `beside` these as well as what they see of it already (and its new title and first words, with `head`).
   */
  async showNotes(set: string | null, shown: NotePageResponse & { page: NotePageShown }, show: { person: string; facts: string[]; beside?: { head: boolean } }): Promise<NotePageResponse> {
    const { path, sha } = shown.page;
    const { readers } = await this.#call<NoteReadersResponse>('POST', '/api/notes/show', { set, path, sha, ...show });
    const now = { ...shown, readers };
    // Whether somebody still sees older words stands with the notes, which are read again.
    this.#set({ notesNews: { set, page: { path, now } } });
    return now;
  }

  /** `person` sees a note no more, or with a page's id all of that page; null is everything. It needs no workspace. */
  async unshowNotes(person: string, entry: string | null, set?: string | null): Promise<void> {
    await this.#call('POST', '/api/notes/unshow', { person, entry });
    this.#set({ notesNews: { set } });
  }

  /** Whom the person shows notes to, and whom else they know. Kept by whoever asks, as all of the notes. */
  async loadShownNotes(): Promise<ShownNotesResponse> {
    return this.#call<ShownNotesResponse>('GET', '/api/notes/shown');
  }

  /** What others show the person of their notes, and who asks to. */
  async loadNotesFromOthers(): Promise<NotesFromOthersResponse> {
    return this.#call<NotesFromOthersResponse>('GET', '/api/shown-notes');
  }

  async answerShownNotes(owner: string, answer: ShownAnswer): Promise<NotesFromOthersResponse> {
    const now = await this.#call<NotesFromOthersResponse>('PUT', `/api/shown-notes/${encodeURIComponent(owner)}`, { answer });
    void this.loadNotices();
    return now;
  }

  /** Puts the tile of what the assistant knows on the board: the name it got, once the workspace wrote it. */
  async addMemoryTile(): Promise<string> {
    const { trigger } = await this.#call<MemoryTileResponse>('POST', '/api/notes/tile', {});
    const outcome = await this.#outcomeOf(trigger, 75_000, () => ({ id: trigger, type: 'memory-tile', ok: false, message: t('The workspace did not answer. Look at the board: the tile may be there in a moment.') }));
    if (!outcome.ok || !outcome.widget) throw new RefusedError(outcome.message || t('The tile could not be added.'), outcome.message ? (outcome.messageSaid ?? null) : null);
    await this.refreshBoard();
    return outcome.widget;
  }

  async loadWishes(): Promise<AssistantWish[]> {
    return (await this.#call<AssistantWishesResponse>('GET', '/api/notes/wishes')).wishes;
  }

  /** How an assistant should be, in the person's words; an empty text takes them away. */
  async setWish(set: string | null, text: string): Promise<AssistantWish[]> {
    return (await this.#call<AssistantWishesResponse>('PUT', '/api/notes/wish', { set, text })).wishes;
  }

  /** Opens the chat on one conversation. */
  showConversation(conversation: Conversation): void {
    this.setChatTab(conversation);
    this.#set({ chatAsked: this.#state.chatAsked + 1 });
  }

  /** Opens the chat on one message of a conversation. */
  showAnswer(conversation: Conversation, message: string): void {
    this.#set({ chatShow: { conversation, message } });
    this.showConversation(conversation);
  }

  /** The chat brought the message into view. */
  answerShown(): void {
    this.#set({ chatShow: null });
  }

  // --- notices -----------------------------------------------------------------------------

  /**
   * Asks for the account's notices: when the page opens, when the bell opens, when the tab shows
   * again and every hour. One request at a time: an ask while one is on its way asks once more after it.
   */
  async loadNotices(): Promise<void> {
    if (!this.#server || this.#state.auth !== 'signed-in') return;
    if (this.#noticesLoading) {
      this.#noticesAgain = true;
      return;
    }
    this.#noticesLoading = true;
    try {
      do {
        this.#noticesAgain = false;
        try {
          this.#setNotices(await this.#call<NoticesResponse>('GET', '/api/notices'));
        } catch {
          // The bell keeps what it showed; the next ask tries again.
        }
      } while (this.#noticesAgain && this.#running);
    } finally {
      this.#noticesLoading = false;
    }
  }

  /** After a `notices` event: once, after a random wait of up to NOTICES_SPREAD_MS. */
  #loadNoticesSoon(): void {
    if (this.#noticesSoon !== undefined) return;
    this.#noticesSoon = window.setTimeout(() => {
      this.#noticesSoon = undefined;
      void this.loadNotices();
    }, Math.random() * NOTICES_SPREAD_MS);
  }

  /** New entries the person had in view in the panel are seen; the hub answers the list. */
  async markNoticesSeen(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    this.#setNotices(await this.#call<NoticesResponse>('POST', '/api/notices/seen', { keys }));
  }

  /** Puts one entry away: a New entry, a problem (until it happens again), one of the page's own problems, or the nudge to add an address. */
  async dismissNotice(key: string): Promise<void> {
    this.#setNotices(await this.#call<NoticesResponse>('POST', '/api/notices/dismiss', { key }));
  }

  /** Clear all: puts away those of the keys the panel shows that can go; the hub leaves out the others. */
  async clearNotices(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    this.#setNotices(await this.#call<NoticesResponse>('POST', '/api/notices/clear', { keys: keys.slice(0, NOTICE_SEEN_MAX) }));
  }

  #setNotices(response: NoticesResponse): void {
    const waiting = response.waiting ?? 0;
    this.#set({ notices: response.notices, noticesPageDismissed: response.pageDismissed ?? [], noticesWaiting: waiting });
    // The icon on the home screen shows the same number, where the browser has a badge.
    setIconBadge(waiting);
  }

  /** A part of the page asks for the notices to open (a tile's mark). */
  openNotices(): void {
    this.#set({ noticesAsked: this.#state.noticesAsked + 1 });
  }

  /** A tile of this page stopped or ran into an error, or is well again (null). */
  noteTileTrouble(widget: string, trouble: TileTrouble | null): void {
    const known = this.#state.tileTrouble[widget] ?? null;
    if (known?.stopped === trouble?.stopped && known?.message === trouble?.message) return;
    const next = { ...this.#state.tileTrouble };
    if (trouble === null) delete next[widget];
    else next[widget] = trouble;
    this.#set({ tileTrouble: next });
  }

  loadJobs(): Promise<void> {
    return this.#load('jobs');
  }

  /**
   * Starts a widget's job as it was shown: `digest` is the one the list gave with the command,
   * secrets and limit the user saw. When the job changed since, the hub refuses (job_changed) and the
   * list is loaded again, so that the page shows it again.
   */
  /** Starts a job as it was shown (`digest`), with the person's answer to its question (`input`) when it asks one. */
  async startJob(widget: string, job: string, digest?: string, input?: string): Promise<void> {
    try {
      const body = { ...(digest ? { digest } : {}), ...(input !== undefined ? { input } : {}) };
      await this.#call('POST', `/api/widgets/${encodeURIComponent(widget)}/jobs/${encodeURIComponent(job)}/start`, Object.keys(body).length > 0 ? body : undefined);
    } finally {
      await this.loadJobs();
    }
  }

  async stopJob(id: string): Promise<void> {
    await this.#call('POST', `/api/jobs/${encodeURIComponent(id)}/stop`);
    await this.loadJobs();
  }

  /** Puts an ended run's result away on its tile, for every page of the account. */
  async putAwayJob(id: string): Promise<void> {
    await this.#call('POST', `/api/jobs/${encodeURIComponent(id)}/put-away`);
    await this.loadJobs();
  }

  /** The user answers the builder's request: start the job (with their answer to its question, when it asks one), or not now. */
  async answerJobRequest(id: string, start: boolean, input?: string): Promise<void> {
    try {
      await this.#call('POST', `/api/jobs/requests/${encodeURIComponent(id)}/${start ? 'start' : 'decline'}`, start && input !== undefined ? { input } : undefined);
    } finally {
      await this.loadJobs();
    }
  }

  loadPageSettings(): Promise<void> {
    return this.#load('pageSettings');
  }

  async savePageSettings(patch: Partial<PageSettings>): Promise<void> {
    this.#set({ pageSettings: await this.#call<PageSettingsResponse>('PUT', '/api/me/page', patch) });
  }

  // --- page accounts ---------------------------------------------------------------------

  loadPageAccounts(): Promise<void> {
    return this.#load('pageAccounts');
  }

  async createPageAccount(handle: string, name: string): Promise<PageAccount> {
    const account = await this.#call<PageAccount>('POST', '/api/page-accounts', { handle: handle.trim().toLowerCase(), name });
    await this.loadPageAccounts();
    return account;
  }

  async addPageManager(account: string, handle: string): Promise<void> {
    await this.#call('PUT', `/api/page-accounts/${encodeURIComponent(account)}/managers/${encodeURIComponent(handle.trim().toLowerCase())}`);
    await this.loadPageAccounts();
  }

  /**
   * Removes a manager; resolves with what that also ended: the sources the manager made for the
   * account, and the account's push addresses, which keep working.
   */
  async removePageManager(account: string, handle: string): Promise<ManagerRemoved> {
    const answer = await this.#call<ManagerRemovedResponse>('DELETE', `/api/page-accounts/${encodeURIComponent(account)}/managers/${encodeURIComponent(handle)}`);
    await this.loadPageAccounts();
    return answer.removed ?? { sources: [], pushAddresses: [] };
  }

  /**
   * Switches the session into a page account, or back with null. The whole page loads again: every
   * stream, cache and policy belongs to the account that was open.
   */
  async actAs(handle: string | null): Promise<void> {
    // A tile's change that waits is the present account's.
    await this.#changesSent();
    if (handle === null) await this.#call('DELETE', '/api/session/act-as');
    else await this.#call('POST', '/api/session/act-as', { handle });
    loadPage('/');
  }

  // --- embed hosts -----------------------------------------------------------------------

  /**
   * Allows embeds from `host` for this account. The page then loads again, so that the shell's
   * policy lets the frame in.
   */
  async allowEmbedHost(host: string): Promise<void> {
    const { hosts } = await this.#call<EmbedHostsResponse>('GET', '/api/me/embed-hosts');
    if (!hosts.includes(host)) await this.#call('PUT', '/api/me/embed-hosts', { hosts: [...hosts, host] });
    window.location.reload();
  }

  // --- secrets ---------------------------------------------------------------------------

  /**
   * The Secrets panel, or a set-up card with a secret's step, opened: loads the list, and keeps it
   * current until each of them called dropSecrets.
   */
  openSecrets(): Promise<void> {
    this.#secretsHolders += 1;
    return this.loadSecrets();
  }

  /** Loads the list again while the Secrets panel is open. */
  async loadSecrets(): Promise<void> {
    if (this.#secretsHolders === 0) return;
    try {
      const secrets = await this.#call<SecretsResponse>('GET', '/api/secrets');
      if (this.#secretsHolders > 0) this.#set({ secrets });
    } catch {
      // The settings show "Loading…" until this works; the next event tries again.
    }
  }

  /** The Secrets panel, or a set-up card, closed: once nothing needs the list, events no longer load it. */
  dropSecrets(): void {
    this.#secretsHolders = Math.max(0, this.#secretsHolders - 1);
    if (this.#secretsHolders === 0) this.#set({ secrets: null });
  }

  /**
   * Resolves with the runner's answer to trigger `id`, as the `trigger` event brings it; after
   * `timeoutMs` without one, with `fallback` (the hub ends a trigger itself before that).
   */
  #outcomeOf(id: string, timeoutMs = 75_000, fallback?: () => TriggerOutcome): Promise<TriggerOutcome> {
    const early = this.#earlyOutcomes.get(id);
    if (early) {
      this.#earlyOutcomes.delete(id);
      return Promise.resolve(early);
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.#outcomeWaiters.delete(id);
        resolve(fallback?.() ?? { id, type: 'secret-set', ok: false, message: t('The workspace did not answer. Look at the list: it shows what is stored.') });
      }, timeoutMs);
      this.#outcomeWaiters.set(id, (outcome) => {
        window.clearTimeout(timer);
        resolve(outcome);
      });
    });
  }

  /**
   * Sets a secret: the value is encrypted here for the key of the runner that is connected now, as
   * the latest GET /api/secrets names it, and goes nowhere else. Resolves once the workspace stored
   * it; throws a RefusedError with the workspace's reason when it did not.
   */
  async setSecret(name: string, value: string): Promise<void> {
    const problem = secretNameText(name);
    if (problem) throw new Error(problem);
    const trimmed = value.trim();
    if (!trimmed) throw new Error(t('Enter the value first.'));
    // The messages of these are never shown: secretErrorText has a sentence for each code.
    if (new TextEncoder().encode(trimmed).length > SECRET_VALUE_MAX_BYTES) throw new HubError('too large', 'secret_too_large', 413); // i18n-ignore
    // The value is encrypted for the runner that will take it, so while the workspace wakes it waits
    // here for that runner and its key, not at the hub.
    const woke = this.#sleeping() || wakeFailure(this.#state.board?.workspace) !== null;
    if (woke) await this.#untilAwake();
    let current = await this.#call<SecretsResponse>('GET', '/api/secrets');
    // A runner that has just woken reports its key a moment after it connected.
    for (let tries = 0; woke && current.available && current.workspace.online && !current.publicKey && tries < 20; tries++) {
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      current = await this.#call<SecretsResponse>('GET', '/api/secrets');
    }
    if (this.#secretsHolders > 0) this.#set({ secrets: current });
    if (!current.available) {
      // i18n-ignore
      throw new HubError('not available', current.reason === 'not_reported' && !current.workspace.online ? 'workspace_offline' : 'workspace_not_protected', 409);
    }
    if (!current.workspace.online) throw new HubError('offline', 'workspace_offline', 409);
    if (!current.publicKey) throw new HubError('starting', 'workspace_starting', 409);
    const encrypted = await encryptSecretValue(trimmed, name, current.publicKey);
    // Never sent again by itself: after a restart the runner has a new key (reach.ts).
    const { trigger } = await this.#call<{ trigger: string }>('PUT', `/api/secrets/${encodeURIComponent(name)}`, encrypted, false);
    const outcome = await this.#outcomeOf(trigger);
    if (!outcome.ok) throw new RefusedError(outcome.message || t('The workspace did not store it.'), outcome.message ? (outcome.messageSaid ?? null) : null);
    void this.loadSecrets();
  }

  /** Deletes a secret in the workspace; resolves once it is gone. */
  async deleteSecret(name: string): Promise<void> {
    const { trigger } = await this.#call<{ trigger: string }>('DELETE', `/api/secrets/${encodeURIComponent(name)}`, undefined, false);
    const outcome = await this.#outcomeOf(trigger);
    if (!outcome.ok) throw new RefusedError(outcome.message || t('The workspace did not delete it.'), outcome.message ? (outcome.messageSaid ?? null) : null);
    void this.loadSecrets();
  }

  // --- the mailbox -----------------------------------------------------------------------

  /** The Mailbox settings opened: loads what is connected, and keeps it current until dropMailbox. */
  openMailbox(): Promise<void> {
    this.#mailboxOpen = true;
    return this.loadMailbox();
  }

  async loadMailbox(): Promise<void> {
    if (!this.#mailboxOpen) return;
    try {
      const mailbox = await this.#call<MailboxResponse>('GET', '/api/mailbox');
      if (this.#mailboxOpen) this.#set({ mailbox });
    } catch {
      // The settings show "Loading…" until this works; the next event tries again.
    }
  }

  dropMailbox(): void {
    this.#mailboxOpen = false;
    this.#set({ mailbox: null });
  }

  /** The runner's answer, and what the hub keeps now, into the page's state. */
  #mailboxAnswered(answer: MailboxAnswer): MailboxAnswer {
    const current = this.#state.mailbox;
    if (current && this.#mailboxOpen) this.#set({ mailbox: { ...current, mailbox: answer.mailbox } });
    return answer;
  }

  /**
   * Connects a mailbox, or replaces the one there: the user name and password are sealed here for the
   * key of the runner that is connected now, with the server's name, and go nowhere else. Resolves
   * with the runner's answer; throws a HubError when the hub did not relay it.
   */
  async connectMailbox(server: string, user: string, password: string): Promise<MailboxAnswer> {
    // As for a secret: while the workspace wakes, the page waits here for its runner and its key.
    const woke = this.#sleeping() || wakeFailure(this.#state.board?.workspace) !== null;
    if (woke) await this.#untilAwake();
    let current = await this.#call<MailboxResponse>('GET', '/api/mailbox');
    for (let tries = 0; woke && current.available && current.workspace.online && !current.publicKey && tries < 20; tries++) {
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      current = await this.#call<MailboxResponse>('GET', '/api/mailbox');
    }
    if (this.#mailboxOpen) this.#set({ mailbox: current });
    // The messages of these are never shown: mailboxErrorText has a sentence for each code.
    if (!current.available) {
      // i18n-ignore
      throw new HubError('not available', current.reason === 'not_reported' && !current.workspace.online ? 'workspace_offline' : 'workspace_not_protected', 409);
    }
    if (!current.workspace.online) throw new HubError('offline', 'workspace_offline', 409); // i18n-ignore
    if (!current.publicKey) throw new HubError('starting', 'workspace_starting', 409); // i18n-ignore
    const sealed = await encryptMailbox(server, user, password, current.publicKey);
    // Never sent again by itself: after a restart the runner has a new key.
    return this.#mailboxAnswered(await this.#call<MailboxAnswer>('PUT', '/api/mailbox', { server, ...sealed }, false));
  }

  /** One try of the mailbox in the workspace; resolves with the runner's answer. */
  async testMailbox(): Promise<MailboxAnswer> {
    return this.#mailboxAnswered(await this.#call<MailboxAnswer>('POST', '/api/mailbox/test', undefined, false));
  }

  /** Forgets the mailbox in the workspace; resolves with the runner's answer. */
  async removeMailbox(): Promise<MailboxAnswer> {
    return this.#mailboxAnswered(await this.#call<MailboxAnswer>('DELETE', '/api/mailbox', undefined, false));
  }

  // --- connectors ------------------------------------------------------------------------

  /** Their settings, the Secrets settings or a tile's set-up card opened: loads the list, and keeps it current until each called dropConnectors. */
  openConnectors(): Promise<void> {
    this.#connectorsHolders += 1;
    return this.loadConnectors();
  }

  async loadConnectors(): Promise<void> {
    if (this.#connectorsHolders === 0) return;
    try {
      const connectors = await this.#call<ConnectorsResponse>('GET', '/api/connectors');
      if (this.#connectorsHolders > 0) this.#set({ connectors });
    } catch {
      // Shown as loading until this works; the next event tries again.
    }
  }

  dropConnectors(): void {
    this.#connectorsHolders = Math.max(0, this.#connectorsHolders - 1);
    if (this.#connectorsHolders === 0) this.#set({ connectors: null });
  }

  /** A new connector and its token, which is shown once. */
  async createConnector(name: string, password: string): Promise<ConnectorTokenResponse> {
    const made = await this.#call<ConnectorTokenResponse>('POST', '/api/connectors', { name, password }, false);
    void this.loadConnectors();
    return made;
  }

  /** A new token for the connector; the old one ends at once. */
  async newConnectorToken(id: string, password: string): Promise<ConnectorTokenResponse> {
    const made = await this.#call<ConnectorTokenResponse>('POST', `/api/connectors/${encodeURIComponent(id)}/token`, { password }, false);
    void this.loadConnectors();
    return made;
  }

  /** Removes the connector, with the yes of each of its tiles. */
  async removeConnector(id: string, password: string): Promise<void> {
    await this.#call<{ ok: true }>('DELETE', `/api/connectors/${encodeURIComponent(id)}`, { password }, false);
    void this.loadConnectors();
  }

  /** What the person says yes to for a tile that runs at the connector: its files, command, secrets and places. */
  connectorTile(id: string, widget: string): Promise<TileRunResponse> {
    return this.#call<TileRunResponse>('GET', `/api/connectors/${encodeURIComponent(id)}/tiles/${encodeURIComponent(widget)}`);
  }

  /** The yes to exactly the files of `digest`, with an address for each place; again with the same digest, new addresses. */
  async approveTile(id: string, widget: string, digest: string, reaches: Record<string, string>): Promise<void> {
    await this.#call<{ ok: true }>('POST', `/api/connectors/${encodeURIComponent(id)}/tiles/${encodeURIComponent(widget)}/approval`, { digest, reaches }, false);
    void this.loadConnectors();
  }

  /** The yes taken back: nothing of the tile runs at the connector any more. */
  async withdrawTile(id: string, widget: string): Promise<void> {
    await this.#call<{ ok: true }>('DELETE', `/api/connectors/${encodeURIComponent(id)}/tiles/${encodeURIComponent(widget)}/approval`, undefined, false);
    void this.loadConnectors();
  }

  /**
   * Sets a secret at a connector: the value is encrypted here for the key the connector reported, as
   * a workspace's secret is for its runner's, and goes nowhere else. Resolves once the connector
   * stored it; throws a RefusedError with its reason when it did not.
   */
  async setConnectorSecret(id: string, name: string, value: string): Promise<void> {
    const problem = secretNameText(name);
    if (problem) throw new Error(problem);
    const trimmed = value.trim();
    if (!trimmed) throw new Error(t('Enter the value first.'));
    if (new TextEncoder().encode(trimmed).length > SECRET_VALUE_MAX_BYTES) throw new HubError('too large', 'secret_too_large', 413); // i18n-ignore
    const current = await this.#call<ConnectorsResponse>('GET', '/api/connectors');
    if (this.#connectorsHolders > 0) this.#set({ connectors: current });
    const connector = current.connectors.find((c) => c.id === id);
    if (!connector) throw new HubError('no such connector', 'unknown_connector', 404); // i18n-ignore
    if (!connector.online || !connector.publicKey) throw new HubError('offline', 'connector_offline', 409); // i18n-ignore
    const encrypted = await encryptSecretValue(trimmed, name, connector.publicKey);
    const { trigger } = await this.#call<{ trigger: string }>('PUT', `/api/connectors/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`, encrypted, false);
    const outcome = await this.#outcomeOf(trigger, 75_000, () => ({ id: trigger, type: 'secret-set', ok: false, message: t('The connector did not answer. Look at the list: it shows what is stored.') }));
    if (!outcome.ok) throw new RefusedError(outcome.message || t('The connector did not store it.'), outcome.message ? (outcome.messageSaid ?? null) : null);
    void this.loadConnectors();
  }

  /** Deletes a secret at a connector; resolves once it is gone. */
  async deleteConnectorSecret(id: string, name: string): Promise<void> {
    const { trigger } = await this.#call<{ trigger: string }>('DELETE', `/api/connectors/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`, undefined, false);
    const outcome = await this.#outcomeOf(trigger, 75_000, () => ({ id: trigger, type: 'secret-delete', ok: false, message: t('The connector did not answer. Look at the list: it shows what is stored.') }));
    if (!outcome.ok) throw new RefusedError(outcome.message || t('The connector did not delete it.'), outcome.message ? (outcome.messageSaid ?? null) : null);
    void this.loadConnectors();
  }

  // --- connecting a service --------------------------------------------------------------

  /** The connection in progress, shown again after a reload. */
  async loadConnect(): Promise<void> {
    try {
      const { connect } = await this.#call<ConnectsResponse>('GET', '/api/connects');
      if (connect && !this.#state.connect) this.#set({ connect: this.#connectViewOf(connect) });
    } catch {
      // Nothing to show.
    }
  }

  #connectBase(widget: string): Omit<ConnectView, 'id' | 'phase'> {
    const manifest = this.#state.board?.widgets[widget]?.manifest;
    return {
      widget,
      title: shownConnect(manifest) ?? t('Connect {widget}', { widget: shownTitle(manifest) ?? widget }),
      widgetTitle: shownTitle(manifest) ?? widget,
      url: null,
      note: null,
      label: null,
      publicKey: null,
      codeError: null,
      ok: null,
      message: '',
    };
  }

  #connectViewOf(info: ConnectInfo): ConnectView {
    const view: ConnectView = { ...this.#connectBase(info.widget), id: info.id, phase: 'waiting' };
    return info.step ? this.#withConnectStep(view, info.step) : view;
  }

  #withConnectStep(view: ConnectView, step: ConnectStep): ConnectView {
    switch (step.step) {
      case 'link':
        return { ...view, phase: view.phase === 'need-code' ? 'need-code' : 'link', url: step.url, note: step.note };
      case 'need-code': {
        const codeError: Told | null = view.phase === 'checking' ? () => t('That did not work. Copy it again from the site and paste it here.') : view.codeError;
        return { ...view, phase: 'need-code', publicKey: step.publicKey, label: step.label, codeError };
      }
      case 'done':
        return { ...view, phase: 'done', ok: step.ok, message: step.message, messageSaid: step.messageSaid ?? null, publicKey: null };
    }
  }

  #connectEvent(event: ConnectEvent): void {
    const connect = this.#state.connect;
    if (!connect) return;
    if (connect.id === null) {
      if (connect.widget === event.widget) this.#earlyConnect.set(event.connect, [...(this.#earlyConnect.get(event.connect) ?? []), event]);
      return;
    }
    if (connect.id !== event.connect || connect.phase === 'done' || connect.phase === 'error') return;
    this.#set({ connect: this.#withConnectStep(connect, event) });
    // A script that stored secrets: the runner reports them, and the list follows (`secrets`).
  }

  /** Starts a widget's connect script; the dialog follows `state.connect`. */
  async startConnect(widget: string): Promise<void> {
    this.#cancelConnectStart = false;
    this.#earlyConnect.clear();
    const starting: ConnectView = { ...this.#connectBase(widget), id: null, phase: 'starting' };
    this.#set({ connect: starting });
    try {
      const { connect: id } = await this.#call<{ connect: string }>('POST', `/api/widgets/${encodeURIComponent(widget)}/connect`);
      if (this.#cancelConnectStart || this.#state.connect !== starting) {
        void this.#call('POST', `/api/connects/${encodeURIComponent(id)}/cancel`).catch(() => {});
        return;
      }
      let view: ConnectView = { ...starting, id, phase: 'waiting' };
      for (const event of this.#earlyConnect.get(id) ?? []) view = this.#withConnectStep(view, event);
      this.#earlyConnect.clear();
      this.#set({ connect: view });
    } catch (error) {
      if (this.#state.connect !== starting) return;
      if (error instanceof HubError && error.code === 'connect_in_progress') {
        // Another tab or an earlier visit started one: show that one.
        this.#set({ connect: null });
        await this.loadConnect();
        if (this.#state.connect) return;
      }
      this.#set({ connect: { ...starting, phase: 'error', ok: false, message: connectErrorText(error) } });
    }
  }

  /** Encrypts what the user pasted for the runner's one-time key (as a sign-in code is) and sends it. */
  async submitConnectCode(text: string): Promise<void> {
    const connect = this.#state.connect;
    if (!connect?.id || !connect.publicKey || connect.phase !== 'need-code') return;
    this.#set({ connect: { ...connect, phase: 'sending-code', codeError: null } });
    try {
      const encrypted = await encryptLoginCode(text, connect.id, connect.publicKey);
      await this.#call('POST', `/api/connects/${encodeURIComponent(connect.id)}/code`, encrypted);
    } catch (error) {
      const current = this.#state.connect;
      if (current?.id !== connect.id || current.phase !== 'sending-code') return;
      this.#set({ connect: { ...current, phase: 'need-code', codeError: () => connectErrorText(error) } });
    }
  }

  /** Cancels the connection in progress, or closes the dialog of one that ended. */
  closeConnect(): void {
    const connect = this.#state.connect;
    this.#set({ connect: null });
    if (!connect || connect.phase === 'done' || connect.phase === 'error') return;
    if (!connect.id) {
      this.#cancelConnectStart = true;
      return;
    }
    void this.#call('POST', `/api/connects/${encodeURIComponent(connect.id)}/cancel`).catch(() => {});
  }

  // --- push addresses --------------------------------------------------------------------

  loadPushAddresses(): Promise<void> {
    return this.#load('pushAddresses');
  }

  /** Makes the widget's push address, replacing one it had; resolves with the address. */
  async createPushAddress(widget: string): Promise<string> {
    const { url } = await this.#call<{ url: string }>('POST', `/api/widgets/${encodeURIComponent(widget)}/push-address`);
    await this.loadPushAddresses();
    return url;
  }

  async revokePushAddress(widget: string): Promise<void> {
    await this.#call('DELETE', `/api/widgets/${encodeURIComponent(widget)}/push-address`);
    await this.loadPushAddresses();
  }

  // --- where I am told -------------------------------------------------------------------

  loadChannels(): Promise<void> {
    return this.#load('channels');
  }

  /** A pairing code for the bot: shown this once, and kept nowhere but in the part of the page that shows it. */
  async pairTelegram(): Promise<TelegramPairingResponse> {
    const made = await this.#call<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing');
    await this.loadChannels();
    return made;
  }

  async unpairTelegram(): Promise<void> {
    this.#set({ channels: await this.#call<ChannelsResponse>('DELETE', '/api/channels/telegram') });
  }

  async setChannel(channel: 'telegram' | 'mail' | 'device', patch: { on?: boolean; assistant?: boolean; waits?: boolean; asks?: boolean }): Promise<void> {
    this.#set({ channels: await this.#call<ChannelsResponse>('PATCH', `/api/channels/${channel}`, patch) });
  }

  /** Notifications on this device: the browser's subscription to the hub, which keeps it as one of the account's devices. */
  async allowDevice(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<DeviceAllowedResponse> {
    const allowed = await this.#call<DeviceAllowedResponse>('POST', '/api/channels/device', subscription);
    this.#set({ channels: allowed.channels });
    return allowed;
  }

  async removeDevice(id: string): Promise<void> {
    this.#set({ channels: await this.#call<ChannelsResponse>('DELETE', `/api/channels/device/${encodeURIComponent(id)}`) });
  }

  // --- files given to the person ---------------------------------------------------------

  loadGivenFiles(): Promise<void> {
    return this.#load('givenFiles');
  }

  /** Deletes one given file: its bytes and its place in the chat or the widget. */
  async deleteGivenFile(id: string): Promise<void> {
    await this.#call('DELETE', `/api/files/${encodeURIComponent(id)}`);
    await this.loadGivenFiles();
  }

  // --- what may publish here -------------------------------------------------------------

  loadSources(): Promise<void> {
    return this.#load('sources');
  }

  // --- external repository projects ------------------------------------------------------

  loadProjects(): Promise<void> {
    return this.#load('projects');
  }

  /** The person's yes to a project's request. */
  async approveProjectRequest(id: string): Promise<void> {
    await this.#call('POST', `/api/projects/requests/${encodeURIComponent(id)}/approve`);
    await this.loadProjects();
  }

  async declineProjectRequest(id: string): Promise<void> {
    await this.#call('POST', `/api/projects/requests/${encodeURIComponent(id)}/decline`);
    await this.loadProjects();
  }

  async removeProject(name: string): Promise<void> {
    await this.#call('DELETE', `/api/projects/${encodeURIComponent(name)}`);
    await this.loadProjects();
  }

  /** A project's settings, with each value and where it comes from (the page's session only). */
  async loadProjectSettings(name: string): Promise<ProjectSettingsResponse> {
    return this.#call<ProjectSettingsResponse>('GET', `/api/projects/${encodeURIComponent(name)}/settings`);
  }

  /**
   * The person's values for a project's settings, all or none: the hub answers with the settings as
   * they are now, or refuses with a sentence under each value that does not fit (`fields` of the
   * error's details). The list of projects follows through the hub's event.
   */
  async saveProjectSettings(name: string, values: ProjectSettingsBody['values']): Promise<ProjectSettingsResponse> {
    return this.#call<ProjectSettingsResponse>('PUT', `/api/projects/${encodeURIComponent(name)}/settings`, { values } satisfies ProjectSettingsBody);
  }

  /** The person sets what a run proposed for a project's setting (checked again by the hub); the list follows. */
  async setSettingProposal(project: string, id: string): Promise<void> {
    try {
      await this.#call('POST', `/api/projects/${encodeURIComponent(project)}/settings/proposals/${encodeURIComponent(id)}/set`);
    } finally {
      // Set, or refused and gone: the list says which proposals still wait.
      await this.loadProjects();
    }
  }

  /** "Not now": the proposal goes. */
  async dropSettingProposal(project: string, id: string): Promise<void> {
    try {
      await this.#call('DELETE', `/api/projects/${encodeURIComponent(project)}/settings/proposals/${encodeURIComponent(id)}`);
    } finally {
      await this.loadProjects();
    }
  }

  /** Makes a source; resolves with its token, which the hub shows this once and the page keeps nowhere. */
  async makeSource(source: { name: string; widgets: string[]; sites: string[]; place: boolean; ends: string | null }): Promise<MadeSourceResponse> {
    const made = await this.#call<MadeSourceResponse>('POST', '/api/sources', source);
    await this.loadSources();
    return made;
  }

  async endSource(id: string): Promise<void> {
    await this.#call('DELETE', `/api/sources/${encodeURIComponent(id)}`);
    await this.loadSources();
  }

  // --- data ------------------------------------------------------------------------------

  /** The widget's data, fetched once and then kept current by the event stream. */
  // --- the library and the gallery -------------------------------------------------------

  /**
   * Every entry and starter (people's newest first, then the starters), or with `q` the gallery's
   * search. A starter, an idea and their examples come in `lang`, the page's language.
   */
  library(lang: Language, q?: string): Promise<LibraryListResponse> {
    return this.#call<LibraryListResponse>('GET', `/api/library?lang=${lang}${q === undefined ? '' : `&q=${encodeURIComponent(q)}`}`);
  }

  /** One entry or starter with its files and its example; 404 `unknown_entry` when it is gone. */
  libraryEntry(id: string, lang: Language): Promise<LibraryEntryFull> {
    return this.#call<LibraryEntryFull>('GET', `/api/library/${encodeURIComponent(id)}?lang=${lang}`);
  }

  async galleryIdeas(lang: Language): Promise<GalleryIdea[]> {
    return (await this.#call<GalleryIdeasResponse>('GET', `/api/gallery/ideas?lang=${lang}`)).ideas;
  }

  /**
   * Takes an entry or a starter into the workspace, in the version the person saw,
   * and resolves with how it went: the runner's answer, with the name it chose as `widget`, or the
   * hub's when the workspace did not answer. A starter comes in `lang`, as the page showed it. One
   * at a time: while one waits, another is refused here as the hub would refuse it.
   */
  async takeEntry(id: string, body: TakeRequest, lang: Language, onProject?: (project: 'installing' | 'there') => void): Promise<TriggerOutcome> {
    // i18n-ignore: never shown, take_pending has the page's sentence
    if (this.#state.taking !== null) throw new HubError('a take is under way', 'take_pending', 409);
    this.#set({ taking: id });
    try {
      const res = await this.#call<TakeResponse & { outcome?: TriggerOutcome }>('POST', `/api/library/${encodeURIComponent(id)}/take?lang=${lang}`, body, false);
      if (res.outcome) {
        void this.refreshBoard();
        return res.outcome;
      }
      if (res.project) onProject?.(res.project);
      // The packages of a project are installed first, for up to the hub's twenty minutes.
      const wait = res.project === 'installing' ? 22 * 60_000 : 75_000;
      return await this.#outcomeOf(res.trigger, wait, () => ({ id: res.trigger, type: 'library-take', ok: false, message: '', entry: id }));
    } finally {
      this.#set({ taking: null });
    }
  }

  /** What an update of a taken tile to the newest version of its source changes; the hub asks the workspace for the tile as it is now. */
  tileUpdate(widget: string, lang: Language): Promise<TileUpdate> {
    return this.#call<TileUpdate>('GET', `/api/library/updates/${encodeURIComponent(widget)}?lang=${lang}`, undefined, false);
  }

  /**
   * The person's yes to an update of a taken tile, naming what the dialog showed; resolves with how it
   * went, as a take does. It counts as a take: one at a time.
   */
  async updateTile(widget: string, body: TileUpdateRequest, lang: Language, onProject?: (project: 'installing' | 'there') => void): Promise<TriggerOutcome> {
    // i18n-ignore: never shown, take_pending has the page's sentence
    if (this.#state.taking !== null) throw new HubError('a take is under way', 'take_pending', 409);
    this.#set({ taking: widget });
    try {
      const res = await this.#call<TakeResponse>('POST', `/api/library/updates/${encodeURIComponent(widget)}?lang=${lang}`, body, false);
      if (res.project) onProject?.(res.project);
      const wait = res.project === 'installing' ? 22 * 60_000 : 75_000;
      const outcome = await this.#outcomeOf(res.trigger, wait, () => ({ id: res.trigger, type: 'library-update', ok: false, message: '', widget }));
      if (outcome.ok) void this.refreshBoard();
      return outcome;
    } finally {
      this.#set({ taking: null });
    }
  }

  /** Before the folder of one's own entry is made: whether its project goes with it, and the gallery's purpose of it. */
  contributionStanding(id: string): Promise<ContributionStanding> {
    return this.#call<ContributionStanding>('GET', `/api/library/${encodeURIComponent(id)}/contribution`, undefined, false);
  }

  /**
   * Makes the folder of an idea for the product's gallery from one's own entry, after the consent of
   * `body.consent`'s version; the hub answers its files and their hash, and sends nothing
   * anywhere. 422 `not_shareable` carries `problems` and `files`.
   */
  contribute(id: string, body: ContributionRequest): Promise<ContributionResponse> {
    return this.#call<ContributionResponse>('POST', `/api/library/${encodeURIComponent(id)}/contribution`, body, false);
  }

  /**
   * On a hub with the gallery's App: proposes the folder the contribution answered, with its hash,
   * for the administrator to send. 409 `changed` when the files are not the ones shown.
   */
  async propose(id: string, body: ProposalRequest): Promise<ProposalView> {
    return (await this.#call<{ proposal: ProposalView }>('POST', `/api/library/${encodeURIComponent(id)}/proposal`, body, false)).proposal;
  }

  /** Takes back the proposal of one's own entry while it waits. */
  async withdrawProposal(id: string): Promise<void> {
    await this.#call('DELETE', `/api/library/${encodeURIComponent(id)}/proposal`, undefined, false);
  }

  /** Administrators: the proposals for everyone, and how the App stands. */
  adminProposals(): Promise<ProposalsResponse> {
    return this.#call<ProposalsResponse>('GET', '/api/admin/proposals');
  }

  /** Administrators: one proposal with its files, its example and its preview. */
  adminProposal(id: string): Promise<AdminProposalFull> {
    return this.#call<AdminProposalFull>('GET', `/api/admin/proposals/${encodeURIComponent(id)}`);
  }

  /** Administrators: send, merge or decline a proposal; 409 `send_failed`/`merge_failed` carries `failure` and `proposal`. */
  async proposalAction(id: string, action: 'send' | 'merge' | 'decline', reason?: string): Promise<AdminProposal> {
    const body = action === 'decline' ? (reason ? { reason } : {}) : undefined;
    return (await this.#call<{ proposal: AdminProposal }>('POST', `/api/admin/proposals/${encodeURIComponent(id)}/${action}`, body, false)).proposal;
  }

  /** Withdraws one's own entry; copies others took stay with them. */
  async withdrawEntry(id: string): Promise<void> {
    await this.#call('DELETE', `/api/library/${encodeURIComponent(id)}`);
  }

  /** The owner's prepared copy of a widget, judged now; 404 `not_prepared` when there is none. */
  preparedOffer(widget: string, lang: Language): Promise<PreparedOffer> {
    return this.#call<PreparedOffer>('GET', `/api/library/prepared/${encodeURIComponent(widget)}?lang=${lang}`);
  }

  /** Where a tile of the person's stands in this server's gallery, without its copy (nothing is judged). */
  copyStanding(widget: string): Promise<CopyStanding> {
    return this.#call<CopyStanding>('GET', `/api/library/standing/${encodeURIComponent(widget)}`);
  }

  /** Offers the copy whose hash the dialog showed, with the consent of `consent`'s version. */
  offerWidget(widget: string, shown: string, consent: string = LIBRARY_CONSENT_VERSION): Promise<LibraryEntryFull> {
    return this.#call<LibraryEntryFull>('POST', '/api/library', { widget, consent, shown }, false);
  }

  /**
   * The names of the secrets the workspace has set, for the script step of a take; null when the hub
   * says the list is not available.
   */
  async secretNames(): Promise<string[] | null> {
    const secrets = await this.#call<SecretsResponse>('GET', '/api/secrets');
    return secrets.available ? secrets.secrets.map((s) => s.name) : null;
  }

  /**
   * Puts `text` into the builder's input and has the board open the chat there;
   * nothing is sent. The page that asks goes to the board itself.
   */
  askBuilder(text: string): void {
    this.setChatTab('builder');
    this.#draft('builder', text);
  }

  /**
   * The same from a tile's "Change this tile…" and from "Describe it" (without `request`), which are
   * one press away on the board: what is typed there and was not sent stays, and `request` goes under
   * it. Only a request begun in this way and left as it was makes room for the next, itself and nothing
   * before it. A message that is on its way already is no draft.
   */
  tellBuilder(request = ''): void {
    let typed = this.#state.outbox.builder ? '' : (this.keptChatText('builder') ?? '').trimEnd();
    if (request) {
      const begun = this.#begunRequest;
      if (begun && (typed === begun || typed.endsWith(`\n\n${begun}`))) typed = typed.slice(0, -begun.length).trimEnd();
      this.#begunRequest = request.trimEnd();
    }
    this.askBuilder(typed && request ? `${typed}\n\n${request}` : typed || request);
  }

  /** The request `tellBuilder` last began in the builder's input, as it stands there while nothing is added to it. */
  #begunRequest = '';

  /** The same for the assistant, in the board's chat. */
  askAssistant(text: string): void {
    this.setChatTab(DEFAULT_CONVERSATION);
    this.#draft('assistant', text);
  }

  #draft(to: ChatMode, text: string): void {
    this.#set({ chatDraft: { text, to, n: ++this.#drafts } });
  }

  /** Counts the drafts, so that the open chat gives its field the focus for each, also after it took the one before. */
  #drafts = 0;

  /**
   * Asks the builder for a copy of a tile for others, or to change that copy: the hub posts `text` to
   * the builder as the person's message and starts its run, as if it had been typed into the chat. The
   * run is kept by widget (`copyAsks`) until it ends.
   */
  async askBuilderFor(widget: string, text: string): Promise<void> {
    const answer = await this.#call<PostMessageResponse | ChatCommandResponse>('POST', '/api/chat/messages', { text, conversation: 'builder', key: newKey() }, false);
    const chat = this.#state.chats.builder;
    if (chat && !chat.messages.some((m) => m.id === answer.message.id)) this.#setChat('builder', { ...chat, messages: [...chat.messages, answer.message].slice(-CHAT_KEEP) }, false);
    if (answer.run) this.#set({ copyAsks: { ...this.#state.copyAsks, [widget]: { run: answer.run.id, ended: false } } });
  }

  /** Has the board (or the gallery) open a tile's Share dialog at its copies for others. */
  askShare(widget: string): void {
    this.#set({ shareAsked: { widget, n: (this.#state.shareAsked?.n ?? 0) + 1 } });
  }

  /** The Share dialog that was asked for opened. */
  takeShareAsk(n: number): void {
    if (this.#state.shareAsked?.n === n) this.#set({ shareAsked: null });
  }

  /** The chat took the draft into its input. */
  takeChatDraft(n: number): void {
    if (this.#state.chatDraft?.n === n) this.#set({ chatDraft: null });
  }

  /**
   * Has the board show the First steps card, at its top or at its offer to connect an AI. The page
   * that asks goes to the board itself.
   */
  showFirstSteps(part: FirstStepsPart = 'card'): void {
    this.#set({ firstStepsAsked: { part, n: (this.#state.firstStepsAsked?.n ?? 0) + 1 } });
  }

  /** The board showed the card it was asked for. */
  takeFirstSteps(n: number): void {
    if (this.#state.firstStepsAsked?.n === n) this.#set({ firstStepsAsked: null });
  }

  /**
   * The chat closes, however (its button, Escape, Cmd+K): what was typed and not sent stays for the
   * next time it opens on this page, until the account signs out.
   */
  /** Something of this page waits unsent: a chat message or its text, an edit of the look or the layout, a tile's change. */
  readonly waitsUnsent = (): boolean => {
    const s = this.#state;
    return (
      Object.values(s.outbox).some((o) => o != null) ||
      Object.values(this.#keptChatText).some((text) => (text ?? '').trim() !== '') ||
      s.themePreview !== null ||
      s.pendingTheme !== null ||
      s.pendingLayout !== null ||
      s.pendingPage !== null ||
      s.waitingTiles.length > 0
    );
  };

  keepChatText(text: Partial<Record<Conversation, string>>): void {
    this.#keptChatText = { ...text };
  }

  keptChatText(conversation: Conversation): string | null {
    const text = this.#keptChatText[conversation];
    return text ? text : null;
  }

  ensureData(name: string): Promise<DataEntry> {
    const cached = this.#data.get(name);
    if (cached) return Promise.resolve(cached);
    return this.#fetchData(name);
  }

  /**
   * Reads again what the tiles read: the data stored and the data on its way. A request on its way
   * may have begun before the stream was up, and so may not have what changed since, so another
   * one follows it.
   */
  #reloadData(): void {
    for (const name of new Set([...this.#data.keys(), ...this.#inflight.keys()])) {
      const running = this.#inflight.get(name);
      if (running) void running.then(() => this.#fetchData(name));
      else void this.#fetchData(name);
    }
  }

  #fetchData(name: string): Promise<DataEntry> {
    const running = this.#inflight.get(name);
    if (running) return running;
    const request = (async () => {
      try {
        const res = await hubGet(dataPath(name));
        if (res.ok) {
          const body = (await res.json()) as DataResponse;
          this.#apply(name, { data: body.data, updatedAt: body.updatedAt, by: body.by ?? null });
        } else if (res.status === 401) {
          this.#signedOut();
        }
      } catch {
        // Offline: the widget starts with null and catches up after reconnecting.
      }
      if (!this.#data.has(name)) this.#data.set(name, EMPTY);
      return this.#data.get(name) ?? EMPTY;
    })().finally(() => this.#inflight.delete(name));
    this.#inflight.set(name, request);
    return request;
  }

  #apply(name: string, entry: DataEntry): void {
    const current = this.#data.get(name);
    if (current && !isNewer(entry.updatedAt, current.updatedAt)) return;
    this.#data.set(name, entry);
    for (const listener of [...(this.#dataListeners.get(name) ?? [])]) listener(entry);
  }

  /**
   * One of a widget's named queries: the user's own widget from the manifest of the view the board
   * shows, or a widget someone shares (`@owner/name`) from its published one.
   */
  query(key: string, name: string, params: QueryParam[]): Promise<QueryAnswer> {
    const ref = parseWidgetRef(key);
    const url = ref
      ? `/api/shared/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}/queries/${encodeURIComponent(name)}`
      : `/api/queries/${encodeURIComponent(key)}/${encodeURIComponent(name)}${this.#state.view === 'published' ? '?view=published' : ''}`;
    return askQuery(url, params);
  }

  /**
   * Calls `fn(true)` each time the account's runner is connected again after it was not, `fn(false)`
   * each time it goes away. Null for a widget someone shares (`@owner/name`): this page knows nothing
   * of its workspace.
   */
  whenWorkspaceBack(key: string, fn: (online: boolean) => void): (() => void) | null {
    if (parseWidgetRef(key)) return null;
    let online = this.#state.board?.workspace?.online ?? null;
    return this.subscribe(() => {
      const now = this.#state.board?.workspace?.online ?? null;
      if (now === online) return;
      const was = online;
      online = now;
      if (now === true && was === false) fn(true);
      else if (now === false && was === true) fn(false);
    });
  }

  subscribeData(name: string, listener: DataListener): () => void {
    let set = this.#dataListeners.get(name);
    if (!set) {
      set = new Set();
      this.#dataListeners.set(name, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  /**
   * Stores a widget's data: the user's own, or someone else's that is shared with them to edit
   * (`@owner/name`), whose write the hub allows or refuses. With `base`, only
   * when that is still the stored version; otherwise it throws ChangedError with the data that is
   * stored now. Every frame of that widget hears about it before this resolves.
   *
   * While the hub cannot be reached the write waits, in memory, and is sent once it is back: those
   * with a base all, in their order; of those without one the newest, which is the value that counts.
   * Sending one again is safe: if it had arrived already, it meets its own data and is taken as stored.
   */
  putData(name: string, data: unknown, base?: string | null, how: WriteHow = {}): Promise<string> {
    let resolve!: (updatedAt: string) => void;
    let reject!: (error: unknown) => void;
    let place!: () => void;
    const outcome = new Promise<string>((yes, no) => ((resolve = yes), (reject = no)));
    const placed = new Promise<void>((yes) => (place = yes));
    const write: DataWrite = {
      name,
      data,
      base,
      after: (how.after && this.#writeOf.get(how.after)) ?? null,
      waits: how.waits,
      n: ++this.#writeCount,
      account: this.#state.board?.user ?? null,
      // A browser that cannot tell counts as pressed.
      pressed: (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive !== false,
      sent: false,
      waited: false,
      ended: false,
      stored: null,
      current: null,
      placed,
      place,
      resolve,
      reject,
    };
    this.#writeOf.set(outcome, write);
    this.#writes.add(write);
    const title = shownTitle(this.#state.board?.widgets[name]?.manifest) ?? shownTitle(this.#state.shared?.widgets.find((w) => w.ref === name)?.manifest);
    if (title) this.#writeTitles.set(name, title);
    const line = this.#lines.get(name) ?? [];
    const before = write.after;
    if (before && !before.ended && !before.sent && line.at(-1) === before) {
      // The one it was made of was never sent and nothing came after it: this one goes in its place.
      write.base = before.base;
      write.after = before.after;
      line.pop();
      this.#end(before, new ReplacedError());
    }
    if (line.length > 0 || (write.after && !write.after.ended)) this.#standInLine(write);
    else void this.#deliver(write).then((ended) => ended || this.#standInLine(write));
    return outcome;
  }

  /** Puts a write into its tile's line, by its age, and has the line go on. */
  #standInLine(write: DataWrite): void {
    if (write.ended) return;
    const running = this.#lines.get(write.name);
    const line = running ?? [];
    const at = line.findIndex((other) => other.n > write.n);
    line.splice(at < 0 ? line.length : at, 0, write);
    this.#lines.set(write.name, line);
    write.place();
    if (hubDown()) this.#waitForHub(write);
    if (!running) void this.#sendLine(write.name, line);
  }

  /** Sends the writes of a tile's line one after the other, each once the hub can be reached. */
  async #sendLine(name: string, line: DataWrite[]): Promise<void> {
    let checked = true;
    for (;;) {
      const write = line[0];
      if (!write) break;
      if (write.ended) {
        line.shift();
        continue;
      }
      const before = write.after;
      if (before && !before.ended) {
        // Sent before there was a line: it ends, or takes its place at the head of this one.
        await before.placed;
        continue;
      }
      if (hubDown()) {
        checked = false;
        for (const one of line) this.#waitForHub(one);
        await whenBack();
        continue;
      }
      if (!checked) {
        // Meanwhile somebody else may have signed in, in another tab: what waited is not theirs to send.
        const same = await this.#sameAccount(write.account);
        if (same === null) continue;
        checked = true;
        if (!same) {
          this.#signedOut();
          void this.refreshBoard();
        }
        continue;
      }
      const newer = write.waited && write.base === undefined && ((this.#writeStored.get(name) ?? 0) > write.n || line.some((other) => other !== write && other.base === undefined));
      if (newer) this.#end(write, new ReplacedError());
      else {
        if (write.waited) write.waits?.(false);
        if (!(await this.#deliver(write))) continue;
      }
      const at = line.indexOf(write);
      if (at >= 0) line.splice(at, 1);
    }
    this.#lines.delete(name);
  }

  /** Whether the hub still knows this browser as `account`; null when it could not be asked. */
  async #sameAccount(account: string | null): Promise<boolean | null> {
    // A local hub has no accounts.
    if (account === null) return true;
    try {
      const res = await hubFetch('/api/me', { headers: { Accept: 'application/json' } });
      if (res.ok) return ((await res.json()) as MeResponse).user.id === account;
      if (res.status === 401) return false;
    } catch {
      // Asked again below, as after any other answer that says nothing about the account.
    }
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
    return null;
  }

  #waitForHub(write: DataWrite): void {
    write.waited = true;
    write.waits?.(true);
    if (!this.#state.waitingTiles.includes(write.name)) this.#set({ waitingTiles: [...this.#state.waitingTiles, write.name] });
  }

  /** Sends a write once. False when the hub could not be reached: it is then still to be sent. */
  async #deliver(write: DataWrite): Promise<boolean> {
    const { name, after } = write;
    if (after && after.stored === null) {
      // It was made of a write that was refused: board.update makes it anew of what is stored now.
      const current = after.current ?? this.#data.get(name) ?? EMPTY;
      this.#end(write, new ChangedError(t('A newer change replaced this one.'), current));
      return true;
    }
    const base = after ? after.stored : write.base;
    // Whoever changes something in a tile has looked at it; a change that waited for the network was made earlier.
    const looked = write.pressed && !write.waited && this.#tellsNews(name);
    const params = [...(base === undefined ? [] : [`base=${base === null ? '' : encodeURIComponent(base)}`]), ...(looked ? ['looked=1'] : [])];
    const query = params.length > 0 ? `?${params.join('&')}` : '';
    const again = write.sent;
    write.sent = true;
    try {
      const res = await hubFetchWatched(`${dataPath(name)}${query}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(write.data),
      });
      // Signed out meanwhile: it has its outcome, and nothing of the account is kept.
      if (write.ended) return true;
      if (res.status === 409) {
        const body = (await res.json().catch(() => null)) as ChangedResponse | null;
        if (body?.error?.code === 'changed') {
          const current: DataEntry = { data: body.data, updatedAt: body.updatedAt, by: body.by ?? null };
          // Every frame of the widget sees what is stored now, the one that wrote included.
          this.#apply(name, current);
          // Sent again although it had arrived the first time, only its answer was lost: it met itself.
          if (again && current.updatedAt !== null && (current.by?.id ?? null) === write.account && JSON.stringify(current.data) === JSON.stringify(write.data)) {
            this.#end(write, null, current.updatedAt);
            return true;
          }
          throw new ChangedError(body.error.message, current);
        }
      }
      if (!res.ok) {
        const error = await errorFrom(res);
        // Refused while the frame still thought it could edit: the access changed, so the board is fetched again.
        if (parseWidgetRef(name) && (error.code === 'read_only' || error.status === 404)) void this.refreshBoard();
        const said = error.code === 'read_only' ? new HubError(t('This tile is read-only here: its owner no longer lets you change it.'), error.code, error.status, true) : error;
        this.#end(write, said);
        if (error.status === 401) this.#signedOut();
        return true;
      }
      const { updatedAt, by } = (await res.json()) as PutDataResponse;
      if (write.ended) return true;
      this.#apply(name, { data: write.data, updatedAt, by: by ?? null });
      this.#end(write, null, updatedAt);
    } catch (error) {
      if (error instanceof UnreachableError) return write.ended;
      this.#end(write, error);
    }
    return true;
  }

  /** A write has its outcome: stored as `updatedAt`, or refused with `error`. */
  #end(write: DataWrite, error: unknown, updatedAt: string | null = null): void {
    if (write.ended) return;
    write.ended = true;
    write.after = null;
    this.#writes.delete(write);
    if (updatedAt !== null) {
      write.stored = updatedAt;
      this.#writeStored.set(write.name, Math.max(write.n, this.#writeStored.get(write.name) ?? 0));
      write.resolve(updatedAt);
    } else {
      if (error instanceof ChangedError) write.current = error.current;
      write.reject(error);
      // It waited, so the person may long look elsewhere, and the tile that shows the error may be gone.
      if (write.waited && !(error instanceof ChangedError || error instanceof ReplacedError)) this.changeLost(write.name, error);
    }
    write.place();
    // The line under the tile's bar goes with the last write; after a refusal by newer data, board.update makes one more at once.
    window.setTimeout(() => this.#nothingWaits(write.name), error instanceof ChangedError ? RERUN_MS : 0);
  }

  #nothingWaits(name: string): void {
    if (!this.#state.waitingTiles.includes(name) || [...this.#writes].some((write) => write.name === name)) return;
    this.#set({ waitingTiles: this.#state.waitingTiles.filter((one) => one !== name) });
  }

  /** A tile's change could not be stored, and the tile itself may not be there to say so. */
  changeLost(key: string, error: unknown): void {
    if (error instanceof ReplacedError) return;
    const title = this.#writeTitles.get(key) ?? key;
    const changed = error instanceof ChangedError;
    const unshared = parseWidgetRef(key) !== null && error instanceof HubError && error.status === 404;
    this.#set({
      editNotice: {
        edit: 'data',
        message: () =>
          changed
            ? t('Your last changes in “{title}” were not saved: somebody else changed it meanwhile, and the tile was closed. Look at it again.', { title })
            : t('Your last changes in “{title}” were not saved. {reason}', { title, reason: unshared ? t('The tile is no longer shared with you.') : errorWords(error) }),
      },
    });
  }

  /**
   * Resolves once no change of a tile waits for the hub any more: signing out lets them go first. The
   * moments between let board.update try again on newer data.
   */
  async #changesSent(): Promise<void> {
    if (this.#state.waitingTiles.length === 0) return;
    // That can take as long as the network is away, so the page says what it waits for.
    this.#set({ editNotice: { edit: 'data', message: () => t('Your last changes still wait for the network. This goes on by itself as soon as they are saved.'), tone: 'info' } });
    while (this.#state.waitingTiles.length > 0) await new Promise((resolve) => window.setTimeout(resolve, 100));
  }

  // --- a tile that knows its people ------------------------------------------------------

  /** The path of a tile's people: the user's own tile by its name, someone else's by `@owner/name`. */
  #peoplePath(key: string): string | null {
    const ref = parseWidgetRef(key);
    const owner = ref ? ref.owner : this.#state.board?.user;
    if (!owner || !this.#server) return null;
    return `/api/people/${encodeURIComponent(owner)}/${encodeURIComponent(ref ? ref.name : key)}`;
  }

  ensurePeople(key: string): Promise<PeopleState | null> {
    if (this.#people.has(key)) return Promise.resolve(this.#people.get(key) ?? null);
    return this.#fetchPeople(key);
  }

  async #fetchPeople(key: string): Promise<PeopleState | null> {
    const path = this.#peoplePath(key);
    let people: PeopleState | null = null;
    if (path) {
      try {
        people = await this.#call<PeopleState>('GET', path);
      } catch {
        // Refused (the tile does not know its people, or the user is not one of them), or not reachable.
        people = null;
      }
    }
    this.#people.set(key, people);
    return people;
  }

  /** Asks again, and tells the open frames of the tile. */
  async #reloadPeople(key: string): Promise<void> {
    const listeners = this.#peopleListeners.get(key);
    if (!listeners || listeners.size === 0) {
      this.#people.delete(key);
      return;
    }
    const before = JSON.stringify(this.#people.get(key) ?? null);
    const people = await this.#fetchPeople(key);
    // The frames hear only what changed (and each frame compares again with what it has).
    if (JSON.stringify(people) === before) return;
    for (const listener of [...listeners]) listener({ kind: 'all', people });
  }

  subscribePeople(key: string, listener: (change: PeopleChange) => void): () => void {
    let set = this.#peopleListeners.get(key);
    if (!set) {
      set = new Set();
      this.#peopleListeners.set(key, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  #applyMarks(key: string, markKey: string, marks: TileMark[]): void {
    const people = this.#people.get(key);
    if (people) {
      const next = { ...people.marks };
      if (marks.length > 0) next[markKey] = marks;
      else delete next[markKey];
      this.#people.set(key, { ...people, marks: next });
    }
    for (const listener of [...(this.#peopleListeners.get(key) ?? [])]) listener({ kind: 'key', key: markKey, marks });
  }

  /** The person's own mark, set or cleared, or everyone's under a key (the owner). */
  async mark(key: string, change: MarkChange): Promise<MarkAnswer> {
    const path = this.#peoplePath(key);
    if (!path) throw new HubError(t('This tile does not know its people here.'), 'no_people', 0, true);
    if ('clear' in change && change.keys) {
      const { keys } = await this.#call<{ keys: Record<string, TileMark[]> }>('POST', `${path}/marks/clear`, change.clear === 'all' ? { keys: change.keys, all: true } : { keys: change.keys });
      for (const [one, marks] of Object.entries(keys)) this.#applyMarks(key, one, marks);
      this.#noteMarked(key, change.clear === 'all' ? 'clearedAll' : 'cleared', change.keys.length);
      return { marks: keys[change.key] ?? [], keys };
    }
    const { marks } =
      'clear' in change
        ? await this.#call<{ marks: TileMark[] }>('POST', `${path}/marks/clear`, change.clear === 'all' ? { key: change.key, all: true } : { key: change.key })
        : await this.#call<{ marks: TileMark[] }>('PUT', `${path}/marks`, { key: change.key, value: change.value });
    this.#applyMarks(key, change.key, marks);
    this.#noteMarked(key, 'clear' in change ? (change.clear === 'all' ? 'clearedAll' : 'cleared') : 'set', 1);
    return { marks };
  }

  /** A change a frame made in the user's name, gathered per tile for the notice outside the frames. */
  #noteMarked(key: string, kind: 'set' | 'cleared' | 'clearedAll', n: number): void {
    const title = shownTitle(this.#state.board?.widgets[key]?.manifest) ?? shownTitle(this.#state.shared?.widgets.find((w) => w.ref === key)?.manifest) ?? key;
    const now = Date.now();
    const previous = this.#state.markNotice && now - this.#state.markNotice.at < MARK_NOTICE_GATHER_MS ? this.#state.markNotice.tiles : [];
    const tiles = previous.some((tile) => tile.key === key) ? previous.map((tile) => ({ ...tile })) : [...previous.map((tile) => ({ ...tile })), { key, title, set: 0, cleared: 0, clearedAll: 0 }];
    const tile = tiles.find((one) => one.key === key)!;
    tile[kind] += n;
    this.#set({ markNotice: { at: now, tiles } });
  }

  dismissMarkNotice(): void {
    this.#set({ markNotice: null });
  }

  /** The user clears their own marks of a tile from Settings, several as one change. */
  async clearOwnMarks(owner: string, widget: string, keys: string[]): Promise<void> {
    await this.#call<{ keys: Record<string, TileMark[]> }>('POST', `/api/people/${encodeURIComponent(owner)}/${encodeURIComponent(widget)}/marks/clear`, { keys });
    await this.loadPeopleAnswers();
  }

  /**
   * The user's answer for a tile, from the step before it or from the settings. The board,
   * what others share and the settings' list follow, and the tile's open frames hear its people anew.
   */
  async answerPeople(key: string, answer: PeopleAnswer): Promise<void> {
    const path = this.#peoplePath(key);
    if (!path) return;
    await this.#call<{ answer: PeopleAnswer }>('PUT', `${path}/answer`, { answer });
    await Promise.all([
      this.#reloadPeople(key),
      this.refreshBoard(),
      this.#state.shared ? this.loadShared() : Promise.resolve(),
      this.#state.peopleAnswers ? this.loadPeopleAnswers() : Promise.resolve(),
    ]);
  }

  /** The key of a tile in the settings' list: the user's own by its name, someone else's by reference. */
  peopleKey(owner: string, widget: string): string {
    return owner === this.#state.board?.user ? widget : widgetRef(owner, widget);
  }

  async loadPeopleAnswers(): Promise<void> {
    if (!this.#server) return;
    try {
      this.#set({ peopleAnswers: (await this.#call<PeopleAnswersResponse>('GET', '/api/me/people')).answers });
    } catch {
      // Not reachable: the settings say so by showing nothing new.
    }
  }

  // --- questions about a tile ------------------------------------------------------------

  /** Whom the user may ask about a tile (their own by its name, someone else's by `@owner/name`). */
  async askPeople(key: string): Promise<AskPeopleResponse> {
    const { owner, widget } = this.#askedTile(key);
    return this.#call<AskPeopleResponse>('GET', `/api/asks/${encodeURIComponent(owner)}/${encodeURIComponent(widget)}/people`);
  }

  #askedTile(key: string): { owner: string; widget: string } {
    const ref = parseWidgetRef(key);
    return ref ? { owner: ref.owner, widget: ref.name } : { owner: this.#state.board?.user ?? '', widget: key };
  }

  /** Sends a question; only the button of the page's own window calls this (AskOthers.tsx). */
  async sendAsk(key: string, ask: Omit<AskRequest, 'owner' | 'widget'>): Promise<void> {
    this.#applyAsk(await this.#call<Ask>('POST', '/api/asks', { ...this.#askedTile(key), ...ask } satisfies AskRequest));
  }

  /** The user's answer by its number, from 0; it can be changed until the question is settled. */
  async answerAsk(id: string, answer: number): Promise<void> {
    await this.#askAct(async () => this.#applyAsk(await this.#call<Ask>('PUT', `/api/asks/${encodeURIComponent(id)}/answer`, { answer })));
  }

  /** Sends a prepared question to these of its people; only a button that named them calls this (AskPrepared.tsx). */
  async sendPrepared(id: string, people: readonly string[]): Promise<void> {
    await this.#askAct(async () => this.#applyAsk(await this.#call<Ask>('POST', `/api/asks/prepared/${encodeURIComponent(id)}/send`, { people: [...people] } satisfies PreparedSendRequest)));
  }

  /** The user does not want to ask what was prepared. */
  async dropPrepared(id: string): Promise<void> {
    await this.#askAct(async () => void (await this.#call('DELETE', `/api/asks/prepared/${encodeURIComponent(id)}`)));
  }

  async askAgain(id: string): Promise<void> {
    await this.#askAct(async () => this.#applyAsk(await this.#call<Ask>('POST', `/api/asks/${encodeURIComponent(id)}/again`)));
  }

  async closeAsk(id: string): Promise<void> {
    await this.#askAct(async () => this.#applyAsk(await this.#call<Ask>('POST', `/api/asks/${encodeURIComponent(id)}/close`)));
  }

  async deleteAsk(id: string): Promise<void> {
    await this.#askAct(async () => void (await this.#call('DELETE', `/api/asks/${encodeURIComponent(id)}`)));
  }

  /** No more questions from the tile the question is about, or from whoever asks it. */
  async stopAsks(id: string, from: 'tile' | 'person'): Promise<void> {
    await this.#askAct(async () => void (await this.#call('POST', `/api/asks/${encodeURIComponent(id)}/stop`, { from })));
    if (this.#state.askStops) await this.loadAskStops();
  }

  /** What was done to a question, then the questions and the notices as they are now, also when it was refused: it may have ended meanwhile. */
  async #askAct(act: () => Promise<void>): Promise<void> {
    try {
      await act();
    } finally {
      await Promise.all([this.#load('asks'), this.loadNotices()]);
    }
  }

  /** The question as the hub answered it, in its place, until the list comes again. */
  #applyAsk(ask: Ask): void {
    const { asks, prepared } = this.#state.asks ?? { asks: [], prepared: [] };
    this.#set({ asks: { asks: asks.some((one) => one.id === ask.id) ? asks.map((one) => (one.id === ask.id ? ask : one)) : [ask, ...asks], prepared } });
  }

  async loadAskStops(): Promise<void> {
    if (!this.#server) return;
    try {
      this.#set({ askStops: (await this.#call<AskStopsResponse>('GET', '/api/me/ask-stops')).stops });
    } catch {
      // Not reachable: the settings say so by showing nothing new.
    }
  }

  /** The user may be asked again. */
  async unstopAsks(id: string): Promise<void> {
    this.#set({ askStops: (await this.#call<AskStopsResponse>('DELETE', `/api/me/ask-stops/${encodeURIComponent(id)}`)).stops });
  }

  // --- runtime errors --------------------------------------------------------------------

  /** Forwards a widget's runtime error to the hub, a few per widget at most. */
  reportWidgetError(widget: string, message: string, stack: string): void {
    // Errors of someone else's widget are theirs to see, not this user's agent's.
    if (parseWidgetRef(widget)) return;
    const now = Date.now();
    const recent = (this.#errorReports.get(widget) ?? []).filter((t) => now - t < ERROR_REPORT_WINDOW_MS);
    if (recent.length >= ERROR_REPORTS_PER_WINDOW) return;
    recent.push(now);
    this.#errorReports.set(widget, recent);
    const view = this.#server ? this.#state.board?.view : undefined;
    void fetch('/api/widget-errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(view ? { widget, message, stack, view } : { widget, message, stack }),
    }).catch(() => {});
  }
}
