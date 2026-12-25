//! The names of notes, and where a note comes from.

use std::sync::LazyLock;

use aws_lc_rs::rand;
use regex::Regex;

use crate::addresses::{Handle, Tile};
use crate::checked::{Not, checked_text};
use crate::names::TileName;
use crate::text::{is_space, units};

checked_text! {
    /// The lasting id of a page: `p-7k2m9xq4`. It is drawn at random, never made of a title or a place, and never used
    /// twice.
    PageId, check_page_id, Not
}

checked_text! {
    /// The lasting id of a fact: `f-3c8q1dzt`.
    FactId, check_fact_id, Not
}

checked_text! {
    /// The id of a page or of a fact: what somebody else can be shown.
    EntryId, check_entry_id, Not
}

checked_text! {
    /// Where a fact comes from: `you`, `corrected`, `mail`, `calendar`, `web`, `table:runs`, `file:/files/a.pdf`,
    /// `service:notes`, somebody else's note (`@nora/f-3c8q1dzt`), or a tile:
    ///
    /// - `tile:shifts`, one of the person's own, or `tile:@nora/shifts`, one that somebody else shares;
    /// - `tile:shifts#w51`, the thing with the id `w51` in it, which is an object with an `id` in a list;
    /// - `tile:shifts#w51~0f3a9c1e`, the same, and as its stamp what it held when the note was written. The stamp
    ///   says only whether the thing is the same as then: what it held is not kept anywhere.
    ///
    /// The page reads these too (`shell/src/rules/note-tiles.ts`), and makes the stamps.
    #[schemars(rename = "NoteSource")]
    Source, check_source, Not
}

checked_text! {
    /// What a thing in a tile held, in eight characters.
    Stamp, check_stamp, Not
}

/// Somebody else's page or fact, as a link names it: `@nora/p-7k2m9xq4`. Whether the person sees it is another question.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(try_from = "String", into = "String")]
#[schemars(rename = "OthersNote")]
pub struct Far {
    pub owner: Handle,
    pub entry: EntryId,
}

impl TryFrom<&str> for Far {
    type Error = Not;

    fn try_from(text: &str) -> Result<Self, Not> {
        let (owner, entry) = text.strip_prefix('@').and_then(|text| text.split_once('/')).ok_or(Not("a note of somebody else"))?;
        Ok(Self { owner: owner.try_into()?, entry: entry.try_into()? })
    }
}

impl TryFrom<String> for Far {
    type Error = Not;

    fn try_from(text: String) -> Result<Self, Not> {
        text.as_str().try_into()
    }
}

impl From<Far> for String {
    fn from(far: Far) -> Self {
        format!("@{}/{}", far.owner, far.entry)
    }
}

impl From<PageId> for EntryId {
    fn from(id: PageId) -> Self {
        Self(id.into())
    }
}

impl From<FactId> for EntryId {
    fn from(id: FactId) -> Self {
        Self(id.into())
    }
}

impl PageId {
    pub(super) fn random() -> Self {
        Self(random_id("p-"))
    }
}

impl FactId {
    pub(super) fn random() -> Self {
        Self(random_id("f-"))
    }
}

impl Source {
    pub(super) fn is(name: &str) -> Self {
        name.try_into().expect("a source of the notes' own")
    }

    /// The tile it names: its name, or `@owner/name`.
    pub fn tile(&self) -> Option<&str> {
        InTile::read(self).map(|from| from.tile)
    }

    /// Whether what comes from there was written by somebody else, whoever may change the person's own tiles apart: a
    /// mail, an entry of a calendar, a web page, a connected service, a tile or a note of another person.
    pub(super) fn is_others(&self) -> bool {
        matches!(&**self, "mail" | "calendar" | "web") || ["service:", "tile:@", "@"].iter().any(|start| self.starts_with(start))
    }

    /// The same thing in the same tile with what it holds now, or the tile alone when the thing is gone. None when it
    /// names no thing.
    pub(super) fn stamped(&self, stamp: Option<&Stamp>) -> Option<Self> {
        let InTile { tile, thing, .. } = InTile::read(self)?;
        let thing = thing?;
        Some(Self(match stamp {
            Some(stamp) => format!("tile:{tile}#{thing}~{stamp}"),
            None => format!("tile:{tile}"),
        }))
    }
}

/// The parts of a source that names a tile.
#[derive(Debug, PartialEq)]
pub(super) struct InTile<'a> {
    pub tile: &'a str,
    pub thing: Option<&'a str>,
    pub stamp: Option<&'a str>,
}

impl<'a> InTile<'a> {
    pub fn read(text: &'a str) -> Option<Self> {
        let address = text.strip_prefix("tile:")?;
        let (tile, thing) = address.split_once('#').map_or((address, None), |(tile, thing)| (tile, Some(thing)));
        let (thing, stamp) = thing.map_or((None, None), |thing| thing.split_once('~').map_or((Some(thing), None), |(thing, stamp)| (Some(thing), Some(stamp))));
        let is_thing = |thing: &str| (1..=80).contains(&thing.len()) && thing.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b));
        let is = (TileName::try_from(tile).is_ok() || Tile::is_written(tile)) && thing.is_none_or(is_thing) && stamp.is_none_or(|stamp| check_stamp(stamp).is_ok());
        is.then_some(Self { tile, thing, stamp })
    }
}

fn check_page_id(text: &str) -> Result<(), Not> {
    if is_id("p-", text) { Ok(()) } else { Err(Not("the id of a page of notes")) }
}

fn check_fact_id(text: &str) -> Result<(), Not> {
    if is_id("f-", text) { Ok(()) } else { Err(Not("the id of a note")) }
}

fn check_entry_id(text: &str) -> Result<(), Not> {
    check_page_id(text).or_else(|_| check_fact_id(text))
}

/// Whether a text is an id that starts with `kind`: one of eight characters, as they are made, or as an assistant wrote
/// it.
pub(super) fn is_id(kind: &str, text: &str) -> bool {
    text.strip_prefix(kind).is_some_and(|id| (4..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
}

/// A new id: eight characters, without those that are easily taken for another.
fn random_id(kind: &str) -> String {
    const LETTERS: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
    let mut bytes = [0; 8];
    rand::fill(&mut bytes).expect("the system gives random bytes");
    kind.chars().chain(bytes.map(|byte| LETTERS[usize::from(byte) % LETTERS.len()].into())).collect()
}

fn check_stamp(text: &str) -> Result<(), Not> {
    let is = text.len() == 8 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if is { Ok(()) } else { Err(Not("a stamp")) }
}

fn check_source(text: &str) -> Result<(), Not> {
    static TABLE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z_][A-Za-z0-9_.]{0,127}$").unwrap());
    let is = match text.split_once(':') {
        None => matches!(text, "you" | "corrected" | "mail" | "calendar" | "web") || Far::try_from(text).is_ok(),
        Some(("table", name)) => TABLE.is_match(name),
        Some(("file", path)) => (1..=300).contains(&units(path)) && !path.contains(|c| is_space(c) || matches!(c, '<' | '>')),
        // A service is named as a tile is.
        Some(("service", name)) => TileName::try_from(name).is_ok(),
        Some(_) => InTile::read(text).is_some(),
    };
    if is { Ok(()) } else { Err(Not("where a note can come from")) }
}
