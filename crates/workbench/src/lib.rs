//! What a workspace does at its person's wish.
//!
//! So far: the secrets that the scripts of tiles get, and connectors, which run the scripts of some tiles at the person's
//! home.

mod connectors;
mod others;
mod sealed;
mod secrets;
mod tile;

use std::sync::Arc;

use tilee_kit::{Answer, Kit, Refusal, Routes};
use tilee_rules::names::TileName;
use tilee_workspaces::Workspaces;

pub use connectors::NewConnector;
pub use others::{Later, Others, View};
pub use sealed::{Limit, PublicKey, Sealed};
pub use tile::{Place, Refresh, RunsAt, Tile, Tiles};

use connectors::Connectors;
use secrets::Secrets;

pub struct Workbench {
    secrets: Arc<Secrets>,
    connectors: Arc<Connectors>,
    is_local: bool,
}

impl Workbench {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, others: &Arc<dyn Others>) -> Self {
        Self { secrets: Secrets::new(kit, workspaces, others), connectors: Connectors::new(kit, others), is_local: kit.settings.is_local() }
    }

    /// Whether the account's workspace keeps things from its agents, because each script and agent there runs as a user of
    /// its own. Only then it has secrets, a database for tiles, jobs, and a check of how agents are signed in. The
    /// workspace says it, and is believed when an administrator marked it or it runs on its person's own computer.
    pub async fn is_protected(&self, account: &str) -> Answer<bool> {
        self.secrets.is_protected(account).await
    }

    /// Its routes, and the connectors' tokens.
    pub fn routes(&self) -> Routes {
        // A hub without accounts has nobody to give a token to: it is on its person's computer itself.
        if self.is_local {
            return Routes::new();
        }
        let connectors = Arc::clone(&self.connectors);
        secrets::routes(&self.secrets).and(connectors::routes(&self.connectors)).takes(connectors::TOKEN, move |token| {
            let connectors = Arc::clone(&connectors);
            async move { connectors.bearer(token).await }
        })
    }
}

/// The name of a tile in a path.
fn tile_name(name: &str) -> Answer<TileName> {
    TileName::try_from(name).map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))
}
