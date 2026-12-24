//! What somebody sees of another one's tiles.

use std::sync::Arc;

use tilee_kit::{Answer, Caller, Everyone};
use tilee_rules::Language;
use tilee_rules::addresses::{self, Server};
use tilee_rules::board::TileRef;
use tilee_rules::manifest::Reach;
use tilee_rules::names::TileName;
use tilee_storage::{Access, Admission, Visitor, Way};

use crate::board::{Board, Tile};
use crate::{Boards, TileId, View};

/// Somebody else's tile, for one who may see it.
pub struct Seen {
    board: Arc<Board>,
    name: TileName,
    /// The ways in which it is shared with them.
    pub via: Vec<Way>,
    /// What they may do with what it holds.
    pub access: Access,
    /// Whether they are told who changed it.
    pub named: bool,
}

impl Seen {
    /// All that its owner published.
    #[must_use]
    pub fn board(&self) -> &Arc<Board> {
        &self.board
    }

    #[must_use]
    pub fn tile(&self) -> &Tile {
        &self.board.tiles[&self.name]
    }
}

impl Boards {
    /// What a visitor sees of a tile now; `None` whatever the reason: it is not shared with them, not published, or there
    /// is no such account. Its owner is no visitor.
    pub async fn seen(&self, visitor: Visitor, tile: &TileId) -> Answer<Option<Seen>> {
        let board = self.board(&tile.owner, View::Published).await?;
        let (boards, tile) = (self.clone(), tile.clone());
        let look = self.0.kit.look_at_all(move |everyone| boards.here(&tile.owner, View::Published).unwrap_or(board).seen(everyone, &visitor, &tile.owner, &tile.name));
        look.await
    }

    /// Whether an account may put this tile of somebody else on its board.
    pub(crate) async fn is_shared_with(&self, caller: &Caller, tile: &TileRef) -> Answer<bool> {
        match self.read(tile) {
            Some(far) if far.owner.server.is_some() => {
                for part in self.parts() {
                    if part.is_shared(caller, &far).await? {
                        return Ok(true);
                    }
                }
                Ok(false)
            }
            _ => {
                let Some(tile) = self.meant(&caller.account, tile).await? else { return Ok(false) };
                Ok(self.seen(Visitor::User { id: caller.account.to_string() }, &tile).await?.is_some())
            }
        }
    }

    /// The tile that an account names as on its board: `todo`, or `@anna/todo` for one of somebody else's. `None` for an
    /// account that is not here. Whether the tile is there is not said.
    pub(crate) async fn meant(&self, account: &Arc<str>, name: &TileRef) -> Answer<Option<TileId>> {
        if let Ok(name) = TileName::try_from(&**name) {
            return Ok(Some(TileId { owner: Arc::clone(account), name }));
        }
        let Some(tile) = self.read(name).filter(|tile| tile.owner.server.is_none()) else { return Ok(None) };
        let owner = self.0.kit.look_at_all(move |everyone| Ok(everyone.called(&tile.owner.handle)?)).await?;
        Ok(owner.map(|owner| TileId { owner: owner.id.into(), name: tile.name }))
    }

    /// The same, when the account may change what the tile holds now.
    pub(crate) async fn changeable(&self, account: &Arc<str>, name: &TileRef) -> Answer<Option<TileId>> {
        let Some(tile) = self.meant(account, name).await? else { return Ok(None) };
        let may = if tile.owner == *account {
            self.board(account, View::Draft).await?.has(&tile.name) || self.board(account, View::Published).await?.has(&tile.name)
        } else {
            self.seen(Visitor::User { id: account.to_string() }, &tile).await?.is_some_and(|seen| seen.access == Access::Edit)
        };
        Ok(may.then_some(tile))
    }

    /// What a tile is called that the account names as on its board; `None` when it does not see it.
    pub async fn title(&self, account: &Arc<str>, name: &TileRef, language: Language) -> Answer<Option<String>> {
        let Some(tile) = self.meant(account, name).await? else { return Ok(None) };
        let title = |tile: &Tile| tile.manifest.title_in(language).to_owned();
        if tile.owner == *account {
            return Ok(self.board(account, View::Draft).await?.tiles.get(&tile.name).map(title));
        }
        Ok(self.seen(Visitor::User { id: account.to_string() }, &tile).await?.map(|seen| title(seen.tile())))
    }

    /// An address as it is read here: a server is named in it only when it is another one.
    fn read(&self, tile: &TileRef) -> Option<addresses::Tile> {
        addresses::Tile::read(tile, &Server::at(self.0.kit.settings.origin.as_str()).ok()?)
    }
}

impl Board {
    /// The same for a step that decides something by it, on the thread of all accounts. This is what `owner` published
    /// ([`Boards::here`]).
    pub fn seen(self: &Arc<Self>, everyone: &Everyone<'_>, visitor: &Visitor, owner: &str, name: &TileName) -> Answer<Option<Seen>> {
        let Some(tile) = self.tiles.get(name) else { return Ok(None) };
        let Some(Admission { via, access, named }) = everyone.admission(visitor, owner, name)? else { return Ok(None) };
        let reaches = match tile.manifest.kind.reach() {
            Reach::Anyone => true,
            Reach::Page => via.contains(&Way::Page),
            Reach::Owner => false,
        };
        // Another site is shown to nobody but the owner until they allowed its host.
        let is_allowed = match &tile.manifest.embed {
            Some(embed) => everyone.allows_host(owner, &embed.host())?,
            None => true,
        };
        if !reaches || !is_allowed {
            return Ok(None);
        }
        // Without a page of its own it has no contents that could be changed.
        let access = if tile.manifest.kind.has_own_page() { access } else { Access::View };
        Ok(Some(Seen { board: Arc::clone(self), name: name.clone(), via, access, named }))
    }
}
