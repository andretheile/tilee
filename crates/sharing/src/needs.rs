//! What sharing needs of areas that are built at the same time. Each function goes from here once the crate that has the
//! answer is there.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use tilee_kit::{Answer, Everyone};
use tilee_rules::Language;
use tilee_rules::manifest::{Kind, Reach};
use tilee_storage::{Admission, Visitor, Way};

/// The answers of other areas.
pub trait Needs: Send + Sync {
    /// The published board of an account, an empty one where there is none. While it stays the same it is the same `Arc`.
    fn published(&self, owner: &str) -> BoxFuture<'static, Answer<Arc<Published>>>;

    /// Whose page a tile is, as far as the hub can know.
    fn whose_page(&self, everyone: &Everyone<'_>, owner: &str, name: &str, tile: &Tile) -> Answer<WhosePage>;

    /// Whether the record of where a tile's page came from may still be on its way.
    fn is_arriving(&self, everyone: &Everyone<'_>, owner: &str, name: &str) -> Answer<bool>;

    /// The tiles of an account that another system writes, by a push address.
    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>>;
}

/// What an account has published, as much of it as sharing asks.
#[derive(Debug, Default)]
pub struct Published {
    /// False where the account has published nothing yet, or its board cannot be read now: nothing it shares ends by that.
    pub is_there: bool,
    pub tiles: BTreeMap<String, Tile>,
}

#[derive(Clone, Debug, Default)]
pub struct Tile {
    pub title: String,
    /// Its title for those who read English, or German.
    pub en: Option<String>,
    pub de: Option<String>,
    pub kind: Kind,
    /// Its author made it to know its people.
    pub knows_people: bool,
    /// The host of the site it shows.
    pub shows: Option<String>,
}

/// Who wrote a tile's page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WhosePage {
    /// It is another one once the page is somebody else's.
    pub key: String,
}

impl Tile {
    pub(crate) fn title(&self, language: Language) -> &str {
        let own = match language {
            Language::En => &self.en,
            Language::De => &self.de,
        };
        own.as_ref().unwrap_or(&self.title)
    }

    pub(crate) fn can_know_people(&self) -> bool {
        self.knows_people && self.kind.has_own_page()
    }
}

/// How a visitor sees a tile of the owner's now, if they do.
pub(crate) fn seen(everyone: &Everyone<'_>, visitor: &Visitor, owner: &str, board: &Published, name: &str) -> Answer<Option<Admission>> {
    let Some(tile) = board.tiles.get(name) else { return Ok(None) };
    if let Some(host) = &tile.shows
        && !everyone.allows_host(owner, host)?
    {
        return Ok(None);
    }
    Ok(everyone.admission(visitor, owner, name)?.filter(|admission| match tile.kind.reach() {
        Reach::Anyone => true,
        Reach::Page => admission.via.contains(&Way::Page),
        Reach::Owner => false,
    }))
}
