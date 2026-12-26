//! Projects: programs of others that a workspace has beside its tiles, a repository at a commit or packages of PyPI that a
//! lock names.
//!
//! The workspace's runner follows what is on record here and nothing else, and what is on record its person agreed to,
//! word for word. So a runner asks first: it sends what it found, the page shows that, and a yes hands it back to the
//! runner. The record is another one once the runner says that this went well.

mod archived;
mod record;
mod request;
mod routes;
mod settings;
mod taken;
#[cfg(test)]
mod tests;

use std::cmp::Reverse;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use tilee_kit::limits::Rate;
use tilee_kit::{Account, Answer, Kit, Own, Refusal};
use tilee_rules::projects::Name;
use tilee_rules::triggers::ProjectRemove;
use tilee_workspaces::{Trigger, Workspaces};

use crate::notices::List;

use record::Project;
use request::{Request, Status};
use settings::Theirs;
use taken::Taken;

pub(crate) use archived::Archived;
pub(crate) use routes::routes;
pub(crate) use settings::Proposer;
pub use taken::{Goes, Made, SetUp, Standing, TakenTile, standing};
pub(crate) use tilee_rules::projects::Kind as Change;

/// The projects of all accounts, for whoever sets one up with a tile of others.
pub struct Projects {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    /// What each workspace asks its person for.
    asks: Rate<Arc<str>>,
    /// The values that its assistants propose.
    proposes: Rate<Arc<str>>,
    taken: Taken,
}

const AN_HOUR: Duration = Duration::from_secs(60 * 60);
const ASKS: usize = 30;
const PROPOSES: usize = 20;

impl Projects {
    pub(crate) fn new(kit: &Arc<Kit>, workspaces: &Workspaces) -> Arc<Self> {
        let [asks, proposes] = [ASKS, PROPOSES].map(|most| Rate::new(most, AN_HOUR).forgetting());
        let this = Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), asks, proposes, taken: Taken::default() });
        crate::on_arrival(kit, &this, "projects.values-not-sent", |this, own| this.sends_values(own, false));
        crate::keeps_awake::<Request>(kit, workspaces, "a project is being changed");
        this
    }

    /// Sends the workspace the values of all settings, once what is changed here is kept.
    fn sends_values(&self, own: &Own<'_>, are_others: bool) -> Answer<()> {
        if are_others {
            settings::are_others(own)?;
        }
        if let Some(trigger) = settings::list(own)? {
            crate::tells(&self.workspaces, own, trigger);
        }
        Ok(())
    }

    /// Has the pages hear of what is changed here, once it is. What waits for the person may be something else, too.
    fn changes(&self, own: &Own<'_>) {
        crate::has_news(&self.kit, own, &["projects", "notices"]);
    }

    /// What every project of the account has from its person.
    async fn theirs(&self, account: &Arc<str>) -> Answer<Theirs> {
        let account = Arc::clone(account);
        self.kit.look_at_all(move |everyone| Ok(Theirs { time_zone: everyone.timezone(&account)?, language: everyone.language(&account)? })).await
    }

    /// Whether the workspace may ask its person for one more.
    fn may_ask(&self, own: &Own<'_>) -> Answer<()> {
        let taken = self.asks.take(Arc::from(own.id()), own.now());
        taken.map_err(|wait| Refusal::too_many(wait, "A workspace asks about its projects at most 30 times an hour."))
    }

    /// Has the workspace carry out what its person said yes to.
    fn carry_out(&self, own: &Own<'_>, request: Request) -> Answer<()> {
        let trigger = request.trigger(own)?;
        request.answer(own, Status::Applying, None)?;
        // The last thing that can refuse it: nothing is carried out of which no workspace was told.
        if !self.workspaces.tell(own.id(), trigger) {
            let message = "Your workspace is not connected right now; try again in a minute.";
            return Err(Refusal::new(axum::http::StatusCode::SERVICE_UNAVAILABLE, "workspace_offline", message));
        }
        self.changes(own);
        Ok(())
    }

    /// The workspace is done with a request.
    fn ended(self: &Arc<Self>, own: &Own<'_>, id: &str, went_well: bool, message: Option<&str>) -> Answer<()> {
        let request = Request::carried_out(own, id)?.answer(own, if went_well { Status::Applied } else { Status::Failed }, message)?;
        if went_well {
            let before = own.get(&request.card.name)?;
            if let Some(project) = Project::after(&request, before, own.now()) {
                own.put(&project)?;
            }
        }
        self.changes(own);
        if request.offer().is_some() {
            let (this, account, now) = (Arc::clone(self), Arc::from(own.id()), own.now());
            own.after(move || this.is_set_up(account, request.card, now));
        }
        Ok(())
    }

    /// Takes a project away, with all that is kept of it.
    fn remove(&self, own: &Own<'_>, name: &str) -> Answer<()> {
        let project = own.get::<Project>(name)?.ok_or_else(|| Refusal::missing("not_found", "There is no such project."))?;
        let name = &project.about.name;
        own.delete::<Project>(name)?;
        let had_values = settings::forget(own, name)?;
        Request::end_of(own, name)?;
        if had_values {
            self.sends_values(own, true)?;
        }
        crate::tells(&self.workspaces, own, Trigger::new(ProjectRemove { name: name.clone() }));
        self.changes(own);
        Ok(())
    }

    /// Keeps what the workspace says of its projects, as far as they are on record.
    fn hears(&self, own: &Own<'_>, report: record::Report) -> Answer<()> {
        let (mut is_new, mut are_others) = (false, false);
        for said in report.projects.iter().cloned() {
            let Some(project) = own.get::<Project>(&said.name)? else { continue };
            if let Some(project) = project.reported(own, said)? {
                is_new = true;
                are_others |= settings::follow(own, &project)?;
            }
        }
        if are_others {
            self.sends_values(own, true)?;
        }
        if is_new {
            self.changes(own);
        }
        Ok(())
    }
}

/// The projects that wait for a yes, and the values that assistants propose for their settings.
pub(crate) fn lists(own: &Account<'_>, list: &mut List) -> Answer<()> {
    let mut waiting: Vec<_> = Request::all(own)?.into_iter().filter(|request| request.card.status == Status::Pending).collect();
    waiting.sort_by_key(|request| Reverse(request.card.requested_at));
    list.add(waiting.iter().map(Request::notice));
    let mut proposals = Vec::new();
    for project in own.all::<Project>()? {
        proposals.extend(settings::proposals(own, &project)?);
    }
    proposals.sort_by_key(|(at, _)| Reverse(*at));
    list.add(proposals.into_iter().map(|(_, notice)| notice));
    Ok(())
}

/// The account's projects whose settings leave nothing to do for somebody who sets up a tile of them.
pub(crate) fn set_up(own: &Account<'_>) -> Answer<HashSet<Name>> {
    let mut set_up = HashSet::new();
    for project in own.all::<Project>()? {
        let shown = settings::Shown::of(own, &project, Theirs::unasked())?;
        if settings::Summary::from(shown).is_done() {
            set_up.insert(project.about.name);
        }
    }
    Ok(set_up)
}
