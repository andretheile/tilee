//! Who may ask whom about a tile, in one step between the accounts.
//!
//! - A tile's owner asks the people it is shared with by name, one by one or through a list. Somebody who may change it asks
//!   its owner, and those whom the tile names to them already because it knows its people and they said yes to that. Nobody
//!   asks "everyone on this server", or whoever visits a page.
//! - Whoever wants no more questions, from this tile or from this person, cannot be asked. The asker learns that and no more:
//!   the same as of somebody who lost the tile.

use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::Board;
use tilee_kit::{Answer, Everyone};
use tilee_rules::Language;
use tilee_rules::clock::Zone;
use tilee_rules::names::TileName;
use tilee_rules::text::in_order;
use tilee_storage::{Access, State, Visitor};

use super::{A_DAY, A_DAY_TO_ONE, kept};
use crate::people::{People, Shown};
use crate::{address, handle_of};

/// A tile, as somebody asks about it.
#[derive(Clone, Copy)]
pub(super) struct About<'a> {
    pub everyone: &'a Everyone<'a>,
    pub owner: &'a str,
    /// What the owner has published.
    pub board: &'a Arc<Board>,
    pub tile: &'a TileName,
}

/// Somebody to whom a question about a tile can go, as whoever asks is told of them.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "AskablePerson")]
pub(super) struct Askable {
    pub id: String,
    pub name: String,
    #[serde(rename = "owner", skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub is_owner: bool,
    /// Why not now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not: Option<WhyNot>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub(super) enum WhyNot {
    /// They cannot be asked. Nobody learns why.
    No,
    /// They were asked by this asker often enough today.
    Today,
}

impl<'a> About<'a> {
    /// What somebody may do with the tile now; `None` when they do not have it.
    fn access(&self, person: &str) -> Answer<Option<Access>> {
        if person == self.owner {
            let has = self.board.tiles.contains_key(self.tile) && self.everyone.state(self.owner)? == State::Served;
            return Ok(has.then_some(Access::Edit));
        }
        let visitor = Visitor::User { id: person.to_owned() };
        Ok(self.board.seen(self.everyone, &visitor, self.owner, self.tile)?.map(|seen| seen.access))
    }

    pub fn has(&self, person: &str) -> Answer<bool> {
        Ok(self.access(person)?.is_some())
    }

    /// Whether they may ask others about it: its owner may, and whoever may change it.
    pub fn may_ask(&self, person: &str) -> Answer<bool> {
        Ok(self.access(person)? == Some(Access::Edit))
    }

    /// Its people, while it knows them.
    pub fn people(&self) -> Answer<Option<People<'a>>> {
        People::known(self.everyone, self.owner, self.board, self.tile)
    }

    /// Those of its people who said yes to being shown, by their accounts, for one of them. Nobody for anybody else.
    pub(crate) fn named_to(&self, person: &str) -> Answer<BTreeMap<String, Shown>> {
        let people = self.people()?.filter(|people| people.has(person));
        Ok(people.map(|people| people.shown()).transpose()?.unwrap_or_default().into_iter().collect())
    }

    /// The accounts of the tile's people of whom `asker` may know, without the asker, each with the id under which they are
    /// told of them: a handle to the tile's owner and of the tile's owner, and the tile's own id of everybody else. Whoever is
    /// suspended is one of them, as their answers wait for them.
    pub fn known_to(&self, asker: &str) -> Answer<BTreeMap<String, String>> {
        if asker == self.owner {
            let people = self.everyone.people(self.owner, self.tile)?;
            return people.into_iter().map(|person| Ok((person.clone(), handle_of(self.everyone, &person)?))).collect();
        }
        let named = self.named_to(asker)?.into_iter().filter(|(person, _)| person != asker).map(|(person, shown)| (person, shown.id));
        let mut known: BTreeMap<_, _> = named.collect();
        known.insert(self.owner.to_owned(), handle_of(self.everyone, self.owner)?);
        Ok(known)
    }

    /// Whom `asker` could ask, each by their account: the owner first, and then in the order of their names.
    pub(crate) fn askable_by(&self, asker: &str) -> Answer<Vec<(String, Askable)>> {
        let day = self.everyone.now() - Duration::from_secs(24 * 60 * 60);
        let mut askable = Vec::new();
        for (person, id) in self.known_to(asker)? {
            let Some(account) = self.everyone.account(&person)? else { continue };
            if self.everyone.state(&person)? != State::Served {
                continue;
            }
            let not = if kept::is_stopped(self.everyone, &person, asker, self.owner, self.tile)? {
                Some(WhyNot::No)
            } else {
                (kept::sent_since(self.everyone, asker, Some(&person), day)? >= A_DAY_TO_ONE).then_some(WhyNot::Today)
            };
            let is_owner = person == self.owner;
            askable.push((person, Askable { id, name: account.name, is_owner, not }));
        }
        askable.sort_by_cached_key(|(_, one)| (Reverse(one.is_owner), in_order(&one.name), one.id.clone()));
        Ok(askable)
    }

    /// Whether the asker has sent as many questions as one may within a day.
    pub(crate) fn has_asked_enough(&self, asker: &str) -> Answer<bool> {
        let day = self.everyone.now() - Duration::from_secs(24 * 60 * 60);
        Ok(kept::sent_since(self.everyone, asker, None, day)? >= A_DAY)
    }

    /// The tile's title for whoever reads this language; its name when it is not published.
    pub fn title(&self, language: Language) -> &'a str {
        self.board.tiles.get(self.tile).map_or(self.tile, |tile| tile.manifest.title_in(language))
    }

    /// The tile's address on the board of this person.
    pub(crate) fn address_for(&self, person: &str) -> Answer<String> {
        Ok(address(person, self.owner, &handle_of(self.everyone, self.owner)?, self.tile))
    }
}

/// The clock of a person. It is UTC until their page has said which it is.
pub(super) fn zone_of(everyone: &Everyone<'_>, person: &str) -> Answer<Zone> {
    let zone = everyone.choices(person)?.and_then(|choices| choices.timezone);
    Ok(zone.and_then(|zone| Zone::named(&zone)).unwrap_or_else(Zone::utc))
}
