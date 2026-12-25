//! A job's one question, and the digest of its definition.
//!
//! The question is `ask` in a job of `widget.json`, and the person answers it where the job is started. The
//! answer reaches the job's script as the environment variable `BOARD_JOB_INPUT`.
//!
//! ```json
//! { "label": "How far back", "type": "choice", "default": "730",
//!   "choices": [{ "value": "365", "label": "The last year" }, { "value": "730", "label": "The last two years" }] }
//! { "label": "From which day", "type": "date", "min": "2010-01-01", "max": "today", "default": "2024-01-01" }
//! ```
//!
//! - `choice`: 2 to 8 choices, each a `value` (1 to 64 of `A-Z a-z 0-9 . _ -`) and a `label`, values each
//!   once; `default`, optional, one of the values.
//! - `date`: a day that the calendar has. `min` and `max`, optional, each a day or `today` (the person's day
//!   as the page knows it; the hub and the runner, which do not know the person's zone, take today in UTC
//!   with a day of slack either way). `default`, optional, a day within them.
//! - A `label` is plain text of 1 to 80 characters, with no control or direction characters; it is the tile
//!   author's text, shown as text only.
//! - Nothing else: a key that a question does not have is a fault.
//!
//! The page has the same rule (`shell/src/rules/job-ask.ts`); `docs/test-vectors/job-ask.json` has the cases for both.

use std::ops::Deref;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::clock::{self, Date};
use crate::text::{code_points, first_units, trim};
use crate::{hash, json};

/// The hub and the runner take today in UTC, and this many days of slack either way.
pub const TODAY_SLACK_DAYS: i64 = 1;
/// The most characters of a question's or a choice's label.
const LABEL_MAX: usize = 80;
/// A choice question has this many choices, at least and at most.
const CHOICES_MIN: usize = 2;
const CHOICES_MAX: usize = 8;

/// A question as `widget.json` has it, its labels trimmed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "lowercase")]
#[schemars(rename = "JobAsk")]
pub enum Ask {
    Choice {
        label: String,
        choices: Vec<Choice>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        default: Option<String>,
    },
    Date {
        label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<Bound>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<Bound>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[schemars(with = "Option<String>")]
        default: Option<Date>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "JobAskChoice")]
pub struct Choice {
    /// What the script gets, as it is.
    pub value: String,
    pub label: String,
}

/// The first or the last day that an answer may be.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
#[schemars(inline, with = "String")]
pub enum Bound {
    Day(Date),
    Today(Today),
}

/// The word `today`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Today {
    Today,
}

/// What is wrong with a question: the field, under the job (`ask.choices`), and the rule it breaks.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{field} {rule}")]
pub struct Problem {
    pub field: String,
    pub rule: String,
}

/// Why an answer is not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    Missing,
    NotAsked,
    NotAChoice,
    NotADay,
    TooEarly,
    TooLate,
}

type Checked<T> = Result<T, Problem>;

fn fail<T>(field: impl Into<String>, rule: impl Into<String>) -> Checked<T> {
    Err(Problem { field: field.into(), rule: rule.into() })
}

impl Ask {
    /// Reads a job's `ask`, whatever stands there.
    pub fn read(raw: &Value) -> Checked<Self> {
        let Some(raw) = raw.as_object() else { return fail("ask", r#"must be one question, { "label", "type": "choice" or "date", … }"#) };
        match raw.get("type").and_then(Value::as_str) {
            Some("choice") => Self::read_choice(raw),
            Some("date") => Self::read_date(raw),
            _ => fail("ask.type", r#"must be "choice" or "date""#),
        }
    }

    fn read_choice(raw: &Map<String, Value>) -> Checked<Self> {
        only(raw, &["label", "type", "choices", "default"], "ask")?;
        let label = read_label(raw.get("label"), "ask.label")?;
        let Some(list) = raw.get("choices").and_then(Value::as_array).filter(|list| (CHOICES_MIN..=CHOICES_MAX).contains(&list.len())) else {
            return fail("ask.choices", format!(r#"must be {CHOICES_MIN} to {CHOICES_MAX} choices, each {{ "value", "label" }}"#));
        };
        let mut choices: Vec<Choice> = Vec::with_capacity(list.len());
        for (i, choice) in list.iter().enumerate() {
            let field = format!("ask.choices[{i}]");
            let Some(choice) = choice.as_object() else { return fail(field, r#"must be { "value", "label" }"#) };
            only(choice, &["value", "label"], &field)?;
            let Some(value) = choice.get("value").and_then(Value::as_str).filter(|value| is_choice_value(value)) else {
                return fail(format!("{field}.value"), r#"must be 1 to 64 letters, digits, ".", "_" or "-""#);
            };
            if choices.iter().any(|before| before.value == value) {
                return fail(format!("{field}.value"), format!(r#"is "{value}" a second time"#));
            }
            choices.push(Choice { value: value.to_owned(), label: read_label(choice.get("label"), &format!("{field}.label"))? });
        }
        let default = match raw.get("default") {
            None => None,
            Some(default) => match choices.iter().find(|choice| *default == choice.value) {
                Some(choice) => Some(choice.value.clone()),
                None => return fail("ask.default", "must be one of the choices' values"),
            },
        };
        Ok(Self::Choice { label, choices, default })
    }

    fn read_date(raw: &Map<String, Value>) -> Checked<Self> {
        only(raw, &["label", "type", "min", "max", "default"], "ask")?;
        let label = read_label(raw.get("label"), "ask.label")?;
        let bound = |key: &str| match raw.get(key) {
            None => Ok(None),
            Some(bound) if bound == "today" => Ok(Some(Bound::Today(Today::Today))),
            Some(bound) => match read_day(bound) {
                Some(day) => Ok(Some(Bound::Day(day))),
                None => fail(format!("ask.{key}"), r#"must be a day, such as "2020-01-01", or "today""#),
            },
        };
        let (min, max) = (bound("min")?, bound("max")?);
        let day = |bound: Option<Bound>| match bound {
            Some(Bound::Day(day)) => Some(day),
            _ => None,
        };
        let (first, last) = (day(min), day(max));
        if first.zip(last).is_some_and(|(first, last)| first > last) {
            return fail("ask.min", r#"must not be after "max""#);
        }
        let default = match raw.get("default") {
            None => None,
            Some(default) => {
                let Some(day) = read_day(default) else { return fail("ask.default", r#"must be a day, such as "2024-01-01""#) };
                if first.is_some_and(|first| day < first) || last.is_some_and(|last| day > last) {
                    return fail("ask.default", r#"must be within "min" and "max""#);
                }
                Some(day)
            }
        };
        Ok(Self::Date { label, min, max, default })
    }

    /// What it asks, as the page shows it.
    pub fn label(&self) -> &str {
        let (Self::Choice { label, .. } | Self::Date { label, .. }) = self;
        label
    }

    /// The first and the last day that an answer may be; see [`check_answer`](Self::check_answer).
    pub fn days(&self, today: Date, slack: i64) -> (Option<Date>, Option<Date>) {
        let Self::Date { min, max, .. } = self else { return (None, None) };
        let day = |bound: Bound, slack| match bound {
            Bound::Day(day) => day,
            Bound::Today(_) => clock::days_after(today, slack),
        };
        (min.map(|min| day(min, -slack)), max.map(|max| day(max, slack)))
    }

    /// Whether `input` answers the question. `today` is the day it is and `slack` how many days either way of it
    /// `today` may mean: [`TODAY_SLACK_DAYS`] for who does not know the person's zone.
    pub fn check_answer(&self, input: Option<&Value>, today: Date, slack: i64) -> Result<(), Refusal> {
        let input = input.filter(|input| *input != "").ok_or(Refusal::Missing)?;
        match self {
            Self::Choice { choices, .. } => choices.iter().any(|choice| *input == choice.value).then_some(()).ok_or(Refusal::NotAChoice),
            Self::Date { .. } => {
                let day = read_day(input).ok_or(Refusal::NotADay)?;
                let (first, last) = self.days(today, slack);
                if first.is_some_and(|first| day < first) {
                    return Err(Refusal::TooEarly);
                }
                if last.is_some_and(|last| day > last) {
                    return Err(Refusal::TooLate);
                }
                Ok(())
            }
        }
    }

    /// The question as a job's digest holds it: its keys in order, so that the hub and the runner write the same text.
    fn digested(&self) -> Value {
        let mut part = Map::new();
        let mut put = |key: &str, value: Option<Value>| {
            if let Some(value) = value {
                part.insert(key.to_owned(), value);
            }
        };
        match self {
            Self::Choice { label, choices, default } => {
                put("choices", Some(choices.iter().map(|choice| json!({ "label": choice.label, "value": choice.value })).collect()));
                put("default", default.as_deref().map(Value::from));
                put("label", Some(label.as_str().into()));
                put("type", Some("choice".into()));
            }
            Self::Date { label, min, max, default } => {
                put("default", default.map(|day| day.to_string().into()));
                put("label", Some(label.as_str().into()));
                put("max", max.map(Bound::text));
                put("min", min.map(Bound::text));
                put("type", Some("date".into()));
            }
        }
        part.into()
    }
}

impl Bound {
    fn text(self) -> Value {
        match self {
            Self::Day(day) => day.to_string().into(),
            Self::Today(_) => "today".into(),
        }
    }
}

/// Whether `input` is an answer to what a job asks; a job that asks nothing gets none.
pub fn check_answer(ask: Option<&Ask>, input: Option<&Value>, today: Date, slack: i64) -> Result<(), Refusal> {
    match (ask, input) {
        (Some(ask), input) => ask.check_answer(input, today, slack),
        (None, None) => Ok(()),
        (None, Some(_)) => Err(Refusal::NotAsked),
    }
}

/// A choice's value, which the script gets as it is.
fn is_choice_value(value: &str) -> bool {
    (1..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn read_day(value: &Value) -> Option<Date> {
    clock::day(value.as_str()?)
}

fn read_label(raw: Option<&Value>, field: &str) -> Checked<String> {
    let label = raw.and_then(Value::as_str).unwrap_or_default();
    let trimmed = trim(label);
    if trimmed.is_empty() {
        return fail(field, "must be a short text");
    }
    if code_points(trimmed) > LABEL_MAX {
        return fail(field, format!("must be at most {LABEL_MAX} characters"));
    }
    if label.contains(is_no_label) {
        return fail(field, "must be plain text, without control or direction characters");
    }
    Ok(trimmed.to_owned())
}

/// What a label may not hold. Not [`is_control_or_bidi`](crate::text::is_control_or_bidi), which the other
/// checks of a text in one line use: this one lets U+061C, U+2028 and U+2029 through, as `bin/board` does.
/// Whether that is meant is not known.
fn is_no_label(c: char) -> bool {
    c.is_control() || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn only(raw: &Map<String, Value>, allowed: &[&str], field: &str) -> Checked<()> {
    let Some((extra, _)) = json::entries(raw).find(|(key, _)| !allowed.contains(&key.as_str())) else { return Ok(()) };
    let takes: Vec<_> = allowed.iter().map(|key| format!("\"{key}\"")).collect();
    fail(field, format!("has \"{}\", which a question of this type does not have (it takes {})", first_units(extra, 40), takes.join(", ")))
}

/// What of a job the person was shown: whatever is here cannot change between their start and the run.
#[derive(Clone, Copy, Debug)]
pub struct Shown<'a, S> {
    /// As the manifest has it, without the white space around it.
    pub command: &'a str,
    pub limit_ms: u64,
    /// The names of the secrets it gets, in any order.
    pub secrets: &'a [S],
    /// The project whose user runs it, so that a job the person started cannot run as another project's.
    pub project: Option<&'a str>,
    /// Its question, so that an answer is never given to another question.
    pub ask: Option<&'a Ask>,
}

/// The digest of a job's definition: what the page showed a person of a job before they started it, as one
/// short word. The hub sends it with the start, the runner makes it again from the `widget.json` it has now,
/// and starts nothing when the two differ.
///
/// It is the SHA-256 of the JSON text `{"command":…,"limit":<minutes>,"secrets":[…]}`: the limit in whole
/// minutes, the secrets' names sorted, each once. A project's job has `"project"` before `"secrets"`, and a
/// job that asks has its question first. The text is fixed: a hub and a runner of different versions compare
/// it, so a field may only be added for jobs that have not had it, and stands there only for those.
pub fn digest<S: Deref<Target = str>>(job: Shown<'_, S>) -> String {
    let mut secrets: Vec<&str> = job.secrets.iter().map(Deref::deref).collect();
    secrets.sort_unstable();
    secrets.dedup();
    let mut text = Map::new();
    if let Some(ask) = job.ask {
        text.insert("ask".into(), ask.digested());
    }
    text.insert("command".into(), job.command.into());
    text.insert("limit".into(), ((job.limit_ms + 30_000) / 60_000).into());
    if let Some(project) = job.project.filter(|project| !project.is_empty()) {
        text.insert("project".into(), project.into());
    }
    text.insert("secrets".into(), secrets.into());
    hash::sha256(json::stringify(&text.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn how_far() -> Value {
        json!({ "type": "choice", "label": "How far back", "choices": [
            { "value": "365", "label": "The last year" }, { "value": "730", "label": "The last two years" }, { "value": "1825", "label": "The last five years" },
        ], "default": "730" })
    }

    fn from_day() -> Value {
        json!({ "type": "date", "label": "From which day", "min": "2010-01-01", "max": "today", "default": "2024-01-01" })
    }

    /// What the runner and the page read alike.
    #[derive(Deserialize)]
    struct Cases {
        today: String,
        questions: Vec<Question>,
        answers: Vec<Answered>,
    }

    #[derive(Deserialize)]
    struct Question {
        written: Value,
        ask: Option<Value>,
        problem: Option<String>,
    }

    #[derive(Deserialize)]
    struct Answered {
        ask: Option<Value>,
        input: Option<Value>,
        slack: i64,
        refusal: Value,
    }

    fn cases() -> Cases {
        serde_json::from_str(include_str!("../../../docs/test-vectors/job-ask.json")).unwrap()
    }

    #[test]
    fn reads_a_question_and_writes_it_as_it_is_kept() {
        for Question { written, ask, problem } in cases().questions {
            match Ask::read(&written) {
                Ok(read) => {
                    let kept = serde_json::to_string(&read).unwrap();
                    assert_eq!(Some(&kept), ask.map(|ask| ask.to_string()).as_ref(), "{written}");
                    assert_eq!(serde_json::from_str::<Ask>(&kept).unwrap(), read);
                }
                Err(why) => assert_eq!(Some(why.to_string()), problem, "{written}"),
            }
        }
    }

    #[test]
    fn checks_an_answer() {
        let Cases { today, answers, .. } = cases();
        for Answered { ask, input, slack, refusal } in answers {
            let ask = ask.map(|ask| Ask::read(&ask).unwrap());
            let is = check_answer(ask.as_ref(), input.as_ref(), clock::day(&today).unwrap(), slack);
            assert_eq!(json!(is.err()), refusal, "{input:?}");
        }
    }

    #[test]
    fn a_digest_is_of_one_text() {
        let digest = |command: &str, minutes: u64, secrets: &[&str], project: Option<&str>, ask: Option<Value>| {
            let ask = ask.map(|ask| Ask::read(&ask).unwrap());
            super::digest(Shown { command, limit_ms: minutes * 60_000, secrets, project, ask: ask.as_ref() })
        };
        let import = r#"{"ask":{"choices":[{"label":"The last year","value":"365"},{"label":"The last two years","value":"730"},{"label":"The last five years","value":"1825"}],"default":"730","label":"How far back","type":"choice"},"command":"./job.mjs import","limit":360,"secrets":[]}"#;
        assert_eq!(digest("./job.mjs import", 360, &[], None, Some(how_far())), hash::sha256(import));
        let since =
            r#"{"ask":{"default":"2024-01-01","label":"From which day","max":"today","min":"2010-01-01","type":"date"},"command":"./job.mjs since","limit":60,"secrets":[]}"#;
        assert_eq!(digest("./job.mjs since", 60, &[], None, Some(from_day())), hash::sha256(since));
        let project = r#"{"command":"./job.mjs","limit":1,"project":"coach","secrets":["A_KEY","B_KEY"]}"#;
        assert_eq!(digest("./job.mjs", 1, &["B_KEY", "A_KEY", "B_KEY"], Some("coach"), None), hash::sha256(project));
    }
}
