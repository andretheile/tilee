//! What a workspace does at its person's wish.
//!
//! So far: refreshing tiles, the addresses at which others send them contents, and the sources that publish tiles and sites;
//! the secrets that scripts get, connecting a service, connectors, which run some of these scripts at the person's home, and
//! a person's own scripts; what tiles ask the workspace's database and which of its tables the assistant may write; the
//! originals that tiles keep, jobs, what a tile's buttons do, the mailbox that the assistant reads, how a person wishes their assistants to be,
//! projects of others, and an archive of all tiles.

mod actions;
mod connectors;
mod connects;
mod export;
pub mod guided;
mod jobs;
mod kept;
mod mailbox;
mod notes;
mod notices;
pub mod projects;
mod publish;
mod push;
mod queries;
mod refresh;
mod reply;
mod scripts;
mod sealed;
mod secrets;
mod stands;
mod tables;
mod usage;

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_kit::archive::Archive;
use tilee_kit::limits::Wait;
use tilee_kit::live::{Event, Topic};
use tilee_kit::secrets::random_id;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Account, Answer, Everyone, Kit, Own, Refusal, Routes, Time, moment};
use tilee_rules::names::TileName;
use tilee_storage::{Record, WorkspaceMode};
use tilee_workspaces::{Arrived, Need, Trigger, When, Workspaces};

pub use connectors::NewConnector;
pub use notes::Wish;
pub use refresh::RefreshFailed;
pub use sealed::{Limit, PublicKey, Sealed};
pub use stands::{Refreshed, Stand};
pub use usage::Usage;

use actions::Actions;
use connectors::Connectors;
use connects::Connects;
use export::Exports;
use jobs::Jobs;
use kept::Kept;
use mailbox::Mailboxes;
use notes::Notes;
use projects::Projects;
use publish::Publishing;
use push::Pushes;
use queries::Queries;
use refresh::Refreshes;
use scripts::Scripts;
use secrets::Secrets;
use tables::Tables;

/// The names of the secrets and the push addresses. Projects, and what their settings are set to, stay with their account.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<secrets::Archived>().with::<push::Archived>().with::<projects::Archived>()
}

pub struct Workbench {
    secrets: Arc<Secrets>,
    connectors: Arc<Connectors>,
    refreshes: Arc<Refreshes>,
    queries: Arc<Queries>,
    jobs: Arc<Jobs>,
    actions: Arc<Actions>,
    connects: Arc<Connects>,
    scripts: Arc<Scripts>,
    mailboxes: Arc<Mailboxes>,
    projects: Arc<Projects>,
    publishing: Arc<Publishing>,
    pushes: Arc<Pushes>,
    exports: Arc<Exports>,
    tables: Arc<Tables>,
    kept: Arc<Kept>,
    notes: Arc<Notes>,
    kit: Arc<Kit>,
    is_local: bool,
}

impl Workbench {
    pub fn new(kit: &Arc<Kit>, env: &Env, channels: &Channels, workspaces: &Workspaces, boards: &Boards) -> Result<Self, Wrong> {
        let connectors = Connectors::new(kit, boards);
        let refreshes = Refreshes::new(kit, workspaces, boards, &connectors);
        let is_local = kit.settings.is_local();
        if !is_local {
            boards.judges(connectors::may);
            boards.adds(refresh::OnBoard(Arc::downgrade(&refreshes)));
            notices::begin(kit, channels, boards, &connectors, &refreshes);
        }
        let secrets = Secrets::new(kit, workspaces, boards);
        let queries = Queries::new(kit, workspaces, boards, &secrets);
        let jobs = Jobs::new(kit, workspaces, boards, &secrets);
        let actions = Actions::new(kit, workspaces, boards, &secrets);
        let connects = Connects::new(kit, workspaces, boards, &secrets);
        let scripts = Scripts::new(kit, workspaces);
        let mailboxes = Mailboxes::new(kit, workspaces, &secrets);
        let projects = Projects::new(kit, workspaces);
        let tables = Tables::new(kit, workspaces, &secrets);
        let publishing = Publishing::new(kit, env, workspaces, boards)?;
        let pushes = Pushes::new(kit, workspaces, boards);
        let exports = Exports::new(kit, workspaces, boards);
        let kept = Kept::new(kit, workspaces, &secrets);
        let notes = Notes::new(kit, workspaces, boards);
        Ok(Self {
            kit: Arc::clone(kit),
            secrets,
            connectors,
            refreshes,
            queries,
            jobs,
            actions,
            connects,
            scripts,
            mailboxes,
            projects,
            publishing,
            pushes,
            exports,
            tables,
            kept,
            notes,
            is_local,
        })
    }

    /// Whether the account's workspace keeps things from its agents, because each script and agent there runs as a user of
    /// its own. Only then it has secrets, a database for tiles, jobs, and a check of how agents are signed in. The
    /// workspace says it, and is believed when an administrator marked it or it runs on its person's own computer.
    pub async fn is_protected(&self, account: &str) -> Answer<bool> {
        self.secrets.is_protected(account).await
    }

    /// What goes with tiles of others.
    #[must_use]
    pub fn projects(&self) -> &Arc<Projects> {
        &self.projects
    }

    /// The tiles of the account that another system sends contents to, by their names.
    pub fn pushed(everyone: &Everyone<'_>, account: &str) -> Answer<Vec<String>> {
        push::pushed(everyone, account)
    }

    /// Whether a tile of this name, which a source published, is on its way to the account's workspace. Only once it is
    /// there the hub knows whose page it is.
    #[must_use]
    pub fn is_arriving(&self, account: &str, tile: &str) -> bool {
        self.publishing.is_arriving(account, tile)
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
            actions::routes(&self.actions),
            connects::routes(&self.connects),
            scripts::routes(&self.scripts),
            mailbox::routes(&self.mailboxes),
            projects::routes(&self.projects),
            publish::routes(&self.publishing),
            push::routes(&self.pushes),
            export::routes(&self.exports),
            tables::routes(&self.tables),
            kept::routes(&self.kept),
            notes::routes(&self.notes),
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

/// What a workspace or a connector was asked just now. Its account's pages hear by this id how it went.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Trigger")]
pub struct Told {
    pub trigger: String,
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

/// Has something be sent to every workspace that connects: what it has may be older, or of another server. `sends` runs in
/// a change, so that two of them arrive in their order.
fn on_arrival<T: Send + Sync + 'static>(kit: &Arc<Kit>, this: &Arc<T>, failed: &'static str, sends: fn(&T, &Own<'_>) -> Answer<()>) {
    let (this, on) = (Arc::downgrade(this), Arc::downgrade(kit));
    kit.on(move |Arrived { account, .. }: &Arrived| {
        let (Some(this), Some(kit)) = (this.upgrade(), on.upgrade()) else { return };
        let account = Arc::clone(account);
        kit.work.clone().begin(async move {
            if let Err(error) = kit.change(&account, move |own| sends(&this, own)).await {
                kit.log.warn(failed, &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    });
}

/// Tells the account's workspace something, once what is changed here is kept.
fn tells(workspaces: &Workspaces, own: &Own<'_>, trigger: Trigger) {
    let (workspaces, account, trigger) = (workspaces.clone(), own.id().to_owned(), trigger.known_as(&random_id()));
    own.after(move || _ = workspaces.tell(&account, trigger));
}

/// Has the account's pages hear of what is changed here, once it is.
fn has_news(kit: &Arc<Kit>, own: &Own<'_>, of: &'static [&'static str]) {
    let (kit, page) = (Arc::clone(kit), Topic::Account(own.id().into()));
    own.after(move || of.iter().for_each(|what| kit.live.tell(&page, &Event::changed(what))));
}

/// Somebody looks at something, or asks for it, more often than a person does.
fn too_often(wait: Wait) -> Refusal {
    Refusal::too_many(wait, "asked often just now; try again in a minute")
}

/// Has the workspaces stay awake for what is under way there: for the records of a kind that are due when they are over at
/// the latest. `what` is what an operator reads of one.
fn keeps_awake<R: Record + 'static>(kit: &Arc<Kit>, workspaces: &Workspaces, what: &'static str) {
    let kit = Arc::clone(kit);
    workspaces.keeps_awake(move |only, _| {
        let due = kit.due_by::<R>(Time(i64::MAX));
        async move {
            let needs = due.await?.into_iter().map(|due| Need {
                account: due.account.into(),
                when: When::Now,
                what: format!("{what} ({}, until {} at the latest)", due.id, moment(Some(&due.at.to_string()))),
            });
            Ok(needs.filter(|need| only.as_ref().is_none_or(|only| *only == need.account)).collect())
        }
    });
}
