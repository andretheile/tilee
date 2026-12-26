// What a routine may be set to, and how often one runs.

/** The last day that every month has. */
export const ROUTINE_DAY_MAX = 28;

/** The most times a day one daily routine has: a quarter of the account's daily limit of routine runs (48). */
export const ROUTINE_TIMES_MAX = 12;

/** How long a routine that came due waits for its turn behind another routine's run before it is skipped. */
export const ROUTINE_WAIT_MINUTES = 30;

/** The runs a day that a routine's widget may ask for, by default and at most. */
export const EVENT_RUNS_DEFAULT = 6;
export const EVENT_RUNS_MAX = 24;
/** At least this long between two runs that a widget asked for (from the end of the last one). */
export const EVENT_GAP_MINUTES = 10;

/** What stands in `proposedRun` of a routine an app proposed. */
export const APP_PROPOSED = 'app';
