//! Who may see a tile at the tiles' address: asked for its document and for its pictures alike, each time.

use std::sync::Arc;

use tilee_boards::{Address, Board, Boards, FarPage, TileId, View};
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
    /// The account with which its document is kept: the owner, or whoever looks at a tile of another server.
    pub account: Arc<str>,
    pub name: TileName,
    pub from: Source,
    /// The look of where it is shown.
    pub theme: Theme,
}

/// Where the page of a tile is from.
pub(crate) enum Source {
    Board(Arc<Board>),
    /// Another server, whose owner's scripts are nobody's here.
    Elsewhere(FarPage),
}

impl Page {
    /// Its text, with what tells this text from every other one.
    pub fn text(&self) -> Option<(&str, String)> {
        match &self.from {
            Source::Board(board) => board.page(&self.name).map(|(html, revision)| (html, format!("{}\n{revision}", self.account))),
            Source::Elsewhere(FarPage { html, version }) => Some((html, format!("elsewhere\n{version}"))),
        }
    }
}

impl Sight {
    pub fn new(kit: &Arc<Kit>, boards: &Boards, background: &Background) -> Self {
        Self { kit: Arc::clone(kit), boards: boards.clone(), background: background.clone() }
    }

    /// What an address leads to now: nothing once the one it was made for may not see it any more.
    pub async fn page(&self, address: &Address) -> Answer<Option<Page>> {
        Ok(self.tile(address).await?.filter(|page| page.text().is_some()))
    }

    async fn tile(&self, address: &Address) -> Answer<Option<Page>> {
        match address {
            Address::Own { tile, view } => {
                if !self.is_served(&tile.owner).await? {
                    return Ok(None);
                }
                let board = self.boards.board(&tile.owner, *view).await?;
                Ok(Some(Page { account: Arc::clone(&tile.owner), name: tile.name.clone(), theme: board.theme.clone(), from: Source::Board(board) }))
            }
            Address::Shared { tile, viewer } => {
                let Some(seen) = self.boards.seen(Visitor::User { id: viewer.to_string() }, tile).await? else { return Ok(None) };
                Ok(Some(Page {
                    account: Arc::clone(&tile.owner),
                    name: tile.name.clone(),
                    theme: self.theme_of(viewer, &self.shared_as(tile).await?).await?,
                    from: Source::Board(Arc::clone(seen.board())),
                }))
            }
            Address::Elsewhere { tile, viewer } => {
                let Some(page) = self.boards.far_page(viewer, tile).await? else { return Ok(None) };
                Ok(Some(Page { account: Arc::clone(viewer), name: tile.name.clone(), theme: self.theme_of(viewer, &tile.to_string()).await?, from: Source::Elsewhere(page) }))
            }
            Address::OnPage { tile, visitor } => {
                let owner = Arc::clone(&tile.owner);
                let page = self.kit.look_at_all(move |everyone| Ok(if everyone.page_is_shown(&owner)? { Some(everyone.page(&owner)?) } else { None }));
                let Some(page) = page.await? else { return Ok(None) };
                let Some(seen) = self.boards.seen(visitor.clone(), tile).await? else { return Ok(None) };
                let board = Arc::clone(seen.board());
                let has_picture = !board.theme.shows_picture() || page.background && self.background.of(&tile.owner).await?.is_some();
                let theme = if has_picture { board.theme.clone() } else { board.theme.without_background() };
                Ok(Some(Page { account: Arc::clone(&tile.owner), name: tile.name.clone(), theme, from: Source::Board(board) }))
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
                Ok(Some(Page { account: owner, name, theme: board.theme.without_background(), from: Source::Board(board) }))
            }
        }
    }

    /// The look of the board on which somebody has another one's tile, so that it goes with it. A tile can tell its owner what
    /// it is given, so it is no more than that. `tile`: what the board calls it.
    async fn theme_of(&self, viewer: &Arc<str>, tile: &str) -> Answer<Theme> {
        Ok(self.boards.board(viewer, View::Draft).await?.theme.for_another_account(tile))
    }

    /// What the boards of others call a tile of this server.
    async fn shared_as(&self, TileId { owner, name }: &TileId) -> Answer<String> {
        let owner = Arc::clone(owner);
        let handle = self.kit.look_at_all(move |everyone| Ok(everyone.handle(&owner)?)).await?;
        Ok(format!("@{}/{name}", handle.unwrap_or_default()))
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
