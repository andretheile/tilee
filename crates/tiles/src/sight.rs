//! Who may see a tile at the tiles' address: asked for its document and for its pictures alike, each time.

use std::sync::Arc;

use tilee_boards::{Address, Board, Boards, View};
use tilee_kit::{Answer, Kit};
use tilee_rules::names::TileName;
use tilee_rules::theme::Theme;
use tilee_storage::{State, Visitor};

use crate::background::Background;

#[derive(Clone)]
pub(crate) struct Sight {
    kit: Arc<Kit>,
    boards: Boards,
    background: Background,
}

/// A tile with a page, as somebody may see it at this moment.
pub(crate) struct Page {
    pub owner: Arc<str>,
    pub name: TileName,
    pub board: Arc<Board>,
    /// The look of where it is shown.
    pub theme: Theme,
}

impl Sight {
    pub fn new(kit: &Arc<Kit>, boards: &Boards, background: &Background) -> Self {
        Self { kit: Arc::clone(kit), boards: boards.clone(), background: background.clone() }
    }

    /// What an address leads to now: nothing once the one it was made for may not see it any more.
    pub async fn page(&self, address: &Address) -> Answer<Option<Page>> {
        Ok(self.tile(address).await?.filter(|page| page.board.page(&page.name).is_some()))
    }

    async fn tile(&self, address: &Address) -> Answer<Option<Page>> {
        match address {
            Address::Own { tile, view } => {
                if !self.is_served(&tile.owner).await? {
                    return Ok(None);
                }
                let board = self.boards.board(&tile.owner, *view).await?;
                Ok(Some(Page { owner: Arc::clone(&tile.owner), name: tile.name.clone(), theme: board.theme.clone(), board }))
            }
            Address::Shared { tile, viewer } => {
                let Some(seen) = self.boards.seen(Visitor::User { id: viewer.to_string() }, tile).await? else { return Ok(None) };
                // So that it goes with the board it is on. A tile can tell its owner what it is given, so it is no more than that.
                let theme = self.boards.board(viewer, View::Draft).await?.theme.for_another_account();
                Ok(Some(Page { owner: Arc::clone(&tile.owner), name: tile.name.clone(), theme, board: Arc::clone(seen.board()) }))
            }
            Address::OnPage { tile, visitor } => {
                let owner = Arc::clone(&tile.owner);
                let page = self.kit.look_at_all(move |everyone| Ok(if everyone.page_is_shown(&owner)? { Some(everyone.page(&owner)?) } else { None }));
                let Some(page) = page.await? else { return Ok(None) };
                let Some(seen) = self.boards.seen(visitor.clone(), tile).await? else { return Ok(None) };
                let board = Arc::clone(seen.board());
                let has_picture = !board.theme.shows_picture() || page.background && self.background.of(&tile.owner).await?.is_some();
                let theme = if has_picture { board.theme.clone() } else { board.theme.without_background() };
                Ok(Some(Page { owner: Arc::clone(&tile.owner), name: tile.name.clone(), theme, board }))
            }
            Address::Linked { link } => {
                let link = link.clone();
                let Some(link) = self.kit.look_at_all(move |everyone| Ok(everyone.link(&link)?)).await? else { return Ok(None) };
                let (owner, Ok(name)) = (Arc::from(link.owner), TileName::try_from(link.tile.as_str())) else { return Ok(None) };
                if !self.is_served(&owner).await? {
                    return Ok(None);
                }
                let board = self.boards.board(&owner, View::Published).await?;
                if !board.tiles.contains_key(&name) {
                    return Ok(None);
                }
                Ok(Some(Page { owner, name, theme: board.theme.without_background(), board }))
            }
        }
    }

    /// A suspended or a deleted account has nothing here, whatever is still kept of it.
    async fn is_served(&self, account: &Arc<str>) -> Answer<bool> {
        if self.kit.settings.is_local() {
            return Ok(true);
        }
        let account = Arc::clone(account);
        self.kit.look_at_all(move |everyone| Ok(everyone.state(&account)? == State::Served)).await
    }
}
