//! What sharing has for the list behind a person's bell: questions, notes that somebody wants to show them, and tiles that
//! are shared with them or offered to them from another server.
//!
//! That somebody put them on a list is not told, and neither is what that list is called: it is its owner's alone.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use futures_util::future::try_join;
use serde_json::{Value, json};
use tilee_boards::Board;
use tilee_channels::{Asker, Notice};
use tilee_kit::{Answer, Time};
use tilee_rules::Language;

use crate::Sharing;
use crate::others::{Theirs, theirs};

/// So many of one kind are listed.
const LISTED: usize = 50;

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
    async fn notices(self: &Arc<Self>, asker: &Asker) -> Answer<Vec<Notice>> {
        let (mut notices, offers) = try_join(self.question_notices(&asker.account, !asker.only_waiting), self.shown_to(&asker.account)).await?;
        notices.extend(offers.notices(LISTED));
        if let Some(servers) = &self.servers {
            notices.extend(servers.offers(&asker.account).await?);
        }
        if !asker.only_waiting {
            notices.extend(self.gifts(asker).await?);
        }
        Ok(notices)
    }

    /// The tiles that others began to share with the account lately. Those that came in one go from one person are one.
    async fn gifts(&self, asker: &Asker) -> Answer<Vec<Notice>> {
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
    fn notice(&self, boards: &HashMap<String, Arc<Board>>, language: Language) -> Notice {
        let Self { owner, at, tiles } = self;
        let named = &tiles[0].owner;
        let tile = |tile: &Theirs| (tile.address(), tile.look.tile.name.clone(), tile.manifest.title_in(language).to_owned());
        let notice = if let [only] = &tiles[..] {
            let (address, name, title) = tile(only);
            let facts = json!({ "kind": "share", "ref": address, "owner": named, "tile": { "widget": name, "title": title } });
            Notice::news(format!("share:{owner}/{name}"), &facts)
        } else {
            let folder = boards.get(owner).and_then(|board| folder_of_all(board, tiles, language));
            let tiles: Vec<Value> = tiles.iter().map(tile).map(|(address, name, title)| json!({ "ref": address, "widget": name, "title": title })).collect();
            Notice::news(format!("shares:{owner}:{at}"), &json!({ "kind": "shares", "owner": named, "tiles": tiles, "folder": folder }))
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
