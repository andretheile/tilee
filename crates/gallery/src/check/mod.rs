//! What a person learns about a tile before it is handed on to others: what is wrong with its files, and what
//! would be better.
//!
//! Every text here is hostile: somebody's agent wrote it, and everybody on the server would get it. So nothing
//! here fails on a text, and each check takes time that grows with the length of what it reads and with nothing
//! else. A check is the first line of defence and never the only one: a tile runs in its frame under its
//! policy, whatever its text says.

mod cover;
mod html;
mod page;
mod private;
mod reading;

use serde::{Deserialize, Serialize};
use tilee_rules::said::{Said, Sentence};

pub use cover::cover_warnings;
pub use page::page_faults;
pub use private::private_lines;

/// At most this many places of one kind are looked for in one text: enough to mend it by.
const MOST: usize = 100;

/// Where the lines of a text end.
struct Lines(Vec<usize>);

impl Lines {
    fn of(text: &str) -> Self {
        Self(text.match_indices('\n').map(|(at, _)| at).collect())
    }

    /// The line, from 1, of a place of the text.
    fn line(&self, at: usize) -> usize {
        self.0.partition_point(|end| *end < at) + 1
    }
}

/// Something about one file, for the person whose tile it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Problem {
    pub file: String,
    /// The line, from 1; none for the whole file.
    pub line: Option<usize>,
    pub reason: Reason,
    pub message: String,
    #[serde(rename = "messageSaid", default, skip_serializing_if = "Option::is_none")]
    pub said: Option<Said>,
}

/// What kind of problem it is, for a program that reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Email,
    LooksLikeKey,
    OwnerData,
    Page,
    CoverField,
    CoverSize,
}

impl Problem {
    fn new(file: &str, line: impl Into<Option<usize>>, reason: Reason, sentence: Sentence) -> Self {
        Self { file: file.to_owned(), line: line.into(), reason, message: sentence.text, said: sentence.said }
    }
}
