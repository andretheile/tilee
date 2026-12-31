//! Has the rooms hold what the person agreed to, whatever the hub says of it and whenever.
//!
//! One change goes at a time. What a room is to hold is brought there by one way alone, whether the person agreed to it
//! just now, or the workspace was restored, moved to another machine or stopped in the middle.

use std::time::Duration;

use futures_util::future::pending;
use serde::de::IgnoredAny;
use serde_json::json;
use tilee_rules::projects::Host;
use tilee_rules::text::first;
use tilee_workspace::projects::{Ask, Built, Holds, Installed, Kind as Environment, Locks, Source, Way};
use tilee_workspace::refusal::{Refusal, Result as Refused};
use tilee_workspace::request::Failure;
use tokio::time::{Instant, sleep_until};

use super::agreed::{self, Agreed, Written};
use super::commands::{self, callable};
use super::room::{Room, Step};
use super::shown::last_line_of;
use super::slots::{Held, Reading};
use super::{How, MAX, Name, Parts, Projects, Standing, UNREADABLE};
use crate::hub::{Id, Patience};
use crate::proxy::Whose;
use crate::reports::Kind;
use crate::triggers::Answer;
use crate::users::{GONE, Slot, User};
use tilee_rules::projects::Kind as ChangeKind;
use tilee_rules::projects::agreed::{Of, Project, Repository};
use tilee_rules::triggers::ProjectApply;

const PROJECTS: &str = "/api/workspace/projects";
const COPY: &str = "projects.json";
/// How much a step may move, down and up together: the fetch of a repository, and an environment.
pub(super) const FETCHED: u64 = 300 * MB;
const BUILT: u64 = 1536 * MB;
const MB: u64 = 1024 * 1024;
/// The service of a project's user is started again at once. All else that may pass takes a little longer.
const BACK_SOON: Duration = Duration::from_secs(5);
const LATER: Duration = Duration::from_secs(60);
/// Whoever changes something waits for the hub's word on it, but not so long that nothing else gets done.
const TELLING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(10), tries: 6 };
/// The most characters that the hub takes of a message.
const MESSAGE: usize = 300;

/// Why a room does not hold a project.
pub(super) struct Short {
    failure: Failure,
    /// Only its environment is missing.
    is_environment: bool,
}

impl<T: Into<Failure>> From<T> for Short {
    fn from(failure: T) -> Self {
        Self { failure: failure.into(), is_environment: false }
    }
}

/// An environment that was built, for whoever builds with the project.
pub(super) struct New {
    pub kind: Environment,
    /// The file that said what is in it.
    pub file: String,
    pub commands: Vec<String>,
    /// Commands that no assistant can call, and why.
    pub refused: Vec<String>,
    /// The end of what was said while it was built.
    pub log: String,
}

impl Projects {
    pub(super) fn follow_in(&self, pause: Duration) {
        let at = Instant::now() + pause;
        self.0.due.send_modify(|due| *due = Some(due.map_or(at, |due| due.min(at))));
    }

    /// Follows the hub each time that it is due.
    pub(super) async fn follows<T>(&self) -> T {
        let mut due = self.0.due.subscribe();
        loop {
            let at = *due.borrow_and_update();
            let comes = async {
                match at {
                    Some(at) => sleep_until(at).await,
                    None => pending().await,
                }
            };
            tokio::select! {
                () = comes => {
                    self.0.due.send_replace(None);
                    self.follow().await;
                }
                _ = due.changed() => {}
            }
        }
    }

    /// Asks the hub what the person agreed to, and has every room hold it.
    pub(super) async fn follow(&self) {
        let _alone = self.0.changing.lock().await;
        let Parts { hub, log, .. } = &self.0.with;
        match hub.get::<Written>(PROJECTS).await {
            Ok(written) => self.follow_to(written.into()).await,
            Err(error) => {
                log.warn("projects.record-unreachable", &[("error", &error)]);
                self.follow_in(LATER);
            }
        }
        self.0.is_followed.send_replace(true);
    }

    async fn follow_to(&self, agreed: Agreed) {
        let log = &self.0.with.log;
        let gone: Vec<_> = self.state().slots.all().keys().filter(|name| !agreed.has(name)).cloned().collect();
        self.agree(agreed.clone());
        for name in gone {
            if let Err(failure) = self.give_up(&name).await {
                log.warn("projects.clear-failed", &[("project", &name), ("error", &failure.message)]);
                self.follow_in(LATER);
            }
        }
        for name in &agreed.unreadable {
            log.warn("projects.record-unreadable", &[("project", name)]);
            self.stands(name, How::Failed, None, Some(UNREADABLE));
        }
        for project in agreed.projects.values() {
            self.settle(project).await;
        }
        self.bind_all().await;
        self.write_copy().await;
    }

    /// This is what the person agreed to now.
    fn agree(&self, agreed: Agreed) {
        let mut state = self.state();
        state.standings.retain(|name, _| agreed.has(name));
        state.values.keep_only(|name| agreed.has(name));
        for (slot, (room, _)) in &self.0.rooms {
            let project = state.slots.project_in(*slot).and_then(|name| agreed.projects.get(name));
            room.gate().agree_to(project.map_or(&[], |project| &project.hosts));
        }
        state.agreed = Some(agreed);
        drop(state);
        self.0.with.reports.changed(Kind::Projects);
    }

    /// Looks whether a project is as the person agreed to it, and has it be so.
    async fn settle(&self, project: &Project) {
        let name = &project.name;
        let (is_well, slot) = {
            let state = self.state();
            (state.is_ready(project), state.slots.get(name).map(|held| held.slot))
        };
        let step = match slot.filter(|_| is_well) {
            // Nothing is wrong with it, so whatever runs there goes on, and nobody looks.
            Some(slot) => match self.room(slot).step_now().await {
                Some(step) => step,
                None => return,
            },
            None => self.step_of(name).await,
        };
        let brought = match step {
            Ok(step) => self.bring(&step, project).await,
            Err(failure) => Err(failure.into()),
        };
        if let Err(short) = brought {
            self.is_short(name, short);
        }
    }

    pub(super) fn is_short(&self, name: &Name, Short { failure, is_environment }: Short) {
        self.fails(name, failure, if is_environment { "its environment could not be built again: " } else { "" });
    }

    /// The runner has the room of a project to itself. A new project gets one, in which nothing is left of another.
    pub(super) async fn step_of(&self, name: &Name) -> Result<Step, Failure> {
        let slot = self.state().slots.get(name).map(|held| held.slot);
        if let Some(slot) = slot {
            return self.room(slot).step().await;
        }
        let room = self.free_room().ok_or_else(|| Refusal::new("full", "no user of the image is free for it"))?;
        let step = room.step().await?;
        step.ask_inside::<IgnoredAny>(&Ask::Clear).await?;
        self.state().slots.put(name.clone(), Held::new(room.slot()));
        Ok(step)
    }

    /// A room without a project, at best one in which nothing goes on.
    pub(super) fn free_room(&self) -> Option<&Room> {
        let state = self.state();
        let free = || self.0.rooms.values().map(|(room, _)| room).filter(|room| state.slots.project_in(room.slot()).is_none());
        free().find(|room| room.is_free()).or_else(|| free().next())
    }

    /// Has a room hold a project as the person agreed to it, and nothing of another kind.
    pub(super) async fn bring(&self, step: &Step, project: &Project) -> Result<(), Short> {
        let name = &project.name;
        let mut holds = step.ask_inside::<Holds>(&Ask::Holds).await?;
        let is_another_kind = if project.repository().is_some() { holds.lock.is_some() } else { holds.commit.is_some() };
        if is_another_kind {
            step.ask_inside::<IgnoredAny>(&Ask::Clear).await?;
            self.change(name, |held| *held = Held::new(held.slot));
            holds = Holds::default();
        }
        match &project.of {
            Of::Repository(repository) => {
                if !agreed::is_in(project, &holds) {
                    self.may_write()?;
                    self.stands(name, How::Fetching, Some(holds), None);
                    let ask = Ask::Fetch { source: self.source(repository, step)?, commit: repository.commit.clone() };
                    step.ask::<IgnoredAny>(&ask, host_of(repository), FETCHED).await?;
                    holds = Holds { commit: Some(repository.commit.clone()), ..Holds::default() };
                }
                let wanted = self.state().slots.get(name).and_then(|held| held.env);
                if wanted.is_some() && holds.env != wanted {
                    self.stands(name, How::Building, Some(holds.clone()), None);
                    let built = self.build(step, project).await.map_err(|failure| Short { failure, is_environment: true })?;
                    holds.env = Some(built.kind);
                }
            }
            Of::Packages(packages) => {
                let lock = packages.lock().sha256();
                if !agreed::is_in(project, &holds) {
                    self.stands(name, How::Building, Some(holds), None);
                    let built = self.build(step, project).await.map_err(|failure| Short { failure, is_environment: true })?;
                    holds = Holds { commit: None, lock: Some(lock), env: Some(built.kind) };
                } else if self.state().reading(name).is_none() {
                    // It was built before the runner read contracts, or a rule of theirs is another one now.
                    let ask = Ask::Contract { package: packages.main().name.clone(), lock: lock.clone() };
                    match step.ask_inside::<Installed>(&ask).await {
                        Ok(installed) => _ = self.keep_installed(project, Environment::Python, installed),
                        Err(failure) => self.0.with.log.warn("projects.contract-unread", &[("project", name), ("code", &failure.code)]),
                    }
                }
            }
        }
        self.make_schema(name).await;
        self.write_commands(name);
        self.stands(name, How::Ready, Some(holds), None);
        Ok(())
    }

    /// Builds the environment of a project in its room.
    pub(super) async fn build(&self, step: &Step, project: &Project) -> Result<New, Failure> {
        self.may_write()?;
        let stand_ins = &self.0.with.stand_ins;
        let way = Way { proxy: Some(Whose::Project(step.slot()).address()), ca: stand_ins.authority.clone(), index: stand_ins.index.clone() };
        let (ask, hosts) = match &project.of {
            Of::Repository(_) => {
                let Locks { kind, .. } = step.ask_inside(&Ask::LockFile).await?;
                (Ask::Build { way }, project.hosts.iter().cloned().chain(stand_ins.index_hosts(kind)).collect())
            }
            // Nothing of the project runs while it is built, so it reaches the index alone.
            Of::Packages(packages) => (Ask::Install { packages: packages.clone(), way }, stand_ins.index_hosts(Environment::Python)),
        };
        let Built { kind, file, installed, log } = step.ask(&ask, hosts, BUILT).await?;
        let (commands, refused) = self.keep_installed(project, kind, installed);
        Ok(New { kind, file, commands, refused, log })
    }

    /// Keeps what is known of an environment, and says which commands an assistant may call and which not.
    fn keep_installed(&self, project: &Project, kind: Environment, Installed { commands, contract, notes }: Installed) -> (Vec<String>, Vec<String>) {
        let (commands, refused) = callable(commands, kind);
        let reading = project.packages().map(|packages| Reading { lock: packages.lock().sha256(), contract, notes });
        if let Some(Reading { contract, .. }) = &reading {
            // Never a text of the contract's.
            let count = |section: Option<usize>| section.map_or_else(|| "none".to_owned(), |count| count.to_string());
            let settings = contract.settings().map_or("refused".to_owned(), |settings| count(settings.map(|settings| settings.all.len())));
            let offered = contract.commands().map_or("refused".to_owned(), |commands| count(commands.map(|commands| commands.all.len())));
            self.0.with.log.info("projects.contract", &[("project", &project.name), ("settings", &settings), ("commands", &offered)]);
        }
        self.change(&project.name, |held| {
            held.env = Some(kind);
            held.commands.clone_from(&commands);
            held.contract = reading;
        });
        (commands, refused)
    }

    fn change(&self, name: &Name, change: impl FnOnce(&mut Held)) {
        let mut state = self.state();
        if let Some(mut held) = state.slots.get(name).cloned() {
            change(&mut held);
            state.slots.put(name.clone(), held);
        }
    }

    pub(super) fn write_commands(&self, name: &Name) {
        let Some(held) = self.state().slots.get(name).cloned() else { return };
        if let Err(error) = commands::write(&commands::folder(held.slot), name, &held.commands) {
            self.0.with.log.warn("projects.commands-failed", &[("project", name), ("error", &error)]);
        }
    }

    /// Where a repository is, and the person's secret for it when they agreed to one, for that host alone.
    pub(super) fn source(&self, Repository { address, fetch_secret, .. }: &Repository, step: &Step) -> Refused<Source> {
        let secret = match fetch_secret {
            Some(secret) if *secret.host != *address.host() => return Err(Refusal::new("refused", "the secret was agreed for another host")),
            Some(secret) => {
                let value = self.0.with.secrets.value(&secret.name);
                Some(value.ok_or_else(|| Refusal::new("refused", format!("the secret {} is not stored in this workspace", secret.name)))?)
            }
            None => None,
        };
        Ok(Source { address: address.clone(), secret, proxy: Some(Whose::Project(step.slot()).address()), ca: self.0.with.stand_ins.authority.clone() })
    }

    /// Nothing is fetched into a workspace that is full.
    pub(super) fn may_write(&self) -> Refused<()> {
        self.0.with.allowance.refusal().map_or(Ok(()), |full| Err(Refusal::new("full", full.text)))
    }

    /// Without a schema a project is there all the same, for what needs none. It is made once after each start: a restore may
    /// have brought another database.
    async fn make_schema(&self, name: &Name) {
        if self.state().with_schema.contains(name) {
            return;
        }
        let Parts { database, log, .. } = &self.0.with;
        match database.make_schema(name).await {
            Ok(()) => _ = self.state().with_schema.insert(name.clone()),
            Err(error) => log.warn("projects.schema-failed", &[("project", name), ("error", &error)]),
        }
        let slot = self.state().slots.get(name).map(|held| held.slot);
        if let Some(slot) = slot {
            self.bind(slot).await;
        }
    }

    pub(super) async fn bind_all(&self) {
        for slot in Slot::all() {
            self.bind(slot).await;
        }
    }

    /// Has the users of a slot find the tables of its project, and nobody else's.
    async fn bind(&self, slot: Slot) {
        let project = self.state().slots.project_in(slot).cloned();
        self.0.with.database.bind(slot, project.as_ref()).await;
    }

    /// Without `holds` its room holds what it did.
    pub(super) fn stands(&self, name: &Name, state: How, holds: Option<Holds>, message: Option<&str>) {
        let mut all = self.state();
        let before = all.standings.remove(name).unwrap_or_default();
        all.standings.insert(name.clone(), Standing { state, holds: holds.unwrap_or(before.holds), message: message.map(|message| first(message, MESSAGE).to_owned()) });
        drop(all);
        self.0.with.reports.changed(Kind::Projects);
    }

    /// Something went wrong with a project. What may pass by itself is looked at again.
    pub(super) fn fails(&self, name: &Name, failure: Failure, what: &str) {
        let slot = self.state().slots.get(name).map(|held| held.slot);
        let (message, again) = match (&*failure.code, slot) {
            (GONE, Some(slot)) => (format!("the service of its user {} ended; it is being started again", User::Project(slot).name()), Some(BACK_SOON)),
            ("EBUSY", _) => ("not every process of its user could be ended; it runs again once they are".to_owned(), Some(LATER)),
            ("busy", _) => (failure.message, Some(LATER)),
            _ => (format!("{what}{}", failure.message), None),
        };
        self.0.with.log.warn("projects.failed", &[("project", name), ("code", &failure.code), ("reason", &message)]);
        self.stands(name, How::Failed, None, Some(&message));
        if let Some(pause) = again {
            self.follow_in(pause);
        }
    }

    /// Leaves nothing of a project in its room, which another one may have then.
    async fn give_up(&self, name: &Name) -> Result<(), Failure> {
        let Some(slot) = self.state().slots.get(name).map(|held| held.slot) else { return Ok(()) };
        self.change(name, |held| held.commands.clear());
        self.write_commands(name);
        let step = self.room(slot).step().await?;
        self.clear(name, &step).await
    }

    async fn clear(&self, name: &Name, step: &Step) -> Result<(), Failure> {
        step.ask_inside::<IgnoredAny>(&Ask::Clear).await?;
        {
            let mut state = self.state();
            state.slots.remove(name);
            state.standings.remove(name);
            state.with_schema.remove(name);
        }
        self.bind(step.slot()).await;
        Ok(())
    }

    /// The copy that whoever builds reads. A workspace that never had a project gets none.
    async fn write_copy(&self) {
        let Some(agreed) = self.state().agreed.clone() else { return };
        let Parts { repository, log, .. } = &self.0.with;
        let (turn, copy) = (repository.turn().await, agreed.copy());
        let write = async {
            let now = turn.text_to_change(COPY).await?;
            if now.as_ref() == Some(&copy) || (now.is_none() && agreed.projects.is_empty()) {
                return Ok(());
            }
            turn.write(COPY, &copy).await?;
            turn.commit_file(COPY, "Record the projects the person agreed to").await.map(drop)
        };
        if let Err(error) = write.await {
            let error: Refusal = error;
            log.warn("projects.record-file-failed", &[("error", &error)]);
        }
    }

    /// The person agreed to a change. The hub hears what came of it at a path of its own. One that never hears it keeps the
    /// project as it was, and so does the workspace once it has asked the hub again.
    pub(super) async fn carry_out(&self, id: &Id, change: Option<ProjectApply>) -> Answer {
        let _alone = self.0.changing.lock().await;
        let Parts { hub, reports, log, .. } = &self.0.with;
        let done = match &change {
            Some(change) => self.make(change).await,
            None => Err("the request is not one this runner can carry out".to_owned()),
        };
        let message = match &done {
            Ok((_, message)) => message.as_deref(),
            Err(why) => Some(&**why),
        };
        let mut answer = json!({ "ok": done.is_ok() });
        if let Some(message) = message {
            answer["message"] = first(message, MESSAGE).into();
        }
        let went_well = done.is_ok();
        if let Some(change) = change
            && went_well
        {
            let project = change.project();
            log.info("projects.applied", &[("project", &project.name), ("kind", &change.kind), ("version", &agreed::version(&project))]);
            // As soon as the hub has heard, it may ask for what needs the project, such as a tile that came with it.
            let mut agreed = self.state().agreed.clone().unwrap_or_default();
            agreed.projects.insert(project.name.clone(), project);
            self.agree(agreed);
        }
        let path = format!("{PROJECTS}/requests/{id}/done");
        let is_heard = TELLING.with(|| hub.post(&path, &answer), |_, _| {}).await.inspect_err(|error| log.warn("projects.done-failed", &[("id", &id), ("error", error)])).is_ok();
        // Nothing else of the project ran until now.
        drop(done);
        if went_well && is_heard {
            // How a project stands says nothing to a hub that did not know it.
            reports.anew([Kind::Projects]);
            self.write_copy().await;
        } else if went_well {
            self.follow_in(LATER);
        }
        if went_well { Answer::yes() } else { Answer::failed(answer["message"].as_str().unwrap_or_default().to_owned()) }
    }

    /// Has the room hold the project as it is to be, or as it was when that does not work. With it comes what is missing
    /// still, for the person. The room is held until the hub has heard it.
    async fn make(&self, change: &ProjectApply) -> Result<(Option<Step>, Option<String>), String> {
        if let Some(why) = self.refused() {
            return Err(why.to_owned());
        }
        let project = &change.project();
        let name = &project.name;
        let (is_unreadable, now, has_room) = {
            let state = self.state();
            (state.is_unreadable(name), state.project(name).cloned(), state.slots.get(name).is_some())
        };
        if is_unreadable {
            return Err(format!("{name}: {UNREADABLE}"));
        }
        match (&now, change.kind) {
            (Some(_), ChangeKind::Add) => return Err(format!("{name} is there already")),
            (None, ChangeKind::Update) => return Err(format!("there is no project {name}")),
            (None, _) if !has_room && self.free_room().is_none() => return Err(format!("a workspace holds at most {} projects", MAX)),
            (Some(now), _) => {
                if let Some(why) = agreed::problem(change, now) {
                    return Err(why);
                }
                // Only what it reaches changes.
                if now.is_as(project) {
                    return Ok((None, None));
                }
            }
            (None, _) => {}
        }
        let step = self.step_of(name).await.map_err(|failure| failure.message)?;
        let Err(Short { failure, is_environment }) = self.bring(&step, project).await else { return Ok((Some(step), None)) };
        let Failure { message, log, .. } = &failure;
        if is_environment && project.repository().is_some() {
            let message = format!("its environment could not be built again ({message}); ask the builder to look at it");
            self.stands(name, How::Failed, None, Some(&message));
            return Ok((Some(step), Some(message)));
        }
        let why = if log.is_empty() { message.clone() } else { format!("{message}; what pip said last, text from outside: \"{}\"", last_line_of(log)) };
        let back = match &now {
            Some(now) => self.bring(&step, now).await,
            None => self.clear(name, &step).await.map_err(Into::into),
        };
        if let Err(Short { failure, .. }) = back {
            self.fails(name, failure, "");
        }
        Err(why)
    }

    /// The person took a project away. That holds at once; what is in its room goes as soon as nothing of it runs.
    pub(super) async fn remove(&self, name: &Name) -> Answer {
        if let Some(why) = self.refused() {
            return Answer::failed(why.to_owned());
        }
        let _alone = self.0.changing.lock().await;
        let agreed = self.state().agreed.clone();
        if let Some(mut agreed) = agreed {
            agreed.projects.remove(name);
            agreed.unreadable.remove(name);
            self.agree(agreed);
            self.write_copy().await;
        }
        match self.give_up(name).await {
            Ok(()) => Answer::yes(),
            Err(failure) => {
                self.follow_in(LATER);
                Answer::failed(failure.message)
            }
        }
    }
}

pub(super) fn host_of(repository: &Repository) -> Vec<Host> {
    Host::try_from(repository.address.host()).into_iter().collect()
}
