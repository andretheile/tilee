//! What a person's board shows of others' tiles, and what it says of the person's own that others have too.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Weak};

use futures_util::future::BoxFuture;
use serde::Serialize;
use serde_json::json;
use tilee_boards::origins::{Author, whose};
use tilee_boards::{Board, Fields, Part, Shown, TileId, To, View};
use tilee_kit::{Answer, Everyone};
use tilee_rules::manifest::{Manifest, Words};
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::sharing::Ended;
use tilee_storage::{Access, Visitor};

use super::{Frame, Theirs, Via};
use crate::news::{self, Seen, Watched, is_their_own};
use crate::people::{self, Knows};
use crate::servers::{Absent, Taken};
use crate::{Sharing, tile_at};

pub(crate) struct OnBoard(Weak<Sharing>);

impl OnBoard {
    /// The boards have it, and sharing has the boards.
    pub fn of(sharing: &Arc<Sharing>) -> Self {
        Self(Arc::downgrade(sharing))
    }
}

impl Part for OnBoard {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async move {
            let Some(sharing) = self.0.upgrade() else { return Ok(()) };
            if sharing.kit.settings.is_local() {
                for address in of_others(&shown.board, &shown.now) {
                    shown.problems.warning("board.json", say!("problem.not_shared_local", ref = address), "");
                }
                return Ok(());
            }
            if shown.to != To::Builder {
                sharing.adds_frames(shown).await?;
            }
            match shown.to {
                To::Document => Ok(()),
                To::Builder => sharing.adds_problems(shown).await,
                To::Page { visit } => sharing.adds_tiles(shown, visit).await,
            }
        })
    }
}

/// The addresses of others' tiles on a board and in Today, in their order, each once.
fn of_others(board: &Board, now: &[String]) -> Vec<String> {
    let mut known = BTreeSet::new();
    let on_board = board.layout.tiles().map(|tile| &*tile.name);
    on_board.chain(now.iter().map(String::as_str)).filter(|name| name.starts_with('@') && known.insert((*name).to_owned())).map(str::to_owned).collect()
}

/// What an address on somebody's board leads to.
enum Leads {
    There(Box<Theirs>),
    /// The same on another server.
    Far(Box<Taken>),
    /// To one there that they took, and that cannot be shown now.
    FarOver(Absent),
    /// To a tile of their own, which has a shorter one.
    Home(TileName),
    Nowhere(Option<Ended>),
}

impl Leads {
    fn problem(&self, address: &str) -> Option<Sentence> {
        match self {
            Self::There(_) | Self::Far(_) => None,
            Self::FarOver(Absent { waits: true, .. }) => Some(say!("problem.server_waits", ref = address)),
            Self::Home(name) => Some(say!("problem.own_ref", ref = address, name = &**name)),
            Self::Nowhere(_) | Self::FarOver(_) => Some(say!("problem.not_shared", ref = address)),
        }
    }
}

/// What a board says of its person's own tiles that others have too, by what is published of them.
struct Own {
    people: BTreeMap<String, Knows>,
    /// The tiles that can be switched to know their people, with whose page each is.
    offers: Vec<(TileName, Option<Author>)>,
    /// Those that others may change.
    changed_by_others: BTreeSet<String>,
}

/// The addresses of others' tiles that a board shows, with what is to be known before it is looked where they lead.
struct Addressed {
    addresses: Vec<String>,
    /// What their owners have published.
    boards: HashMap<String, Arc<Board>>,
    /// Where those lead that are of other servers.
    far: HashMap<String, Leads>,
    /// Whose board it is.
    me: Arc<str>,
}

impl Sharing {
    /// The sites that others' tiles show, as far as the person has these tiles. The browser asks for a page's document each
    /// time, and most of those who share something allow no site at all: so only the boards of the others are read.
    async fn adds_frames(&self, shown: &mut Shown) -> Answer<()> {
        let mut addresses = of_others(&shown.board, &shown.now);
        addresses.extend(of_others(&shown.other, &[]));
        let me = Arc::clone(&shown.caller.account);
        let found = self.kit.look_at_all(move |everyone| {
            let mut tiles: BTreeSet<(String, String)> = everyone.shared_with(&me)?.into_iter().map(|tile| (tile.owner, tile.tile)).collect();
            for address in addresses {
                if let Some(TileId { owner, name }) = tile_at(everyone, &me, &address)?.filter(|tile| tile.owner != me) {
                    tiles.insert((owner.to_string(), name.into()));
                }
            }
            let mut allows = everyone.db().prepare_cached("SELECT 1 FROM embed_hosts WHERE user_id = ? LIMIT 1")?;
            let owners: BTreeSet<&String> = tiles.iter().map(|(owner, _)| owner).collect();
            let owners = owners.into_iter().filter_map(|owner| allows.exists([owner]).map(|allows| allows.then(|| owner.clone())).transpose());
            let owners = owners.collect::<rusqlite::Result<BTreeSet<String>>>()?;
            tiles.retain(|(owner, _)| owners.contains(owner));
            Ok(tiles)
        });
        let tiles = found.await?;
        if tiles.is_empty() {
            return Ok(());
        }
        let boards = self.all_published(tiles.iter().map(|(owner, _)| owner.clone())).await?;
        let visitor = Visitor::User { id: shown.caller.account.to_string() };
        let hosts = self.kit.look_at_all(move |everyone| {
            let mut hosts = BTreeSet::new();
            for (owner, name) in tiles {
                let Some((board, name)) = boards.get(&owner).and_then(|board| Some((board, board.tiles.get_key_value(name.as_str())?.0))) else { continue };
                let seen = board.seen(everyone, &visitor, &owner, name)?;
                hosts.extend(seen.and_then(|seen| Some(seen.tile().manifest.embed.as_ref()?.host())));
            }
            Ok(hosts)
        });
        shown.frames.extend(hosts.await?);
        Ok(())
    }

    async fn adds_problems(&self, shown: &mut Shown) -> Answer<()> {
        let addressed = self.addressed(shown).await?;
        let wrong = self.kit.look_at_all(move |everyone| Ok(addressed.lead(everyone)?.into_iter().filter_map(|(address, leads)| leads.problem(&address)).collect::<Vec<_>>()));
        for problem in wrong.await? {
            shown.problems.warning("board.json", problem, "");
        }
        Ok(())
    }

    async fn adds_tiles(&self, shown: &mut Shown, visit: bool) -> Answer<()> {
        let addressed = self.addressed(shown).await?;
        // Whichever view is shown, what the other one has is still on the board.
        let kept: Vec<String> = addressed.addresses.iter().cloned().chain(of_others(&shown.other, &[])).collect();
        let (board, published) = (Arc::clone(&shown.board), Arc::clone(shown.published()));
        let is_told_news = shown.view == View::Draft && is_their_own(&shown.caller);
        let (me, person) = (Arc::clone(&addressed.me), Arc::clone(&addressed.me));
        let found = self.kit.change_all(move |everyone| {
            everyone.keep_titles(&me, &kept)?;
            let found = addressed.lead(everyone)?;
            for (_, leads) in &found {
                if let Leads::There(tile) = leads {
                    everyone.note_title(&me, &tile.look.tile.owner, &tile.look.tile.name, &tile.title()?)?;
                }
            }
            let own = Own::of(everyone, &me, &published)?;
            let watched = if is_told_news { watched(&me, &board, &own, &found) } else { Vec::new() };
            Ok((found, own, news::seen(everyone, &me, watched)?))
        });
        let (mut found, own, seen): (Vec<(String, Leads)>, Own, Vec<Seen>) = found.await?;
        let looks = found.iter_mut().filter_map(|(_, leads)| if let Leads::There(tile) = leads { Some(&mut tile.look) } else { None });
        self.complete(&mut looks.collect::<Vec<_>>()).await?;

        let mut ended = BTreeMap::new();
        for (address, leads) in found {
            if let Some(problem) = leads.problem(&address) {
                shown.problems.warning("board.json", problem, "");
            }
            match leads {
                Leads::There(tile) => _ = shown.tiles.insert(address, self.on_board(&person, &tile)),
                Leads::Far(tile) => _ = shown.tiles.insert(address, self.far_on_board(&person, &tile)),
                Leads::Nowhere(Some(was)) => _ = ended.insert(address, json!(was)),
                Leads::FarOver(was) => _ = ended.insert(address, json!(was)),
                Leads::Nowhere(None) | Leads::Home(_) => (),
            }
        }
        if !ended.is_empty() {
            shown.answer.set("ended", ended);
        }
        own.adds_to(&mut shown.tiles);
        for (address, news) in self.news(&person, seen, visit).await? {
            if let Some(fields) = shown.tiles.get_mut(&address) {
                fields.set("news", news);
            }
        }
        Ok(())
    }

    async fn addressed(&self, shown: &Shown) -> Answer<Addressed> {
        let (addresses, me) = (of_others(&shown.board, &shown.now), Arc::clone(&shown.caller.account));
        let mut far = HashMap::new();
        if let Some(servers) = &self.servers {
            let (names, tiles): (Vec<_>, Vec<_>) = addresses.iter().filter_map(|address| Some((address.clone(), servers.read(address)?))).unzip();
            let leads = servers.on_board(&me, tiles).await?.into_iter().map(|found| match found {
                Ok(tile) => Leads::Far(Box::new(tile)),
                Err(Some(was)) => Leads::FarOver(was),
                Err(None) => Leads::Nowhere(None),
            });
            far.extend(names.into_iter().zip(leads));
        }
        let (asked, asks) = (addresses.clone(), Arc::clone(&me));
        let owners = self.kit.look_at_all(move |everyone| {
            let tiles = asked.iter().filter_map(|address| tile_at(everyone, &asks, address).transpose());
            tiles.map(|tile| Ok(tile?.owner.to_string())).collect::<Answer<BTreeSet<_>>>()
        });
        Ok(Addressed { addresses, boards: self.all_published(owners.await?).await?, far, me })
    }

    /// A tile of somebody else's as a board says it.
    fn on_board(&self, viewer: &Arc<str>, tile: &Theirs) -> Fields {
        let mut fields = Fields::default();
        fields.set("manifest", &tile.manifest);
        fields.set("revision", &tile.look.revision);
        fields.set("url", self.shows_to(viewer, tile));
        fields.set("shared", json!({ "owner": tile.owner, "via": tile.via, "access": tile.access }));
        if let Some(people) = &tile.people {
            fields.set("people", people);
        }
        if let Some(embed) = &tile.manifest.embed {
            fields.set("embed", Frame::of(embed));
        }
        if let Some(site) = &tile.look.site {
            fields.set("site", site);
        }
        fields
    }

    /// One from another server is there to look at, and says which it is from.
    fn far_on_board(&self, viewer: &Arc<str>, tile: &Taken) -> Fields {
        let mut fields = Fields::default();
        fields.set("manifest", &tile.manifest);
        fields.set("revision", &tile.revision);
        fields.set("url", self.servers.as_ref().map(|servers| servers.url(viewer, tile)));
        fields.set("shared", json!({ "owner": tile.owner, "via": Via::SERVER, "access": Access::View, "server": tile.server }));
        fields
    }
}

impl Addressed {
    /// Where each of them leads now, in their order.
    fn lead(mut self, everyone: &Everyone<'_>) -> Answer<Vec<(String, Leads)>> {
        let addresses = std::mem::take(&mut self.addresses).into_iter();
        let mut lead = |address: &str| if let Some(far) = self.far.remove(address) { Ok(far) } else { self.near(everyone, address) };
        addresses.map(|address| Ok((lead(&address)?, address))).map(|found| found.map(|(leads, address)| (address, leads))).collect()
    }

    fn near(&self, everyone: &Everyone<'_>, address: &str) -> Answer<Leads> {
        let me = &self.me;
        let Some(tile) = tile_at(everyone, me, address)? else { return Ok(Leads::Nowhere(None)) };
        if tile.owner == *me {
            return Ok(Leads::Home(tile.name));
        }
        let (owner, name) = (Arc::clone(&tile.owner), tile.name.clone());
        let theirs = match self.boards.get(&*owner) {
            Some(board) => Theirs::of(everyone, me, tile, board)?,
            None => None,
        };
        Ok(match theirs {
            Some(tile) => Leads::There(Box::new(tile)),
            // Whatever the reason: it says what this board itself showed before, and nothing of what the hub knows since.
            None => Leads::Nowhere(everyone.title(me, &owner, &name)?),
        })
    }
}

impl Own {
    fn of(everyone: &Everyone<'_>, me: &Arc<str>, published: &Arc<Board>) -> Answer<Self> {
        let mut own = Self { people: BTreeMap::new(), offers: Vec::new(), changed_by_others: everyone.edited_by_others(me)?.into_iter().collect() };
        let knowing = people::switched(everyone, me)?;
        for (name, tile) in published.tiles.iter().filter(|(_, tile)| people::can_know_people(tile)) {
            if knowing.contains(&**name)
                && let Some(knows) = people::known_to(everyone, me, &TileId { owner: Arc::clone(me), name: name.clone() }, published)?
            {
                own.people.insert(name.to_string(), knows);
            }
            own.offers.push((name.clone(), whose(everyone, me, name, &tile.manifest)?.author));
        }
        Ok(own)
    }

    fn adds_to(self, tiles: &mut BTreeMap<String, Fields>) {
        for (tile, author) in self.offers {
            if let Some(fields) = tiles.get_mut(&*tile) {
                fields.set("peopleOffer", author.map_or_else(|| json!({}), |author| json!({ "author": author })));
            }
        }
        for (tile, people) in self.people {
            if let Some(fields) = tiles.get_mut(&tile) {
                fields.set("people", people);
            }
        }
    }
}

/// The tiles on the board that others may change: the person's own, and of others' all that they have.
fn watched(me: &Arc<str>, board: &Board, own: &Own, found: &[(String, Leads)]) -> Vec<Watched> {
    let mine = board.tiles.iter().filter(|(name, tile)| tile.manifest.kind.has_own_page() && own.changed_by_others.contains(&***name));
    let mine = mine.map(|(name, _)| Watched { tile: TileId { owner: Arc::clone(me), name: name.clone() }, address: name.to_string(), named: true });
    let theirs = found.iter().filter_map(|(address, leads)| match leads {
        Leads::There(tile) if tile.manifest.kind.has_own_page() => Some(Watched { tile: tile.look.tile.clone(), address: address.clone(), named: tile.named }),
        _ => None,
    });
    mine.chain(theirs).collect()
}

/// What a tile is called in each language that it has.
#[derive(Serialize)]
struct Title<'a> {
    title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    en: Option<InLanguage<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    de: Option<InLanguage<'a>>,
}

#[derive(Serialize)]
struct InLanguage<'a> {
    title: &'a str,
}

impl Theirs {
    /// As it is kept for when the tile's sharing ends.
    fn title(&self) -> Answer<String> {
        fn called(words: Option<&Words>) -> Option<InLanguage<'_>> {
            words?.title.as_deref().map(|title| InLanguage { title })
        }
        let Manifest { title, en, de, .. } = &self.manifest;
        Ok(serde_json::to_string(&Title { title, en: called(en.as_ref()), de: called(de.as_ref()) })?)
    }
}
