//! When a routine runs. The times are those of the clock on its person's wall.

use jiff::civil;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::Time;
use tilee_rules::clock::{Weekday, Zone, time_of_day};

const MINUTE: i64 = 60_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[schemars(rename = "RoutineSchedule")]
pub(crate) enum Schedule {
    /// So many minutes after it was made or last changed, and again and again.
    Every { minutes: u32 },
    Daily {
        /// Each once, in order.
        times: Vec<At>,
        /// From Monday on; none for every day.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        days: Option<Vec<Weekday>>,
    },
    Monthly {
        /// One that every month has.
        day: i8,
        time: At,
    },
}

/// A time of the day, `07:30`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String", into = "String")]
#[schemars(inline)]
pub(crate) struct At(civil::Time);

impl At {
    pub fn read(text: &str) -> Option<Self> {
        time_of_day(text).map(Self)
    }
}

impl TryFrom<String> for At {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, &'static str> {
        Self::read(&text).ok_or("no time of the day")
    }
}

impl From<At> for String {
    fn from(At(time): At) -> Self {
        time.strftime("%H:%M").to_string()
    }
}

impl Schedule {
    /// The first of its times after `after`. What runs every so many minutes does so counted from `since`.
    pub fn next(&self, after: Time, since: Time, zone: &Zone) -> Option<Time> {
        let next = match self {
            Self::Every { minutes } => {
                let step = i64::from(*minutes).max(1) * MINUTE;
                since.0 + step * ((after.0 - since.0).div_euclid(step) + 1).max(1)
            }
            Self::Daily { times, days } => times.iter().map(|At(time)| zone.next_daily(after.0, *time, days.as_deref().unwrap_or_default())).min()?,
            Self::Monthly { day, time } => zone.next_monthly(after.0, *day, time.0),
        };
        Some(Time(next))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next(schedule: &str, after: &str, since: &str) -> String {
        let schedule: Schedule = serde_json::from_str(schedule).unwrap();
        let next = schedule.next(after.parse().unwrap(), since.parse().unwrap(), &Zone::named("Europe/Berlin").unwrap());
        serde_json::to_value(next).unwrap().as_str().unwrap_or("never").to_owned()
    }

    #[test]
    fn what_runs_every_so_many_minutes_keeps_its_rhythm() {
        let half_an_hour = |after| next(r#"{ "kind": "every", "minutes": 30 }"#, after, "2026-12-24T12:10:00.000Z");
        for (after, then) in [
            ("2026-12-24T12:10:00.000Z", "2026-12-24T12:40:00.000Z"),
            ("2026-12-24T12:39:59.999Z", "2026-12-24T12:40:00.000Z"),
            ("2026-12-24T12:40:00.000Z", "2026-12-24T13:10:00.000Z"),
            ("2026-12-24T12:40:05.000Z", "2026-12-24T13:10:00.000Z"),
            // The hub was down for a while: it is not made up for.
            ("2026-12-24T18:00:00.000Z", "2026-12-24T18:10:00.000Z"),
            // The clock was set back.
            ("2026-12-24T11:00:00.000Z", "2026-12-24T12:40:00.000Z"),
        ] {
            assert_eq!(half_an_hour(after), then, "{after}");
        }
    }

    #[test]
    fn the_earliest_of_its_times_is_next() {
        let now = "2026-12-24T12:00:00.000Z"; // A Thursday, 13:00 in Berlin.
        let next = |schedule| next(schedule, now, now);
        assert_eq!(next(r#"{ "kind": "daily", "times": ["07:00", "13:00", "19:30"] }"#), "2026-12-24T18:30:00.000Z");
        assert_eq!(next(r#"{ "kind": "daily", "times": ["07:00", "19:30"], "days": ["mon", "wed"] }"#), "2026-12-28T06:00:00.000Z");
        assert_eq!(next(r#"{ "kind": "monthly", "day": 24, "time": "10:00" }"#), "2027-01-24T09:00:00.000Z");
    }
}
