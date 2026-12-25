//! What others are shown of an account's tiles besides their documents, for whoever lists tiles for them: a board that has
//! somebody else's, a page, a public link.

use std::sync::Arc;

use tilee_boards::{Board, TileId};
use tilee_kit::Answer;

use crate::{OfAccounts, Tiles};

/// A tile as others see it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToOthers {
    /// Another one whenever the tile looks different, be it for its page, its pictures or its site.
    pub revision: String,
    /// Where the site that it shows is, while everybody sees that.
    pub site: Option<String>,
}

/// The picture behind a board, for whoever sees the board.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Backdrop {
    /// Another one for each picture.
    pub version: String,
    pub address: String,
}

/// News: whoever sees this tile sees something else, although its board is the same: it was given a picture or lost one, or
/// its site is another one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShownAnew(pub TileId);

impl Tiles {
    /// What others see of each of these tiles, in the same order. Beside each is what its owner
    /// published; one that is not on that has no revision.
    pub async fn to_others(&self, tiles: &[(TileId, Arc<Board>)]) -> Answer<Vec<ToOthers>> {
        let revision = |(tile, board): &(TileId, Arc<Board>)| (tile.clone(), board.tiles.get(&tile.name).map_or(String::new(), |about| about.revision.clone()));
        let revisions: Vec<_> = tiles.iter().map(revision).collect();
        let Some(OfAccounts { sites, given, .. }) = &self.of_accounts else { return Ok(revisions.into_iter().map(|(_, revision)| ToOthers { revision, site: None }).collect()) };
        let mut all = Vec::with_capacity(tiles.len());
        for ((tile, board), revision) in tiles.iter().zip(given.revisions(revisions).await?) {
            let site = board.tiles.get(&tile.name).and_then(|about| about.manifest.site.as_ref());
            all.push(if let Some(site) = site { sites.to_others(&tile.owner, board, site, &revision).await? } else { ToOthers { revision, site: None } });
        }
        Ok(all)
    }

    /// The picture that an account has behind its board, whether or not its look shows one.
    pub async fn backdrop(&self, account: &str) -> Answer<Option<Backdrop>> {
        self.background.backdrop(account).await
    }
}

/// The revision of a tile that shows something besides its page, which is `what`.
pub(crate) fn revision_with(revision: &str, what: &str) -> String {
    tilee_disk::sha256(format!("{revision}\n{what}").as_bytes())[..12].to_owned()
}
