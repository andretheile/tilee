//! What a workspace does at its person's wish.
//!
//! So far: refreshing tiles, the secrets that their scripts get, connecting a service, connectors, which run some of these
//! scripts at the person's home, a person's own scripts, what tiles ask the workspace's database, jobs, and the mailbox that
//! the assistant reads.

mod connectors;
mod connects;
mod guided;
mod jobs;
mod mailbox;
mod queries;
mod refresh;
mod scripts;
mod sealed;
mod secrets;
mod stands;
mod usage;

use std::sync::Arc;

use tilee_boards::Boards;
use tilee_kit::{Account, Answer, Everyone, Kit, Refusal, Routes};
use tilee_rules::names::TileName;
use tilee_storage::WorkspaceMode;
use tilee_workspaces::Workspaces;

pub use connectors::NewConnector;
pub use refresh::RefreshFailed;
pub use sealed::{Limit, PublicKey, Sealed};
pub use stands::{Refreshed, Stand};
pub use usage::Usage;

use connectors::Connectors;
use connects::Connects;
use jobs::Jobs;
use mailbox::Mailboxes;
use queries::Queries;
use refresh::Refreshes;
use scripts::Scripts;
use secrets::Secrets;

pub struct Workbench {
    secrets: Arc<Secrets>,
    connectors: Arc<Connectors>,
    refreshes: Arc<Refreshes>,
    queries: Arc<Queries>,
    jobs: Arc<Jobs>,
    connects: Arc<Connects>,
    scripts: Arc<Scripts>,
    mailboxes: Arc<Mailboxes>,
    kit: Arc<Kit>,
    is_local: bool,
}

impl Workbench {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards) -> Self {
        let connectors = Connectors::new(kit, boards);
        let refreshes = Refreshes::new(kit, workspaces, boards, &connectors);
        let is_local = kit.settings.is_local();
        if !is_local {
            boards.judges(connectors::may);
            boards.adds(refresh::OnBoard(Arc::downgrade(&refreshes)));
        }
        let secrets = Secrets::new(kit, workspaces, boards);
        let queries = Queries::new(kit, workspaces, boards, &secrets);
        let jobs = Jobs::new(kit, workspaces, boards, &secrets);
        let connects = Connects::new(kit, workspaces, boards, &secrets);
        let scripts = Scripts::new(kit, workspaces);
        let mailboxes = Mailboxes::new(kit, workspaces, &secrets);
        Self { kit: Arc::clone(kit), secrets, connectors, refreshes, queries, jobs, connects, scripts, mailboxes, is_local }
    }

    /// Whether the account's workspace keeps things from its agents, because each script and agent there runs as a user of
    /// its own. Only then it has secrets, a database for tiles, jobs, and a check of how agents are signed in. The
    /// workspace says it, and is believed when an administrator marked it or it runs on its person's own computer.
    pub async fn is_protected(&self, account: &str) -> Answer<bool> {
        self.secrets.is_protected(account).await
    }

    /// How much room the files and the database of the account's workspace take. `None` when it never said, as it has no
    /// file space then.
    pub fn usage(own: &Account<'_>) -> Answer<Option<Usage>> {
        Ok(own.get::<Usage>("")?)
    }

    /// Its routes, and the connectors' tokens.
    pub fn routes(&self) -> Routes {
        // A hub without accounts has nobody to give a token to: it is on its person's computer itself.
        if self.is_local {
            return usage::of_page(&self.kit);
        }
        let connectors = Arc::clone(&self.connectors);
        let routes = [
            connectors::routes(&self.connectors),
            refresh::routes(&self.refreshes),
            queries::routes(&self.queries),
            jobs::routes(&self.jobs),
            connects::routes(&self.connects),
            scripts::routes(&self.scripts),
            mailbox::routes(&self.mailboxes),
            usage::routes(&self.kit, &self.secrets),
            usage::of_page(&self.kit),
        ];
        let routes = routes.into_iter().fold(secrets::routes(&self.secrets), Routes::and);
        routes.takes(connectors::TOKEN, move |token| {
            let connectors = Arc::clone(&connectors);
            async move { connectors.bearer(token).await }
        })
    }
}

/// The name of a tile in a path.
fn tile_name(name: &str) -> Answer<TileName> {
    TileName::try_from(name).map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))
}

/// It is in no folder of the workspace.
fn no_tile(name: &TileName) -> Refusal {
    Refusal::missing("unknown_widget", format!("there is no widget \"{name}\" in the workspace (widgets/{name}/)"))
}

/// Whether the account has no workspace, and its board is kept on the hub.
fn is_on_hub(everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
    Ok(everyone.account(account)?.is_some_and(|account| account.workspace_mode == WorkspaceMode::Hub))
}
