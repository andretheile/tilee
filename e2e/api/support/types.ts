// What goes over the wire, as the page has it, and the words and limits it knows.
import type { ChatMessage, ChatRun, IntakeReading as Reading, LibraryEntry, MessageTaken, NoticeEntry, NoticesResponse as Notices, PreparedOffer as PreparedOfferView, SharedWidget } from '../../../shell/src/server/api.ts';
import type { NoticeFacts } from '../../../shell/src/shared/types.ts';
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AccountPage as PageResponse,
  AdminAccount,
  AdminAccounts as AdminAccountsResponse,
  AdminProposal,
  AdminProposalFull,
  AdminProposalsResponse as ProposalsResponse,
  AgentInfo,
  Agents as AgentsResponse,
  AllAskedSettings as AskedSettingsResponse,
  AppScope,
  Ask,
  AskablePeople as AskPeopleResponse,
  Asks as AsksResponse,
  AssistantWishes as AssistantWishesResponse,
  Audience,
  BehindLink as PublicResponse,
  ChannelsResponse,
  Chat as ChatResponse,
  ChatMessage,
  ChatRun,
  CodeStarted,
  Connectors as ConnectorsResponse,
  Connects as ConnectsResponse,
  ConnectTold as ConnectEvent,
  ContributionResponse,
  Conversation,
  Database as DbResponse,
  DeviceAllowedResponse,
  FinishedLine as NowDoneResponse,
  FirstVisit as OnboardingResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  GivenAway,
  GivenFileShown as GivenFileRef,
  HandleCheck,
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
  OtherServers as OtherServersResponse,
  PlaybookInfo,
  PlaybooksResponse,
  PreparedAsk,
  Projects as ProjectsResponse,
  ProposalView,
  ProposedResponse,
  PublishSource,
  PushAddresses as PushAddressesResponse,
  PutDataResponse,
  Routine,
  Routines as RoutinesResponse,
  Sealed as EncryptedCode,
  Secrets as SecretsResponse,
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
  TileRun as TileRunResponse,
  TileUpdate,
  Trigger as ScriptWrittenResponse,
  Uploads as UploadsResponse,
  VisitorGalleryResponse,
  WidgetHistoryResponse,
  WorkspaceSetup,
} from '../../../shell/src/server/api.ts';
export type { ChatEvent } from '../../../shell/src/server/chat-event.ts';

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
