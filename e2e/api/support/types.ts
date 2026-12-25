// What goes over the wire, as the page has it, and the words and limits it knows.
export * from '../../../shell/src/shared/types.ts';
// Of what the hub writes itself (`pnpm api:types`), under the names it has here.
export type { FinishedLine as NowDoneResponse, FitRuleInfo, FitRules as FitRulesResponse, Routine, Routines as RoutinesResponse } from '../../../shell/src/server/api.ts';
