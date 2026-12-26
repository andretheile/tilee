//! How often sources publish, and how much. It is counted for a day in `publish_log`, and with the account: neither a hub
//! that starts again nor a new source in the place of another begins anew.

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::limits::Wait;
use tilee_kit::{Answer, Everyone, Kit, Refusal, Time};
use tilee_rules::triggers::PublishKind;
use tilee_storage::Text;

use super::source::{self, Source};

const HOUR: Duration = Duration::from_secs(60 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// What the bytes are counted as.
const BYTES: &str = "bytes";

/// The most of everything, as the page says it to the person who makes a source.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PublishLimits")]
pub(super) struct Limits {
    sources_per_account: usize,
    pub widgets_per_source: usize,
    pub sites_per_source: usize,
    /// With what the tiles are to hold. An hour's are a source's, and a day's its account's.
    widgets_per_hour: i64,
    widgets_per_day: i64,
    sites_per_hour: i64,
    sites_per_day: i64,
}

pub(super) const LIMITS: Limits =
    Limits { sources_per_account: source::MOST, widgets_per_source: 20, sites_per_source: 5, widgets_per_hour: 30, widgets_per_day: 200, sites_per_hour: 6, sites_per_day: 30 };

/// Counts that the source publishes once more, or refuses it.
pub(super) fn count(everyone: &Everyone<'_>, source: &Source, kind: PublishKind) -> Answer<()> {
    let now = everyone.now();
    everyone.db().prepare_cached("DELETE FROM publish_log WHERE at <= ?")?.execute([Text(now - DAY)])?;
    let (an_hour, a_day, what) = match kind {
        PublishKind::Tile => (LIMITS.widgets_per_hour, LIMITS.widgets_per_day, "widgets and their data"),
        PublishKind::Site => (LIMITS.sites_per_hour, LIMITS.sites_per_day, "sites"),
    };
    for (whose, id, window, most) in [("source_id", &source.id, HOUR, an_hour), ("user_id", &source.account, DAY, a_day)] {
        // There is room again when the one so many before the next is as old as that.
        let mut last = everyone.db().prepare_cached(&format!("SELECT at FROM publish_log WHERE {whose} = ? AND kind = ? AND at > ? ORDER BY at DESC LIMIT 1 OFFSET ?"))?;
        let last: Option<Text> = last.query_one(params![id, kind.as_str(), Text(now - window), most - 1], |row| row.get(0)).optional()?;
        if let Some(Text(at)) = last {
            let message = format!("at most {an_hour} publishes of {what} an hour for a source and {a_day} a day for an account; try again later (Retry-After)");
            return Err(full("too_many_publishes", message).retry_after(at_least_a_second(at + window, now)));
        }
    }
    add(everyone, source, kind.as_str(), 0)
}

fn add(everyone: &Everyone<'_>, source: &Source, kind: &str, bytes: i64) -> Answer<()> {
    let mut add = everyone.db().prepare_cached("INSERT INTO publish_log (user_id, source_id, kind, at, bytes) VALUES (?, ?, ?, ?, ?)")?;
    add.execute(params![source.account, source.id, kind, Text(everyone.now()), bytes])?;
    Ok(())
}

/// The bytes of a body, counted for its account's day as they come. All that may come are counted before the first does, so
/// that two at once never have the same room, and what did not come in the end is taken off when this is dropped.
pub(super) struct Counted {
    kit: Arc<Kit>,
    /// Where it stands in the log.
    row: i64,
    came: i64,
    /// What a day takes in, and what of it others have.
    a_day: i64,
    others: i64,
}

impl Counted {
    /// For a body of at most `most` bytes. `a_day`: what an account takes in of all its sources.
    pub fn begin(kit: &Arc<Kit>, everyone: &Everyone<'_>, source: &Source, most: i64, a_day: i64) -> Answer<Self> {
        let now = everyone.now();
        let mut today = everyone.db().prepare_cached("SELECT at, bytes FROM publish_log WHERE user_id = ? AND kind = ? AND at > ? ORDER BY at DESC")?;
        let mut today = today.query(params![source.account, BYTES, Text(now - DAY)])?;
        let mut others = 0;
        while let Some(row) = today.next()? {
            others += row.get::<_, i64>(1)?;
            // From the newest on: there is room when the one that fills the day is gone.
            if others >= a_day {
                return Err(day_full(a_day).retry_after(at_least_a_second(row.get::<_, Text>(0)?.0 + DAY, now)));
            }
        }
        add(everyone, source, BYTES, most)?;
        Ok(Self { kit: Arc::clone(kit), row: everyone.db().last_insert_rowid(), came: 0, a_day, others })
    }

    /// This came.
    pub fn add(&mut self, part: &[u8]) -> Answer<()> {
        self.came += part.len() as i64;
        if self.others + self.came > self.a_day { Err(day_full(self.a_day)) } else { Ok(()) }
    }
}

impl Drop for Counted {
    fn drop(&mut self) {
        let (row, came) = (self.row, self.came);
        // It is in its place among the changes at once, before whatever the source sends next. When the hub ends before
        // that, more is counted than came.
        drop(self.kit.change_all(move |everyone| {
            everyone.db().prepare_cached("UPDATE publish_log SET bytes = ? WHERE rowid = ?")?.execute(params![came, row])?;
            Ok(())
        }));
    }
}

fn day_full(a_day: i64) -> Refusal {
    full("day_full", format!("an account takes at most {} MB a day of published widgets and sites together; try again later", a_day / (1024 * 1024)))
}

fn full(code: &str, message: String) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, code, message)
}

fn at_least_a_second(then: Time, now: Time) -> Wait {
    let Wait(left) = Wait::until(then, now);
    Wait(left.max(Duration::from_secs(1)))
}
