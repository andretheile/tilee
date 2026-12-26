//! What may be said in Today: lines of tiles, and the assistant's note. Each is one line of plain text with an end.
//!
//! The page checks what a tile's page says before it passes it on, so both are held to the cases of
//! `docs/test-vectors/today.json`.

use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_kit::Time;
use tilee_rules::clock::{Date, day, moment};
use tilee_rules::item_change::{ItemChange, Word};
use tilee_rules::text::{code_points, is_hidden_in_name, trim};

/// A tile says at most so many lines at a time.
pub(crate) const LINES: usize = 3;
/// The characters of a line.
pub(crate) const LINE_MOST: usize = 80;
const NOTE_MOST: usize = 120;
/// Nothing is said for longer than so many days from now.
const DAYS_AHEAD: u32 = 30;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// So far ahead the clock of a browser may be, or that of a connector's computer.
const CLOCK_AHEAD: Duration = DAY;

/// A line, as its tile says it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "SaidLine")]
pub(crate) struct Line {
    pub text: String,
    /// Without it, the line is there from now on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Time>,
    pub until: Time,
    /// The day on which its matter is due, in the calendar of whoever reads it. The page puts Today in order by it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<String>")]
    pub due: Option<Date>,
    /// The one change of what the tile holds that finishes its matter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<ItemChange>,
}

impl Line {
    /// The lines that a tile says, without those whose time is over; or why they are refused, for the tile's author.
    pub fn read_all(said: &Value, now: Time) -> Result<Vec<Self>, String> {
        let lines = said.as_array().ok_or("lines are a list of { text, from, until }; an empty list clears them")?;
        if lines.len() > LINES {
            return Err(format!("a tile says at most {LINES} lines"));
        }
        let read = |(at, line): (usize, &Value)| match line.as_object() {
            Some(line) => Self::read(line, now).map_err(|why| format!("line {}: {why}", at + 1)),
            None => Err(format!("line {} is not {{ text, from, until }}", at + 1)),
        };
        let mut lines = lines.iter().enumerate().map(read).collect::<Result<Vec<_>, _>>()?;
        lines.retain(|line| line.until > now);
        Ok(lines)
    }

    fn read(line: &Map<String, Value>, now: Time) -> Result<Self, String> {
        let text = text(line.get("text"), LINE_MOST)?;
        let until = time(line.get("until")).ok_or("until is required, a date and time such as 2026-12-24T00:00:00Z")?;
        let from = line.get("from").map(|from| time(Some(from)).ok_or("from must be a date and time such as 2026-12-23T00:00:00Z, or left out for \"from now on\""));
        let from = from.transpose()?;
        if from.is_some_and(|from| from >= until) {
            return Err("from must be before until".into());
        }
        if until > now + DAY * DAYS_AHEAD + CLOCK_AHEAD {
            return Err(format!("until may be at most {DAYS_AHEAD} days ahead; the tile says the line again when it is shown later"));
        }
        let due = line.get("due").map(|due| due.as_str().and_then(day).ok_or("due must be a day such as 2026-12-24, or left out")).transpose()?;
        let done = line.get("done").map(finishes).transpose().map_err(|why| format!("done {why}"))?;
        Ok(Self { text, from, until, due, done })
    }

    /// The thing in the tile that it is about, if finishing it changes one.
    pub fn thing(&self) -> Option<(&str, &str)> {
        self.done.as_ref().map(|done| (done.list(), done.id()))
    }
}

/// The change that finishes a line's matter. The hub fills in the day of whoever makes it, and nothing else.
fn finishes(said: &Value) -> Result<ItemChange, String> {
    let change = ItemChange::read(said, &[Word::Today])?;
    if change.can_be_seen() { Ok(change) } else { Err("needs a value besides \"$today\", so that the board can tell when it is done".into()) }
}

/// The text of the assistant's note and its end; or why it is refused.
pub(crate) fn read_note(said: &Value, now: Time) -> Result<(String, Time), String> {
    let note = said.as_object().ok_or("the note is { text, until }")?;
    let text = text(note.get("text"), NOTE_MOST)?;
    let until = time(note.get("until")).ok_or("until is required, a date and time such as 2026-12-24T18:00:00Z")?;
    if until <= now {
        return Err("until has passed already".into());
    }
    if until > now + DAY * DAYS_AHEAD {
        return Err(format!("until may be at most {DAYS_AHEAD} days ahead"));
    }
    Ok((text, until))
}

fn text(said: Option<&Value>, most: usize) -> Result<String, String> {
    let text = said.and_then(Value::as_str).map(trim).filter(|text| !text.is_empty()).ok_or("text is required")?;
    if code_points(text) > most {
        return Err(format!("text may have at most {most} characters"));
    }
    // With these a line could seem to stand under another tile's name. A soft hyphen does no harm.
    if text.contains(|c| is_hidden_in_name(c) && !matches!(c, '\u{ad}' | '\u{180e}')) {
        return Err("text is one line of plain text, without control characters or direction marks".into());
    }
    Ok(text.to_owned())
}

fn time(said: Option<&Value>) -> Option<Time> {
    said?.as_str().and_then(moment).map(Time)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[derive(Deserialize)]
    struct Cases {
        now: Time,
        lines: Vec<Case>,
        notes: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        said: Value,
        kept: Option<Value>,
        refused: Option<String>,
    }

    impl Case {
        fn outcome(self) -> (Value, Result<Value, String>) {
            (self.said, self.refused.map_or_else(|| Ok(self.kept.unwrap()), Err))
        }
    }

    #[test]
    fn takes_and_refuses_what_the_page_does() {
        let Cases { now, lines, notes } = serde_json::from_str(include_str!("../../../docs/test-vectors/today.json")).unwrap();
        for (said, outcome) in lines.into_iter().map(Case::outcome) {
            assert_eq!(Line::read_all(&said, now).map(|lines| json!(lines)), outcome, "{said}");
        }
        for (said, outcome) in notes.into_iter().map(Case::outcome) {
            assert_eq!(read_note(&said, now).map(|(text, until)| json!({ "text": text, "until": until })), outcome, "{said}");
        }
    }

    #[test]
    fn gives_the_clock_of_a_browser_a_day() {
        let now: Time = "2026-12-24T12:00:00.000Z".parse().unwrap();
        let says = |until| Line::read_all(&json!([{ "text": "Rent", "until": until }]), now).map(|lines| lines.len());
        assert_eq!(says("2027-01-24T12:00:00Z"), Ok(1));
        assert!(says("2027-01-24T12:00:01Z").unwrap_err().contains("at most 30 days ahead"));
    }
}
