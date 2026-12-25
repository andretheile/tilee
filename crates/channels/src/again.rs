//! When something that did not go out is tried again, on any way that has a queue in a table.

use tilee_kit::Time;

/// How long after it was asked for something is tried, each time.
const TRIES: [i64; 4] = [0, 10_000, 60_000, 5 * 60_000];
/// How long after it was asked for something is of no use any more.
pub const LATE: i64 = 60 * 60_000;

/// When the next try is, after the one with this number, from 0, failed. `None` when that was the last.
pub(crate) fn next_try(asked_at: Time, failed: i64) -> Option<i64> {
    TRIES.get(failed as usize + 1).map(|after| asked_at.0 + after)
}
