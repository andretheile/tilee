//! The tiles that people here took from other servers, as this one shows them. Their page and what they hold are copies,
//! which the records keep. To look at one is what has a newer copy fetched.

use std::sync::{Arc, Weak};

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use serde_json::value::RawValue;
use tilee_boards::{Address, Elsewhere, Far, FarPage};
use tilee_channels::Notice;
use tilee_kit::{Answer, Time};
use tilee_rules::addresses::{Person, Server, Tile};
use tilee_rules::manifest::Manifest;
use tilee_rules::problems::Problems;
use tilee_servers::keys::Random;
use tilee_servers::{Data, Reason, Received, ServerName, Servers, Standing, State, Titles};
use tilee_storage::{Named, State as Account};

use super::own::TakenIn;
use super::{OtherServers, travels};
use crate::notices::{Entry, Facts};

/// One that can be shown.
pub(crate) struct Taken {
    /// What a board calls it.
    pub address: Tile,
    /// Whose it is, by their whole address.
    pub owner: Named,
    /// Only what others may know of it.
    pub manifest: Manifest,
    /// The version of its page.
    pub revision: String,
    pub server: From,
    share: Random,
}

/// The server that somebody's tile is on.
#[derive(Clone, Serialize, JsonSchema)]
#[schemars(rename = "TileServer")]
pub(crate) struct From {
    name: ServerName,
    /// What is known of the build that it runs.
    standing: Option<Standing>,
}

/// One that somebody took once and that cannot be shown now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "EndedShare")]
pub(crate) struct Absent {
    owner: Named,
    title: Titles,
    /// It is still shared: its page has yet to come, or its server has not been heard for days.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub waits: bool,
}

/// What such a tile holds. Who wrote it is not said between servers.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Holds {
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    data: Option<Box<RawValue>>,
    updated_at: Option<String>,
    by: (),
}

impl Holds {
    /// `address` for a page that hears of many tiles.
    pub(super) fn of(data: Option<Data>, address: Option<&Tile>) -> Self {
        let (data, updated_at) = data.map(|Data { value, at, .. }| (value, at)).unzip();
        Self { address: address.map(Tile::to_string), data, updated_at: updated_at.flatten(), by: () }
    }
}

impl From {
    pub(super) fn of(servers: &Servers, name: &ServerName) -> tilee_servers::Result<Self> {
        Ok(Self { name: name.clone(), standing: servers.standing(name)? })
    }
}

/// The owner of a received tile, as people here have them before them.
pub(super) fn owner_of(share: &Received) -> Named {
    Named { handle: format!("{}@{}", share.owner.handle, share.server), name: share.owner.name.clone() }
}

impl Taken {
    /// Its manifest is from outside, and is read as strictly as any from there.
    pub(super) fn of(servers: &Servers, share: &Received) -> tilee_servers::Result<Option<Self>> {
        let read = || {
            let copy = share.copy.as_ref()?;
            let manifest = Manifest::read(&copy.manifest, "widget.json", &mut Problems::default()).filter(travels)?;
            let owner = Person { handle: share.owner.handle.as_str().try_into().ok()?, server: Some(share.server.as_str().try_into().ok()?) };
            Some((Tile { owner, name: share.widget.as_str().try_into().ok()? }, manifest.for_others(), copy.page.clone()))
        };
        let Some((address, manifest, revision)) = read() else { return Ok(None) };
        Ok(Some(Self { address, owner: owner_of(share), manifest, revision, server: From::of(servers, &share.server)?, share: share.share }))
    }

    fn look(servers: &mut Servers, person: &str, tile: &Tile) -> tilee_servers::Result<Option<Self>> {
        let Some(server) = server_of(tile) else { return Ok(None) };
        let share = servers.look(person, &server, &tile.owner.handle, &tile.name)?;
        share.map_or(Ok(None), |share| Self::of(servers, &share))
    }
}

fn server_of(tile: &Tile) -> Option<ServerName> {
    ServerName::parse(tile.owner.server.as_deref()?).ok()
}

impl Absent {
    /// `None` for one that they never took, or that they gave back themselves.
    fn of(servers: &Servers, person: &str, tile: &Tile) -> tilee_servers::Result<Option<Self>> {
        let Some(server) = server_of(tile) else { return Ok(None) };
        let is_it = |share: &Received| share.server == server && share.owner.handle == *tile.owner.handle && share.widget == *tile.name && share.answered_at.is_some();
        let last = servers.received(person)?.into_iter().find(is_it).filter(|share| share.why != Some(Reason::Left));
        Ok(last.map(|share| Self { owner: owner_of(&share), waits: share.state == State::Accepted, title: share.titles }))
    }
}

impl OtherServers {
    /// The tile that this address names here, if it is one on another server.
    pub fn read(&self, address: &str) -> Option<Tile> {
        read(address, &self.name)
    }

    /// Each of these tiles for somebody whose board has it; and for one that cannot be shown why, as far as they may know.
    pub async fn on_board(&self, person: &Arc<str>, tiles: Vec<Tile>) -> Answer<Vec<Result<Taken, Option<Absent>>>> {
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        let person = Arc::clone(person);
        let looks = self.records(move |servers| {
            let look = |tile: &Tile| {
                Ok(match Taken::look(servers, &person, tile)? {
                    Some(taken) => Ok(taken),
                    None => Err(Absent::of(servers, &person, tile)?),
                })
            };
            tiles.iter().map(look).collect::<tilee_servers::Result<Vec<_>>>()
        });
        let found = looks.await?;
        self.send_soon();
        Ok(found)
    }

    /// All that somebody took and that can be shown.
    pub async fn taken(&self, person: &Arc<str>) -> Answer<Vec<Taken>> {
        let me = Arc::clone(person);
        let addresses = self.records(move |servers| Ok(servers.received(&me)?.iter().filter(|share| share.state == State::Accepted).map(address_of).collect::<Vec<_>>()));
        let tiles = addresses.await?.iter().filter_map(|address| self.read(address)).collect();
        Ok(self.on_board(person, tiles).await?.into_iter().filter_map(Result::ok).collect())
    }

    /// What a tile holds that somebody took; `None` when it cannot be shown to them.
    pub async fn holds(&self, person: &Arc<str>, tile: Tile) -> Answer<Option<Holds>> {
        let person = Arc::clone(person);
        let look = self.records(move |servers| {
            let Some(taken) = Taken::look(servers, &person, &tile)? else { return Ok(None) };
            Ok(Some(Holds::of(servers.data(&person, &taken.server.name, &taken.share)?, None)))
        });
        let holds = look.await?;
        self.send_soon();
        Ok(holds)
    }

    /// Where a page finds the tile's own.
    pub fn url(&self, viewer: &Arc<str>, taken: &Taken) -> String {
        self.boards.address(Address::Elsewhere { tile: taken.address.clone(), viewer: Arc::clone(viewer) })
    }

    /// What waits for somebody's answer.
    pub async fn offers(&self, person: &Arc<str>) -> Answer<Vec<Entry>> {
        let person = Arc::clone(person);
        let offers = self.records(move |servers| {
            let offers = servers.received(&person)?.into_iter().filter(|share| share.state == State::Offered);
            offers.map(|share| Ok((format!("offer:{}:{}", share.server, share.share), Time(share.offered_at), TakenIn::of(servers, &share)?))).collect()
        });
        let offers: Vec<(String, Time, TakenIn)> = offers.await?;
        Ok(offers.into_iter().map(|(key, at, offer)| Notice::waiting(key, &Facts::TileOffer { offer: &offer }).at(at)).collect())
    }

    /// The addresses of the tiles are for the frames of whoever is signed in, and hold after that. A suspended account has
    /// nothing there.
    async fn is_served(&self, person: &Arc<str>) -> Answer<bool> {
        let person = Arc::clone(person);
        self.kit.look_at_all(move |everyone| Ok(everyone.state(&person)? == Account::Served)).await
    }
}

/// `@andi@tilee.example/budget`
pub(super) fn address_of(share: &Received) -> String {
    format!("@{}@{}/{}", share.owner.handle, share.server, share.widget)
}

fn read(address: &str, here: &Server) -> Option<Tile> {
    Tile::read(address, here).filter(|tile| tile.owner.server.is_some())
}

/// Brings these tiles to all that shows one. The boards have it, and this has the boards.
pub(super) struct Brings(pub Weak<OtherServers>);

impl Elsewhere for Brings {
    fn tile<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a Tile) -> BoxFuture<'a, Answer<Option<Far>>> {
        Box::pin(async move {
            let Some(this) = self.0.upgrade() else { return Ok(None) };
            let taken = this.on_board(viewer, vec![tile.clone()]).await?.pop().and_then(Result::ok);
            Ok(taken.map(|Taken { owner, manifest, revision, .. }| Far { owner, manifest, revision }))
        })
    }

    fn page<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a Tile) -> BoxFuture<'a, Answer<Option<FarPage>>> {
        Box::pin(async move {
            let Some(this) = self.0.upgrade() else { return Ok(None) };
            if !this.is_served(viewer).await? {
                return Ok(None);
            }
            let (viewer, tile) = (Arc::clone(viewer), tile.clone());
            let look = this.records(move |servers| {
                let Some(Taken { server: From { name, .. }, share, .. }) = Taken::look(servers, &viewer, &tile)? else { return Ok(None) };
                let page = servers.page(&viewer, &name, &share)?;
                Ok(page.map(|page| FarPage { html: page.html.into(), version: json!([name, share, page.version]).to_string() }))
            });
            let page = look.await?;
            this.send_soon();
            Ok(page)
        })
    }
}
