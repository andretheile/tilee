//! The tiles of a board that were taken from the library, and whether there is something new for them.
//!
//! A take writes down in the tile's manifest where the tile is from and the hash of the files (`from`). A tile without
//! that is from nowhere: nothing is guessed from its name or its files.

use std::collections::HashMap;
use std::sync::{Arc, Weak};

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Board, Part, Shown, Tile, To, Types, View};
use tilee_channels::{Asker, Notice, NoticeTile};
use tilee_kit::Answer;
use tilee_rules::Language;
use tilee_rules::manifest::TakenFrom;
use tilee_rules::names::TileName;

use super::offers::Offers;
use super::shelf::Shelf;
use super::{Library, SHORT};
use crate::ids::Id;

/// At most so many copies are told at once.
const COPIES_TOLD: usize = 50;

/// A tile of the reader's that was taken from an entry: "On your board" on its card.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "TakenTile")]
pub struct OnBoard {
    widget: TileName,
    title: String,
    /// The version that was taken. The number of a starter says nothing of its files, so it is left out.
    version: Option<u32>,
    /// There is a newer version that it can be updated to.
    newer: bool,
}

/// What the entries behind the bell say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub(super) enum Facts<'a> {
    /// The gallery has something newer than the tile: this version, or other files of a starter.
    Update { tile: NoticeTile<'a>, to: Option<u32> },
    /// The hub put a tile of the product's on the person's board unasked, the notebook.
    Given { tile: NoticeTile<'a> },
    /// The builder prepared a copy of the person's tile for others, which is not offered yet.
    CopyReady { tile: NoticeTile<'a> },
}

/// One of the list behind the bell.
pub(super) type Entry = Notice<Facts<'static>>;

/// There is something new for a tile: this version, or other files of a starter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(inline)]
pub struct Newer {
    /// The files of a starter have no version.
    to: Option<u32>,
}

/// Where a tile was taken from, if that is written down.
pub fn source(tile: &Tile) -> Option<(Id, &TakenFrom)> {
    let from = tile.manifest.from.as_ref().filter(|from| from.hash.is_some())?;
    Some((from.entry.parse().ok()?, from))
}

impl Shelf {
    /// What is new for a tile that was taken from there, if anything is and everybody may have it.
    pub fn newer(&self, id: &Id, from: &TakenFrom) -> Option<Newer> {
        let version = self.get(id)?.facts.version;
        match self.starter_hash(id) {
            Some(hash) => (from.hash.as_deref() != Some(hash)).then_some(Newer { to: None }),
            None => (version > from.version).then_some(Newer { to: Some(version) }),
        }
    }

    /// The tiles of a board by where they are from. Of a board on the hub no tile is updated, so nothing is new there.
    pub fn on_board(&self, board: &Board, is_on_hub: bool, language: Language) -> HashMap<Id, Vec<OnBoard>> {
        let mut all = HashMap::<_, Vec<_>>::new();
        for (name, tile) in &board.tiles {
            let Some((id, from)) = source(tile) else { continue };
            let version = (!matches!(id, Id::Starter(_))).then_some(from.version);
            let newer = !is_on_hub && self.newer(&id, from).is_some();
            all.entry(id).or_default().push(OnBoard { widget: name.clone(), title: tile.manifest.title_in(language).to_owned(), version, newer });
        }
        all
    }
}

impl Library {
    /// The tiles of an account's board for which there is something new, and the key of a notice of each.
    async fn news_for(&self, account: &Arc<str>, board: &Board) -> Answer<Vec<(TileName, String, Newer)>> {
        if board.tiles.values().all(|tile| source(tile).is_none()) {
            return Ok(Vec::new());
        }
        let shelf = self.stock.shelf().await?;
        let mut news = Vec::new();
        for (name, tile) in &board.tiles {
            let Some((id, from)) = source(tile) else { continue };
            let Some(newer) = shelf.newer(&id, from) else { continue };
            let state = newer.to.map_or_else(|| from.hash.as_deref().unwrap_or_default().chars().take(SHORT).collect(), |version| format!("v{version}"));
            news.push((name.clone(), format!("update:{name}:{id}:{state}"), newer));
        }
        if news.is_empty() || self.is_on_hub(account).await? {
            return Ok(Vec::new());
        }
        Ok(news)
    }

    /// What there is of the library's for a person's list: what is new for their tiles, and copies of theirs that are ready
    /// to be offered.
    pub(super) async fn notices(&self, asker: Asker) -> Answer<Vec<Entry>> {
        if asker.only_waiting {
            return Ok(Vec::new());
        }
        let board = self.boards.board(&asker.account, View::Draft).await?;
        let title = |tile: &str| board.tiles.get(tile).map(|tile| tile.manifest.title_in(asker.language));
        let mut all = Vec::new();
        for (name, key, Newer { to }) in self.news_for(&asker.account, &board).await? {
            all.push(Notice::news(key, &Facts::Update { tile: NoticeTile { widget: &name, title: title(&name) }, to }));
        }
        all.extend(self.notice_of_given(&asker.account, title).await?);
        let account = Arc::clone(&asker.account);
        let copies = self.kit.look_at_all(move |everyone| Ok(Offers::of(everyone).not_offered(&account, Notice::new_since(everyone.now()))?));
        for (tile, hash, at) in copies.await?.into_iter().take(COPIES_TOLD) {
            if let title @ Some(_) = title(&tile) {
                let state: String = hash.chars().take(SHORT).collect();
                all.push(Notice::news(format!("copy:{tile}:{state}"), &Facts::CopyReady { tile: NoticeTile { widget: &tile, title } }).at(at));
            }
        }
        Ok(all)
    }
}

/// What the library adds to a board: that there is something new for a tile.
pub struct SaysNewer(pub Weak<Library>);

#[derive(Serialize, JsonSchema)]
struct OnTile {
    /// What it was taken from has something newer.
    update: Newer,
}

impl Part for SaysNewer {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async move {
            let Some(library) = self.0.upgrade() else { return Ok(()) };
            if shown.view != View::Draft || !matches!(shown.to, To::Page { .. }) {
                return Ok(());
            }
            for (name, _, newer) in library.news_for(&shown.caller.account, &shown.board).await? {
                shown.tiles.entry(name.to_string()).or_default().add(OnTile { update: newer });
            }
            Ok(())
        })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.tiles_may_have::<OnTile>();
    }
}
