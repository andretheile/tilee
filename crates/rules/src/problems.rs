//! What is wrong in the files of a board, for the person and for the agent that has to mend it. A broken file never
//! keeps a board from being shown: what can be read of it is used, and the rest is said here.

use indexmap::IndexMap;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::said::{Said, Sentence};
use crate::text::first_units;
use crate::{json, say};

/// How many problems of one file are listed. What somebody uploads decides how many there could be, and they go out
/// with every answer that has the board.
const PER_FILE: usize = 40;

/// How many fields of one object that nobody knows are named one by one.
const NAMED: usize = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub enum Level {
    Warning,
    Error,
}

/// One thing that is wrong in a file.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub level: Level,
    /// The file, from the workspace's folder on: `widgets/todo/widget.json`.
    pub file: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_said: Option<Said>,
}

/// The problems of a board's files, gathered while they are read.
#[derive(Debug, Default)]
pub struct Problems {
    listed: Vec<Problem>,
    files: IndexMap<String, Count>,
    first: Option<String>,
}

#[derive(Debug)]
struct Count {
    listed: usize,
    left_out: u32,
    worst: Level,
}

impl Problems {
    /// Something that keeps a part of the file from being used. `outcome` is the end of the sentence that says what is
    /// done about it (`; using "auto"`), if it has one.
    pub fn error(&mut self, file: &str, what: Sentence, outcome: &str) {
        self.add(Level::Error, file, what, outcome);
    }

    /// Something in the file that is ignored.
    pub fn warning(&mut self, file: &str, what: Sentence, outcome: &str) {
        self.add(Level::Warning, file, what, outcome);
    }

    /// All of them in their order: 40 of each file at most, and then how many more a file has.
    pub fn list(mut self) -> Vec<Problem> {
        for (file, count) in self.files.into_iter().filter(|(_, count)| count.left_out > 0) {
            self.listed.push(Problem::new(count.worst, &file, say!("problem.more_problems", n = count.left_out)));
        }
        self.listed
    }

    /// The first thing that is wrong, without what is done about it: for what the page sends, of which nothing is taken
    /// unless all of it is right.
    pub(crate) fn first(&self) -> Option<&str> {
        self.first.as_deref()
    }

    /// The JSON of a file; when it is none, that is the problem.
    pub(crate) fn json(&mut self, file: &str, text: &str) -> Option<Value> {
        let read = json::parse(text.strip_prefix('\u{feff}').unwrap_or(text));
        read.map_err(|error| self.error(file, say!("problem.invalid_json", error = error.to_string()), "")).ok()
    }

    /// Fields that nobody knows are ignored, and said: the first ten by their names. One that begins with `$`
    /// (`$schema`) is nobody's concern. `part` is where the object stands in the file (`pinned[3]`), or empty.
    pub(crate) fn unknown_fields(&mut self, file: &str, part: &str, object: &Map<String, Value>, known: &[&str]) {
        let mut unknown = json::entries(object).map(|(key, _)| key.as_str()).filter(|key| !known.contains(key) && !key.starts_with('$'));
        for key in unknown.by_ref().take(NAMED) {
            let key = first_units(key, 80);
            let field = if part.is_empty() || key.starts_with('[') { format!("{part}{key}") } else { format!("{part}.{key}") };
            self.warning(file, say!("problem.unknown_field", field = field), " and is ignored");
        }
        match unknown.count() {
            0 => {}
            more if part.is_empty() => self.warning(file, say!("problem.more_fields", n = more), ""),
            more => self.warning(file, say!("problem.more_fields_in", n = more, where = part), ""),
        }
    }

    /// `version` is 1 or left out: any other is a format that this Tilee does not know.
    pub(crate) fn version(&mut self, file: &str, object: &Map<String, Value>) {
        if let Some(version) = object.get("version").filter(|version| json::whole(version) != Some(1)) {
            self.error(file, say!("problem.version", found = json::stringify(version)), "");
        }
    }

    fn add(&mut self, level: Level, file: &str, what: Sentence, outcome: &str) {
        self.first.get_or_insert_with(|| what.text.strip_suffix(outcome).unwrap_or(&what.text).to_owned());
        let count = self.files.entry(file.to_owned()).or_insert(Count { listed: 0, left_out: 0, worst: Level::Warning });
        if count.listed < PER_FILE {
            count.listed += 1;
            self.listed.push(Problem::new(level, file, what));
        } else {
            count.left_out += 1;
            count.worst = count.worst.max(level);
        }
    }
}

impl Problem {
    fn new(level: Level, file: &str, what: Sentence) -> Self {
        Self { level, file: file.to_owned(), message: what.text, message_said: what.said }
    }
}
