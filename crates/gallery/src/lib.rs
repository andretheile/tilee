//! What tiles are made from. The gallery has starters, which anybody takes a tile from, ideas in words for the
//! assistant, what people offer to each other in the library, and the ideas of the galleries that the hub follows.

mod commands;
mod followed;
mod forget;
mod ids;
mod library;
mod proposals;
mod starters;
mod takedowns;

use std::path::PathBuf;
use std::sync::Arc;

use rusqlite::Row;
use rusqlite::types::Type;
use serde::de::DeserializeOwned;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Account, Answer, Kit, Routes};
use tilee_net::Net;
use tilee_rules::names::TileName;
use tilee_rules::projects;
use tilee_workspaces::Workspaces;

pub use commands::commands;
pub use forget::forget;
pub use ids::{GalleryId, Id, NoId};
pub use library::{NotShown, Previewed};
pub use starters::{Idea, IdeaWords, Starter, Starters};
pub use takedowns::{Down, Subject, Was, lift, take_down};

use followed::Followed;
use library::{Library, Projects, Sources, Standing};
use proposals::Proposals;

/// The gallery of one hub. A copy of it is the same one.
#[derive(Clone)]
pub struct Gallery {
    /// One person's own hub has none, as there is nobody to offer something to.
    library: Option<Arc<Library>>,
}

/// What a gallery builds on: the areas that it uses, and the way out to other galleries.
pub struct On<'a> {
    pub kit: &'a Arc<Kit>,
    pub net: &'a Net,
    pub channels: &'a Channels,
    pub workspaces: &'a Workspaces,
    pub boards: &'a Boards,
    pub chat: &'a Chat,
}

/// The projects of an account, until the workspaces' area says how they stand.
struct NoProjects;

impl Projects for NoProjects {
    fn standing(&self, _: &Account<'_>, _: &projects::Name) -> Answer<Standing> {
        Ok(Standing::None)
    }

    fn is_protected(&self, _: &Account<'_>) -> Answer<bool> {
        Ok(false)
    }
}

impl Gallery {
    /// Reads what comes with the product, takes down again whatever a database from before does not know to be down, and
    /// asks the galleries that `GALLERIES` names, from now on.
    pub fn new(env: &Env, on: &On<'_>) -> Result<Self, Wrong> {
        let On { kit, net, .. } = on;
        let (folder, followed) = (folder(env)?, Followed::read_all(env)?);
        let starters = Starters::read(&folder, &kit.settings.name);
        for fault in starters.faults() {
            kit.log.warn("gallery.starter-failed", &[("why", fault)]);
        }
        if kit.settings.is_local() {
            return Ok(Self { library: None });
        }
        let sources = Sources { starters: Arc::new(starters), followed: followed.into(), product: kit.settings.name.as_str().into() };
        let projects = Arc::new(NoProjects);
        let proposals = Proposals::new(env, on, Arc::clone(&projects) as _)?;
        let library = Library::new(on, projects, sources.clone(), proposals, env.get("REGISTRATION") == Some("open"));
        takedowns::begin(kit);
        followed::begin(kit, Net::clone(net), &sources.followed, folder.join("shared"));
        Ok(Self { library: Some(library) })
    }

    pub fn routes(&self) -> Routes {
        self.library.as_ref().map(library::routes).unwrap_or_default()
    }

    /// Whether people here can propose a tile to the product's gallery, for everyone.
    #[must_use]
    pub fn takes_proposals(&self) -> bool {
        self.library.as_ref().is_some_and(|library| library.proposals.is_some())
    }

    /// The page that is shown at the address of a preview, `/l/<sealed>/`, to whoever it was made for. It is judged anew
    /// each time: what is there may be another version by now, and the person may have signed out.
    pub async fn previewed(&self, sealed: &str) -> Answer<Result<Previewed, NotShown>> {
        match &self.library {
            Some(library) => library.previewed(sealed).await,
            None => Ok(Err(NotShown::Forbidden)),
        }
    }

    /// The page of a tile that visitors without an account see at `/gallery/<named>/`, and what the tile is called. Only a
    /// server where anybody may make an account has one.
    pub async fn visited(&self, named: &str) -> Answer<Option<(TileName, String)>> {
        match &self.library {
            Some(library) => library.visited(named).await,
            None => Ok(None),
        }
    }
}

/// Where what comes with the product is: `starters/`, `ideas.json`, and in `shared/` a copy of its gallery.
fn folder(env: &Env) -> Result<PathBuf, Wrong> {
    env.folder("GALLERY_DIR", "gallery")
}

/// What is in a column as JSON.
fn json<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<T> {
    let text = row.get_ref(column)?.as_str()?;
    serde_json::from_str(text).map_err(|error| unreadable(column, error))
}

/// The name of a tile that is in a column.
fn tile(row: &Row<'_>, column: usize) -> rusqlite::Result<TileName> {
    TileName::try_from(row.get::<_, String>(column)?).map_err(|error| unreadable(column, error))
}

/// What is in a column is not what the hub writes there.
fn unreadable(column: usize, why: impl std::error::Error + Send + Sync + 'static) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(column, Type::Text, why.into())
}
