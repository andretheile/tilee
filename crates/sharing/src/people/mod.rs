//! A tile that knows its people.
//!
//! Its owner switches that on for one tile and the page that it has now. Each person whom the tile is shared with by name
//! says for themself whether it may show them. Whoever says yes is known to it by an id that is random and the tile's own,
//! never by their handle, and may set marks there that nobody can set in their name.
//!
//! Who a tile's people are is kept nowhere: it is the owner and whoever the tile is shared with by name at this moment.
//! What somebody said and marked goes once they are none of them, and all of it with the switch.

mod kept;
mod routes;

use std::collections::BTreeSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_kit::live::Event;
use tilee_kit::{Answer, Everyone, Refusal};
use tilee_rules::text::in_order;
use tilee_storage::sharing::Share;

use crate::tells::{Again, Tells};
use crate::{Sharing, address, handle_of};
use kept::{Kept, Marks};
use tilee_boards::origins::{Author, whose};
use tilee_boards::{Board, Tile, TileId};

pub(crate) use kept::{is_switched, switched};
pub(crate) use routes::{Marking, routes};

/// How many people a tile knows at most, its owner included.
const PEOPLE: usize = 30;

/// What a person said when they were asked whether a tile may show who they are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "PeopleAnswer")]
enum Reply {
    Yes,
    No,
}

/// A tile's owner and the people it is shared with by name, as far as they are served, whether it knows them or not.
/// Nobody, where its owner is not served.
pub(crate) struct People<'a> {
    kept: Kept<'a>,
    handle: String,
    accounts: Vec<String>,
}

/// Somebody who said yes, as the tile is told of them.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "TilePerson")]
pub(crate) struct Shown {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    owner: bool,
}

impl<'a> People<'a> {
    fn of(everyone: &'a Everyone<'a>, owner: &'a str, tile: &'a str) -> Answer<Self> {
        let mut accounts = everyone.people(owner, tile)?;
        accounts.push(owner.to_owned());
        let mut served = everyone.db().prepare_cached("SELECT value FROM json_each(?1) WHERE value IN (SELECT id FROM standing) AND ?2 IN (SELECT id FROM standing)")?;
        let served = served.query_map([&json!(accounts).to_string(), owner], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(Self { kept: Kept { everyone, owner, tile }, handle: handle_of(everyone, owner)?, accounts: served })
    }

    /// The people of a tile that knows them now: its switch is on for the page that is published, which was made for it, and
    /// it is shared by name, with nobody else on the server and with no more people than it may know.
    pub fn known(everyone: &'a Everyone<'a>, owner: &'a str, board: &Board, tile: &'a str) -> Answer<Option<Self>> {
        let kept = Kept { everyone, owner, tile };
        let Some(author) = kept.switched()? else { return Ok(None) };
        if why_not(everyone, owner, board, tile, &author)?.is_some() {
            return Ok(None);
        }
        Ok(Some(Self::of(everyone, owner, tile)?).filter(|people| people.accounts.len() <= PEOPLE))
    }

    pub fn has(&self, person: &str) -> bool {
        self.accounts.iter().any(|account| account == person)
    }

    /// Those who said yes, each with their account: the owner first, and then in the order of their names.
    pub fn shown(&self) -> Answer<Vec<(String, Shown)>> {
        let mut shown = self.kept.shown()?;
        shown.retain(|(account, _)| self.has(account));
        shown.sort_by_cached_key(|(_, person)| (!person.owner, in_order(&person.name), person.id.clone()));
        Ok(shown)
    }

    /// Has these people's pages ask for the tile's people again.
    fn tell(&self, tells: &mut Tells, accounts: impl IntoIterator<Item = String>) {
        for account in accounts.into_iter().collect::<BTreeSet<_>>() {
            tells.event(&account, Event::new("people", &json!({ "ref": self.address_for(&account) })));
        }
    }

    /// Tells all of them how the marks under this key are now.
    fn tell_marks(&self, tells: &mut Tells, key: &str, marks: &Marks) {
        for account in &self.accounts {
            tells.event(account, Event::new("people", &json!({ "ref": self.address_for(account), "key": key, "marks": marks.under(key) })));
        }
    }

    fn address_for(&self, account: &str) -> String {
        address(account, self.kept.owner, &self.handle, self.kept.tile)
    }
}

/// What a page is told to ask one of a tile's people before it shows them the tile.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TilePeople")]
pub(crate) struct Knows {
    /// What they said; `None` until they said something.
    answer: Option<Reply>,
    /// How many people have the tile besides them.
    others: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    author: Option<Author>,
    /// Where else the tile is shown, without its people.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    also_shown: Vec<Place>,
}

/// Where a tile is shown to whoever comes by.
#[derive(Clone, Copy, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Place {
    Page,
    Link,
}

/// The same for `person`; `None` while the tile does not know its people, or when they are none of them.
pub(crate) fn known_to(everyone: &Everyone<'_>, person: &str, TileId { owner, name }: &TileId, board: &Board) -> Answer<Option<Knows>> {
    let Some(people) = People::known(everyone, owner, board, name)?.filter(|people| people.has(person)) else { return Ok(None) };
    let (audience, tile) = (everyone.audience(owner, name)?, &board.tiles[name]);
    let also_shown = [(Place::Page, audience.page), (Place::Link, audience.link.is_some())].into_iter().filter(|(_, is)| *is).map(|(place, _)| place);
    Ok(Some(Knows {
        answer: people.kept.reply(person)?,
        others: people.accounts.len() - 1,
        author: whose(everyone, owner, name, &tile.manifest)?.author,
        also_shown: also_shown.collect(),
    }))
}

/// Whether its author made it to know its people.
pub(crate) fn can_know_people(tile: &Tile) -> bool {
    tile.manifest.people && tile.manifest.kind.has_own_page()
}

/// Why a tile whose switch is on for the page of `author` no longer knows its people, as a code of the log of shares.
fn why_not(everyone: &Everyone<'_>, owner: &str, board: &Board, name: &str, author: &str) -> Answer<Option<&'static str>> {
    let audience = everyone.audience(owner, name)?;
    if audience.lists.is_empty() && audience.persons.is_empty() {
        return Ok(Some("share.people_ended_lists"));
    }
    if audience.everyone.is_some() {
        return Ok(Some("share.people_ended_instance"));
    }
    let is_its_page = match board.tiles.get_key_value(name).filter(|(_, tile)| can_know_people(tile)) {
        Some((name, tile)) => whose(everyone, owner, name, &tile.manifest)?.key == author,
        None => false,
    };
    Ok((!is_its_page).then_some("share.people_ended_page"))
}

/// Whether a tile may be switched to know its people, once it is shared with these lists: the page for which it is then
/// switched on, or why not.
pub(crate) fn offered(sharing: &Sharing, everyone: &Everyone<'_>, owner: &str, board: &Board, name: &str, lists: &[Share]) -> Answer<String> {
    let Some((name, tile)) = board.tiles.get_key_value(name).filter(|(_, tile)| can_know_people(tile)) else {
        let why = "this tile is not made to know its people: its widget.json does not say \"people\": true in the published board";
        return Err(Refusal::conflict("people_not_offered", why));
    };
    let persons = everyone.audience(owner, name)?.persons;
    if lists.is_empty() && persons.is_empty() {
        return Err(Refusal::conflict("people_need_list", "a tile knows only people it is shared with by name: share it with someone first"));
    }
    let mut named: BTreeSet<String> = persons.into_iter().map(|share| share.person.id).collect();
    for list in lists {
        named.extend(everyone.members(owner, &list.id)?);
    }
    named.remove(owner);
    if named.len() >= PEOPLE {
        let why = format!("a tile knows at most {PEOPLE} people, you included; it is shared with {}", named.len());
        return Err(Refusal::conflict("too_many_people", why));
    }
    let page = whose(everyone, owner, name, &tile.manifest)?;
    let is_arriving = page.author == Some(Author::Unknown)
        && match &tile.manifest.from {
            Some(from) => sharing.gallery.is_taking(owner, &from.entry),
            None => sharing.workbench.is_arriving(owner, name),
        };
    if is_arriving {
        // Switched on as a page that nobody knows, it would end by itself once the record is there.
        let why = "this tile was just taken or published and the hub has not recorded where its page came from yet; switch it on once that is done";
        return Err(Refusal::conflict("people_wait", why));
    }
    Ok(page.key)
}

/// Has a tile know its people while its page is that of `author`. A switch for another page ends first, with all that was
/// said and marked there.
pub(crate) fn switch_on(everyone: &Everyone<'_>, owner: &str, tile: &str, author: &str, tells: &mut Tells) -> Answer<()> {
    let people = People::of(everyone, owner, tile)?;
    if people.kept.switched()?.as_deref() != Some(author) {
        people.kept.end(tells)?;
        people.kept.begin(author)?;
        everyone.log_share(owner, tile, "share.people_on")?;
    }
    people.tell(tells, people.accounts.clone());
    Ok(())
}

pub(crate) fn switch_off(everyone: &Everyone<'_>, owner: &str, tile: &str, tells: &mut Tells) -> Answer<()> {
    let people = People::of(everyone, owner, tile)?;
    if people.kept.end(tells)? {
        everyone.log_share(owner, tile, "share.people_off")?;
    }
    people.tell(tells, people.accounts.clone());
    Ok(())
}

/// Ends each switch whose tile no longer knows its people for good, and forgets what somebody said and marked who is no
/// longer one of them. Whoever is suspended keeps it for when that is over.
pub(crate) fn follow(everyone: &Everyone<'_>, owner: &str, board: &Board, tells: &mut Tells) -> Answer<()> {
    for tile in switched(everyone, owner)? {
        let people = People::of(everyone, owner, &tile)?;
        let Some(author) = people.kept.switched()? else { continue };
        if let Some(why) = why_not(everyone, owner, board, &tile, &author)? {
            people.kept.end(tells)?;
            everyone.log_share(owner, &tile, why)?;
            people.tell(tells, people.accounts.clone());
            tells.again(Again::Shares, [owner]);
            continue;
        }
        let gone = people.kept.keep_only(&everyone.people(owner, &tile)?, tells)?;
        if !gone.is_empty() {
            people.tell(tells, people.accounts.iter().cloned().chain(gone));
        }
    }
    Ok(())
}
