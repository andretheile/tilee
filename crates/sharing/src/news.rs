//! What others changed in a tile since a person looked at it last: "Mira added 3 things" under its title.
//!
//! For each person and tile it is kept when they looked last, and whether they want to be told. That begins when their board
//! first shows the tile, for its owner when somebody else may change it: nothing from before is ever news. When somebody
//! looked is told to nobody, not to the tile's owner either.
//!
//! What counts is what other people did, themselves or through what acts for them just then; not what a script or a routine
//! did. The answer says how many things, and never which: what somebody took out of a tile only its owner may read, in its
//! history.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use futures_util::future::try_join_all;
use rusqlite::params;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_boards::TileId;
use tilee_kit::limits::Rate;
use tilee_kit::typed::{Body, post, put};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Routes, Time, Who};
use tilee_rules::addresses;
use tilee_rules::names::TileName;
use tilee_storage::sharing::Told;
use tilee_storage::tiles::ChangesSince;
use tilee_storage::{Text, Visitor};

use crate::Sharing;

/// So many are named; whoever else changed something is "and others".
const NAMES: usize = 2;
/// More than a board has in view at once.
const TILES: usize = 100;
/// A page says what is in view every few seconds at most.
const A_MINUTE: usize = 120;
const BODY: usize = 32 * 1024;

/// Which pages said lately what their person looks at.
pub(crate) struct Looking(Rate<Arc<str>>);

impl Default for Looking {
    fn default() -> Self {
        Self(Rate::new(A_MINUTE, Duration::from_secs(60)).room_for(100_000))
    }
}

/// A tile on somebody's board that others may change.
pub(crate) struct Watched {
    pub tile: TileId,
    /// As their board names it.
    pub address: String,
    /// Whether they are told who changes it.
    pub named: bool,
}

/// The same with when they looked at it last.
pub(crate) struct Seen {
    watched: Watched,
    /// They want to be told.
    on: bool,
    /// `None` when their board shows it for the first time.
    looked_at: Option<Time>,
}

/// For one that others may change too.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct News {
    /// Whether the person wants to be told.
    on: bool,
    /// What others did there since the person looked at it last, for a page that they come to anew.
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<Line>,
}

#[derive(Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "TileNews")]
struct Line {
    by: Vec<String>,
    /// Others too, or somebody who may not be named.
    others: bool,
    did: Did,
    /// To how many things; `None` when that cannot be told.
    n: Option<u64>,
}

/// What all of them did, or `Changed` when it was of more than one kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Did {
    Added,
    Removed,
    Ticked,
    Unticked,
    Changed,
}

/// When `person` looked at each of these tiles last. For one that their board shows for the first time it begins now.
pub(crate) fn seen(everyone: &Everyone<'_>, person: &str, tiles: Vec<Watched>) -> Answer<Vec<Seen>> {
    if tiles.is_empty() {
        return Ok(Vec::new());
    }
    let mut kept = everyone.db().prepare_cached("SELECT owner_id, widget, looked_at, quiet FROM tile_looks WHERE person_id = ?")?;
    let kept = kept.query_map([person], |row| Ok(((row.get(0)?, row.get(1)?), (row.get(2)?, row.get(3)?))))?;
    let kept = kept.collect::<rusqlite::Result<HashMap<(String, String), (Text, bool)>>>()?;
    let mut begin = everyone.db().prepare_cached("INSERT INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES (?, ?, ?, ?)")?;
    let mut seen = Vec::new();
    for watched in tiles {
        let TileId { owner, name } = &watched.tile;
        let kept = kept.get(&(owner.to_string(), name.to_string()));
        if kept.is_none() {
            begin.execute(params![person, &**owner, &**name, Text(everyone.now())])?;
        }
        seen.push(Seen { watched, on: kept.is_none_or(|(_, quiet)| !quiet), looked_at: kept.map(|(at, _)| at.0) });
    }
    Ok(seen)
}

/// `person` looked at these tiles, now or when they wrote something there. One that is not theirs to see is passed over.
pub(crate) fn looked(everyone: &Everyone<'_>, person: &str, tiles: &[TileId], wrote_at: Option<Time>) -> Answer<()> {
    // The time of a write can be a moment ahead of the clock.
    let at = Text(wrote_at.map_or(everyone.now(), |at| at.max(everyone.now())));
    let mut look = everyone.db().prepare_cached("UPDATE tile_looks SET looked_at = ?1 WHERE person_id = ?2 AND owner_id = ?3 AND widget = ?4 AND looked_at < ?1")?;
    for TileId { owner, name } in tiles {
        look.execute(params![at, person, &**owner, &**name])?;
    }
    Ok(())
}

/// What is kept of somebody whom a tile is no longer shared with goes, so that a share that is given again begins anew;
/// and so does the owner's own where nobody else may change the tile. Where somebody may now, the owner's begins.
pub(crate) fn follow(everyone: &Everyone<'_>, owner: &str) -> Answer<()> {
    let changed_by_others: HashSet<String> = everyone.edited_by_others(owner)?.into_iter().collect();
    let mut looks = everyone.db().prepare_cached("SELECT person_id, widget FROM tile_looks WHERE owner_id = ?")?;
    let looks = looks.query_map([owner], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<(String, String)>>>()?;
    let mut viewers: HashMap<String, (HashSet<String>, bool)> = HashMap::new();
    let mut forget = everyone.db().prepare_cached("DELETE FROM tile_looks WHERE person_id = ? AND owner_id = ? AND widget = ?")?;
    for (person, tile) in looks {
        let is_theirs = if person == owner {
            changed_by_others.contains(&tile)
        } else {
            if !viewers.contains_key(&tile) {
                let who = everyone.viewers(owner, &tile)?;
                viewers.insert(tile.clone(), (who.accounts.into_iter().collect(), who.everyone));
            }
            viewers.get(&tile).is_some_and(|(accounts, all)| *all || accounts.contains(&person))
        };
        if !is_theirs {
            forget.execute([&person, owner, &tile])?;
        }
    }
    let mut begin = everyone.db().prepare_cached("INSERT OR IGNORE INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES (?1, ?1, ?2, ?3)")?;
    for tile in changed_by_others {
        begin.execute(params![owner, tile, Text(everyone.now())])?;
    }
    Ok(())
}

impl Sharing {
    /// What a board says of these tiles, each by its address there: whether its person wants to be told and, for a page to
    /// which they come anew (`visit`), what others changed.
    pub(crate) async fn news(&self, person: &Arc<str>, tiles: Vec<Seen>, visit: bool) -> Answer<Vec<(String, News)>> {
        let found = tiles.into_iter().map(async |Seen { watched, on, looked_at }| {
            let since = match looked_at.filter(|_| on && visit) {
                Some(at) => {
                    let (name, reader) = (watched.tile.name.clone(), Arc::clone(person));
                    self.kit.look(&watched.tile.owner, move |own| Ok(own.changes_since(&name, at, &reader)?)).await?
                }
                None => ChangesSince::default(),
            };
            Ok::<_, Refusal>((watched, on, since))
        });
        let found = try_join_all(found).await?;
        let named = self.kit.look_at_all(move |everyone| {
            let news = found.into_iter().map(|(watched, on, since)| {
                let line = line(everyone, &watched, since)?;
                Ok((watched.address, News { on, line }))
            });
            news.collect()
        });
        named.await
    }
}

fn line(everyone: &Everyone<'_>, Watched { tile, named, .. }: &Watched, ChangesSince { changes, gone }: ChangesSince) -> Answer<Option<Line>> {
    if gone {
        return Ok(Some(Line { by: Vec::new(), others: false, did: Did::Changed, n: None }));
    }
    if changes.is_empty() {
        return Ok(None);
    }
    let (mut by, mut others): (Vec<Told>, bool) = (Vec::new(), false);
    for change in &changes {
        let told = match change.by.as_deref().filter(|_| *named) {
            Some(person) => everyone.writer(&tile.owner, &tile.name, person)?.told,
            None => None,
        };
        match told {
            Some(told) if by.iter().any(|one| one.id == told.id) => (),
            Some(told) if by.len() < NAMES => by.push(told),
            _ => others = true,
        }
    }
    let counts = changes.iter().map(|change| change.changes.as_ref().map(|changes| changes.read()).transpose()).collect::<serde_json::Result<Vec<Option<Counts>>>>()?;
    let (did, n) = together(&counts);
    Ok(Some(Line { by: by.into_iter().map(|told| told.name).collect(), others, did, n }))
}

/// How many things of each list a change is about, by what was done to them. The names of the things, which are there too,
/// are not read.
#[derive(Default, Deserialize)]
struct Counts {
    lists: Vec<InList>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct InList {
    added: Count,
    removed: Count,
    ticked: Count,
    unticked: Count,
    changed: Count,
}

#[derive(Default, Deserialize)]
struct Count {
    count: u64,
}

/// What all of these changes did together, and to how many things; no number where one of them has none.
fn together(changes: &[Option<Counts>]) -> (Did, Option<u64>) {
    let (mut kinds, mut things) = (HashSet::new(), 0);
    for change in changes {
        let mut in_this = 0;
        for InList { added, removed, ticked, unticked, changed } in change.iter().flat_map(|change| &change.lists) {
            for (did, Count { count }) in [(Did::Added, added), (Did::Removed, removed), (Did::Ticked, ticked), (Did::Unticked, unticked), (Did::Changed, changed)] {
                if *count > 0 {
                    kinds.insert(did);
                    in_this += count;
                }
            }
        }
        if in_this == 0 {
            return (Did::Changed, None);
        }
        things += in_this;
    }
    let only = if kinds.len() == 1 { kinds.into_iter().next() } else { None };
    (only.unwrap_or(Did::Changed), Some(things))
}

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new().at("/api/tile-news/looked", Who::PERSON, post(looked_at).with_state(this())).at("/api/tile-news/switch", Who::PERSON, put(switch).with_state(this()))
}

/// Whether a person asks for their own board. What one of a page account's managers saw says nothing of the others.
pub(crate) fn is_their_own(caller: &Caller) -> bool {
    caller.person() == Some(&caller.account)
}

impl Looking {
    fn admit(&self, caller: &Caller, now: Time) -> Answer<()> {
        if !is_their_own(caller) {
            let why = "what others changed is told to a person on their own board: stop acting for the page account first";
            return Err(Refusal::conflict("acting_as_page", why));
        }
        self.0
            .take(Arc::clone(&caller.account), now)
            .map_err(|wait| Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests", "too many at once; try again in a moment").retry_after(wait))
    }
}

/// A tile as a board names it.
#[derive(Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
struct Address(String);

impl TryFrom<String> for Address {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let is_one = TileName::try_from(text.as_str()).is_ok() || addresses::Tile::is_written(&text);
        if is_one { Ok(Self(text)) } else { Err("a tile is its name, or @owner/name") }
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TilesLooked")]
struct Looks {
    tiles: Vec<Address>,
}

/// The person had these tiles open, or in view for some seconds.
async fn looked_at(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Looks>) -> Answer<StatusCode> {
    this.looking.admit(&caller, this.kit.clock.now())?;
    let Looks { tiles } = sent.json(BODY).await?;
    if tiles.len() > TILES {
        return Err(Refusal::invalid("invalid_body", format!("tiles: at most {TILES} tiles at once")));
    }
    let look = this.kit.change_all(move |everyone| {
        let tiles = tiles.iter().filter_map(|Address(tile)| crate::tile_at(everyone, &caller.account, tile).transpose()).collect::<Answer<Vec<_>>>()?;
        looked(everyone, &caller.account, &tiles, None)
    });
    look.await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TileNewsSwitch")]
struct Switch {
    tile: Address,
    on: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileNewsSwitched")]
struct Switched {
    on: bool,
}

/// Whether the person wants to be told of what others change in a tile. Switched on again, it begins anew.
async fn switch(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Switch>) -> Answer<Json<Switched>> {
    this.looking.admit(&caller, this.kit.clock.now())?;
    let Switch { tile: Address(tile), on } = sent.json(BODY).await?;
    let switched = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let person = &caller.account;
        let tile = crate::tile_at(everyone, person, &tile)?;
        let has_news = match &tile {
            Some(TileId { owner, name }) if owner == person => everyone.edited_by_others(owner)?.iter().any(|tile| **tile == **name),
            Some(TileId { owner, name }) => everyone.admission(&Visitor::User { id: person.to_string() }, owner, name)?.is_some(),
            None => false,
        };
        let Some(TileId { owner, name }) = tile.filter(|_| has_news) else {
            return Err(Refusal::missing("not_found", "there is no such tile that others may change"));
        };
        let mut set = everyone.db().prepare_cached(
            "INSERT INTO tile_looks (person_id, owner_id, widget, looked_at, quiet) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (person_id, owner_id, widget) DO UPDATE SET looked_at = IIF(quiet = excluded.quiet, looked_at, excluded.looked_at), quiet = excluded.quiet",
        )?;
        set.execute(params![&**person, &*owner, &*name, Text(everyone.now()), !on])?;
        Ok(())
    });
    switched.await?;
    Ok(Json(Switched { on }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn counts(changes: &[&str]) -> (Did, Option<u64>) {
        let read = |text: &&str| serde_json::from_str(text).unwrap();
        together(&changes.iter().map(read).collect::<Vec<Option<Counts>>>())
    }

    #[test]
    fn changes_are_counted_together() {
        let added = r#"{ "lists": [{ "list": "items", "added": { "count": 2, "names": ["Milk", "Bread"] } }], "other": false }"#;
        let ticked = r#"{ "lists": [{ "list": "items", "ticked": { "count": 1, "names": [] }, "removed": { "count": 3, "names": [] } }], "other": true }"#;
        assert_eq!(counts(&[added]), (Did::Added, Some(2)));
        assert_eq!(counts(&[added, added]), (Did::Added, Some(4)));
        assert_eq!(counts(&[added, ticked]), (Did::Changed, Some(6)));
        // One of which nobody can say how much it was leaves no number for all of them.
        for unknown in ["null", r#"{ "lists": [], "other": true }"#] {
            assert_eq!(counts(&[added, unknown]), (Did::Changed, None));
        }
    }
}
