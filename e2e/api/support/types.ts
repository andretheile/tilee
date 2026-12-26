// What goes over the wire, as the page has it, and the words and limits it knows.
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AgentInfo,
  Agents as AgentsResponse,
  AssistantWishes as AssistantWishesResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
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
} from '../../../shell/src/server/api.ts';

/** `POST /api/notes/tile`, which the page does not ask: the id under which the workspace's answer comes as a `trigger` event. */
export interface MemoryTileResponse {
  trigger: string;
}
