//! What an assistant suggests about the notes: two that disagree, one that is over, two pages for the same thing.
//!
//! It stands beside the pages in a file of its own, for a suggestion changes no page. It names a fact by its id and the
//! hash of its line, and is gone when that is another line now. What the person did not follow stays there, so that
//! nobody suggests it again.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::messages::{MarkId, Reason};
use super::page::one_line;
use super::source::FactId;
use super::{PATH_MAX, SAYS_MAX};
use crate::hash::Sha256;
use crate::json;
use crate::text::units;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Marks {
    #[serde(rename = "marks")]
    pub all: Vec<Mark>,
    /// The person does not want to be offered that an assistant tidies up.
    #[serde(rename = "noOffer", skip_serializing_if = "std::ops::Not::not")]
    pub no_offer: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Mark {
    pub id: MarkId,
    pub why: Reason,
    pub of: Vec<Marked>,
    pub says: String,
    /// The person did not follow it.
    pub kept: bool,
}

/// What a suggestion is about: a fact as it was, or a page by its file's name. A page that is over is another one once
/// something was added to it, so that one has a hash too.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Marked {
    Fact { fact: FactId, sha: Sha256 },
    Page { page: String, sha: Option<Sha256> },
}

/// Suggestions kept for one set.
pub(crate) const MARKS_MAX: usize = 300;

impl Marks {
    /// Reads the suggestions, whatever is in the file: what is none is left out.
    pub fn read(file: &str) -> Self {
        let file = json::parse(file).unwrap_or_default();
        let mut all: Vec<Mark> = Vec::new();
        for mark in file["marks"].as_array().into_iter().flatten().take(2 * MARKS_MAX).filter_map(Mark::read) {
            if !all.iter().any(|other| other.id == mark.id) {
                all.push(mark);
            }
        }
        Self { all, no_offer: file["noOffer"] == true }
    }

    /// The suggestions as their file. Past the limit the oldest go, first those that the person did not follow.
    pub fn text(&self) -> String {
        let mut over = self.all.len().saturating_sub(MARKS_MAX);
        let mut kept = self.clone();
        kept.all.retain(|mark| {
            let goes = mark.kept && over > 0;
            over -= usize::from(goes);
            !goes
        });
        kept.all.drain(..over);
        format!("{}\n", json::stringify_indented(&serde_json::to_value(kept).unwrap_or_default()))
    }
}

impl Mark {
    fn read(mark: &Value) -> Option<Self> {
        let why = mark["why"].as_str()?.parse().ok().filter(|why| *why != Reason::Other)?;
        let of = mark["of"].as_array()?.iter().map(Marked::read).collect::<Option<Vec<_>>>()?;
        let is_whole = of.len() == if why == Reason::Over { 1 } else { 2 };
        is_whole.then_some(Self {
            id: mark["id"].as_str()?.try_into().ok()?,
            why,
            of,
            says: one_line(mark["says"].as_str().unwrap_or_default(), SAYS_MAX),
            kept: mark["kept"] == true,
        })
    }

    /// Whether two suggestions say the same of the same notes, in whatever order.
    pub(crate) fn says_the_same(&self, other: &Self) -> bool {
        let sorted = |mark: &Self| {
            let mut of = mark.of.clone();
            of.sort();
            of
        };
        self.why == other.why && sorted(self) == sorted(other)
    }
}

impl Marked {
    fn read(note: &Value) -> Option<Self> {
        let marked = Self::deserialize(note).ok()?;
        match &marked {
            // Without a hash it has to say so.
            Self::Page { page, .. } => (units(page) <= PATH_MAX && note.get("sha").is_some()).then_some(marked),
            Self::Fact { .. } => Some(marked),
        }
    }
}
