//! Jobs: long scripts of tiles that only their person starts, on the tile or because the builder asked for it, and one at
//! a time in a workspace.
//!
//! What starts is what the person was shown: a start names the digest of it, and the runner compares that with the
//! `widget.json` it has. The runner says how far a job is and how it ended. When it does not, because the workspace went
//! away, the job counts as failed some minutes after its limit.

mod declared;
mod request;
mod routes;
mod run;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tilee_boards::{Board, Boards, Stored, View};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Kit, Own, Time, moment};
use tilee_workspaces::{Need, When, Workspaces};

use crate::secrets::Secrets;
use declared::Declared;

pub(crate) use routes::routes;

pub(crate) struct Jobs {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    secrets: Arc<Secrets>,
    /// How often a runner says how far a job is, by the job's run.
    progress: Rate<String>,
}

/// A runner says it once a second; this leaves room for a network that is not as regular.
const PROGRESS: Duration = Duration::from_millis(900);

impl Jobs {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards, secrets: &Arc<Secrets>) -> Arc<Self> {
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            secrets: Arc::clone(secrets),
            progress: Rate::new(1, PROGRESS).forgetting(),
        });
        let weak = Arc::downgrade(&this);
        kit.on(move |stored: &Stored| {
            if let Some(this) = weak.upgrade().filter(|_| stored.view == View::Draft) {
                this.other_jobs(stored);
            }
        });
        let weak = Arc::downgrade(&this);
        kit.work.every("jobs", Duration::from_secs(60), move || {
            let this = weak.upgrade();
            async move { if let Some(this) = this { this.ends_lost().await } else { Ok(()) } }
        });
        let weak = Arc::downgrade(&this);
        workspaces.keeps_awake(move |only, _| {
            let this = weak.upgrade();
            async move { if let Some(this) = this { this.running(only).await } else { Ok(Vec::new()) } }
        });
        this
    }

    /// The runner starts them from the folder that the draft is of.
    async fn draft(&self, account: &Arc<str>) -> Answer<Arc<Board>> {
        self.boards.board(account, View::Draft).await
    }

    /// The tiles may have other jobs now. What the builder asked for before ends, and the pages show what there is.
    fn other_jobs(self: Arc<Self>, stored: &Stored) {
        let now = digests(&stored.now);
        if digests(&stored.before) == now {
            return;
        }
        let account = Arc::clone(&stored.account);
        self.tells(&account, false);
        let work = self.kit.work.clone();
        work.begin(async move {
            let this = Arc::clone(&self);
            let ends = self.kit.change(&account, move |own| {
                let mut ended = false;
                for kept in own.all::<request::Kept>()? {
                    let digest = now.get(&(kept.request.widget.clone(), kept.request.job.clone())).map(String::as_str);
                    let state = kept.stands(digest, own.now());
                    if state != kept.request.state {
                        kept.becomes(own, state)?;
                        ended = true;
                    }
                }
                if ended {
                    this.changes(own);
                }
                Ok(())
            });
            if let Err(error) = ends.await {
                self.kit.log.warn("jobs.requests-not-ended", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }

    /// The jobs that run now, of all accounts or of one, as what these need their workspaces for.
    async fn running(&self, only: Option<Arc<str>>) -> Answer<Vec<Need>> {
        let running = self.kit.due_by::<run::Kept>(Time(i64::MAX)).await?.into_iter().map(|run| (Arc::from(run.account), run.id, run.at));
        let running = running.filter(|(account, ..)| only.as_ref().is_none_or(|only| only == account));
        Ok(running.map(|(account, id, at)| Need { account, when: When::Now, what: format!("a job runs ({id}, until {} at the latest)", moment(Some(&at.to_string()))) }).collect())
    }

    /// Ends the runs of which nothing was heard until they had to be over.
    async fn ends_lost(self: Arc<Self>) -> Answer<()> {
        for due in self.kit.due_now::<run::Kept>().await? {
            let this = Arc::clone(&self);
            let ends = self.kit.change(&due.account, move |own| {
                let Some(lost) = own.get::<run::Kept>(&due.id)?.filter(|kept| kept.is_due(own.now())) else { return Ok(()) };
                let end = lost.is_lost();
                lost.ends(own, end)?;
                this.changes(own);
                Ok(())
            });
            ends.await?;
        }
        Ok(())
    }

    /// Has the pages hear of what is changed here, once it is.
    fn changes(self: &Arc<Self>, own: &Own<'_>) {
        let (this, account) = (Arc::clone(self), Arc::from(own.id()));
        own.after(move || this.tells(&account, true));
    }

    /// `notices`: what waits for the person may be something else, too.
    fn tells(&self, account: &Arc<str>, notices: bool) {
        for what in ["jobs"].into_iter().chain(notices.then_some("notices")) {
            self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed(what));
        }
    }
}

/// What each job of a board is, by its tile and its name.
fn digests(board: &Board) -> HashMap<(String, String), String> {
    declared::all(board).map(|job @ Declared { tile, name, .. }| ((tile.to_string(), name.to_owned()), job.digest())).collect()
}
