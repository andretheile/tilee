import type { NoticeEntry, NoticesResponse as Notices } from '../../../shell/src/server/api.ts';
import type { NoticeFacts } from '../../../shell/src/shared/types.ts';

// What goes over the wire, as the page has it, and the words and limits it knows.
import type { LibraryEntry, PreparedOffer as PreparedOfferView } from '../../../shell/src/server/api.ts';

export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AdminProposal,
  AdminProposalFull,
  AdminProposalsResponse as ProposalsResponse,
  AssistantWishes as AssistantWishesResponse,
  ChannelsResponse,
  Connectors as ConnectorsResponse,
  Connects as ConnectsResponse,
  ConnectTold as ConnectEvent,
  ContributionResponse,
  Database as DbResponse,
  DeviceAllowedResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  Jobs as JobsResponse,
  LibraryEntry,
  LibraryEntryFull,
  MadeSource as MadeSourceResponse,
  MailboxAnswer,
  MailboxStands as MailboxResponse,
  NoteFactShown,
  NotePage as NotePageResponse,
  NoteReader,
  NotesFromOthers as NotesFromOthersResponse,
  NotesList as NotesListResponse,
  NoticeGroup,
  PlaybookInfo,
  PlaybooksResponse,
  Projects as ProjectsResponse,
  ProposalView,
  PublishSource,
  PushAddresses as PushAddressesResponse,
  Routine,
  Routines as RoutinesResponse,
  Secrets as SecretsResponse,
  ShownNotes as ShownNotesResponse,
  SourcePublish,
  Sources as SourcesResponse,
  TelegramPairingResponse,
  TileRun as TileRunResponse,
  TileUpdate,
  Trigger as ScriptWrittenResponse,
  VisitorGalleryResponse,
} from '../../../shell/src/server/api.ts';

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
