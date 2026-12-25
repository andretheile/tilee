import type { SharedWidget } from '../../../shell/src/server/api.ts';

// What goes over the wire, as the page has it, and the words and limits it knows.
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type {
  AccountPage as PageResponse,
  AskablePeople as AskPeopleResponse,
  Ask,
  Asks as AsksResponse,
  Audience,
  BehindLink as PublicResponse,
  FinishedLine as NowDoneResponse,
  FitRuleInfo,
  FitRules as FitRulesResponse,
  GivenAway,
  Lists as ListsResponse,
  MyAnswers as PeopleAnswersResponse,
  OtherServers as OtherServersResponse,
  PreparedAsk,
  Routine,
  Routines as RoutinesResponse,
  SharedWidget,
  SharedWidgets as SharedResponse,
  ShareLogEntry,
  ShareProposal,
  Shares as SharesResponse,
  TakenIn,
} from '../../../shell/src/server/api.ts';

/** `GET /api/workspace/shared-with-me` */
export interface WorkspaceSharedResponse {
  widgets: Omit<SharedWidget, 'url'>[];
}
