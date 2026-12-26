// What goes over the wire, as the page has it, and the words and limits it knows.
import type { ChatMessage, ChatRun, MessageTaken } from '../../../shell/src/server/api.ts';
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AgentInfo,
  Agents as AgentsResponse,
  AllAskedSettings as AskedSettingsResponse,
  AssistantWishes as AssistantWishesResponse,
  Chat as ChatResponse,
  ChatMessage,
  ChatRun,
  Conversation,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  GivenFileShown as GivenFileRef,
  LoginTold as LoginEvent,
  Models as ModelsResponse,
  NoteFactShown,
  NotePage as NotePageResponse,
  NoteReader,
  NotesFromOthers as NotesFromOthersResponse,
  NotesList as NotesListResponse,
  Routine,
  Routines as RoutinesResponse,
  Sealed as EncryptedCode,
  ShownNotes as ShownNotesResponse,
  TileChat,
  TileChats as TileChatsResponse,
  Uploads as UploadsResponse,
} from '../../../shell/src/server/api.ts';
export type { ChatEvent } from '../../../shell/src/server/chat-event.ts';

/** What `POST /api/chat/messages` answers to a message that starts a run, and to a command that the hub answers itself. */
export type PostMessageResponse = Extract<MessageTaken, { run: ChatRun }>;
export type ChatCommandResponse = Extract<MessageTaken, { notice: ChatMessage }>;

/** `POST /api/notes/tile`, which the page does not ask: the id under which the workspace's answer comes as a `trigger` event. */
export interface MemoryTileResponse {
  trigger: string;
}
