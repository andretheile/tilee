//! What tiles are made from. The gallery has starters, which anybody takes a tile from, ideas in words for the
//! assistant, what people offer to each other in the library, and the ideas of the galleries that the hub follows.

mod commands;
mod followed;
mod forget;
mod ids;
mod library;
mod starters;
mod takedowns;

use std::path::PathBuf;
use std::sync::Arc;

use rusqlite::Row;
use rusqlite::types::Type;
use serde::de::DeserializeOwned;
use tilee_kit::Kit;
use tilee_kit::settings::{Env, Wrong};
use tilee_net::Net;

pub use commands::commands;
pub use forget::forget;
pub use ids::{GalleryId, Id, NoId};
pub use starters::{Idea, IdeaWords, Starter, Starters};
pub use takedowns::{Down, Subject, Was, lift, take_down};

use followed::Followed;

/// The gallery of one hub. A copy of it is the same one.
#[derive(Clone)]
pub struct Gallery {
    starters: Arc<Starters>,
}

impl Gallery {
    /// Reads what comes with the product, takes down again whatever a database from before does not know to be down, and
    /// asks the galleries that `GALLERIES` names, from now on.
    pub fn new(kit: &Arc<Kit>, env: &Env, net: &Net) -> Result<Self, Wrong> {
        let (folder, followed) = (folder(env)?, Followed::read_all(env)?);
        let starters = Starters::read(&folder, &kit.settings.name);
        for fault in starters.faults() {
            kit.log.warn("gallery.starter-failed", &[("why", fault)]);
        }
        // One person's own hub has no library, and no administrator.
        if !kit.settings.is_local() {
            takedowns::begin(kit);
            followed::begin(kit, net.clone(), &followed.into(), folder.join("shared"));
        }
        Ok(Self { starters: Arc::new(starters) })
    }

    /// What comes with the product.
    pub fn starters(&self) -> &Starters {
        &self.starters
    }
}

/// Where what comes with the product is: `starters/`, `ideas.json`, and in `shared/` a copy of its gallery.
fn folder(env: &Env) -> Result<PathBuf, Wrong> {
    env.folder("GALLERY_DIR", "gallery")
}

/// What is in a column as JSON.
fn json<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<T> {
    let text = row.get_ref(column)?.as_str()?;
    serde_json::from_str(text).map_err(|error| rusqlite::Error::FromSqlConversionFailure(column, Type::Text, error.into()))
}
