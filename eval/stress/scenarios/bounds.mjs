// The bounds that several scenarios share, each from a rule of the hub's or of its runner's.

/**
 * A runner whose trigger stream ended connects again after a wait that grows from 1 to 30 seconds
 * (runner/src/hub.ts, the trigger stream's backoff); a page's stream opens again 2 seconds after it
 * ended (the `retry: 2000` the hub sends first, hub/src/sse.ts). So everyone is back within 30
 * seconds of the hub's first answer.
 */
export const RECONNECT_S = 30;

/**
 * A run that hears nothing from its workspace for 5 minutes is given up (RUN_STALE_MS in
 * hub/src/chat.ts), found by a sweep every 15 seconds (SWEEP_MS); 15 seconds more for the page to
 * hear of it.
 */
export const RUN_END_S = 5 * 60 + 15 + 15;

/**
 * The main loop's 99th of 100 above which the load benchmark calls the hub given way (its ramp,
 * eval/load/run.mjs): a tenth of a second that every request waits. The hub's own mark, SLOW_PAUSE_MS
 * in hub/src/load.ts (200 ms), is for a minute's longest pause, not for its 99th.
 */
export const LOOP_P99_MS = 100;

/**
 * Others' requests stay within the bound of the baseline when their 99th of 100 is at most three
 * times the baseline's, or 50 ms above it, whichever is more: one machine's noise doubles a fast
 * request's 99th from one minute to the next; harm to others shows as several times that.
 */
export const BASELINE_FACTOR = 3;
export const BASELINE_FLOOR_MS = 50;
