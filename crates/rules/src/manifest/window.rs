//! Hours of the day in which a tile's refresh script runs every few minutes, for something that arrives once a day at a
//! minute nobody knows.
//!
//! They are times on the wall in the account's time zone, on one day. The workspace is awake through them, so they are
//! bounded: 5 to 15 minutes from one run to the next (with more, a wake for each run costs less), 6 hours for one window, 8
//! hours of the day for all windows of a workspace. The script ends the window for the day when what it waited for came.

use std::fmt;
use std::ops::Range;

use jiff::civil::Time;
use schemars::JsonSchema;
use serde::{Serialize, Serializer, ser::SerializeStruct};
use serde_json::Value;

use crate::clock::{Zone, time_of_day};
use crate::json;
use crate::text::first_units;

const LONGEST: i16 = 6 * 60;
const WORKSPACE: usize = 8 * 60;
const EXAMPLE: &str = r#"{ "from": "05:00", "until": "10:00", "every": "5m" }"#;

/// `refresh.window` of a widget.json.
#[derive(Clone, Copy, Debug, PartialEq, Eq, JsonSchema)]
#[schemars(rename = "RefreshWindow")]
pub struct Window {
    /// `05:00`
    #[schemars(with = "String")]
    from: Time,
    #[schemars(with = "String")]
    until: Time,
    /// Minutes from one run to the next, written `5m`.
    #[schemars(with = "String")]
    every: u8,
}

impl Window {
    /// Its hours on the day of `at`, when it is open then: they have begun, are not over, and were not ended since.
    pub fn open(&self, at: i64, zone: &Zone, ended: Option<i64>) -> Option<Range<i64>> {
        let day = zone.day(at);
        let hours = zone.moment(day.to_datetime(self.from))..zone.moment(day.to_datetime(self.until));
        (hours.contains(&at) && !ended.is_some_and(|ended| ended >= hours.start)).then_some(hours)
    }

    /// When it opens next after a moment.
    pub fn next(&self, after: i64, zone: &Zone) -> i64 {
        zone.next_daily(after, self.from, &[])
    }

    /// When a script that began at `last` runs next: in the open window after its few minutes, otherwise after `every`,
    /// and never later than the window opens.
    pub(super) fn next_run(&self, last: i64, every: i64, zone: &Zone, ended: Option<i64>) -> i64 {
        let soon = last + i64::from(self.every) * 60_000;
        if self.open(last, zone, ended).is_some_and(|hours| soon < hours.end) { soon } else { last.saturating_add(every).min(self.next(last, zone)) }
    }

    /// The window that a widget.json gives; `refresh` is how often the script runs outside of it, in milliseconds.
    pub(super) fn read(value: &Value, refresh: i64) -> Result<Self, String> {
        let object = value
            .as_object()
            .ok_or_else(|| format!("\"refresh.window\" is {EXAMPLE}: the hours of the day, in the account's time zone, in which the script runs every few minutes"))?;
        if let Some((key, _)) = json::entries(object).find(|(key, _)| !["from", "until", "every"].contains(&key.as_str())) {
            let key = first_units(key, 40);
            return Err(format!("\"refresh.window\" has only \"from\", \"until\" and \"every\", such as {EXAMPLE}: remove \"{key}\""));
        }
        let time = |key: &str, example: &str| {
            let time = object.get(key).and_then(Value::as_str).and_then(time_of_day);
            time.ok_or_else(|| format!("\"refresh.window.{key}\" is a time of day in 24 hours, such as \"{example}\""))
        };
        let (from, until) = (time("from", "05:00")?, time("until", "10:00")?);
        let long = minute(until) - minute(from);
        if long <= 0 {
            return Err(
                "\"refresh.window.until\" is later than \"from\" on the same day, such as \"from\": \"05:00\", \"until\": \"10:00\": a window does not run past midnight".into()
            );
        }
        if long > LONGEST {
            return Err(format!(
                "\"refresh.window\" is {} long; a window is at most 6 hours, since the workspace stays awake through it: choose the hours in which what the script waits for comes",
                hours(long.unsigned_abs().into())
            ));
        }
        let every = object.get("every").and_then(Value::as_str).and_then(|every| (5..=15).find(|minutes| every == format!("{minutes}m")));
        let every = every.ok_or(
            "\"refresh.window.every\" is a number of minutes from \"5m\" to \"15m\", such as \"5m\"; for a script that runs less often, leave the window out and use \"every\" (with \"whileAsleep\": true if it must run while the workspace sleeps)",
        )?;
        if refresh <= i64::from(every) * 60_000 {
            return Err(
                "\"refresh.window.every\" is shorter than \"refresh.every\", which holds outside the window, such as \"every\": \"6h\" with a window \"every\": \"5m\"".into()
            );
        }
        Ok(Self { from, until, every })
    }
}

/// The windows of one workspace that are not used, by their tiles, each with the reason: together they cover at most 8 hours
/// of the day, counted in the order of the tiles' names.
pub fn windows_over_limit<'a>(windows: impl IntoIterator<Item = (&'a str, &'a Window)>) -> Vec<(&'a str, String)> {
    let mut windows: Vec<_> = windows.into_iter().collect();
    windows.sort_unstable_by_key(|(tile, _)| *tile);
    let mut covered = [false; 24 * 60];
    let mut used = Vec::new();
    let mut over = Vec::new();
    for (tile, window) in windows {
        let mut with = covered;
        with[minute(window.from) as usize..minute(window.until) as usize].fill(true);
        let count = |minutes: &[bool]| minutes.iter().filter(|covered| **covered).count();
        if count(&with) > WORKSPACE {
            let why = format!(
                "its \"refresh.window\" is not used: the refresh windows of a workspace cover at most 8 hours of the day together, and those of {} cover {}; shorten a window, let windows overlap, or leave one out",
                used.join(", "),
                hours(count(&covered))
            );
            over.push((tile, why));
        } else {
            covered = with;
            used.push(format!("\"{tile}\""));
        }
    }
    over
}

fn minute(time: Time) -> i16 {
    i16::from(time.hour()) * 60 + i16::from(time.minute())
}

fn hours(minutes: usize) -> String {
    let rest = if minutes.is_multiple_of(60) { String::new() } else { format!(":{:02}", minutes % 60) };
    format!("{}{rest} hours", minutes / 60)
}

/// A time of day as the file has it.
fn shown(time: Time) -> String {
    format!("{:02}:{:02}", time.hour(), time.minute())
}

/// `from 05:00 to 10:00`
impl fmt::Display for Window {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "from {} to {}", shown(self.from), shown(self.until))
    }
}

impl Serialize for Window {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut window = serializer.serialize_struct("Window", 3)?;
        window.serialize_field("from", &shown(self.from))?;
        window.serialize_field("until", &shown(self.until))?;
        window.serialize_field("every", &format!("{}m", self.every))?;
        window.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MINUTE: i64 = 60_000;
    const SIX_HOURS: i64 = 360 * MINUTE;

    fn at(utc: &str) -> i64 {
        utc.parse::<jiff::Timestamp>().unwrap().as_millisecond()
    }

    fn window(from: &str, until: &str) -> Window {
        Window::read(&json!({ "from": from, "until": until, "every": "5m" }), SIX_HOURS).unwrap()
    }

    #[test]
    fn a_window_that_is_not_right_says_what_to_write() {
        for (from, until, every) in [("05:00", "10:00", "5m"), ("00:00", "06:00", "15m")] {
            let raw = json!({ "from": from, "until": until, "every": every });
            assert_eq!(json!(Window::read(&raw, SIX_HOURS).unwrap()), raw);
        }
        let wrong = [
            (json!("05:00-10:00"), "\"refresh.window\" is { \"from\": \"05:00\", \"until\": \"10:00\", \"every\": \"5m\" }"),
            (json!({ "from": "05:00", "until": "10:00", "every": "5m", "days": ["mon"] }), "remove \"days\""),
            (json!({ "from": "5:00", "until": "10:00", "every": "5m" }), "\"refresh.window.from\" is a time of day in 24 hours, such as \"05:00\""),
            (json!({ "from": "05:00", "until": "24:00", "every": "5m" }), "\"refresh.window.until\" is a time of day"),
            (json!({ "from": "22:00", "until": "02:00", "every": "5m" }), "a window does not run past midnight"),
            (json!({ "from": "05:00", "until": "05:00", "every": "5m" }), "later than \"from\""),
            (json!({ "from": "04:00", "until": "10:30", "every": "5m" }), "\"refresh.window\" is 6:30 hours long; a window is at most 6 hours"),
        ];
        for (raw, says) in wrong {
            let why = Window::read(&raw, SIX_HOURS).unwrap_err();
            assert!(why.contains(says), "{why}");
        }
        for every in [json!("4m"), json!("16m"), json!("05m"), json!("1h"), json!("300s"), json!(5)] {
            let why = Window::read(&json!({ "from": "05:00", "until": "10:00", "every": every }), SIX_HOURS).unwrap_err();
            assert!(why.contains("from \"5m\" to \"15m\""), "{why}");
        }
        assert!(Window::read(&json!({ "from": "05:00", "until": "10:00", "every": "15m" }), 15 * MINUTE).unwrap_err().contains("shorter than \"refresh.every\""));
    }

    #[test]
    fn a_window_has_its_hours_also_on_the_day_the_clocks_change() {
        let berlin = Zone::named("Europe/Berlin").unwrap();
        let days = [
            ("05:00", "10:00", "2026-12-14T04:00:00Z", "2026-12-14T09:00:00Z"),
            ("05:00", "10:00", "2026-07-14T03:00:00Z", "2026-07-14T08:00:00Z"),
            // 02:00 becomes 03:00, and an hour that is not there is the one after it.
            ("01:00", "04:00", "2026-03-29T00:00:00Z", "2026-03-29T02:00:00Z"),
            ("02:00", "02:30", "2026-03-29T01:00:00Z", "2026-03-29T01:30:00Z"),
            // 03:00 becomes 02:00, and an hour that comes twice begins with its first.
            ("02:00", "03:00", "2026-10-25T00:00:00Z", "2026-10-25T02:00:00Z"),
        ];
        for (from, until, start, end) in days {
            let hours = Some(at(start)..at(end));
            let window = window(from, until);
            assert_eq!([at(start) - 1, at(start), at(end) - 1, at(end)].map(|at| window.open(at, &berlin, None)), [None, hours.clone(), hours, None], "{start}");
        }
    }

    #[test]
    fn a_script_runs_every_few_minutes_until_it_ends_its_window_for_the_day() {
        let berlin = Zone::named("Europe/Berlin").unwrap();
        let night = window("05:00", "10:00");
        let ended = Some(at("2026-12-14T05:40:00Z"));
        assert_eq!(night.open(at("2026-12-14T06:00:00Z"), &berlin, ended), None);
        assert!(night.open(at("2026-12-15T04:00:00Z"), &berlin, ended).is_some());
        let runs = [
            // Before the window, its opening; in it, a few minutes later; after the last run in it, its own time.
            ("2026-12-14T01:00:00Z", None, "2026-12-14T04:00:00Z"),
            ("2026-12-14T04:00:00Z", None, "2026-12-14T04:05:00Z"),
            ("2026-12-14T08:56:00Z", None, "2026-12-14T14:56:00Z"),
            // Ended: its own time, and never later than tomorrow's opening.
            ("2026-12-14T05:40:00Z", ended, "2026-12-14T11:40:00Z"),
            ("2026-12-14T23:00:00Z", ended, "2026-12-15T04:00:00Z"),
        ];
        for (last, ended, next) in runs {
            assert_eq!(night.next_run(at(last), SIX_HOURS, &berlin, ended), at(next), "{last}");
        }
    }

    #[test]
    fn the_windows_of_a_workspace_cover_eight_hours_of_a_day() {
        let (early, late, long) = (window("05:00", "10:00"), window("06:00", "11:00"), window("05:00", "11:00"));
        assert_eq!(windows_over_limit([("b", &early), ("a", &late), ("c", &long)]), []);
        let (night, day, mail) = (window("00:00", "06:00"), window("12:00", "15:00"), window("06:00", "08:00"));
        let over = windows_over_limit([("night", &night), ("day", &day), ("mail", &mail)]);
        assert_eq!(over.len(), 1);
        assert!(over[0].0 == "night" && over[0].1.contains("those of \"day\", \"mail\" cover 5 hours"), "{over:?}");
    }
}
