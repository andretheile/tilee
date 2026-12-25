import type { NoticeEntry, NoticesResponse as Notices } from '../../../shell/src/server/api.ts';
import type { NoticeFacts } from '../../../shell/src/shared/types.ts';

// What goes over the wire, as the page has it, and the words and limits it knows.
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  ChannelsResponse,
  DeviceAllowedResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  NoticeGroup,
  PlaybookInfo,
  PlaybooksResponse,
  Routine,
  Routines as RoutinesResponse,
  TelegramPairingResponse,
} from '../../../shell/src/server/api.ts';

/** An entry behind the bell with the facts of its kind. */
export type Notice = NoticeEntry & NoticeFacts;
export type NoticesResponse = Omit<Notices, 'notices'> & { notices: Notice[] };
