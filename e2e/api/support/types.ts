// What goes over the wire, as the page has it, and the words and limits it knows.
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AssistantWishes as AssistantWishesResponse,
  Connectors as ConnectorsResponse,
  Connects as ConnectsResponse,
  ConnectTold as ConnectEvent,
  Database as DbResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  Jobs as JobsResponse,
  MadeSource as MadeSourceResponse,
  MailboxAnswer,
  MailboxStands as MailboxResponse,
  NoteFactShown,
  NotePage as NotePageResponse,
  NoteReader,
  NotesFromOthers as NotesFromOthersResponse,
  NotesList as NotesListResponse,
  Projects as ProjectsResponse,
  PublishSource,
  PushAddresses as PushAddressesResponse,
  Routine,
  Routines as RoutinesResponse,
  Secrets as SecretsResponse,
  ShownNotes as ShownNotesResponse,
  SourcePublish,
  Sources as SourcesResponse,
  TileRun as TileRunResponse,
  Trigger as ScriptWrittenResponse,
} from '../../../shell/src/server/api.ts';

/** `POST /api/notes/tile`, which the page does not ask: the id under which the workspace's answer comes as a `trigger` event. */
export interface MemoryTileResponse {
  trigger: string;
}
