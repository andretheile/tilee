import type { NoticeEntry, NoticesResponse as Notices, SharedWidget } from '../../../shell/src/server/api.ts';
import type { NoticeFacts } from '../../../shell/src/shared/types.ts';

// What goes over the wire, as the page has it, and the words and limits it knows.
import type { ChatMessage, ChatRun, MessageTaken } from '../../../shell/src/server/api.ts';
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AgentInfo,
  Agents as AgentsResponse,
  AccountPage as PageResponse,
  AllAskedSettings as AskedSettingsResponse,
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
  Conversation,
  DeviceAllowedResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  GivenAway,
  GivenFileShown as GivenFileRef,
  Lists as ListsResponse,
  LoginTold as LoginEvent,
  Models as ModelsResponse,
  MyAnswers as PeopleAnswersResponse,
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
  Routine,
  Routines as RoutinesResponse,
  Sealed as EncryptedCode,
  SharedWidget,
  SharedWidgets as SharedResponse,
  ShareLogEntry,
  ShareProposal,
  Shares as SharesResponse,
  ShownNotes as ShownNotesResponse,
  TakenIn,
  TelegramPairingResponse,
  TileChat,
  TileChats as TileChatsResponse,
  Uploads as UploadsResponse,
} from '../../../shell/src/server/api.ts';
export type { ChatEvent } from '../../../shell/src/server/chat-event.ts';

/** What `POST /api/chat/messages` answers to a message that starts a run, and to a command that the hub answers itself. */
export type PostMessageResponse = Extract<MessageTaken, { run: ChatRun }>;
export type ChatCommandResponse = Extract<MessageTaken, { notice: ChatMessage }>;

/** `GET /api/workspace/shared-with-me` */
export interface WorkspaceSharedResponse {
  widgets: Omit<SharedWidget, 'url'>[];
}

/** An entry behind the bell with the facts of its kind. */
export type Notice = NoticeEntry & NoticeFacts;
export type NoticesResponse = Omit<Notices, 'notices'> & { notices: Notice[] };

/** `POST /api/notes/tile`, which the page does not ask: the id under which the workspace's answer comes as a `trigger` event. */
export interface MemoryTileResponse {
  trigger: string;
}
