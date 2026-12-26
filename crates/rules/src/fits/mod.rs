//! What must fit, said by a person in one sentence ("Every match has four cars") and kept as data, not as code:
//! which entries of which tile it is about, and one thing that each of them must have. It is held against what the
//! tiles hold without an agent and without the network.
//!
//! ```json
//! { "say": "Every match has four cars",
//!   "each": { "tile": "football", "list": "matches", "day": "date", "within": 14 },
//!   "must": { "atLeast": 4, "in": "drivers" },
//!   "gap": "{title}: too few cars", "gaps": "{n} matches: too few cars" }
//! ```
//!
//! `each`, the entries it is about: a list at the top of a tile's contents. `day` names the field with the entry's day
//! (or time); with it, only the entries from today to `within` days ahead count. `until` names the field with the last
//! day that still belongs to it, or the time it ends, `before` the first day that no longer does (as calendars write
//! it). `where` keeps the entries whose field has one value.
//!
//! `every` makes it about days as well: `{ "tile": "kita", "list": "days", "day": "date", "within": 14, "every":
//! ["mon", "tue", "wed", "thu", "fri"], "except": { "list": "closed", "day": "from", "until": "to" } }`. Each of these
//! weekdays must have an entry, so that a day nobody has entered does not fit either, and only entries on them are
//! asked. `except` names entries, as `each` does, whose days are left out of both.
//!
//! `must`, exactly one of five things:
//!
//! - `{ "filled": "driver" }`: the field is filled in; or up to three of them, `["bring", "collect"]`;
//! - `{ "atLeast": 4, "in": "drivers" }`: a list or a number is at least so much;
//! - `{ "nothingIn": { "tile", "list", … } }`: another list has nothing for it (nobody is planned while away);
//! - `{ "somethingIn": { "tile", "list", … } }`: another list has something for it (each match has a hall);
//! - `{ "date": "arrives", "notAfter": "job" }`: one date of the entry is not after another.
//!
//! The other list is named as in `each` (without `tile`: the same tile), and `same` says what ties the two:
//! `{ "theirs": "mine" }`, a field there and the field here that hold the same person or thing.
//!
//! `gap` is the line for one entry that does not fit, with its fields in braces, `gaps` the one for several, with
//! `{n}`. There is nothing else on purpose: no "and", no "or", no sums. What cannot be said this way needs a tile.
//!
//! A check that is silently wrong is worse than none, so what cannot be judged is never counted as fitting:
//!
//! - a list that is not there, a field that no entry has, a date that cannot be read in any entry, or a list that is
//!   too long: the rule cannot be checked ([`Cannot`]);
//! - an entry whose date is missing, or whose date or number cannot be read, is left out and counted
//!   ([`Found::unread`]), in the other list also one that does not say whom or what it is for;
//! - with `every` it is said how many days were asked for, how many have no entry and how many are left out ([`Days`]);
//! - when nothing here is ever named there, though both name somebody, [`Found::alone`] says so: the one probably holds
//!   ids and the other names.

mod check;
mod form;
mod said;
mod spans;
#[cfg(test)]
mod tests;

use jiff::civil::Date;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Language;
use crate::checked::words;
use crate::clock::Zone;

pub use form::Plain;
pub use said::listed;

/// What must fit, in its one form: what is read from the JSON of somebody else ([`TryFrom`], whose error is a sentence
/// for the agent that wrote it) is written back in this form.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "Value")]
#[schemars(rename = "FitRule")]
pub struct Rule {
    say: String,
    each: form::Each,
    must: form::Must,
    gap: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    gaps: Option<String>,
}

/// What a check found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checked {
    pub found: Found,
    /// A key for all that does not fit, also for what `found` does not name: the same for the same entry as long as its
    /// day stays. With `every` it is the same whether the day has no entry or one that does not fit.
    pub keys: Vec<String>,
}

/// What a check found, as it is kept and as the page has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "FitFound")]
pub struct Found {
    /// How many entries it looked at: those the rule is about, in its days; with `every`, a day without one counts too.
    pub looked: usize,
    /// How many of them do not fit.
    pub count: usize,
    /// The first fifty that do not fit, by their day.
    pub gaps: Vec<Gap>,
    /// Entries left out because something in them is missing or cannot be read.
    pub unread: usize,
    /// With `every`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<Days>,
    /// Both lists name somebody, and never the same one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub alone: bool,
}

/// An entry that does not fit, or with `every` a day that has none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "FitGap")]
pub struct Gap {
    /// What the entry is called; empty when it has no name.
    pub name: String,
    /// Its day, today for one that began earlier and goes on; none for a rule without days.
    #[schemars(with = "Option<String>")]
    pub day: Option<Date>,
    /// The rule's line for it.
    pub text: String,
    /// There is no entry on this day.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub missing: bool,
}

/// What `every` came to: the days it asked for, how many of them have no entry, and how many are left out besides.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "FitDays")]
pub struct Days {
    pub asked: usize,
    pub missing: usize,
    pub left: usize,
}

/// Why a rule cannot be checked as the tiles are now, and what of which tile is at fault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cannot {
    pub why: Why,
    pub tile: String,
    /// The list or the field.
    pub name: String,
}

words! {
    /// What a rule cannot be checked for.
    #[schemars(rename = "FitWhy")]
    Why, "a reason why a rule cannot be checked" {
        /// The contents have no such list of entries.
        List = "list",
        /// No entry has the field.
        Field = "field",
        /// Entries have something in the field, and none of it is a date that can be read.
        Date = "date",
        /// The list has too many entries.
        Long = "long",
    }
}

/// What a tile holds, by its name.
type Contents<'a, 'c> = &'a dyn Fn(&str) -> Option<&'c Value>;

impl Rule {
    /// The person's sentence.
    pub fn say(&self) -> &str {
        &self.say
    }

    /// The tiles it reads, each once and the one it is about first, as a board names them: `kita` or `@anna/kita`.
    pub fn tiles(&self) -> Vec<&str> {
        let mut tiles = vec![self.each.entries.tile.as_str()];
        for entries in [self.must.other().map(|other| &other.entries), self.each.except()].into_iter().flatten() {
            if !tiles.contains(&entries.tile.as_str()) {
                tiles.push(&entries.tile);
            }
        }
        tiles
    }

    /// Holds the rule against what the tiles hold (`contents` gives it for one of [`Rule::tiles`], none for a tile that
    /// has nothing yet), at a moment in the person's time zone. The same contents, day and zone always give the same.
    pub fn check<'c>(&self, contents: impl Fn(&str) -> Option<&'c Value>, now: i64, zone: &Zone) -> Result<Checked, Cannot> {
        check::check(self, &contents, now, zone)
    }

    /// [`Rule::check`] for a rule that is only proposed. One that cannot be checked, or whose line names a field that no
    /// entry has, is refused with what the tile has instead: a sentence for the agent that wrote it.
    pub fn try_out<'c>(&self, contents: impl Fn(&str) -> Option<&'c Value>, now: i64, zone: &Zone) -> Result<Checked, String> {
        let checked = check::check(self, &contents, now, zone).map_err(|cannot| said::instead(self, &cannot, &contents))?;
        said::unknown_place(self, &contents).map_or(Ok(checked), Err)
    }

    /// The line for what does not fit, at most `max` characters: "2 matches: too few cars (9 Jan, 16 Jan)". None when
    /// all fits.
    pub fn line(&self, found: &Found, language: Language, max: usize) -> Option<String> {
        said::line(self, found, language, max)
    }

    /// Whether what a key of [`Checked::keys`] stands for was still too far ahead for a check on `day`: it is new
    /// because time went on, not because somebody changed something. Only with `every`, where each week brings days
    /// without an entry.
    pub fn was_ahead(&self, key: &str, day: Date) -> bool {
        self.each.every.is_some() && check::day_of(key).is_some_and(|of| of > self.each.last_day(day))
    }
}
