use std::fmt;
use std::ops::{Add, Sub};
use std::str::FromStr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};

/// A moment, in milliseconds since 1970. As text, in JSON too, it is what JavaScript makes of a date,
/// `2026-12-24T08:00:00.000Z`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, JsonSchema)]
#[schemars(with = "String")]
pub struct Time(pub i64);

const DAY: i64 = 24 * 60 * 60_000;

impl Time {
    #[must_use]
    pub fn days_before(self, days: i64) -> Self {
        Self(self.0 - days * DAY)
    }
}

impl fmt::Display for Time {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (days, ms) = (self.0.div_euclid(DAY), self.0.rem_euclid(DAY));
        let (year, month, day) = date(days);
        write!(f, "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
    }
}

impl From<SystemTime> for Time {
    fn from(at: SystemTime) -> Self {
        Self(at.duration_since(UNIX_EPOCH).map_or_else(|before| -milliseconds(before.duration()), milliseconds))
    }
}

impl From<Time> for SystemTime {
    fn from(at: Time) -> Self {
        let from_1970 = Duration::from_millis(at.0.unsigned_abs());
        if at.0 < 0 { UNIX_EPOCH - from_1970 } else { UNIX_EPOCH + from_1970 }
    }
}

impl Add<Duration> for Time {
    type Output = Self;

    fn add(self, further: Duration) -> Self {
        Self(self.0.saturating_add(milliseconds(further)))
    }
}

impl Sub<Duration> for Time {
    type Output = Self;

    fn sub(self, back: Duration) -> Self {
        Self(self.0.saturating_sub(milliseconds(back)))
    }
}

fn milliseconds(of: Duration) -> i64 {
    i64::try_from(of.as_millis()).unwrap_or(i64::MAX)
}

/// A text that is no moment in the form this type writes; a second's fraction may have fewer or more digits, or none.
#[derive(Debug, thiserror::Error)]
#[error("not a time such as 2026-12-24T08:00:00.000Z")]
pub struct NoTime;

impl FromStr for Time {
    type Err = NoTime;

    fn from_str(text: &str) -> Result<Self, NoTime> {
        let (main, fraction) = match text.strip_suffix('Z').ok_or(NoTime)?.split_once('.') {
            Some((main, fraction)) if (1..=9).contains(&fraction.len()) => (main, fraction),
            Some(_) => return Err(NoTime),
            None => (text.trim_end_matches('Z'), "0"),
        };
        if main.len() != 19 || !main.bytes().zip(b"0000-00-00T00:00:00").all(|(is, form)| if *form == b'0' { is.is_ascii_digit() } else { is == *form }) {
            return Err(NoTime);
        }
        let number = |from: usize, to: usize| main[from..to].parse::<i64>().map_err(|_| NoTime);
        let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
        let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
        if hour > 23 || minute > 59 || second > 59 || !fraction.bytes().all(|b| b.is_ascii_digit()) {
            return Err(NoTime);
        }
        let days = days(year, month, day);
        if date(days) != (year, month, day) {
            return Err(NoTime);
        }
        let ms = format!("{fraction:0<3}")[..3].parse::<i64>().map_err(|_| NoTime)?;
        Ok(Self(days * DAY + ((hour * 60 + minute) * 60 + second) * 1000 + ms))
    }
}

// The calendar as days since 1970 and back, by eras of 400 years that begin in March
// (howardhinnant.github.io/date_algorithms.html).

fn days(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let (era, of_era) = (year.div_euclid(400), year.rem_euclid(400));
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
}

fn date(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let (era, of_era) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153;
    let (day, month) = (of_year - (153 * month + 2) / 5 + 1, if month < 10 { month + 3 } else { month - 9 });
    (year + era * 400 + i64::from(month <= 2), month, day)
}

impl Serialize for Time {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Time {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer)?.parse().map_err(de::Error::custom)
    }
}

#[cfg(feature = "sqlite")]
mod sqlite {
    use rusqlite::ToSql;
    use rusqlite::types::{Assign, FromSql, FromSqlResult, ValueRef};

    use super::Time;

    impl ToSql for Time {
        fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
            self.0.to_sql(to)
        }
    }

    impl FromSql for Time {
        fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
            i64::column_result(value).map(Self)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_written_as_javascript_does_and_read_back() {
        for (ms, text) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_798_099_200_123, "2026-12-24T08:00:00.123Z"),
            (4_107_542_399_999, "2100-02-28T23:59:59.999Z"),
        ] {
            assert_eq!(Time(ms).to_string(), text);
            assert_eq!(text.parse::<Time>().unwrap(), Time(ms));
            assert_eq!(serde_json::to_string(&Time(ms)).unwrap(), format!("{text:?}"));
            assert_eq!(serde_json::from_str::<Time>(&format!("{text:?}")).unwrap(), Time(ms));
        }
        for day in -200_000..200_000 {
            let (year, month, date_) = date(day);
            assert_eq!(days(year, month, date_), day);
        }
    }

    #[test]
    fn a_moment_of_the_machine_is_before_1970_or_after() {
        let ms = Duration::from_millis(1500);
        assert_eq!((Time::from(UNIX_EPOCH + ms), Time::from(UNIX_EPOCH - ms)), (Time(1500), Time(-1500)));
        assert_eq!((SystemTime::from(Time(1500)), SystemTime::from(Time(-1500))), (UNIX_EPOCH + ms, UNIX_EPOCH - ms));
        assert_eq!((Time(1500) + ms, Time(1500) - ms, Time(1500) - Duration::MAX), (Time(3000), Time(0), Time(i64::MIN + 1501)));
    }

    #[test]
    fn takes_other_fractions_and_nothing_else() {
        assert_eq!("2026-12-24T08:00:00Z".parse::<Time>().unwrap(), "2026-12-24T08:00:00.000Z".parse().unwrap());
        assert_eq!("2026-12-24T08:00:00.123456Z".parse::<Time>().unwrap(), "2026-12-24T08:00:00.123Z".parse().unwrap());
        assert_eq!("2026-12-24T08:00:00.5Z".parse::<Time>().unwrap(), "2026-12-24T08:00:00.500Z".parse().unwrap());
        for text in [
            "",
            "Z",
            "2026-12-24",
            "2026-12-24T08:00:00.000",
            "2026-02-29T00:00:00.000Z",
            "2026-13-01T00:00:00.000Z",
            "2026-12-24T24:00:00.000Z",
            "2026-12-24T08:00:00.0000000000Z",
            "2026-12-24T08:00:00.+1Z",
            "2026-12-24T08:00:0é.000Z",
        ] {
            assert!(text.parse::<Time>().is_err(), "{text}");
        }
    }
}
