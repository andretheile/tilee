//! One thing that is wrong with a file, or that would be better.

use std::fmt;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_rules::said::{Said, Sentence};
use tilee_rules::text;

/// At most this many places of one kind are looked for in one text: enough to mend it by.
pub(crate) const MOST: usize = 100;

/// Where the lines of a text end.
pub(crate) struct Lines(Vec<usize>);

impl Lines {
    pub fn of(text: &str) -> Self {
        Self(text.match_indices('\n').map(|(at, _)| at).collect())
    }

    /// The line, from 1, of a place of the text.
    pub fn line(&self, at: usize) -> usize {
        self.0.partition_point(|end| *end < at) + 1
    }
}

/// Something about one file, for the person whose tile it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "LibraryProblem")]
pub struct Problem {
    pub file: String,
    /// The line, from 1; none for the whole file.
    pub line: Option<usize>,
    pub reason: Reason,
    pub message: String,
    /// The same as a code, for the page's own sentence.
    #[serde(rename = "messageSaid", default, skip_serializing_if = "Option::is_none")]
    pub said: Option<Said>,
}

/// What kind of problem it is, for a program that reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "LibraryFault")]
pub enum Reason {
    // Its files.
    Missing,
    NotAllowed,
    TooLarge,
    TooLargeTotal,
    NotText,
    Link,
    InvalidJson,
    // What is in widget.json.
    WidgetJson,
    ControlCharacters,
    ScriptMissing,
    Embed,
    Site,
    Memory,
    ScriptTile,
    Script,
    Queries,
    Jobs,
    Project,
    From,
    // What a gallery says of an idea or a project, and what stands beside the tile there.
    Name,
    Index,
    Version,
    Hash,
    IdeaJson,
    Licence,
    ProjectJson,
    Lock,
    LookJson,
    // What stands in a text.
    Email,
    LooksLikeKey,
    OwnerData,
    SecretValue,
    Playbook,
    Page,
    // What would be better.
    CoverField,
    CoverSize,
}

/// As a program reads it.
impl fmt::Display for Reason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.serialize(f)
    }
}

impl Problem {
    pub(crate) fn new(file: &str, line: impl Into<Option<usize>>, reason: Reason, sentence: Sentence) -> Self {
        Self { file: file.to_owned(), line: line.into(), reason, message: sentence.text, said: sentence.said }
    }
}

/// A name that somebody else gave to a file, as a problem names it: in one line, of 200 characters at most.
pub(crate) fn shown_name(name: &str) -> String {
    let line = text::spaced(name, |c| c.is_ascii_control());
    text::first_units(text::trim(&line), 200).to_owned()
}
