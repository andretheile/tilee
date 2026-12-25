//! Whoever looks at Today: the tiles that they see, and what those say to them.

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use futures_util::future::try_join_all;
use jiff::civil::Date;
use jiff::tz::TimeZone;
use tilee_boards::{Board, Far, TileId, View};
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::Language;
use tilee_rules::addresses::Handle;
use tilee_rules::board::TileRef;
use tilee_rules::clock::{Zone, days_after};
use tilee_rules::json;
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_storage::{Access, Visitor};

use crate::Day;
use crate::fits::{self, Kept};
use crate::lines::{Eyes, Lines, Says, Shown};

pub(crate) struct Viewer {
    pub person: Arc<str>,
    /// Their days begin and end in it.
    pub zone: Zone,
    pub language: Language,
    /// Those that they see now, of the ones they were asked for.
    pub tiles: Vec<Tile>,
}

impl Viewer {
    pub fn today(&self, now: Time) -> Date {
        self.zone.day(now.0)
    }

    /// Their next one.
    pub fn midnight(&self, now: Time) -> Time {
        midnight(&self.zone, now)
    }

    /// The tile that their board names so, if they see it.
    pub fn tile(&self, name: &str) -> Option<&Tile> {
        self.tiles.iter().find(|tile| *tile.name == *name)
    }

    /// The name of whoever shares a tile with them.
    pub fn owner(&self, tile: &TileRef) -> Option<&str> {
        self.tile(tile)?.shared.as_ref().map(|shared| &*shared.owner)
    }

    /// What a tile is called in their language, of their own board or somebody else's.
    pub fn title<'a>(&'a self, own: &'a Board, tile: &TileRef) -> Option<&'a str> {
        match own.tiles.get(&**tile) {
            Some(tile) => Some(tile.manifest.title_in(self.language)),
            None => self.tile(tile)?.shared.as_ref().map(|shared| &*shared.title),
        }
    }

    /// The form of what a tile holds, of their own board or somebody else's.
    pub fn version(&self, own: &Board, tile: &TileRef) -> Option<u32> {
        match own.tiles.get(&**tile) {
            Some(tile) => Some(tile.manifest.data_version),
            None => self.tile(tile)?.shared.as_ref().map(|shared| shared.version),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Tile {
    /// As their board names it.
    pub name: TileRef,
    /// `None` for one on another server: what is kept of it here is not its owner's.
    pub id: Option<TileId>,
    /// Whether they may change what it holds.
    pub edits: bool,
    /// For one of somebody else's.
    shared: Option<Theirs>,
}

impl Tile {
    fn eyes<'a>(&'a self, person: &'a str, midnight: Time) -> Eyes<'a> {
        Eyes { person, tile: &self.name, edits: self.edits, midnight }
    }
}

#[derive(Clone)]
struct Theirs {
    /// The name of its owner.
    owner: String,
    /// What it is called in the language of whoever looks.
    title: String,
    /// The form of what it holds.
    version: u32,
}

impl Theirs {
    fn of(owner: String, manifest: &Manifest, language: Language) -> Self {
        Self { owner, title: manifest.title_in(language).to_owned(), version: manifest.data_version }
    }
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
            Ok((zone(everyone, &asks, is_local)?, everyone.language(&asks)?, known))
        });
        let (zone, language, owners) = look.await?;
        let mut seen = if owners.is_empty() { BTreeMap::new() } else { self.seen(person, language, shared, owners).await? };
        seen.extend(self.seen_elsewhere(person, language, &names).await?);
        let tiles = names.into_iter().filter_map(|name| match TileName::try_from(&*name) {
            Ok(tile) => Some(Tile { name, id: Some(TileId { owner: Arc::clone(person), name: tile }), edits: true, shared: None }),
            Err(_) => seen.remove(&name),
        });
        Ok(Viewer { person: Arc::clone(person), zone, language, tiles: tiles.collect() })
    }

    /// Those of others' tiles that somebody sees now. `owners` has the account and the name behind each handle.
    async fn seen(&self, person: &str, language: Language, shared: Vec<Shared>, owners: BTreeMap<Handle, (Arc<str>, String)>) -> Answer<BTreeMap<TileRef, Tile>> {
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
                    let manifest = &seen.tile().manifest;
                    let shared = Theirs::of(called.clone(), manifest, language);
                    let tile = Tile { name: name.clone(), id: Some(TileId { owner: Arc::clone(owner), name: tile }), edits: seen.access == Access::Edit, shared: Some(shared) };
                    tiles.insert(name, tile);
                }
            }
            Ok(tiles)
        });
        look.await
    }

    /// Those on other servers that somebody has now.
    async fn seen_elsewhere(&self, person: &Arc<str>, language: Language, names: &[TileRef]) -> Answer<Vec<(TileRef, Tile)>> {
        let theirs = names.iter().filter(|name| !name.is_own() && Shared::of(name).is_none());
        let looks = theirs.map(async |name| Ok::<_, Refusal>(self.0.boards.far(person, name).await?.map(|far| (name, far))));
        let found = try_join_all(looks).await?.into_iter().flatten();
        let tile = |(name, far): (&TileRef, Far)| {
            let shared = Some(Theirs::of(far.owner.name, &far.manifest, language));
            (name.clone(), Tile { name: name.clone(), id: None, edits: false, shared })
        };
        Ok(found.map(tile).collect())
    }

    /// What the tiles say to whoever looks, tile by tile, and after that what does not fit there by a rule of theirs.
    pub(crate) async fn lines(&self, viewer: &Viewer) -> Answer<Vec<Shown>> {
        let Viewer { person, zone, tiles, .. } = viewer;
        let kit = &self.0.kit;
        let now = kit.clock.now();
        let midnight = midnight(zone, now);
        let (who, names) = (Arc::clone(person), tiles.iter().map(|tile| tile.name.clone()).collect::<Vec<_>>());
        let look = kit.look(person, move |own| {
            let today = own.today()?;
            let pages: Vec<_> = names.iter().map(|tile| Lines::of(&today, Says::Page { tile, person: &who }, now)).collect();
            Ok((pages, own.all::<Kept>()?))
        });
        let (pages, rules) = look.await?;
        let mut of_rules = fits::lines(&rules, viewer, now);
        let mut shown = Vec::new();
        // What a script says, and what the tile holds, is with its owner. Of one on another server neither is here.
        let mut by_owner: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for (at, (tile, page)) in tiles.iter().zip(pages).enumerate() {
            match &tile.id {
                Some(id) => by_owner.entry(Arc::clone(&id.owner)).or_default().push((at, tile.clone(), id.name.clone(), page)),
                None => shown.push((at, Shown::of(&tile.eyes(person, midnight), page, Lines::default(), None))),
            }
        }
        let looks = by_owner.into_iter().map(|(owner, tiles)| {
            let person = Arc::clone(person);
            kit.look(&owner, move |own| {
                let today = own.today()?;
                let shown = |(at, tile, name, page): (usize, Tile, TileName, Lines)| {
                    let script = Lines::of(&today, Says::Script { tile: &name }, now);
                    let holds = if page.have_ends() || script.have_ends() { own.contents(&name)? } else { None };
                    let holds = holds.map(|held| json::parse(&held.json)).transpose()?;
                    Ok((at, Shown::of(&tile.eyes(&person, midnight), page, script, holds.as_ref())))
                };
                tiles.into_iter().map(shown).collect::<Answer<Vec<_>>>()
            })
        });
        shown.extend(try_join_all(looks).await?.concat());
        shown.sort_by_key(|(at, _)| *at);
        let and_rules = |(at, mut lines): (usize, Vec<Shown>)| {
            lines.extend(of_rules.extract_if(.., |line| line.widget == tiles[at].name));
            lines
        };
        Ok(shown.into_iter().flat_map(and_rules).collect())
    }
}

/// The next one in a time zone.
pub(crate) fn midnight(zone: &Zone, now: Time) -> Time {
    Time(zone.midnight(days_after(zone.day(now.0), 1)))
}

/// The tiles that somebody's board names so, whether they see them or not, without those of accounts that are not here.
pub(crate) fn ids_of<'a>(everyone: &Everyone<'_>, person: &Arc<str>, names: impl IntoIterator<Item = &'a TileRef>) -> Answer<HashSet<TileId>> {
    let mut ids = HashSet::new();
    for name in names {
        if let Some(Shared { owner, tile, .. }) = Shared::of(name) {
            ids.extend(everyone.called(&owner)?.map(|owner| TileId { owner: owner.id.into(), name: tile }));
        } else {
            ids.extend(TileName::try_from(&**name).ok().map(|tile| TileId { owner: Arc::clone(person), name: tile }));
        }
    }
    Ok(ids)
}

/// The time zone in which an account's days are counted: the one that the person's browser told, and in a hub without
/// accounts that of the computer.
pub(crate) fn zone(everyone: &Everyone<'_>, account: &str, is_local: bool) -> Answer<Zone> {
    let named = if is_local { TimeZone::system().iana_name().map(str::to_owned) } else { everyone.choices(account)?.and_then(|choices| choices.timezone) };
    Ok(named.and_then(|name| Zone::named(&name)).unwrap_or_else(Zone::utc))
}
