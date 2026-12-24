//! The times of a question, each on somebody's own clock.

use std::sync::LazyLock;

use regex::Regex;
use tilee_kit::Time;
use tilee_rules::clock::{Zone, day, days_after, moment, time_of_day};

const HOUR: i64 = 60 * 60_000;
/// Nobody is reminded before the first of these hours, nor from the second on.
const DAY_FROM: i8 = 8;
const DAY_TO: i8 = 21;
/// When somebody is reminded of a question that has no time, on the day after it.
const NEXT_DAY_AT: i8 = 18;
/// How long after it they are reminded of one that has a time, at the soonest.
const SOONEST: i64 = 3 * HOUR;

/// This moment where somebody may be reminded then, or else when their next day begins.
pub(super) fn in_daytime(at: Time, zone: &Zone) -> Time {
    let wall = zone.wall(at.0);
    let (from_today, hour) = match wall.hour() {
        hour if hour < DAY_FROM => (0, DAY_FROM),
        hour if hour >= DAY_TO => (1, DAY_FROM),
        _ => return at,
    };
    Time(zone.moment(days_after(wall.date(), from_today).at(hour, 0, 0, 0)))
}

/// When somebody who was asked is reminded, once: halfway to the end of a question that has one, or else in the evening of
/// the next day. Not at all when the question is over before that.
pub(super) fn reminder(asked: Time, until: Option<Time>, zone: &Zone) -> Option<Time> {
    let at = match until {
        Some(until) => Time((asked.0 + (until.0 - asked.0) / 2).max(asked.0 + SOONEST)),
        None => Time(zone.moment(days_after(zone.day(asked.0), 1).at(NEXT_DAY_AT, 0, 0, 0))),
    };
    let at = in_daytime(at, zone);
    until.is_none_or(|until| at < until).then_some(at)
}

/// What an assistant means by a time: a day until its end, a day and a time on the clock of its person, or a moment that
/// names its zone itself. `None` for anything else.
pub(super) fn meant(text: &str, zone: &Zone) -> Option<Time> {
    static ON_THE_WALL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]{4}-[0-9]{2}-[0-9]{2})(?:[T ]([0-9]{2}:[0-9]{2})(?::[0-5][0-9])?)?$").unwrap());
    let text = text.trim();
    let Some(wall) = ON_THE_WALL.captures(text) else {
        return moment(text).map(Time);
    };
    let day = day(&wall[1])?;
    let time = wall.get(2).map_or("23:59", |time| time.as_str());
    Some(Time(zone.moment(day.to_datetime(time_of_day(time)?))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> Time {
        text.parse().unwrap()
    }

    fn told(time: Option<Time>) -> Option<String> {
        time.map(|time| time.to_string())
    }

    fn berlin() -> Zone {
        Zone::named("Europe/Berlin").unwrap()
    }

    fn reminded(asked: &str, until: Option<&str>, zone: &str) -> Option<String> {
        told(reminder(at(asked), until.map(at), &Zone::named(zone).unwrap()))
    }

    #[test]
    fn without_a_time_the_reminder_comes_in_the_evening_of_the_next_day() {
        let reminded = |asked, zone| reminded(asked, None, zone).unwrap();
        assert_eq!(reminded("2027-01-04T09:00:00Z", "Europe/Berlin"), "2027-01-05T17:00:00.000Z");
        // It is the first of February there already.
        assert_eq!(reminded("2027-01-31T16:00:00Z", "Asia/Tokyo"), "2027-02-02T09:00:00.000Z");
        assert_eq!(reminded("2027-01-04T02:00:00Z", "America/New_York"), "2027-01-04T23:00:00.000Z");
        // The clocks go forward in the night to 28 March, and back in the one to 31 October.
        assert_eq!(reminded("2027-03-27T12:00:00Z", "Europe/Berlin"), "2027-03-28T16:00:00.000Z");
        assert_eq!(reminded("2027-10-30T12:00:00Z", "Europe/Berlin"), "2027-10-31T17:00:00.000Z");
    }

    #[test]
    fn with_a_time_it_comes_halfway_but_not_soon_and_never_at_night() {
        let reminded = |asked, until| reminded(asked, Some(until), "Europe/Berlin");
        assert_eq!(reminded("2027-01-04T09:00:00Z", "2027-01-06T13:00:00Z").unwrap(), "2027-01-05T11:00:00.000Z");
        assert_eq!(reminded("2027-01-04T09:00:00Z", "2027-01-04T13:00:00Z").unwrap(), "2027-01-04T12:00:00.000Z");
        assert_eq!(reminded("2027-01-04T09:00:00Z", "2027-01-04T12:00:00Z"), None);
        // Halfway is at night: it waits for the morning, unless the question is over by then.
        assert_eq!(reminded("2027-01-04T19:00:00Z", "2027-01-05T10:00:00Z").unwrap(), "2027-01-05T07:00:00.000Z");
        assert_eq!(reminded("2027-01-04T19:00:00Z", "2027-01-05T07:00:00Z"), None);
    }

    #[test]
    fn a_day_is_from_eight_to_nine() {
        let next = |text| in_daytime(at(text), &berlin()).to_string();
        assert_eq!(next("2027-01-04T06:59:59Z"), "2027-01-04T07:00:00.000Z");
        assert_eq!(next("2027-01-04T07:00:00Z"), "2027-01-04T07:00:00.000Z");
        assert_eq!(next("2027-01-04T19:59:00Z"), "2027-01-04T19:59:00.000Z");
        assert_eq!(next("2027-01-04T20:00:00Z"), "2027-01-05T07:00:00.000Z");
        assert_eq!(next("2027-03-27T21:00:00Z"), "2027-03-28T06:00:00.000Z");
        assert_eq!(next("2027-10-30T20:00:00Z"), "2027-10-31T07:00:00.000Z");
    }

    #[test]
    fn an_assistant_names_a_time_on_the_clock_of_its_person() {
        for (text, means) in [
            ("2027-01-08", "2027-01-08T22:59:00.000Z"),
            ("2027-01-08T18:00", "2027-01-08T17:00:00.000Z"),
            (" 2027-07-08 18:00 ", "2027-07-08T16:00:00.000Z"),
            ("2027-07-08 18:00:59", "2027-07-08T16:00:00.000Z"),
            ("2027-01-08T18:00:00Z", "2027-01-08T18:00:00.000Z"),
            ("2027-01-08T18:00Z", "2027-01-08T18:00:00.000Z"),
            ("2027-01-08T18:00:00-05:00", "2027-01-08T23:00:00.000Z"),
            ("2027-01-08T18:00:00.250+0100", "2027-01-08T17:00:00.250Z"),
        ] {
            assert_eq!(told(meant(text, &berlin())).as_deref(), Some(means), "{text}");
        }
        for none in ["Friday", "", "2027-02-30", "2027-13-01", "2027-01-08T25:00", "08.01.2027", "1 Z", "2027-01-08T18:00 and more", "2027-02-30T18:00:00Z"] {
            assert_eq!(meant(none, &berlin()), None, "{none}");
        }
    }
}
