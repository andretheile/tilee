//! What the clock on the wall shows in a time zone: what routines, the refresh windows of tiles and "What must
//! fit" reckon with. A moment is a number of milliseconds since 1970, as everywhere in Tilee.
//!
//! Around a change of daylight-saving time a time on the wall can be missing (the clocks jump from 02:00 to
//! 03:00, so 02:30 does not exist) or come twice (03:00 back to 02:00, so 02:30 comes twice). A missing one
//! is moved forward by the length of the jump (02:30 becomes 03:30), as cron does; one that comes twice
//! counts at its first occurrence.
//!
//! The zones and their changes are in the program itself, so the hub and every workspace reckon alike. The files
//! of the machine are never asked: Debian leaves out the older names (`Asia/Calcutta`), which accounts have.

use std::sync::LazyLock;

use jiff::civil::{DateTime, Time};
use jiff::tz::{TimeZone, TimeZoneDatabase};
use jiff::{Timestamp, ToSpan};
use regex::Regex;
use serde::{Deserialize, Serialize};

pub use jiff::civil::Date;

static ZONES: LazyLock<TimeZoneDatabase> = LazyLock::new(TimeZoneDatabase::bundled);
/// The longest name of a time zone that is looked up.
const NAME_MAX: usize = 64;

/// A day of the week, in JSON as `mon` to `sun`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Weekday {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
    Sat,
    Sun,
}

impl Weekday {
    pub const ALL: [Self; 7] = [Self::Mon, Self::Tue, Self::Wed, Self::Thu, Self::Fri, Self::Sat, Self::Sun];

    pub fn of(day: Date) -> Self {
        // Monday is 0 there too, so that the remainder is always one of the seven.
        Self::ALL[day.weekday().to_monday_zero_offset().rem_euclid(7) as usize]
    }

    pub fn name(self) -> &'static str {
        ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][self as usize]
    }

    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|day| day.name() == name)
    }
}

/// A day as a text of the form `2026-12-24`, one that the calendar has; `None` for anything else.
pub fn day(text: &str) -> Option<Date> {
    let number = |from: usize, to: usize| text.get(from..to).filter(|part| part.bytes().all(|b| b.is_ascii_digit()))?.parse::<i16>().ok();
    let dashes = text.len() == 10 && text.as_bytes()[4] == b'-' && text.as_bytes()[7] == b'-';
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    Date::new(year, month.try_into().ok()?, day.try_into().ok()?).ok().filter(|_| dashes)
}

/// The day so many days after another; before it, for a negative number.
pub fn days_after(day: Date, days: i64) -> Date {
    day.saturating_add(days.clamp(-7_000_000, 7_000_000).days())
}

/// A time of day as a text of the form `07:30`, from `00:00` to `23:59`; `None` for anything else.
pub fn time_of_day(text: &str) -> Option<Time> {
    let [a, b, b':', c, d] = *text.as_bytes() else { return None };
    let digit = |b: u8| b.is_ascii_digit().then(|| (b - b'0') as i8);
    Time::new(digit(a)? * 10 + digit(b)?, digit(c)? * 10 + digit(d)?, 0, 0).ok()
}

/// A moment as a text that says its time zone, `2026-12-24T18:00:00Z` or `2026-12-24T18:00+01:00`; `None` for anything
/// else, also for a time without a zone. The hour 24 is the end of a day.
pub fn moment(text: &str) -> Option<i64> {
    static FORM: LazyLock<Regex> = LazyLock::new(|| {
        let time = r"(?<at>[0-9-]{10}T(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,9})?)?)|(?<end>[0-9-]{10})T24:00(?::00(?:\.0{1,9})?)?";
        Regex::new(&format!("^(?:{time})(?<zone>Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])$")).unwrap()
    });
    let form = FORM.captures(text)?;
    let (at, later) = match form.name("end") {
        Some(day) => (format!("{}T00:00", day.as_str()), 24 * 60 * 60_000),
        None => (form["at"].to_owned(), 0),
    };
    let moment: Timestamp = format!("{at}{}", &form["zone"]).parse().ok()?;
    Some(moment.as_millisecond() + later)
}

/// A time zone by its IANA name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Zone(TimeZone);

impl Zone {
    /// The zone of this name, however its letters are written (`europe/berlin`); `None` when there is none.
    pub fn named(name: &str) -> Option<Self> {
        if name.is_empty() || name.len() > NAME_MAX {
            return None;
        }
        // One of the names that are found stands for a zone that nobody knows.
        ZONES.get(name).ok().filter(|zone| !zone.is_unknown() && zone.iana_name().is_some()).map(Self)
    }

    pub fn utc() -> Self {
        Self(TimeZone::UTC)
    }

    /// Its name as it is written (`Europe/Berlin`).
    pub fn name(&self) -> &str {
        self.0.iana_name().unwrap_or("UTC")
    }

    /// What the clock on the wall shows at a moment.
    pub fn wall(&self, ms: i64) -> DateTime {
        let end = if ms < 0 { Timestamp::MIN } else { Timestamp::MAX };
        self.0.to_datetime(Timestamp::from_millisecond(ms).unwrap_or(end))
    }

    /// The day it is at a moment; it is written `2026-12-24`.
    pub fn day(&self, ms: i64) -> Date {
        self.wall(ms).date()
    }

    /// The moment at which the clock on the wall shows this: the first of two, and for a time that is missing
    /// the one as far after the jump (02:30 on the day the clocks go from 02:00 to 03:00 gives 03:30).
    pub fn moment(&self, wall: DateTime) -> i64 {
        self.0.to_ambiguous_timestamp(wall).compatible().unwrap_or(Timestamp::MAX).as_millisecond()
    }

    /// The moment at which a day begins.
    pub fn midnight(&self, day: Date) -> i64 {
        self.moment(day.at(0, 0, 0, 0))
    }

    /// The first moment after `after` at which the clock shows `time` on one of `days`, every day when there is
    /// none: once on each day, also on one when that time comes twice.
    pub fn next_daily(&self, after: i64, time: Time, days: &[Weekday]) -> i64 {
        let today = self.day(after);
        let asked = (0..=8).map(|i| days_after(today, i)).filter(|day| days.is_empty() || days.contains(&Weekday::of(*day)));
        // A week has every day, so there is one, but at the end of all time.
        asked.map(|day| self.moment(day.to_datetime(time))).find(|at| *at > after).unwrap_or(i64::MAX)
    }

    /// The first moment after `after` at which the clock shows `time` on that `day` of a month, one that every
    /// month has: 1 to 28.
    pub fn next_monthly(&self, after: i64, day: i8, time: Time) -> i64 {
        let day = day.clamp(1, 28);
        let this_month = self.day(after).first_of_month();
        let months = (0..=1).map(|i| this_month.saturating_add(i.months()));
        months.map(|month| self.moment(days_after(month, i64::from(day) - 1).to_datetime(time))).find(|at| *at > after).unwrap_or(i64::MAX)
    }
}

#[cfg(test)]
mod tests {
    use jiff::civil::date;

    use super::*;

    fn zone(name: &str) -> Zone {
        Zone::named(name).unwrap()
    }

    fn at(text: &str) -> i64 {
        text.parse::<Timestamp>().unwrap().as_millisecond()
    }

    #[test]
    fn a_zone_has_a_name_of_the_iana() {
        for (name, is) in [("Europe/Berlin", "Europe/Berlin"), ("europe/berlin", "Europe/Berlin"), ("UTC", "UTC"), ("Asia/Calcutta", "Asia/Calcutta"), ("Etc/GMT+5", "Etc/GMT+5")] {
            assert_eq!(zone(name).name(), is);
        }
        for bad in ["Mars/Olympus", "", "Europe/Berlin; DROP TABLE", "../etc", "+01:00", "Etc/Unknown", "Europe", &"x".repeat(65)] {
            assert_eq!(Zone::named(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_moment_is_written_with_its_distance_from_utc() {
        for text in ["2026-12-24T17:00:00Z", "2026-12-24T17:00Z", "2026-12-24T18:00:00+01:00", "2026-12-24T12:00:00.000-0500"] {
            assert_eq!(moment(text), Some(at("2026-12-24T17:00:00Z")), "{text}");
        }
        for none in ["", "2026-12-24", "2026-12-24T17:00:00", "2026-12-24 17:00Z", "2026-02-30T17:00:00Z", "2026-12-24T17:00Z[UTC]", "2026-12-24T25:00Z", "+002026-12-24T17:00Z"] {
            assert_eq!(moment(none), None, "{none}");
        }
    }

    #[test]
    fn a_time_on_the_wall_is_a_moment() {
        for (wall, name, moment) in [
            (date(2026, 11, 25).at(7, 0, 0, 0), "Europe/Berlin", "2026-11-25T06:00:00Z"),
            (date(2026, 7, 1).at(7, 0, 0, 0), "Europe/Berlin", "2026-07-01T05:00:00Z"),
            (date(2026, 11, 25).at(7, 0, 0, 0), "America/New_York", "2026-11-25T12:00:00Z"),
            (date(2026, 11, 25).at(7, 0, 0, 0), "Asia/Kolkata", "2026-11-25T01:30:00Z"),
            (date(2026, 11, 25).at(23, 30, 0, 0), "Pacific/Auckland", "2026-11-25T10:30:00Z"),
            // Berlin, 28 March 2027: 02:00 becomes 03:00, so 02:30 is 03:30.
            (date(2027, 3, 28).at(2, 30, 0, 0), "Europe/Berlin", "2027-03-28T01:30:00Z"),
            (date(2027, 3, 28).at(3, 0, 0, 0), "Europe/Berlin", "2027-03-28T01:00:00Z"),
            (date(2027, 3, 14).at(2, 15, 0, 0), "America/New_York", "2027-03-14T07:15:00Z"),
            // Berlin, 31 October 2027: 03:00 becomes 02:00, so 02:30 comes twice.
            (date(2027, 10, 31).at(2, 30, 0, 0), "Europe/Berlin", "2027-10-31T00:30:00Z"),
        ] {
            assert_eq!(zone(name).moment(wall), at(moment), "{wall} in {name}");
        }
    }

    #[test]
    fn a_moment_is_a_day_on_the_wall() {
        let ms = at("2026-11-25T23:30:00Z");
        assert_eq!(zone("Europe/Berlin").day(ms).to_string(), "2026-11-26");
        assert_eq!(zone("America/Los_Angeles").day(ms).to_string(), "2026-11-25");
        assert_eq!(zone("Europe/Berlin").wall(ms), date(2026, 11, 26).at(0, 30, 0, 0));
        assert_eq!(Zone::utc().midnight(date(2026, 11, 26)), at("2026-11-26T00:00:00Z"));
    }

    #[test]
    fn the_next_time_of_a_day() {
        use Weekday::{Fri, Mon, Sun, Thu, Tue, Wed};
        let berlin = zone("Europe/Berlin");
        let next = |after: &str, time: &str, days: &[Weekday]| berlin.next_daily(at(after), time_of_day(time).unwrap(), days);
        // Winter, then summer time.
        assert_eq!(next("2027-03-26T10:00:00Z", "07:00", &[]), at("2027-03-27T06:00:00Z"));
        assert_eq!(next("2027-03-27T10:00:00Z", "07:00", &[]), at("2027-03-28T05:00:00Z"));
        // Exactly at the time is not after it.
        assert_eq!(next("2026-11-25T06:00:00Z", "07:00", &[]), at("2026-11-26T06:00:00Z"));
        // From Friday after the run to Monday.
        assert_eq!(next("2026-11-27T06:00:00Z", "07:00", &[Mon, Tue, Wed, Thu, Fri]), at("2026-11-30T06:00:00Z"));
        assert_eq!(next("2026-11-28T12:00:00Z", "07:00", &[Sun]), at("2026-11-29T06:00:00Z"));
        // On the night the clocks jump, and on the one when the time comes twice: then once.
        assert_eq!(next("2027-03-27T12:00:00Z", "02:30", &[]), at("2027-03-28T01:30:00Z"));
        assert_eq!(next("2027-10-30T12:00:00Z", "02:30", &[]), at("2027-10-31T00:30:00Z"));
        assert_eq!(next("2027-10-31T00:30:00Z", "02:30", &[]), at("2027-11-01T01:30:00Z"));
        assert_eq!(next("2027-10-31T01:30:00Z", "02:30", &[]), at("2027-11-01T01:30:00Z"));
        // A zone whose day starts on the previous day of UTC.
        assert_eq!(zone("Pacific/Auckland").next_daily(at("2026-11-25T12:00:00Z"), Time::midnight(), &[]), at("2026-11-26T11:00:00Z"));
        assert_eq!(berlin.next_daily(i64::MAX, Time::midnight(), &[]), i64::MAX);
    }

    #[test]
    fn the_next_time_of_a_month() {
        let next = |after: &str, day: i8, time: &str, name: &str| zone(name).next_monthly(at(after), day, time_of_day(time).unwrap());
        assert_eq!(next("2026-12-22T08:59:59Z", 22, "10:00", "Europe/Berlin"), at("2026-12-22T09:00:00Z"));
        assert_eq!(next("2026-12-22T09:00:00Z", 22, "10:00", "Europe/Berlin"), at("2027-01-22T09:00:00Z"));
        assert_eq!(next("2027-02-28T22:59:00Z", 28, "02:30", "Europe/Berlin"), at("2027-03-28T01:30:00Z"));
        // Already the next day, and the next month, where the person is.
        assert_eq!(next("2026-12-31T16:00:00Z", 1, "09:00", "Pacific/Auckland"), at("2026-12-31T20:00:00Z"));
    }

    #[test]
    fn a_text_with_its_zone_is_a_moment() {
        for (text, is) in [
            ("2026-12-24T18:00:00Z", "2026-12-24T18:00:00Z"),
            ("2026-12-24T18:00+01:00", "2026-12-24T17:00:00Z"),
            ("2026-12-24T18:00:30.123456-23:59", "2026-12-25T17:59:30.123Z"),
            ("2026-12-24T18:00:00.5-00:00", "2026-12-24T18:00:00.5Z"),
            ("2026-12-24T24:00+01:00", "2026-12-24T23:00:00Z"),
            ("2026-12-31T24:00:00.000Z", "2027-01-01T00:00:00Z"),
            ("0000-01-01T00:00Z", "0000-01-01T00:00:00Z"),
        ] {
            assert_eq!(moment(text), Some(at(is)), "{text}");
        }
        for bad in [
            "",
            "2026-12-24",
            "2026-12-24T18:00:00",
            "2026-12-24 18:00:00Z",
            "2026-12-24t18:00:00z",
            "2026-02-30T18:00:00Z",
            "2026-13-01T18:00:00Z",
            "2026-12-24T24:01Z",
            "2026-12-24T24:00:00.1Z",
            "2026-12-24T18:60Z",
            "2026-12-24T18:00:60Z",
            "2026-12-24T18:00.5Z",
            "2026-12-24T18:00+0100",
            "2026-12-24T18:00+24:00",
            "2026-12-24T18:00Z[UTC]",
            "--00000000T18:00Z",
        ] {
            assert_eq!(moment(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_day_and_a_time_have_one_form() {
        assert_eq!(day("2024-02-29"), Some(date(2024, 2, 29)));
        assert_eq!(day("0000-01-01"), Some(date(0, 1, 1)));
        for bad in ["", "2023-02-29", "2024-13-01", "2024-00-10", "2024-1-1", "20240229", "2024-02-29T00:00", "+024-02-29", "2024/02/29", "2024-02-2é", "2024-02-31"] {
            assert_eq!(day(bad), None, "{bad}");
        }
        assert_eq!((days_after(date(2024, 2, 29), 1), days_after(date(2024, 1, 1), -1)), (date(2024, 3, 1), date(2023, 12, 31)));
        assert_eq!(days_after(date(2024, 2, 29), i64::MAX), Date::MAX);
        assert_eq!(time_of_day("23:59"), Some(Time::constant(23, 59, 0, 0)));
        for bad in ["", "24:00", "7:00", "07:60", "07:00 ", "0a:00", "é:00"] {
            assert_eq!(time_of_day(bad), None, "{bad}");
        }
        assert_eq!(Weekday::ALL.map(Weekday::name).map(Weekday::named), Weekday::ALL.map(Some));
        assert_eq!((Weekday::of(date(2026, 12, 24)), Weekday::of(date(2026, 12, 27))), (Weekday::Thu, Weekday::Sun));
    }
}
