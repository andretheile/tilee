//! What strangers find: the public page of an account, and the tile behind a public link.
//!
//! Whoever comes by sees what is shared with them and nothing else, by the one check of every area, and only as somebody
//! who looks. That something is not there for them is the same answer whatever the reason, so that nobody learns here
//! whether there is such an account, page, tile or link.

mod links;
mod own;
mod routes;
mod visits;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{TileId, View};
use tilee_kit::live::Topic;
use tilee_kit::{Answer, By, Caller, Deleting, Everyone, Refusal, Routes, Suspended, secrets};
use tilee_rules::board;
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_rules::theme::{ForPage, Theme};
use tilee_storage::{Profile, Visitor, pages};
use tilee_tiles::Backdrop;

use crate::Sharing;
use crate::others::Look;

pub(crate) use own::{About, HOSTS};
pub(crate) use visits::Visits;

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    own::routes(sharing).and(routes::routes(sharing)).and(links::routes(sharing))
}

/// The page and the links of an account end where they are open, once it is suspended or its deletion began.
pub(crate) fn begin(sharing: &Arc<Sharing>) {
    let (deleting, suspended) = (Arc::downgrade(sharing), Arc::downgrade(sharing));
    sharing.kit.on(move |Deleting { account }: &Deleting| deleting.upgrade().iter().for_each(|this| this.end_visits(account)));
    sharing.kit.on(move |Suspended { account }: &Suspended| suspended.upgrade().iter().for_each(|this| this.end_visits(account)));
}

/// What the document needs to know in which a browser opens a page or a link.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Document {
    /// The hosts of other sites that it shows.
    pub frames: BTreeSet<String>,
    /// Its owner lets search engines find it.
    pub is_findable: bool,
}

/// Who looks at a page, as the page is told.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[schemars(rename = "PageViewer")]
enum Viewer {
    Anonymous,
    User {
        handle: String,
    },
    /// The owner, who sees what one of the others would.
    Owner {
        r#as: String,
        views: Vec<Ways>,
    },
}

/// A way in which an owner can look at their own page.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageView")]
struct Ways {
    id: String,
    label: String,
}

/// Somebody at a page that is there.
struct Guest {
    owner: Arc<str>,
    visitor: Visitor,
    viewer: Viewer,
}

/// What a visitor sees of an account's page.
struct Sight {
    whose: Profile,
    page: pages::Page,
    theme: Theme,
    layout: Vec<board::Tile>,
    tiles: BTreeMap<TileName, OnPage>,
    picture: Option<Backdrop>,
}

struct OnPage {
    manifest: Manifest,
    look: Look,
}

impl Sight {
    fn frames(&self) -> BTreeSet<String> {
        self.tiles.values().filter_map(|tile| tile.manifest.embed.as_ref()).map(|embed| embed.host()).collect()
    }

    /// The look as the visitor's page gets it, who learns of no tile that they do not see.
    fn theme(&self) -> ForPage<'static> {
        self.theme.for_visitors(|name| self.tiles.contains_key(name))
    }

    /// Another one whenever the visitor would see something else. The addresses do not count: they are others each time.
    fn mark(&self) -> Answer<String> {
        let tiles: Vec<_> = self.tiles.iter().map(|(name, tile)| (name, &tile.manifest, &tile.look.revision, &tile.look.site)).collect();
        let picture = self.picture.as_ref().map(|picture| &picture.version);
        Ok(secrets::hash(&serde_json::to_string(&(&self.whose, &self.page, self.theme(), &self.layout, tiles, picture))?))
    }
}

/// The one answer for a page that is not there for whoever asks.
fn no_page() -> Refusal {
    Refusal::missing("not_found", "there is no page here")
}

impl Sharing {
    fn end_visits(&self, account: &Arc<str>) {
        self.kit.live.end(&Topic::Page(Arc::clone(account)));
        let (live, owner) = (self.kit.live.clone(), account.to_string());
        let ends = self.kit.look_at_all(move |everyone| {
            for link in everyone.audiences(&owner)?.into_values().filter_map(|audience| audience.link) {
                live.end(&Topic::Link(link.hash.into()));
            }
            Ok(())
        });
        self.aside("links.not-ended", ends);
    }

    /// Somebody comes to the page of the account with this handle. Its owner looks as somebody else, `looks_as`, which means
    /// nothing for anybody but them.
    async fn comes(&self, handle: String, caller: Option<&Caller>, looks_as: Option<String>) -> Answer<Guest> {
        let signed_in = caller.filter(|caller| matches!(caller.by, By::Session { .. })).map(|caller| Arc::clone(&caller.account));
        let guest = self.kit.look_at_all(move |everyone| {
            let Some(owner) = everyone.called(&handle)? else { return Ok(None) };
            let Some(visitor) = everyone.visitor_of_page(&owner.id, signed_in.as_deref(), looks_as.as_deref())? else { return Ok(None) };
            let viewer = match signed_in {
                None => Viewer::Anonymous,
                Some(account) if *account != *owner.id => Viewer::User { handle: crate::handle_of(everyone, &account)? },
                Some(_) => Viewer::Owner { r#as: looks_as.unwrap_or_else(|| "public".to_owned()), views: ways_to_look(everyone, &owner.id)? },
            };
            Ok(Some(Guest { owner: owner.id.into(), visitor, viewer }))
        });
        guest.await?.ok_or_else(no_page)
    }

    /// `None` when there is no page any more.
    async fn sight(self: &Arc<Self>, owner: &Arc<str>, visitor: &Visitor) -> Answer<Option<Sight>> {
        let board = self.boards.current(owner, View::Published).await?;
        let (account, visitor) = (Arc::clone(owner), visitor.clone());
        let seen = self.kit.look_at_all(move |everyone| {
            if !everyone.page_is_shown(&account)? {
                return Ok(None);
            }
            let Some(whose) = everyone.account(&account)? else { return Ok(None) };
            let board = board.now();
            let mut tiles = BTreeMap::new();
            for name in board.tiles.keys() {
                if let Some(seen) = board.seen(everyone, &visitor, &account, name)? {
                    let manifest = seen.tile().manifest.for_others();
                    let look = Look::of(TileId { owner: Arc::clone(&account), name: name.clone() }, seen.tile().revision.clone(), &manifest);
                    tiles.insert(name.clone(), OnPage { manifest, look });
                }
            }
            Ok(Some((whose, everyone.page(&account)?, board, tiles)))
        });
        let Some((whose, page, board, mut tiles)) = seen.await? else { return Ok(None) };
        self.complete(&mut tiles.values_mut().map(|tile| &mut tile.look).collect::<Vec<_>>()).await?;
        let has_picture = page.background && board.theme.shows_picture();
        let picture = if has_picture { self.tiles.backdrop(owner).await? } else { None };
        // A look without its picture is one without a background.
        let theme = if board.theme.shows_picture() && picture.is_none() { board.theme.without_background() } else { board.theme.clone() };
        let layout = board.layout.on_page(&tiles.iter().map(|(name, tile)| (name.clone(), tile.manifest.size)).collect());
        Ok(Some(Sight { whose, page, theme, layout, tiles, picture }))
    }

    /// For the document in which the page of this handle is opened. It is the same whether there is such a page or not.
    pub async fn page_document(self: &Arc<Self>, handle: &str, caller: Option<&Caller>, looks_as: Option<&str>) -> Answer<Document> {
        let guest = match self.comes(handle.to_owned(), caller, looks_as.map(str::to_owned)).await {
            Ok(guest) => guest,
            Err(refusal) if refusal.status().is_client_error() => return Ok(Document::default()),
            Err(refusal) => return Err(refusal),
        };
        let sight = self.sight(&guest.owner, &guest.visitor).await?;
        Ok(sight.map_or_else(Document::default, |sight| Document { frames: sight.frames(), is_findable: sight.page.indexing }))
    }
}

/// As whom an owner can look at their own page: as anybody, as anybody who is signed in, and as somebody on one of their lists
/// ([`Everyone::visitor_of_page`]).
fn ways_to_look(everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<Ways>> {
    let mut views = vec![Ways { id: "public".to_owned(), label: "Anyone".to_owned() }, Ways { id: "signed-in".to_owned(), label: "Anyone signed in here".to_owned() }];
    views.extend(everyone.lists(owner)?.owned.into_iter().map(|list| Ways { id: format!("list:{}", list.id), label: list.name }));
    Ok(views)
}
