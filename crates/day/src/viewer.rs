//! Whoever looks at Today: the tiles that they see, and what those say to them.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures_util::future::try_join_all;
use jiff::tz::TimeZone;
use tilee_boards::{TileId, View};
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::addresses::Handle;
use tilee_rules::board::TileRef;
use tilee_rules::clock::{Zone, days_after};
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_storage::{Access, Visitor};

use crate::Day;
use crate::lines::{Eyes, Lines, Says, Shown};

pub(crate) struct Viewer {
    pub person: Arc<str>,
    /// Their days begin and end in it.
    pub zone: Zone,
    /// Those that they see now, of the ones they were asked for.
    pub tiles: Vec<Tile>,
}

#[derive(Clone)]
pub(crate) struct Tile {
    /// As their board names it.
    pub name: TileRef,
    pub id: TileId,
    /// The owner's name, for one of somebody else's.
    pub owner: Option<String>,
    /// Whether they may change what it holds.
    pub edits: bool,
}

/// Somebody else's tile, as a board names it.
struct Shared {
    name: TileRef,
    owner: Handle,
    tile: TileName,
}

impl Shared {
    /// `None` for a tile of one's own, and for one on another server.
    fn of(name: &TileRef) -> Option<Self> {
        let (owner, tile) = name.strip_prefix('@')?.split_once('/')?;
        Some(Self { name: name.clone(), owner: owner.try_into().ok()?, tile: tile.try_into().ok()? })
    }
}

/// Whether a name on a board is that of a tile on another server: `@anna@tilee.example/todo`.
pub(crate) fn is_elsewhere(name: &str) -> bool {
    name.rfind('@').is_some_and(|at| at > 0)
}

impl Day {
    /// A person with those of these tiles that they see now, in this order. Whoever names tiles of the person's own knows
    /// that they are there.
    pub(crate) async fn viewer(&self, person: &Arc<str>, names: impl IntoIterator<Item = TileRef>) -> Answer<Viewer> {
        let names: Vec<_> = names.into_iter().collect();
        let shared: Vec<_> = names.iter().filter_map(Shared::of).collect();
        let owners: Vec<_> = shared.iter().map(|tile| tile.owner.clone()).collect();
        let (asks, is_local) = (Arc::clone(person), self.0.kit.settings.is_local());
        let look = self.0.kit.look_at_all(move |everyone| {
            let mut known = BTreeMap::new();
            for handle in owners {
                if let Some(owner) = everyone.called(&handle)?.filter(|owner| *owner.id != *asks) {
                    known.insert(handle, (Arc::from(owner.id), owner.name));
                }
            }
            Ok((zone(everyone, &asks, is_local)?, known))
        });
        let (zone, owners) = look.await?;
        let mut seen = if owners.is_empty() { BTreeMap::new() } else { self.seen(person, shared, owners).await? };
        let tiles = names.into_iter().filter_map(|name| match TileName::try_from(&*name) {
            Ok(tile) => Some(Tile { name, id: TileId { owner: Arc::clone(person), name: tile }, owner: None, edits: true }),
            Err(_) => seen.remove(&name),
        });
        Ok(Viewer { person: Arc::clone(person), zone, tiles: tiles.collect() })
    }

    /// Those of others' tiles that somebody sees now. `owners` has the account and the name behind each handle.
    async fn seen(&self, person: &str, shared: Vec<Shared>, owners: BTreeMap<Handle, (Arc<str>, String)>) -> Answer<BTreeMap<TileRef, Tile>> {
        let boards = self.0.boards.clone();
        // They are brought into memory before anything is asked where everybody's rights are.
        let read = owners.values().map(async |(owner, _)| Ok::<_, Refusal>((Arc::clone(owner), boards.board(owner, View::Published).await?)));
        let read: BTreeMap<_, _> = try_join_all(read).await?.into_iter().collect();
        let visitor = Visitor::User { id: person.to_owned() };
        let look = self.0.kit.look_at_all(move |everyone| {
            let mut tiles = BTreeMap::new();
            for Shared { name, owner, tile } in shared {
                let Some((owner, called)) = owners.get(&owner) else { continue };
                let Some(board) = boards.here(owner, View::Published).or_else(|| read.get(owner).cloned()) else { continue };
                if let Some(seen) = board.seen(everyone, &visitor, owner, &tile)? {
                    let tile = Tile { name: name.clone(), id: TileId { owner: Arc::clone(owner), name: tile }, owner: Some(called.clone()), edits: seen.access == Access::Edit };
                    tiles.insert(name, tile);
                }
            }
            Ok(tiles)
        });
        look.await
    }

    /// What the tiles say to whoever looks, tile by tile.
    pub(crate) async fn lines(&self, Viewer { person, zone, tiles }: &Viewer) -> Answer<Vec<Shown>> {
        let kit = &self.0.kit;
        let now = kit.clock.now();
        let midnight = Time(zone.midnight(days_after(zone.day(now.0), 1)));
        let (viewer, names) = (Arc::clone(person), tiles.iter().map(|tile| tile.name.clone()).collect::<Vec<_>>());
        let pages = kit.look(person, move |own| {
            let today = own.today()?;
            Ok(names.iter().map(|tile| Lines::of(&today, Says::Page { tile, person: &viewer }, now)).collect::<Vec<_>>())
        });
        // What a script says, and what the tile holds, is with its owner.
        let mut by_owner: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for (at, (tile, page)) in tiles.iter().zip(pages.await?).enumerate() {
            by_owner.entry(Arc::clone(&tile.id.owner)).or_default().push((at, tile.clone(), page));
        }
        let looks = by_owner.into_iter().map(|(owner, tiles)| {
            let person = Arc::clone(person);
            kit.look(&owner, move |own| {
                let today = own.today()?;
                let shown = |(at, tile, page): (usize, Tile, Lines)| {
                    let script = Lines::of(&today, Says::Script { tile: &tile.id.name }, now);
                    let holds = if page.have_ends() || script.have_ends() { own.contents(&tile.id.name)? } else { None };
                    let holds = holds.map(|held| json::parse(&held.json)).transpose()?;
                    let eyes = Eyes { person: &person, tile: &tile.name, edits: tile.edits, midnight };
                    Ok((at, Shown::of(&eyes, page, script, holds.as_ref())))
                };
                tiles.into_iter().map(shown).collect::<Answer<Vec<_>>>()
            })
        });
        let mut shown = try_join_all(looks).await?.concat();
        shown.sort_by_key(|(at, _)| *at);
        Ok(shown.into_iter().flat_map(|(_, lines)| lines).collect())
    }
}

/// The time zone in which an account's days are counted: the one that the person's browser told, and in a hub without
/// accounts that of the computer.
fn zone(everyone: &Everyone<'_>, account: &str, is_local: bool) -> Answer<Zone> {
    let named = if is_local { TimeZone::system().iana_name().map(str::to_owned) } else { everyone.choices(account)?.and_then(|choices| choices.timezone) };
    Ok(named.and_then(|name| Zone::named(&name)).unwrap_or_else(Zone::utc))
}
