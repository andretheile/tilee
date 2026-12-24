// The bounds that several scenarios share, each from a rule of the hub's or of its runner's.

/**
 * A runner whose trigger stream ended connects again after a wait that grows from 1 to 30 seconds (its own
 * backoff); a page whose stream ended waits as the hub's last `retry:` line said, 2 seconds and 25 ms more for
 * each stream that was open (COME_BACK, COME_BACK_EACH in crates/kit/src/live.rs). So with up to a thousand pages
 * everyone is back within 30 seconds of the hub's first answer.
 */
export const RECONNECT_S = 30;

/**
 * A run that hears nothing from its workspace for 5 minutes is given up (SILENT in crates/chat/src/lib.rs),
 * found by a round every 15 seconds; 15 seconds more for the page to hear of it.
 */
export const RUN_END_S = 5 * 60 + 15 + 15;

/**
 * The hub has given way when 1 of 100 questions that need nothing (load/watch.mjs) waits this long: a tenth of a
 * second that comes on top of everything else, for everybody.
 */
export const WAIT_P99_MS = 100;

/** One wait that is longer than this is felt: what the hub itself calls slow (SLOW in crates/hub/src/monitoring.rs). */
export const WAIT_LONGEST_MS = 250;

/**
 * Others' requests stay within the bound of the baseline when their 99th of 100 is at most three
 * times the baseline's, or 50 ms above it, whichever is more: one machine's noise doubles a fast
 * request's 99th from one minute to the next; harm to others shows as several times that.
 */
export const BASELINE_FACTOR = 3;
export const BASELINE_FLOOR_MS = 50;
