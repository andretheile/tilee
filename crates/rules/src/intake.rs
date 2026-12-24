//! A tile's own reader of a file: a script in its folder, named by `intake` in its `widget.json`, that makes the
//! tile's new contents of one kind of file, without AI.
//!
//! It gets one JSON object on its standard input, `{ "file": "<path>", "name": "<its name>", "data": <the tile's
//! contents now, or null> }`, and prints one: the whole new contents and what it was not sure of, or a sentence that
//! says why it does not know this file:
//!
//! ```json
//! { "data": {}, "unsure": ["FB", "K2"] }
//! { "refuse": "This is no duty roster: there is no line with the days of a month." }
//! ```
//!
//! What it prints comes from a stranger's file, so nothing of it is written into the tile: it is proposed, and only
//! the person takes it over.
//!
//! The page decides too which files a reader takes (`rules/intake.ts`); `docs/test-vectors/intake.json` has the cases for
//! both.

use serde::Serialize;
use serde_json::Value;

use crate::checked::words;
use crate::json;
use crate::text::{cut, first_units, is_control_or_invisible, is_space, trim, units};

/// How long a reader may run, and how much it may print.
pub const SECONDS: u64 = 60;
pub const PRINTED_MAX_BYTES: usize = 1024 * 1024;

/// At most so many kinds of file per tile.
const KINDS_MAX: usize = 10;
/// Of what a reader was not sure of, so many are told of by name, each cut to a length; the others are counted.
const UNSURE_NAMED_MAX: usize = 50;
const UNSURE_MAX: usize = 40;
const REFUSAL_MAX: usize = 240;

/// The reader that a tile has.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Intake {
    pub command: String,
    /// The ends of the names of the files that it reads.
    files: Vec<String>,
}

/// What a reader printed.
#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    /// The whole new contents of the tile.
    Read { data: Value, unsure: Option<Unsure> },
    /// Why it does not know the file, in one line.
    Refused(String),
}

/// What a reader was not sure of: the first of them by name, and how many there are.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Unsure {
    pub names: Vec<String>,
    pub count: usize,
}

words! {
    /// Why a file was not read, which the page says in the person's words.
    Failure, "a reason why a file is not read" {
        /// The workspace has no closed place in which a reader could run.
        Fence = "fence",
        /// The file is not there, or cannot be.
        File = "file",
        /// The script ran too long.
        Time = "time",
        /// The script printed too much.
        Size = "size",
        /// The script failed, or printed no answer.
        Script = "script",
        /// Too many files wait.
        Busy = "busy",
        /// The tile changed all the while.
        Changed = "changed",
        /// Nothing came back at all.
        Away = "away",
    }
}

impl Intake {
    /// Whether it reads a file of this name.
    pub fn takes(&self, name: &str) -> bool {
        name.rsplit_once('.').is_some_and(|(before, end)| !before.is_empty() && self.files.contains(&end.to_lowercase()))
    }

    /// `intake` of a `widget.json`, or what is wrong with it.
    pub(crate) fn read(value: &Value) -> Result<Self, String> {
        let shape = "\"intake\" must be { \"command\": \"./intake.py\", \"files\": [\"xlsx\"] }, the script that reads a file for this tile and the kinds of file it knows";
        let object = value.as_object().ok_or(shape)?;
        if let Some((key, _)) = json::entries(object).find(|(key, _)| !["command", "files"].contains(&key.as_str()) && !key.starts_with('$')) {
            return Err(format!("{shape}; it has \"{}\", which it does not take", line(key, UNSURE_MAX)));
        }
        let command = object.get("command").and_then(Value::as_str).filter(|command| !trim(command).is_empty() && units(command) <= 500);
        let command = command.ok_or("\"intake.command\" must be a script in the tile's folder, such as \"./intake.py\"")?;
        let end = |file: &Value| file.as_str().filter(|end| (1..=8).contains(&end.len()) && end.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())).map(str::to_owned);
        let ends = object.get("files").and_then(Value::as_array).filter(|files| (1..=KINDS_MAX).contains(&files.len()));
        let ends: Option<Vec<_>> = ends.and_then(|files| files.iter().map(end).collect());
        let ends = ends.ok_or_else(|| format!("\"intake.files\" must be 1 to {KINDS_MAX} ends of file names in small letters and without the dot, such as [\"xls\", \"xlsx\"]"))?;
        Ok(Self { command: trim(command).to_owned(), files: once(ends) })
    }
}

impl Answer {
    /// What a reader printed, or what is wrong with it, for whoever builds the tile.
    pub fn read(printed: &str) -> Result<Self, String> {
        let not_one = if trim(printed).is_empty() { "the script printed nothing" } else { "what the script printed is not one JSON object" };
        let Some(Value::Object(mut answer)) = json::parse(printed).ok() else { return Err(not_one.into()) };
        if let Some((key, _)) = json::entries(&answer).find(|(key, _)| !["data", "unsure", "refuse"].contains(&key.as_str())) {
            return Err(format!("the script printed \"{}\", which an answer does not have (it has \"data\" and \"unsure\", or \"refuse\")", line(key, UNSURE_MAX)));
        }
        if let Some(why) = answer.get("refuse") {
            let why = refusal(why).filter(|_| answer.len() == 1);
            return why.map(Self::Refused).ok_or_else(|| "\"refuse\" must be one sentence saying why this is no file the script knows, and nothing beside it".into());
        }
        let data = answer.shift_remove("data").ok_or("the script printed no \"data\", the whole new contents of the tile")?;
        Ok(Self::Read { data, unsure: Unsure::read(answer.get("unsure"))? })
    }
}

impl Unsure {
    /// `unsure` of an answer; none when the reader was sure of everything.
    pub fn read(value: Option<&Value>) -> Result<Option<Self>, String> {
        let name = |one: &Value| match one {
            Value::String(text) => Some(line(text, UNSURE_MAX)),
            Value::Number(_) => Some(json::stringify(one)),
            _ => None,
        };
        let names: Option<Vec<_>> = match value {
            None | Some(Value::Null) => return Ok(None),
            Some(Value::Array(list)) => list.iter().map(name).collect(),
            Some(_) => None,
        };
        let names = names.ok_or("\"unsure\" must be a list of short texts, what the script did not know, such as [\"FB\", \"K2\"]")?;
        let mut names = once(names.into_iter().filter(|name| !name.is_empty()));
        let count = names.len();
        names.truncate(UNSURE_NAMED_MAX);
        Ok((count > 0).then_some(Self { names, count }))
    }
}

/// The sentence with which a reader refuses a file, as it is shown; none when it says nothing.
pub fn refusal(value: &Value) -> Option<String> {
    value.as_str().map(|text| line(text, REFUSAL_MAX)).filter(|line| !line.is_empty())
}

/// Each text once, where it was first.
fn once(texts: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    texts.into_iter().filter(|text| seen.insert(text.clone())).collect()
}

/// A text on one line without what does not show, cut to `max` characters.
fn line(text: &str, max: usize) -> String {
    let gone = |c: char| is_control_or_invisible(c) || is_space(c) || matches!(c, '\u{61c}' | '\u{2066}'..='\u{2069}');
    // What a script prints may be long, so it is cut roughly first.
    let line = first_units(text, max * 8).split(gone).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    cut(&line, max).into_owned()
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::json;

    use super::*;

    fn unsure(names: &[&str], count: usize) -> Option<Unsure> {
        Some(Unsure { names: names.iter().map(|name| (*name).to_owned()).collect(), count })
    }

    #[test]
    fn a_reader_prints_the_whole_contents_or_why_it_knows_no_such_file() {
        let read = |unsure| Answer::Read { data: json!({ "days": [1] }), unsure };
        assert_eq!(Answer::read(r#"{ "data": { "days": [1] } }"#), Ok(read(None)));
        assert_eq!(Answer::read(r#"{ "data": { "days": [1] }, "unsure": null }"#), Ok(read(None)));
        assert_eq!(Answer::read(r#"{ "unsure": ["FB", " K2\n", 7.0, "FB", " "], "data": { "days": [1] } }"#), Ok(read(unsure(&["FB", "K2", "7"], 3))));
        assert_eq!(Answer::read(r#"{ "data": null }"#), Ok(Answer::Read { data: Value::Null, unsure: None }));
        assert_eq!(Answer::read(r#"{ "refuse": "No duty\nroster." }"#), Ok(Answer::Refused("No duty roster.".into())));
    }

    #[test]
    fn what_is_no_answer_is_said_to_whoever_builds_the_tile() {
        let refuse = "\"refuse\" must be one sentence saying why this is no file the script knows, and nothing beside it";
        for (printed, why) in [
            (" \n", "the script printed nothing"),
            ("read 3 lines\n{}", "what the script printed is not one JSON object"),
            ("[]", "what the script printed is not one JSON object"),
            ("{}", "the script printed no \"data\", the whole new contents of the tile"),
            (r#"{ "data": 1, "note": 1, "7": 1 }"#, "the script printed \"7\", which an answer does not have (it has \"data\" and \"unsure\", or \"refuse\")"),
            (r#"{ "data": 1, "unsure": [{}] }"#, "\"unsure\" must be a list of short texts, what the script did not know, such as [\"FB\", \"K2\"]"),
            (r#"{ "data": 1, "unsure": "FB" }"#, "\"unsure\" must be a list of short texts, what the script did not know, such as [\"FB\", \"K2\"]"),
            (r#"{ "refuse": "No.", "data": 1 }"#, refuse),
            (r#"{ "refuse": " " }"#, refuse),
            (r#"{ "refuse": 5 }"#, refuse),
        ] {
            assert_eq!(Answer::read(printed), Err(why.into()), "{printed}");
        }
    }

    #[test]
    fn what_a_reader_says_is_short_and_shows_what_it_is() {
        let many: Vec<_> = (0..60).map(|at| json!(at)).collect();
        let told = Unsure::read(Some(&json!(many))).unwrap().unwrap();
        assert_eq!((told.names.len(), told.count), (50, 60));
        let long = Unsure::read(Some(&json!(["🙂".repeat(41)]))).unwrap().unwrap();
        assert_eq!(long.names, ["🙂".repeat(39) + "…"]);
        assert_eq!(refusal(&json!("a\u{202e}b\u{200b}\tc")).as_deref(), Some("a b c"));
        assert_eq!(refusal(&json!("x".repeat(9999))).map(|line| line.chars().count()), Some(240));
    }

    #[test]
    fn a_reader_knows_a_file_by_the_end_of_its_name() {
        let intake = Intake::read(&json!({ "command": " ./intake.py ", "files": ["xls", "xlsx", "xls"], "$note": 1 })).unwrap();
        assert_eq!(json!(intake), json!({ "command": "./intake.py", "files": ["xls", "xlsx"] }));

        #[derive(Deserialize)]
        struct Cases {
            files: Vec<String>,
            names: Vec<(String, bool)>,
        }
        let Cases { files, names } = serde_json::from_str(include_str!("../../../docs/test-vectors/intake.json")).unwrap();
        let intake = Intake { files, ..intake };
        for (name, takes) in names {
            assert_eq!(intake.takes(&name), takes, "{name:?}");
        }
    }
}
