//! The board: what of it goes to the hub, and what the person changes of it on the page.

mod changes;
mod elsewhere;
mod export;
mod history;
mod offers;
mod sites;
mod unsent;
mod views;
mod watch;

use std::convert::Infallible;
use std::sync::Arc;

use tilee_log::Log;

use crate::hub::Hub;
use crate::projects::Projects;
use crate::repo::Repository;
use crate::reports::{Kind, Reporter, Reports};
use crate::scripts::Scripts;
use crate::secrets::Secrets;
use changes::Edits;
use unsent::Unsent;
pub use views::Awaited;
use views::{Public, Shown, TakesLooks};
use watch::Watch;

/// What goes up of the latest commit, and the draft, which names it.
const OF_COMMIT: [Kind; 6] = [Kind::Draft, Kind::Published, Kind::TileRuns, Kind::Sites, Kind::Offers, Kind::History];

/// What it works with.
pub struct Parts {
    pub repository: Arc<Repository>,
    pub secrets: Secrets,
    pub scripts: Scripts,
    pub projects: Projects,
    pub reports: Reports,
    pub hub: Hub,
    pub log: Log,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Board {
    repository: Arc<Repository>,
    secrets: Secrets,
    scripts: Scripts,
    projects: Projects,
    reports: Reports,
    unsent: Unsent,
    awaited: Arc<Awaited>,
    public: Arc<Public>,
    edits: Arc<Edits>,
    takes_looks: Arc<TakesLooks>,
    hub: Hub,
    log: Log,
}

impl Board {
    pub fn new(Parts { repository, secrets, scripts, projects, reports, hub, log }: Parts, awaited: Awaited) -> Self {
        let unsent = Unsent::new(reports.clone(), log.clone());
        Self {
            repository,
            secrets,
            scripts,
            projects,
            reports,
            unsent,
            awaited: Arc::new(awaited),
            public: Arc::default(),
            edits: Arc::default(),
            takes_looks: Arc::default(),
            hub,
            log,
        }
    }

    pub fn report(&self, reporter: &mut Reporter) {
        reporter.add(Kind::Draft, Shown::draft(self.clone()));
        reporter.add(Kind::Published, Shown::published(self.clone()));
        reporter.add(Kind::TileRuns, elsewhere::Elsewhere::new(self.clone()));
        reporter.add(Kind::Sites, sites::Sites::new(self.clone()));
        reporter.add(Kind::Offers, offers::Offers::new(self.clone()));
        reporter.add(Kind::History, history::History::new(self.clone()));
    }

    /// Begins to notice what anybody changes in the folder, and gives what reports it for as long as it is held. What went up
    /// of the board before this began may be of an older one, and nobody would notice.
    pub async fn watch(self) -> impl Future<Output = Infallible> + Send + 'static {
        let mut watch = Watch::on(self.repository.folder().to_owned(), &self.log).await;
        let mut latest = self.repository.latest().await.ok();
        async move {
            let mut is_old = false;
            loop {
                let changed = watch.changed().await;
                if changed.files {
                    self.reports.changed(Kind::Draft);
                }
                if changed.sites {
                    self.reports.changed(Kind::Sites);
                }
                is_old |= changed.commits;
                if is_old && let Ok(now) = self.repository.latest().await {
                    is_old = false;
                    if latest.as_ref() != Some(&now) {
                        self.log.info("git.head-changed", &[("commit", &now.as_deref().unwrap_or("none"))]);
                        latest = Some(now);
                        self.committed();
                    }
                }
            }
        }
    }

    /// There is another latest commit.
    fn committed(&self) {
        OF_COMMIT.into_iter().for_each(|kind| self.reports.changed(kind));
    }
}

#[cfg(test)]
mod tests;
