//! What the runner, the hub and the page tell each other about notes.
//!
//! These are lists of entries, never files: whoever answers can leave one out, and then nothing says that it did.

use jiff::civil::Date;
use schemars::JsonSchema;
use serde::de::Error;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use super::page::LINK_MAX;
use super::source::{FactId, Far, PageId, Source, Stamp};
use super::{ABOUT_MAX, DEPTH_MAX, FACT_MAX, FILE_BYTES_MAX, PATH_MAX, SAYS_MAX, WHY_MAX};
use crate::checked::{Not, checked_text, words};
use crate::hash::Sha256;
use crate::json::{self, OrNull, said};
use crate::text::{code_points, units};

words! {
    /// What a page is about.
    #[derive(Default)]
    PageKind, "a kind of page" { Person = "person", Place = "place", Plan = "plan", Habit = "habit", #[default] Topic = "topic" }
}

checked_text! {
    /// A file of a set, as a question or a change may name it: plain names, with at most three folders before the last.
    NotePath, check_path, Not
}

checked_text! {
    /// The id of a suggestion: `c-3c8q1dzt`.
    MarkId, check_mark_id, Not
}

/// Which fact a change is about: its line as it was read, by its hash, and its id where it had one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NoteFactRef")]
pub struct FactRef {
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<FactId>")]
    pub id: Option<FactId>,
    pub sha: Sha256,
}

/// What the person does with their notes. A change names what it was made from: when that is another one by now, nothing
/// is changed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "do", rename_all = "kebab-case", deny_unknown_fields)]
#[schemars(rename = "NoteChange")]
pub enum Change {
    /// Another text for a fact.
    Change {
        path: NotePath,
        fact: FactRef,
        #[serde(deserialize_with = "fact_text")]
        text: String,
    },
    /// A fact deleted.
    Drop { path: NotePath, fact: FactRef },
    /// Another text for a file. Without a hash one that is not there, to put back what was deleted.
    Text {
        path: NotePath,
        #[serde(deserialize_with = "said")]
        #[schemars(with = "OrNull<Sha256>")]
        sha: Option<Sha256>,
        #[serde(deserialize_with = "file_text")]
        text: String,
    },
    /// A file deleted. Without a hash one that cannot be shown, whatever its name is.
    Delete {
        #[serde(deserialize_with = "any_path")]
        path: String,
        #[serde(deserialize_with = "said")]
        #[schemars(with = "OrNull<Sha256>")]
        sha: Option<Sha256>,
    },
    /// Everything in the set deleted.
    Clear {},
    /// What somebody else wrote is right.
    Confirm { path: NotePath, fact: FactRef },
    /// A suggestion is not followed, or is open again.
    Keep { id: MarkId, kept: bool },
    /// Nobody is to offer that an assistant tidies up.
    NoOffer {},
    /// A fact from a tile that says something else by now is right all the same, with what the tile holds now as its
    /// stamp, or none when the thing is no longer in the tile.
    Still {
        path: NotePath,
        fact: FactRef,
        #[serde(deserialize_with = "said")]
        #[schemars(with = "OrNull<Stamp>")]
        stamp: Option<Stamp>,
    },
    /// A page is put into its form, so that all of it has lasting ids: what has none cannot be shown to anybody.
    Ids { path: NotePath, sha: Sha256 },
    /// A page is linked with a page that somebody else shows the person, by a note of its own.
    Link {
        path: NotePath,
        #[serde(deserialize_with = "fact_text")]
        text: String,
        to: Far,
        #[serde(deserialize_with = "why")]
        why: String,
    },
}

words! {
    /// Why a question or a change got nothing.
    Refusal, "a reason to refuse" {
        /// An assistant is working.
        Working = "working",
        /// It is another one now.
        Changed = "changed",
        Gone = "gone",
        Invalid = "invalid",
        /// It is more than a set may hold.
        Limit = "limit",
        /// Some of it could not be deleted.
        Kept = "kept",
        /// The notes cannot be read.
        Unavailable = "unavailable",
    }
}

/// What the runner answers to a question about a set of notes, or to a change of it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Answer {
    Refused(Refused),
    Outline {
        outline: Outline,
    },
    Entries {
        pages: Vec<PageEntries>,
    },
    /// The page that was asked for, or what is there after a change; none after a deletion or an answer to a suggestion.
    Page {
        page: Option<PageShown>,
        /// What somebody else sees of the set, right before a change and right after it.
        #[serde(skip_serializing_if = "Option::is_none")]
        was: Option<Vec<PageEntries>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        now: Option<Vec<PageEntries>>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Refused {
    pub error: Why,
    /// The page as it is now, when a change was made from an older one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<Box<PageShown>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Why {
    pub code: Refusal,
    pub message: String,
}

/// One set of notes: every entry, and what cannot be shown.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Outline {
    pub entries: Vec<Listed>,
    pub left: Vec<Left>,
    /// How many more cannot be shown.
    pub more: u32,
    /// In the board's own set, the other sets that hold anything.
    pub sets: Option<Vec<OtherSet>>,
    pub check: Checks,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NotesSet")]
pub struct OtherSet {
    /// The name of the tile or folder whose chat it belongs to.
    pub key: String,
    pub files: u32,
}

/// A file of the notes that is not shown.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteLeft")]
pub struct Left {
    pub path: String,
    pub why: LeftWhy,
}

words! {
    /// Why a file of the notes is not shown.
    #[schemars(rename = "NoteLeftWhy")]
    LeftWhy, "a reason to leave a file out" {
        /// It is a link.
        Link = "link",
        /// It is a folder too deep.
        Folder = "folder",
        /// It is no `.md` or `.txt`.
        Kind = "kind",
        Size = "size",
        /// There are too many.
        Many = "many",
        /// It is no text.
        Text = "text",
        /// It cannot be opened.
        Closed = "closed",
    }
}

/// A page, or an older note.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Entry {
    /// Its file in the set's folder: what a question or a change names it by.
    pub path: String,
    /// It is a page, and no older note.
    pub page: bool,
    pub id: Option<PageId>,
    pub title: String,
    pub kind: PageKind,
    pub about: String,
    /// How many of its facts somebody else wrote.
    pub others: u32,
    /// The day of its newest fact.
    #[schemars(with = "Option<String>")]
    pub newest: Option<Date>,
}

/// An entry of the outline.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteListed")]
pub struct Listed {
    #[serde(flatten)]
    pub entry: Entry,
    pub facts: u32,
    /// The first of its links.
    pub links: Vec<LinkListed>,
    /// The tiles its facts come from.
    pub tiles: Vec<FromTile>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteLinkListed")]
pub struct LinkListed {
    pub fact: Option<FactId>,
    #[serde(flatten)]
    pub link: Link,
    /// The page of this set that it leads to, by its file.
    pub page: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NotesFromTile")]
pub struct FromTile {
    /// The tile's name, or `@owner/name`.
    pub tile: String,
    /// How many facts come from it.
    pub facts: u32,
}

/// A link of a fact.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Link {
    /// A page's file name without `.md`, a page's or a fact's id, the same of somebody else ([`Far`]), or `tile:<name>`.
    pub to: String,
    pub why: String,
    /// The fact depends on it.
    pub needs: bool,
}

/// One page or older note, whole.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NotePageShown")]
pub struct PageShown {
    #[serde(flatten)]
    pub entry: Entry,
    /// The hash of the file: a change names it.
    pub sha: Sha256,
    /// The file.
    pub text: String,
    pub parts: Vec<PartShown>,
    /// The links that lead here: the first of them, should there ever be very many.
    pub from: Vec<LinkFrom>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "NotePart")]
pub enum PartShown {
    Fact { fact: FactShown },
    Text { text: String },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteFactShown")]
pub struct FactShown {
    pub id: Option<FactId>,
    /// The hash of its line: a change names it.
    pub sha: Sha256,
    #[schemars(with = "Option<String>")]
    pub date: Option<Date>,
    pub text: String,
    pub links: Vec<LinkShown>,
    pub source: Option<Source>,
    /// The first characters of the run that wrote it.
    pub run: Option<String>,
    /// Somebody else wrote it.
    pub other: bool,
    /// The person said that these words, which somebody else wrote, are right. Left out: they did not.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub confirmed: bool,
}

/// A link with the page of this set that it leads to, by its file; none when there is none to reach.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteLinkShown")]
pub struct LinkShown {
    #[serde(flatten)]
    pub link: Link,
    pub page: Option<String>,
    pub title: Option<String>,
}

/// A link that leads to a page.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteLinkFrom")]
pub struct LinkFrom {
    /// The page it is on, by its file.
    pub page: String,
    pub title: String,
    pub why: String,
    pub needs: bool,
}

/// What only the person can decide about their notes.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "NoteChecks")]
pub struct Checks {
    pub items: Vec<Check>,
    /// How many more there are.
    pub more: u32,
    /// The person does not want to be offered that an assistant tidies up: the board's set says it for all.
    pub no_offer: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteCheck")]
pub struct Check {
    pub why: Reason,
    /// The assistant's suggestion; none for what somebody else wrote.
    pub id: Option<MarkId>,
    /// One or two.
    pub notes: Vec<CheckedNote>,
    /// Why, in the assistant's words.
    pub says: String,
}

words! {
    /// Why the person is asked about a note. They are asked in this order.
    #[schemars(rename = "NoteCheckReason")]
    Reason, "a reason to look at a note" {
        /// Two disagree.
        Clash = "clash",
        /// It seems to be over.
        Over = "over",
        /// Two pages seem to be about the same thing.
        Same = "same",
        /// Somebody else wrote it, and the person has not confirmed it. The others are suggestions of an assistant.
        Other = "other",
    }
}

/// A fact, or a page as a whole, that the person is asked about.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CheckedNote {
    pub path: String,
    pub title: String,
    pub kind: PageKind,
    /// The hash of the fact's line, or of the page's file: a change names it.
    pub sha: Sha256,
    pub fact: Option<CheckedFact>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CheckedFact {
    pub id: Option<FactId>,
    pub text: String,
    #[schemars(with = "Option<String>")]
    pub date: Option<Date>,
    pub source: Option<Source>,
}

/// A page as somebody else could be shown it, with those of its facts that were asked for: without where they come from,
/// which run wrote them and what is no page of the same notes. This is what the hub copies when the person shows it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PageEntries {
    pub path: String,
    /// The hash of the file: it names the words that the person saw.
    pub sha: Sha256,
    pub id: PageId,
    pub head: Head,
    /// Those with an id: nobody can be shown another.
    pub facts: Vec<EntryFact>,
}

/// What goes along with the first fact of a page that somebody sees.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NoteHead")]
pub struct Head {
    pub title: String,
    pub kind: PageKind,
    pub about: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryFact {
    pub id: FactId,
    /// The page it is on.
    pub page: PageId,
    pub date: Option<Date>,
    pub text: String,
    /// Those that lead to a page of the same notes.
    pub links: Vec<EntryLink>,
    /// The hash of its links as they stand in the file, also of those that lead nowhere: where it is the same and
    /// `links` is not, nobody changed the fact, only a page that it leads to came or went.
    pub links_sha: Sha256,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "ShownNoteLink")]
pub struct EntryLink {
    pub to: PageId,
    pub why: String,
    pub needs: bool,
}

impl Answer {
    /// The answer that a runner sent; none when it is not in every part what a runner of Tilee's answers. A runner may
    /// be somebody else's program.
    pub fn read(sent: &Value) -> Option<Self> {
        let answer = Self::deserialize(sent).ok()?;
        // Written again it is the same, so nothing in it is missing, unknown or of another form.
        let is_exact = serde_json::to_value(&answer).is_ok_and(|read| json::same(&read, sent));
        let is_sound = match &answer {
            Self::Outline { outline } => outline.check.items.iter().all(|check| (1..=2).contains(&check.notes.len())),
            _ => true,
        };
        (is_exact && is_sound && is_short("", sent)).then_some(answer)
    }
}

/// Whether each text in what a runner sent is as short as the notes' own rules make it, by the name it has there.
fn is_short(name: &str, value: &Value) -> bool {
    let max = match name {
        "text" => FILE_BYTES_MAX,
        "about" => ABOUT_MAX,
        "why" => WHY_MAX,
        "says" | "message" => SAYS_MAX,
        "to" => LINK_MAX,
        // One that is left out may be deeper than a page can be.
        "path" => ANY_PATH_MAX,
        _ => PATH_MAX,
    };
    match value {
        Value::String(text) => code_points(text) <= max,
        Value::Array(values) => values.iter().all(|value| is_short(name, value)),
        Value::Object(fields) => fields.iter().all(|(name, value)| is_short(name, value)),
        _ => true,
    }
}

impl From<Refusal> for Refused {
    fn from(code: Refusal) -> Self {
        let message = match code {
            Refusal::Working => "the assistant is working",
            Refusal::Changed => "it is another one now",
            Refusal::Gone => "it is no longer there",
            Refusal::Invalid => "this cannot be written into the notes",
            Refusal::Limit => "too long",
            Refusal::Kept => "some of it cannot be deleted",
            Refusal::Unavailable => "the notes cannot be read now",
        };
        Self { error: Why { code, message: message.to_owned() }, page: None }
    }
}

impl From<Refused> for Answer {
    fn from(refused: Refused) -> Self {
        Self::Refused(refused)
    }
}

const ANY_PATH_MAX: usize = 2000;

/// Reads the new words of a fact, which are cut to their length only once they are one line.
fn fact_text<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    text(from, |text| (1..=4 * FACT_MAX).contains(&units(text)))
}

fn file_text<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    text(from, |text| code_points(text) <= FILE_BYTES_MAX)
}

fn any_path<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    text(from, |path| (1..=ANY_PATH_MAX).contains(&units(path)))
}

fn why<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    text(from, |why| code_points(why) <= WHY_MAX)
}

fn text<'de, D: Deserializer<'de>>(from: D, is_as_long_as_it_may_be: impl Fn(&str) -> bool) -> Result<String, D::Error> {
    let text = String::deserialize(from)?;
    if is_as_long_as_it_may_be(&text) { Ok(text) } else { Err(D::Error::custom("a text of another length")) }
}

fn check_path(path: &str) -> Result<(), Not> {
    let is_name = |name: &str| !matches!(name, "" | "." | "..") && units(name) <= 255;
    let is = units(path) <= PATH_MAX && !path.contains(|c: char| c.is_ascii_control()) && path.split('/').count() <= DEPTH_MAX + 2 && path.split('/').all(is_name);
    if is { Ok(()) } else { Err(Not("a file of the notes")) }
}

fn check_mark_id(text: &str) -> Result<(), Not> {
    if super::source::is_id("c-", text) { Ok(()) } else { Err(Not("the id of a suggestion")) }
}
