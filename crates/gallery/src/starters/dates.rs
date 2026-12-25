//! The dates of an example, which are written relative to the day it is shown, so that a starter looks lived in
//! on any day.
//!
//! A text that is `@today`, `@today+3d`, `@week-1w`, `@month+1m+4d` or `@today-85y+6d` becomes a day,
//! `2026-11-27`, and one that is `@hour` or `@hour+5h` a time on the full hour, `2026-11-27T14:00:00Z`. A week
//! begins on Monday, a month and a year with their first day. What is added goes from left to right: days,
//! weeks, months and years. A month or a year that has no such day (31 February) gives the last day of the
//! month. Nothing else in an example changes, and keys never do.

use std::sync::LazyLock;

use jiff::{Span, Timestamp};
use regex::Regex;
use serde_json::Value;
use tilee_rules::clock::{Date, Zone};

const HOUR: i64 = 3_600_000;

/// The example as it reads at the moment `now` in `zone`, or what in it looks like such a date and is none.
pub(super) fn made_real(example: &Value, now: i64, zone: &Zone) -> Result<Value, String> {
    replaced(example, zone.day(now), now).map_err(|Fault { at, text }| format!("${at} is \"{text}\", which looks like a date token and is not one"))
}

struct Fault {
    at: String,
    text: String,
}

fn replaced(value: &Value, today: Date, now: i64) -> Result<Value, Fault> {
    let inside = |value: &Value, key: String| replaced(value, today, now).map_err(|fault| Fault { at: key + &fault.at, ..fault });
    Ok(match value {
        Value::String(text) => real(text, today, now).ok_or_else(|| Fault { at: String::new(), text: text.clone() })?.into(),
        Value::Array(list) => list.iter().enumerate().map(|(i, value)| inside(value, format!("[{i}]"))).collect::<Result<_, _>>()?,
        Value::Object(object) => object.iter().map(|(key, value)| Ok((key.clone(), inside(value, format!(".{key}"))?))).collect::<Result<_, _>>()?,
        other => other.clone(),
    })
}

/// What a text of an example says on this day, and none for one that begins as a date and does not go on as one.
fn real(text: &str, today: Date, now: i64) -> Option<String> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^@(today|week|month|year|hour)(?-u:\b)(.*)$").expect("the expression is one"));
    let Some((_, [from, steps])) = TOKEN.captures(text).map(|token| token.extract()) else { return Some(text.to_owned()) };
    let steps = steps.split_inclusive(|c: char| c.is_ascii_alphabetic()).map(|step| {
        let (amount, unit) = step.split_at_checked(step.len() - 1)?;
        let digits = amount.strip_prefix(['+', '-'])?;
        let number = (1..=5).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit());
        Some((amount.parse::<i64>().ok().filter(|_| number)?, unit))
    });
    if from == "hour" {
        let mut moment = now.div_euclid(HOUR) * HOUR;
        for step in steps {
            let (hours, "h") = step? else { return None };
            moment += hours * HOUR;
        }
        return Some(Timestamp::from_millisecond(moment).ok()?.strftime("%Y-%m-%dT%H:%M:%SZ").to_string());
    }
    let mut day = match from {
        "week" => today.checked_sub(Span::new().days(today.weekday().to_monday_zero_offset())).ok()?,
        "month" => today.first_of_month(),
        "year" => today.first_of_year(),
        _ => today,
    };
    for step in steps {
        let (amount, unit) = step?;
        let span = match unit {
            "d" => Span::new().days(amount),
            "w" => Span::new().weeks(amount),
            "m" => Span::new().months(amount),
            "y" => Span::new().try_years(amount).ok()?,
            _ => return None,
        };
        day = day.checked_add(span).ok()?;
    }
    Some(day.to_string())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn at(moment: &str) -> i64 {
        moment.parse::<Timestamp>().unwrap().as_millisecond()
    }

    fn on(day: &str, text: &str) -> String {
        real(text, day.parse().unwrap(), at("2026-11-27T09:30:00Z")).unwrap()
    }

    #[test]
    fn a_date_is_made_real_and_everything_else_stays() {
        let example = json!({
            "a": "@today", "b": "@today+3d", "c": "@today-1w", "d": "@today+1m", "e": "@today-85y+6d", "f": "@week", "g": "@month", "h": "@year", "i": "@month-1m+14d",
            "j": ["@today+10d", { "k": "@hour+5h" }], "l": "@hour", "m": "@hour-2h",
            "@today": "x", "n": "@alex/shopping", "o": "today", "p": 3.5, "q": null, "r": true, "s": "on @today", "t": "@todays"
        });
        assert_eq!(
            made_real(&example, at("2026-11-27T09:30:00Z"), &Zone::utc()).unwrap(),
            json!({
                "a": "2026-11-27", "b": "2026-11-30", "c": "2026-11-20", "d": "2026-12-27", "e": "1941-12-03", "f": "2026-11-23", "g": "2026-11-01", "h": "2026-01-01", "i": "2026-10-15",
                "j": ["2026-12-07", { "k": "2026-11-27T14:00:00Z" }], "l": "2026-11-27T09:00:00Z", "m": "2026-11-27T07:00:00Z",
                "@today": "x", "n": "@alex/shopping", "o": "today", "p": 3.5, "q": null, "r": true, "s": "on @today", "t": "@todays"
            })
        );
    }

    #[test]
    fn a_month_without_such_a_day_gives_its_last_one() {
        for (day, text, is) in [
            ("2026-01-31", "@today+1m", "2026-02-28"),
            ("2028-01-31", "@today+1m", "2028-02-29"),
            ("2028-02-29", "@today+1y", "2029-02-28"),
            ("2026-03-31", "@today-1m", "2026-02-28"),
            ("2026-12-31", "@today+1d", "2027-01-01"),
        ] {
            assert_eq!(on(day, text), is, "{text} on {day}");
        }
    }

    #[test]
    fn a_week_begins_on_monday_also_on_a_sunday() {
        assert_eq!(on("2026-11-29", "@week"), "2026-11-23");
        assert_eq!(on("2026-11-30", "@week"), "2026-11-30");
    }

    #[test]
    fn the_day_is_the_one_in_the_time_zone() {
        let day = |zone: &str| made_real(&json!("@today"), at("2026-11-27T23:30:00Z"), &Zone::named(zone).unwrap()).unwrap();
        assert_eq!((day("Europe/Berlin"), day("UTC")), (json!("2026-11-28"), json!("2026-11-27")));
    }

    #[test]
    fn what_only_looks_like_a_date_is_told_with_its_place() {
        for text in ["@today+2q", "@today+", "@today+3", "@today 3d", "@today++3d", "@today+123456d", "@today+3h", "@hour+3d", "@hour!", "@year+99999y"] {
            let fault = made_real(&json!({ "list": [1, { "due": text }] }), 0, &Zone::utc()).unwrap_err();
            assert_eq!(fault, format!("$.list[1].due is \"{text}\", which looks like a date token and is not one"));
        }
    }
}
