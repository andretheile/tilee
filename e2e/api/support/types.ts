import type { NoticeEntry, NoticesResponse as Notices, SharedWidget } from '../../../shell/src/server/api.ts';
import type { NoticeFacts } from '../../../shell/src/shared/types.ts';

// What goes over the wire, as the page has it, and the words and limits it knows.
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AgentInfo,
  Agents as AgentsResponse,
  AccountPage as PageResponse,
  Ask,
  AskablePeople as AskPeopleResponse,
  Asks as AsksResponse,
  AssistantWishes as AssistantWishesResponse,
  Audience,
  BehindLink as PublicResponse,
  ChannelsResponse,
  DeviceAllowedResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  LoginTold as LoginEvent,
  Models as ModelsResponse,
  GivenAway,
  Lists as ListsResponse,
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
} from '../../../shell/src/server/api.ts';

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
