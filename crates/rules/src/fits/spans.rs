//! When something is, as the fields of a tile's contents say it, and what is at the same time.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

use super::form::{End, When};
use crate::clock::{Date, Weekday, Zone, day, days_after};
use crate::text::{trim, units};

/// Numbers in this range are moments in milliseconds: the years 2000 to 2100.
const MOMENTS: std::ops::Range<f64> = 946_684_800_000.0..4_102_444_800_000.0;
/// The longest text that is read as a date, in UTF-16 units.
const DATE_MAX: usize = 40;
const MINUTE_MS: i64 = 60_000;

/// `2027-01-04T18:30`, with seconds or without, with a zone or without.
static TIME: LazyLock<Regex> = LazyLock::new(|| {
    let time = r"^(?<day>[0-9-]{10})[T ](?<h>[01][0-9]|2[0-3]):(?<m>[0-5][0-9])(?::(?<s>[0-5][0-9])(?:\.(?<ms>[0-9]{1,3})[0-9]{0,6})?)?";
    let zone = r"(?<zone>Z|(?<sign>[+-])(?<zh>[01][0-9]|2[0-3]):?(?<zm>[0-5][0-9]))?$";
    Regex::new(&format!("{time}{zone}")).unwrap()
});

/// Whether a field has nothing in it.
pub(super) fn is_empty(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(text)) => trim(text).is_empty(),
        Some(Value::Array(list)) => list.is_empty(),
        Some(_) => false,
    }
}

/// A date as a field holds it: its day in the person's calendar, and its moment when it has a time.
#[derive(Clone, Copy)]
pub(super) struct Moment {
    pub day: Date,
    pub at: Option<i64>,
}

impl Moment {
    /// `None` when the value is no date that can be read.
    pub fn read(value: Option<&Value>, zone: &Zone) -> Option<Self> {
        let moment = |at: i64| Self { day: zone.day(at), at: Some(at) };
        let text = match value? {
            Value::Number(number) => return number.as_f64().filter(|ms| MOMENTS.contains(ms)).map(|ms| moment(ms as i64)),
            Value::String(text) if units(text) <= DATE_MAX => trim(text),
            _ => return None,
        };
        if let Some(day) = day(text) {
            return Some(Self { day, at: None });
        }
        let parts = TIME.captures(text)?;
        let number = |name: &str| parts.name(name).map_or(0, |part| part.as_str().parse::<i64>().unwrap_or(0));
        let day = day(&parts["day"])?;
        let minutes = |hours: i64, minutes: i64| (hours * 60 + minutes) * MINUTE_MS;
        if parts.name("zone").is_none() {
            // The time on the wall, to the minute.
            return Some(Self { day, at: Some(zone.moment(day.at(number("h") as i8, number("m") as i8, 0, 0))) });
        }
        let millis = parts.name("ms").map_or(0, |part| format!("{:0<3}", part.as_str()).parse().unwrap_or(0));
        let there = Zone::utc().midnight(day) + minutes(number("h"), number("m")) + number("s") * 1000 + millis;
        let ahead = minutes(number("zh"), number("zm"));
        Some(moment(if parts.name("sign").is_some_and(|sign| sign.as_str() == "-") { there + ahead } else { there - ahead }))
    }

    /// Whether this one is not after another: two that have times by them, else by their days.
    pub(crate) fn is_not_after(self, other: Self) -> bool {
        self.at.zip(other.at).map_or(self.day <= other.day, |(this, other)| this <= other)
    }
}

/// When an entry is.
#[derive(Clone, Copy)]
pub(super) struct Span {
    /// Its first and its last day, which is never before the first.
    pub from: Date,
    pub to: Date,
    /// From when to when, if it says both as times.
    times: Option<(i64, i64)>,
}

impl Span {
    /// `None` when its day is missing or cannot be read, or when it ends before it begins.
    pub fn read(entry: &Map<String, Value>, when: &When, zone: &Zone) -> Option<Self> {
        let first = Moment::read(entry.get(when.day.as_str()), zone)?;
        let through = |to: Date, times| Some(Self { from: first.day, to: to.max(first.day), times });
        let end = when.end.as_ref().map(|(End::Until(field) | End::Before(field))| entry.get(field.as_str())).filter(|end| !is_empty(*end));
        let Some(end) = end else { return through(first.day, None) };
        let last = Moment::read(end, zone)?;
        if last.day < first.day {
            return None;
        }
        let day_before = days_after(last.day, -1);
        match (first.at, last.at) {
            (_, None) => through(if matches!(when.end, Some(End::Before(_))) { day_before } else { last.day }, None),
            (Some(start), Some(end)) if end < start => None,
            (start, Some(end)) => {
                // What ends at midnight does not reach into the day that begins then.
                let to = if zone.midnight(last.day) == end { day_before } else { last.day };
                through(to, start.filter(|start| *start != end).map(|start| (start, end)))
            }
        }
    }

    /// Its days as numbers, from the first to the one after the last.
    fn days(&self) -> (i64, i64) {
        let number = |day: Date| Zone::utc().midnight(day);
        (number(self.from), number(self.to) + 1)
    }
}

/// All the spans of one person or thing, sorted so that it is quick to tell how many meet another.
pub(super) struct Booked {
    days: Stretches,
    without_times: Stretches,
    times: Stretches,
}

impl Booked {
    pub fn of(spans: &[Span]) -> Self {
        Self {
            days: Stretches::of(spans.iter().map(Span::days)),
            without_times: Stretches::of(spans.iter().filter(|span| span.times.is_none()).map(Span::days)),
            times: Stretches::of(spans.iter().filter_map(|span| span.times)),
        }
    }

    /// How many are at the same time as `span`: two that have times by them, else by their days.
    pub(crate) fn meeting(&self, span: &Span) -> usize {
        match span.times {
            Some(times) => self.times.meeting(times) + self.without_times.meeting(span.days()),
            None => self.days.meeting(span.days()),
        }
    }
}

/// Stretches of time, each from its beginning to before its end: all the beginnings in order, and all the ends.
struct Stretches {
    begins: Vec<i64>,
    ends: Vec<i64>,
}

impl Stretches {
    fn of(all: impl Iterator<Item = (i64, i64)>) -> Self {
        let (mut begins, mut ends): (Vec<_>, Vec<_>) = all.unzip();
        begins.sort_unstable();
        ends.sort_unstable();
        Self { begins, ends }
    }

    /// Those that have begun before this one ends, without those that were over when it began, which all had begun.
    fn meeting(&self, (begin, end): (i64, i64)) -> usize {
        self.begins.partition_point(|other| *other < end) - self.ends.partition_point(|other| *other <= begin)
    }
}

/// The days that must have an entry, and whether they have one.
pub(super) struct AskedDays(BTreeMap<Date, bool>);

impl AskedDays {
    /// Those of the weekdays from `today` to `last`.
    pub fn new(today: Date, last: Date, weekdays: &[Weekday]) -> Self {
        let days = (0..).map(|n| days_after(today, n)).take_while(|day| *day <= last);
        Self(days.filter(|day| weekdays.contains(&Weekday::of(*day))).map(|day| (day, false)).collect())
    }

    /// Asks no more for the days of `span`; returns how many it asked for.
    pub(crate) fn leave_out(&mut self, span: &Span) -> usize {
        let before = self.0.len();
        self.0.retain(|day, _| *day < span.from || *day > span.to);
        before - self.0.len()
    }

    /// The days of `span` have an entry; returns the first of them, none when it is on no day that is asked for.
    pub fn enter(&mut self, span: &Span) -> Option<Date> {
        let mut days = self.0.range_mut(span.from..=span.to).peekable();
        let first = days.peek().map(|(day, _)| **day);
        days.for_each(|(_, has)| *has = true);
        first
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn missing(&self) -> impl Iterator<Item = Date> {
        self.0.iter().filter(|(_, has)| !**has).map(|(day, _)| *day)
    }
}
