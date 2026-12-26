// What goes over the wire, as the page has it, and the words and limits it knows.
import type { ArrangedShown, ChatMessage, ChatRun, IntakeReading as Reading, LibraryEntry, MessageTaken, NoticeEntry, NoticesResponse as Notices, NowActor, NowLine, NowNote, PreparedOffer as PreparedOfferView, SharedWidget } from '../../../shell/src/server/api.ts';
import type { NoticeFacts } from '../../../shell/src/page/notices/facts.ts';
import { AGENT_NAMES } from '../../../shell/src/rules/agent-words.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AccountPage as PageResponse,
  AdminAccount,
  AdminAccounts as AdminAccountsResponse,
  AdminProposal,
  AdminProposalFull,
  AdminProposalsResponse as ProposalsResponse,
  AgentInfo,
  AgentName,
  Agents as AgentsResponse,
  AllAskedSettings as AskedSettingsResponse,
  AppScope,
  Ask,
  AskablePeople as AskPeopleResponse,
  Asks as AsksResponse,
  AssetsResponse,
  AssistantWishes as AssistantWishesResponse,
  Audience,
  BehindLink as PublicResponse,
  BoardResponse,
  BoardView,
  ChannelName,
  ChannelsResponse,
  Chat as ChatResponse,
  ChatMessage,
  ChatRun,
  CheckResponse,
  CodeStarted,
  Connectors as ConnectorsResponse,
  Connects as ConnectsResponse,
  ConnectTold as ConnectEvent,
  ContributionResponse,
  Conversation,
  Database as DbResponse,
  DeviceAllowedResponse,
  EarlierContentsResponse,
  FinishedLine as NowDoneResponse,
  FirstVisit as OnboardingResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  GivenAway,
  GivenFileShown as GivenFileRef,
  HandleCheck,
  HistoryResponse,
  Invitation,
  Jobs as JobsResponse,
  LibraryEntry,
  LibraryEntryFull,
  Lists as ListsResponse,
  LoginTold as LoginEvent,
  MadeSource as MadeSourceResponse,
  MailboxAnswer,
  MailboxStands as MailboxResponse,
  Me as MeResponse,
  Models as ModelsResponse,
  MyAnswers as PeopleAnswersResponse,
  NewAccounts as NewAccountsResponse,
  NewInvitation as NewInvitationResponse,
  NoteFactShown,
  NotePage as NotePageResponse,
  NoteReader,
  NotesFromOthers as NotesFromOthersResponse,
  NotesList as NotesListResponse,
  NoticeGroup,
  NowLine,
  OtherServers as OtherServersResponse,
  PeopleState,
  PinnedFolder,
  PinnedTile,
  PlaybookInfo,
  PlaybooksResponse,
  PreparedAsk,
  Problem,
  Projects as ProjectsResponse,
  ProposalView,
  ProposedContents,
  ProposedResponse,
  PublishSource,
  PushAddresses as PushAddressesResponse,
  PutDataResponse,
  RefreshStatus,
  Routine,
  Routines as RoutinesResponse,
  Sealed as EncryptedCode,
  Secrets as SecretsResponse,
  ShareAccess,
  SharedWidget,
  SharedWidgets as SharedResponse,
  ShareLogEntry,
  ShareProposal,
  Shares as SharesResponse,
  ShownNotes as ShownNotesResponse,
  SigninOptions,
  SourcePublish,
  Sources as SourcesResponse,
  TakenIn,
  TelegramPairingResponse,
  TileChat,
  TileChats as TileChatsResponse,
  TileMark,
  TileNews,
  TileRun as TileRunResponse,
  TileUpdate,
  Trigger as ScriptWrittenResponse,
  Uploads as UploadsResponse,
  VisitorGalleryResponse,
  WidgetHistoryResponse,
  WidgetInfo,
  WorkspaceSetup,
  WorkspaceStatus,
} from '../../../shell/src/server/api.ts';
export type { ChatEvent } from '../../../shell/src/server/chat-event.ts';
export type { NoticeKind } from '../../../shell/src/page/notices/facts.ts';
// The words and limits that the page knows too.
export { GALLERY_PROJECT_PURPOSE_MAX, GALLERY_PROPOSAL_CONSENT_VERSION, LIBRARY_CONSENT_VERSION } from '../../../shell/src/gallery/rules.ts';
export { runAgentLabel } from '../../../shell/src/rules/agent-words.ts';
export { manifestConnect, manifestStep, manifestTitle } from '../../../shell/src/rules/manifest-words.ts';
export { dueRank, type NowLineInput } from '../../../shell/src/rules/now-lines.ts';
export { APP_PROPOSED } from '../../../shell/src/rules/routines.ts';
export { MAX_SECRETS, SECRET_RESERVED_NAMES, SECRET_RESERVED_PREFIXES } from '../../../shell/src/rules/secret-names.ts';
export { GALLERY_PROPOSAL_CONSENT_TEXT, INTERNET_LEVEL_TEXT } from '../../support/hub-says.ts';

/** What `POST /api/chat/messages` answers to a message that starts a run, and to a command that the hub answers itself. */
export type PostMessageResponse = Extract<MessageTaken, { run: ChatRun }>;
export type ChatCommandResponse = Extract<MessageTaken, { notice: ChatMessage }>;

/** `GET /api/workspace/shared-with-me` */
export interface WorkspaceSharedResponse {
  widgets: Omit<SharedWidget, 'url'>[];
}

/** How it goes with a file that a tile reads, with what any of its states says. */
export type IntakeReading = Pick<Reading, 'id' | 'tile' | 'name' | 'state'> & { proposal?: number; said?: string };

/** To the session of its person a copy says where its preview is. */
export type PreparedOffer = PreparedOfferView & { preview: string };

/** An entry behind the bell with the facts of its kind. */
export type Notice = NoticeEntry & NoticeFacts;
export type NoticesResponse = Omit<Notices, 'notices'> & { notices: Notice[] };

/** `POST /api/notes/tile`, which the page does not ask: the id under which the workspace's answer comes as a `trigger` event. */
export interface MemoryTileResponse {
  trigger: string;
}

/** `POST /api/widgets/search`, which an agent asks: the person's own tiles and the gallery's entries that fit. */
export interface SearchResponse {
  by: 'meaning' | 'words';
  matches: (
    | { kind: 'own'; widget: string; title: string; description: string; score: number | null }
    | { kind: 'entry'; entry: LibraryEntry; score: number | null }
  )[];
}

/** The most orders the arranging routine may send for one person in a day. */
export const ARRANGE_WRITES_PER_DAY = 6;

/** A tile's or folder's state in the summary of the board that the arranging run reads, as far as the hub knows it. */
interface ArrangeTileState {
  /** Data is stored for it (a folder: for one of its own tiles at least); left out for a shared tile, whose data is another person's. */
  data?: boolean;
  /** Its refresh script's last run: ok or failed, and when; left out without a refresh script or for a shared tile. */
  refresh?: { ok: boolean | null; at: string | null };
  /** A step of its set-up is not done. */
  setupWaits?: true;
}

/**
 * One top-level entry of the board in the summary (`GET /api/workspace/arrange`): its key (`<tile>`,
 * `@owner/name`, `folder:<key>`), its title and the start of its description, its size, for a
 * folder the titles of its tiles, what the hub knows of its state, its entry and lines in Today (the
 * tile's own text, a shared tile's marked with its owner), and the person's `collapsed` choice.
 * Never a tile's data.
 */
interface ArrangeEntry extends ArrangeTileState {
  key: string;
  title: string;
  description?: string;
  size: { w: number; h: number };
  /** A shared tile: its owner's name. */
  owner?: string;
  /** A folder: its tiles' titles, in the order a person reads them. */
  tiles?: string[];
  /** It waits for the person (a set-up that waits, a failed refresh): the hub puts it first. */
  waits: boolean;
  /** Its entry in Today, with who set it. */
  today?: { reason: string; until: string; by: NowActor };
  /** Its lines in Today that are not hidden, a shared tile's with its owner's name (as `bin/board now` has them). */
  lines?: { text: string; from?: string; until: string; owner?: string }[];
  /** The person's choice: true collapsed, false opened; left out when it follows its page. */
  collapsed?: boolean;
}

/** `GET /api/workspace/arrange`, which the workspace asks: the summary of the person's board for the arranging run. */
export interface ArrangeSummary {
  /** Today's date in the account's time zone, and that zone. */
  today: string;
  timezone: string;
  /** Every top-level entry, in the person's own order (`phoneOrder`). */
  entries: ArrangeEntry[];
  /** Today's order, if one was sent. */
  arranged: ArrangedShown | null;
  /** How many more orders may be sent today. */
  writesLeft: number;
}

/** `PUT /api/workspace/runs/:run/arrange`: the order stored, and the entries that wait for the person, put first whatever was sent. */
export interface ArrangeResponse {
  arranged: ArrangedShown;
  movedFirst: string[];
  writesLeft: number;
}

/** One entry of `GET /api/now`. */
export interface NowItem {
  widget: string;
  /** Empty when there is none. */
  reason: string;
  until: string;
  by: NowActor;
  /** When the entry was set. */
  at: string;
}

/** The answer to `PUT /api/now` and `DELETE /api/now/:widget`; `GET /api/now` adds the lines (NowRead). */
export interface NowResponse {
  entries: NowItem[];
}

/** `GET /api/now`: the placed entries, and the lines of the tiles on the board as the person sees them in Today. */
export interface NowRead extends NowResponse {
  /** The assistant's note at the top, or null. */
  note: NowNote | null;
  /** A shared tile's line carries its owner's name. */
  lines: Array<NowLine & { owner?: string }>;
}

/** A P-256 public key as a JWK, and nothing else. */
export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/** The refusal's sentence for a name that is not an agent's: 'agents are "claude", "codex", … and "opencode"'. */
export const AGENT_NAMES_TEXT = `agents are ${AGENT_NAMES.slice(0, -1)
  .map((name) => `"${name}"`)
  .join(', ')} and "${AGENT_NAMES.at(-1)}"`;
