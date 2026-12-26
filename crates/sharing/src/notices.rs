//! What sharing has for the list behind a person's bell: questions, wishes, notes that somebody wants to show them, and tiles that
//! are shared with them or offered to them from another server.
//!
//! That somebody put them on a list is not told, and neither is what that list is called: it is its owner's alone.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use futures_util::future::try_join;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::Board;
use tilee_channels::{Asker, Notice, NoticeTile};
use tilee_kit::{Answer, Time};
use tilee_rules::Language;
use tilee_storage::Named;

use crate::Sharing;
use crate::asks::{Ask, Prepared};
use crate::others::{Theirs, theirs};
use crate::servers::TakenIn;
use crate::wishes::Wish;

/// So many of one kind are listed.
const LISTED: usize = 50;

/// What the entries say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub(crate) enum Facts<'a> {
    /// Somebody asks the person about a tile that they both have.
    Ask {
        ask: &'a Ask,
        /// As the person's board names it.
        tile: NoticeTile<'a>,
    },
    /// A routine prepared a question for the person to send.
    AskPrepared { prepared: &'a Prepared, tile: NoticeTile<'a> },
    /// A question of the person's has ended, other than by closing it.
    AskEnded { ask: &'a Ask, tile: NoticeTile<'a> },
    /// Somebody wishes for something in a tile of the person's.
    Wish { wish: &'a Wish, tile: NoticeTile<'a> },
    /// The builder made a new version of a tile that only the person has, until they give it to everybody or take it back.
    Built { tile: NoticeTile<'a> },
    /// What the person wished for is in the tile.
    WishIn { wish: &'a Wish, tile: NoticeTile<'a> },
    /// Somebody wants to show the person pages of their notes: how many, and no word of them. No device is told of it.
    ShownNotes { owner: &'a Named, pages: usize },
    /// Somebody on another server offers the person a tile. No device is told of it: anybody anywhere may offer one.
    TileOffer { offer: &'a TakenIn },
    Share {
        #[serde(rename = "ref")]
        address: String,
        owner: &'a Named,
        tile: NoticeTile<'a>,
    },
    /// One person shared several tiles in one go.
    Shares {
        owner: &'a Named,
        tiles: Vec<Shared<'a>>,
        /// Its owner's folder that holds them all, if one does.
        folder: Option<String>,
    },
}

/// One of several tiles.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct Shared<'a> {
    #[serde(rename = "ref")]
    address: String,
    widget: &'a str,
    title: &'a str,
}

/// One of the list.
pub(crate) type Entry = Notice<Facts<'static>>;

/// What one person shared with another at one moment: a tile, or a folder of them.
struct Gift {
    owner: String,
    at: Time,
    tiles: Vec<Theirs>,
}

pub(crate) fn begin(sharing: &Arc<Sharing>) {
    let weak = Arc::downgrade(sharing);
    sharing.channels.lists(move |asker| {
        let this = weak.upgrade();
        async move { if let Some(this) = this { this.notices(&asker).await } else { Ok(Vec::new()) } }
    });
}

impl Sharing {
    async fn notices(self: &Arc<Self>, asker: &Asker) -> Answer<Vec<Entry>> {
        let (mut notices, offers) = try_join(self.question_notices(&asker.account, !asker.only_waiting), self.shown_to(&asker.account)).await?;
        notices.extend(offers.notices(LISTED));
        notices.extend(self.wish_notices(&asker.account, asker.language, !asker.only_waiting).await?);
        if let Some(servers) = &self.servers {
            notices.extend(servers.offers(&asker.account).await?);
        }
        if !asker.only_waiting {
            notices.extend(self.gifts(asker).await?);
        }
        Ok(notices)
    }

    /// The tiles that others began to share with the account lately. Those that came in one go from one person are one.
    async fn gifts(&self, asker: &Asker) -> Answer<Vec<Entry>> {
        let (me, language) = (Arc::clone(&asker.account), asker.language);
        let shared = self.kit.look_at_all(move |everyone| Ok(everyone.newly_shared(&me, Notice::new_since(everyone.now()), LISTED as u32)?)).await?;
        let boards = self.all_published(shared.iter().map(|(tile, _)| tile.owner.clone())).await?;
        let me = Arc::clone(&asker.account);
        let look = self.kit.look_at_all(move |everyone| {
            let mut gifts = Vec::<Gift>::new();
            for (tile, at) in shared {
                let owner = tile.owner.clone();
                let Some(tile) = theirs(everyone, &me, tile, &boards)? else { continue };
                match gifts.iter_mut().find(|gift| gift.owner == owner && gift.at == at) {
                    Some(gift) => gift.tiles.push(tile),
                    None => gifts.push(Gift { owner, at, tiles: vec![tile] }),
                }
            }
            Ok(gifts.iter().map(|gift| gift.notice(&boards, language)).collect())
        });
        look.await
    }
}

impl Gift {
    fn notice(&self, boards: &HashMap<String, Arc<Board>>, language: Language) -> Entry {
        let Self { owner, at, tiles } = self;
        let named = &tiles[0].owner;
        let notice = if let [only] = &tiles[..] {
            let name = &only.look.tile.name;
            let tile = NoticeTile { widget: name, title: Some(only.manifest.title_in(language)) };
            Notice::news(format!("share:{owner}/{name}"), &Facts::Share { address: only.address(), owner: named, tile })
        } else {
            let folder = boards.get(owner).and_then(|board| folder_of_all(board, tiles, language));
            let tiles = tiles.iter().map(|tile| Shared { address: tile.address(), widget: &tile.look.tile.name, title: tile.manifest.title_in(language) }).collect();
            Notice::news(format!("shares:{owner}:{at}"), &Facts::Shares { owner: named, tiles, folder })
        };
        notice.at(*at)
    }
}

/// What the folder is called in which all of these are on their owner's board.
fn folder_of_all(board: &Board, tiles: &[Theirs], language: Language) -> Option<String> {
    let folders: BTreeSet<_> = tiles.iter().map(|tile| board.layout.folder_of(&tile.look.tile.name).map(|folder| &folder.key)).collect();
    let [Some(key)] = folders.into_iter().collect::<Vec<_>>()[..] else { return None };
    let title_of = |cover: &tilee_rules::board::TileRef| board.tiles.get(&**cover).map(|tile| tile.manifest.title_in(language));
    Some(board.layout.folder(key)?.title(title_of).to_owned())
}
