//! What others share with somebody: the list of it, what such a tile holds, what their board shows of it, and what their
//! pages hear when it changes.
//!
//! Whether they have a tile is asked anew each time, by the one check of every area ([`tilee_boards::Board::seen`]).

mod heard;
mod on_board;
mod routes;

use std::collections::HashMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Address, Board, TileId, View};
use tilee_kit::{Answer, Everyone};
use tilee_rules::addresses::Tile;
use tilee_rules::manifest::{Embed, Kind, Manifest};
use tilee_rules::names::TileName;
use tilee_rules::text::in_order;
use tilee_storage::sharing::SharedTile;
use tilee_storage::{Access, Named, Visitor, Way};

use crate::people::{self, Knows};
use crate::servers::{OtherServers, Taken};
use crate::{Sharing, reference};

pub(crate) use heard::begin;
pub(crate) use on_board::OnBoard;
pub(crate) use routes::routes;

/// So many tiles are looked at in one step, so that others have their turn in between: on a large server many are shared
/// with everybody.
const AT_ONCE: usize = 50;

/// What others are shown of a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Look {
    pub tile: TileId,
    /// Another one whenever the tile shows something else.
    pub revision: String,
    /// For a tile that shows a site.
    pub site: Option<Site>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "SiteInfo")]
pub(crate) struct Site {
    pub name: TileName,
    /// Where everybody finds it, once it is published.
    #[serde(rename = "public")]
    pub address: Option<String>,
}

/// A tile of somebody else's, for one person who has it.
pub(crate) struct Theirs {
    pub owner: Named,
    /// Only what others may know of it.
    pub manifest: Manifest,
    pub look: Look,
    via: Vec<Way>,
    access: Access,
    /// Whether they are told who changed it.
    named: bool,
    /// The tile knows its people, and they are one of them.
    people: Option<Knows>,
}

/// In which ways somebody has a tile.
#[derive(Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(inline)]
pub(crate) enum Via {
    Here(Vec<Way>),
    Elsewhere([Elsewhere; 1]),
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
pub(crate) enum Elsewhere {
    Server,
}

impl Via {
    /// Somebody on another server gave it to them.
    pub const SERVER: Self = Self::Elsewhere([Elsewhere::Server]);
}

impl Theirs {
    /// `None` whatever the reason that they do not have it.
    fn of(everyone: &Everyone<'_>, viewer: &str, tile: TileId, board: &Arc<Board>) -> Answer<Option<Self>> {
        let visitor = Visitor::User { id: viewer.to_owned() };
        let Some(seen) = board.seen(everyone, &visitor, &tile.owner, &tile.name)? else { return Ok(None) };
        let Some(owner) = everyone.account(&tile.owner)? else { return Ok(None) };
        let (manifest, revision) = (seen.tile().manifest.for_others(), seen.tile().revision.clone());
        Ok(Some(Self {
            owner: Named { handle: owner.handle, name: owner.name },
            people: people::known_to(everyone, viewer, &tile, board)?,
            look: Look::of(tile, revision, &manifest),
            manifest,
            via: seen.via,
            access: seen.access,
            named: seen.named,
        }))
    }

    pub fn address(&self) -> String {
        reference(&self.owner.handle, &self.look.tile.name)
    }
}

impl Sharing {
    /// Everything that others share with somebody in another way than on a page, by its owners' names and then its titles.
    async fn shared_with(&self, viewer: &Arc<str>) -> Answer<Vec<Theirs>> {
        let me = Arc::clone(viewer);
        let (mut shared, language) = self.kit.look_at_all(move |everyone| Ok((everyone.shared_with(&me)?, everyone.language(&me)?))).await?;
        let boards = Arc::new(self.all_published(shared.iter().map(|tile| tile.owner.clone())).await?);
        let mut found = Vec::new();
        while !shared.is_empty() {
            let (some, boards, me) = (shared.split_off(shared.len().saturating_sub(AT_ONCE)), Arc::clone(&boards), Arc::clone(viewer));
            let look = self.kit.look_at_all(move |everyone| {
                let seen = some.into_iter().filter_map(|tile| theirs(everyone, &me, tile, &boards).transpose());
                seen.collect::<Answer<Vec<_>>>()
            });
            found.extend(look.await?);
        }
        found.sort_by_cached_key(|tile| (in_order(&tile.owner.name), tile.owner.handle.clone(), in_order(tile.manifest.title_in(language)), tile.look.tile.name.to_string()));
        self.complete(&mut found.iter_mut().map(|tile| &mut tile.look).collect::<Vec<_>>()).await?;
        Ok(found)
    }

    /// All that somebody took from other servers, each with where it is looked after here.
    async fn taken(&self, viewer: &Arc<str>) -> Answer<Vec<(&Arc<OtherServers>, Taken)>> {
        let Some(servers) = &self.servers else { return Ok(Vec::new()) };
        Ok(servers.taken(viewer).await?.into_iter().map(|tile| (servers, tile)).collect())
    }

    /// The tile that an address names, if it is one on another server and this one shares with those.
    fn far(&self, address: &str) -> Option<(&Arc<OtherServers>, Tile)> {
        let servers = self.servers.as_ref()?;
        Some((servers, servers.read(address)?))
    }

    /// Adds what the tiles' files do not say: the pictures that a tile was given count in its revision, and a site is
    /// somewhere.
    pub(crate) async fn complete(&self, looks: &mut [&mut Look]) -> Answer<()> {
        let mut asked = Vec::with_capacity(looks.len());
        for look in &*looks {
            asked.push((look.tile.clone(), self.boards.board(&look.tile.owner, View::Published).await?));
        }
        for (look, now) in looks.iter_mut().zip(self.tiles.to_others(&asked).await?) {
            look.revision = now.revision;
            if let Some(site) = &mut look.site {
                site.address = now.site;
            }
        }
        Ok(())
    }

    /// Where a page finds what a tile shows, which is at `address` when it has a page of its own.
    pub(crate) fn shows(&self, manifest: &Manifest, look: &Look, address: Address) -> String {
        match (&manifest.embed, &look.site) {
            (Some(embed), _) => embed.url.clone(),
            (None, Some(site)) => site.address.clone().unwrap_or_default(),
            (None, None) => self.boards.address(address),
        }
    }

    fn shows_to(&self, viewer: &Arc<str>, Theirs { manifest, look, .. }: &Theirs) -> String {
        self.shows(manifest, look, Address::Shared { tile: look.tile.clone(), viewer: Arc::clone(viewer) })
    }
}

/// How a tile of somebody else's shows another site.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "EmbedShown")]
pub(crate) struct Frame {
    url: String,
    /// As it is allowed: with its port, when that is not 443.
    host: String,
    /// The tile is there only when its owner allowed that site.
    #[schemars(extend("const" = true))]
    allowed: bool,
}

impl Frame {
    pub fn of(embed: &Embed) -> Self {
        Self { url: embed.url.clone(), host: embed.host(), allowed: true }
    }
}

/// `None` whatever the reason that the viewer does not have it.
pub(crate) fn theirs(everyone: &Everyone<'_>, viewer: &str, SharedTile { owner, tile }: SharedTile, boards: &HashMap<String, Arc<Board>>) -> Answer<Option<Theirs>> {
    let (Some(board), Ok(name)) = (boards.get(&owner), tile.try_into()) else { return Ok(None) };
    Theirs::of(everyone, viewer, TileId { owner: owner.into(), name }, board)
}

impl Look {
    pub(crate) fn of(tile: TileId, revision: String, manifest: &Manifest) -> Self {
        let site = manifest.site.clone().filter(|_| manifest.kind == Kind::Site).map(|name| Site { name, address: None });
        Self { tile, revision, site }
    }
}
