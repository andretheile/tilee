//! The projects of a workspace: programs of somebody else's that its person agreed to have there, each a repository at a
//! commit or packages of PyPI, for the scripts of tiles and for the assistant.
//!
//! The hub keeps what the person agreed to ([`agreed`]), and the runner [follows](follow) it. Each project has a [`room`]:
//! a user of the workspace's own, that user's folder, and a way out to the hosts that the person saw ([`proxy`]). Whoever
//! builds asks for a project, and for a change of one ([`asking`]); nothing comes of that before the person's yes.

mod agreed;
mod asking;
mod commands;
mod follow;
mod named;
mod place;
mod room;
mod shown;
mod slots;
mod values;

use std::collections::{BTreeMap, BTreeSet};
use std::convert::Infallible;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tilee_rules::triggers::{ProjectApply, ProjectRemove, ProjectSettings};

use futures_util::future::join_all;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_net::Net;
use tilee_rules::hash::Sha256;
use tilee_rules::projects::contract::FromAccount;
use tilee_rules::projects::{MAX, Name};
use tilee_rules::said::Sentence;
use tilee_rules::secrets::SecretName;
use tilee_workspace::projects::{Holds, Kind as Environment};
use tilee_workspace::refusal::Refusal;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
use tokio::sync::watch;
use tokio::time::{Instant, timeout};

use crate::allowance::Allowance;
use crate::database::Database;
use crate::hub::Hub;
use crate::person::Person;
use crate::proxy::{Proxy, Whose};
use crate::repo::Repository;
use crate::reports::{Report, Reports, Whole};
use crate::secrets::Secrets;
use crate::settings::StandIns;
use crate::triggers::{Answer, Kinds};
use crate::users::{Slot, User, Users};
use agreed::Agreed;
pub use commands::NotRun;
use commands::{Ran, Runs};
pub use room::By;
use room::{Room, Turn};
use slots::Slots;
use tilee_rules::projects::agreed::Project;
use values::Values;

/// So long whoever starts the scripts of tiles waits at a start for the projects that these run in.
const FIRST: Duration = Duration::from_secs(60);
const NONE_HERE: &str = "this runner runs without the users project1 to project4 that a project runs as, so it keeps no projects";
const UNREADABLE: &str = "the server's record of this project is one this workspace cannot read (they are of different versions); nothing of the project was changed, \
     and it does not run until the record is one this workspace reads";

/// What it is made with.
pub struct Parts {
    pub repository: Arc<Repository>,
    pub users: Users,
    pub secrets: Secrets,
    pub database: Database,
    pub allowance: Allowance,
    pub person: Person,
    pub reports: Reports,
    pub hub: Hub,
    /// What every program of the workspace gets in its environment.
    pub env: BTreeMap<String, String>,
    /// What stands in for the hosts out there, in a test.
    pub stand_ins: StandIns,
    pub log: Log,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Projects(Arc<Inner>);

struct Inner {
    with: Parts,
    net: Net,
    rooms: BTreeMap<Slot, (Room, Runs)>,
    state: Mutex<State>,
    /// Whoever changes what a room holds, or what the person agreed to, holds this.
    changing: tokio::sync::Mutex<()>,
    /// When the hub is asked again for what the person agreed to.
    due: watch::Sender<Option<Instant>>,
    /// Whether it was asked at all since the start.
    is_followed: watch::Sender<bool>,
    left: Mutex<Option<UnboundedReceiver<(Slot, Refusal)>>>,
}

struct State {
    /// Nothing before the hub said it.
    agreed: Option<Agreed>,
    slots: Slots,
    standings: BTreeMap<Name, Standing>,
    /// Those whose schema was made, or put right, since the start.
    with_schema: BTreeSet<Name>,
    values: Values,
}

/// How a project stands.
#[derive(Clone, Default)]
struct Standing {
    state: How,
    holds: Holds,
    /// Why, for the person and for whoever builds.
    message: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum How {
    /// Its programs run.
    Ready,
    Fetching,
    Building,
    Failed,
    /// Nothing is known of it yet.
    #[default]
    Missing,
}

/// The place of a script, for as long as this is held. Then everything that runs there is ended.
pub struct Place {
    /// As whom it runs.
    pub user: User,
    /// What the person set for the project. Whatever else the script gets counts more.
    pub settings: BTreeMap<String, String>,
    /// What the project gives it, which counts more than all else.
    pub env: BTreeMap<String, String>,
    _turn: Turn,
}

/// Why a script has no place now.
pub enum NoPlace {
    /// It waits for the person, and nothing is wrong with it.
    Waits(Sentence),
    No(String),
}

/// What a project of the workspace is, for `bin/board project list`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    #[serde(flatten)]
    about: Value,
    state: How,
    env: Option<Environment>,
    message: Option<String>,
    user: Option<&'static str>,
    folder: Option<PathBuf>,
}

/// All of them.
#[derive(Serialize)]
pub struct List {
    projects: Vec<Listed>,
    slots: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    refused: Option<&'static str>,
}

impl Projects {
    /// `folder` is where the runner keeps what it has to know at its next start.
    pub fn open(with: Parts, folder: &Path) -> io::Result<Self> {
        let (tell, left) = unbounded_channel();
        let room = room::With { users: with.users.clone(), allowance: with.allowance.clone(), left: tell };
        let rooms = Slot::all().map(|slot| (slot, (Room::new(slot, room.clone()), Runs::new()))).collect();
        let (slots, values) = (Slots::open(folder.join("projects-slots.json"), with.log.clone())?, Values::open(folder.join("projects-settings.json"), with.log.clone())?);
        let state = Mutex::new(State { agreed: None, slots, standings: BTreeMap::new(), with_schema: BTreeSet::new(), values });
        let net = with.stand_ins.net().map_err(io::Error::other)?;
        let (due, is_followed) = (watch::Sender::new(None), watch::Sender::new(false));
        Ok(Self(Arc::new(Inner { with, net, rooms, state, changing: tokio::sync::Mutex::default(), due, is_followed, left: Mutex::new(Some(left)) })))
    }

    /// What the hub asks of them.
    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add_answering_all(move |id, change: Option<ProjectApply>| {
            let this = this.clone();
            async move { this.carry_out(&id, change).await }
        });
        // Nobody waits for an answer to these two: the hub hears how each project stands.
        let this = self.clone();
        kinds.add_answering(move |_, ProjectRemove { name }| {
            let this = this.clone();
            async move { this.remove(&name).await }
        });
        let this = self.clone();
        kinds.add_answering(move |_, sent: ProjectSettings| {
            this.state().values.are(sent);
            std::future::ready(Answer::yes())
        });
    }

    /// How each of them stands.
    pub fn report(&self) -> impl Report + use<> {
        let this = self.clone();
        Whole::new("/api/workspace/projects/state", move || {
            let state = this.state();
            let agreed = state.agreed.as_ref()?;
            let project = |name: Name| {
                let Standing { state: how, holds: Holds { commit, lock, env }, message } = state.standing(&name);
                let mut shown = json!({ "name": name, "state": how, "commit": commit, "lock": lock, "env": env, "message": message });
                // Only packages have one.
                if let Some(reading) = state.reading(&name) {
                    shown["contract"] = json!(reading.contract);
                    shown["contract"]["lock"] = json!(reading.lock);
                }
                shown
            };
            Some(json!({ "projects": agreed.names().into_iter().map(project).collect::<Vec<_>>() }))
        })
    }

    /// The hub has the workspace on its line. It may keep something else now.
    pub fn connected(&self) {
        self.follow_in(Duration::ZERO);
    }

    /// Follows the hub, and has the projects' programs reach what they may, for as long as this is held.
    pub async fn keep(self) -> Infallible {
        if self.refused().is_some() {
            std::future::pending::<()>().await;
        }
        let Inner { with: Parts { database, log, .. }, net, rooms, left, .. } = &*self.0;
        let proxies = join_all(rooms.values().map(|(room, _)| Proxy::new(Whose::Project(room.slot()), room.gate().clone(), net.clone(), log.clone()).keep()));
        let left = left.lock().unwrap_or_else(PoisonError::into_inner).take();
        let hears = async {
            let (mut left, mut now) = (left, database.changes());
            loop {
                tokio::select! {
                    Some((slot, refusal)) = async { left.as_mut()?.recv().await } => {
                        let project = self.state().slots.project_in(slot).cloned();
                        if let Some(project) = project {
                            self.fails(&project, refusal.into(), "");
                        }
                    }
                    // It keeps which slot has which schema, unless something changed while it was away.
                    Ok(()) = now.changed() => {
                        let is_ready = now.borrow_and_update().state == tilee_workspace::database::State::Ready;
                        if is_ready && *self.0.is_followed.borrow() {
                            self.bind_all().await;
                        }
                    }
                }
            }
        };
        tokio::select! {
            never = self.follows() => never,
            never = hears => never,
            _ = proxies => std::future::pending().await,
        }
    }

    /// Waits until the hub was asked for them once, and they are there or known not to be, though not for long.
    pub async fn settled(&self) {
        if self.refused().is_none() {
            let _ = timeout(FIRST, self.0.is_followed.subscribe().wait_for(|is_followed| *is_followed)).await;
        }
    }

    pub fn is_busy(&self) -> Option<&'static str> {
        let is_in_step = self.0.rooms.values().any(|(room, _)| room.is_in_step());
        (is_in_step || self.0.changing.try_lock().is_err()).then_some("a project is being fetched or built")
    }

    /// Gives a script or a job of a tile its place in a project, once a script before it is through. `secrets` are those
    /// that it declares.
    pub async fn enter(&self, name: &Name, by: By, secrets: &[SecretName]) -> Result<Place, NoPlace> {
        let (_, room, _) = self.place(name, secrets)?;
        let turn = room.enter(by).await;
        let turn = turn.ok_or_else(|| NoPlace::No(format!("the project {name} is busy (its job runs, or the runner fetches or builds it); it runs again at its next turn")))?;
        // It may have changed meanwhile.
        let (project, now, settings) = self.place(name, secrets)?;
        if now.slot() != room.slot() {
            return Err(NoPlace::No(format!("the project {name} changed its place while its script was prepared; it runs again at its next turn")));
        }
        let env = place::for_scripts(&project, &room, &self.0.with.env, self.0.with.stand_ins.authority.as_deref());
        Ok(Place { user: User::Project(room.slot()), settings, env, _turn: turn })
    }

    fn place(&self, name: &Name, secrets: &[SecretName]) -> Result<(Project, Room, BTreeMap<String, String>), NoPlace> {
        if let Some(why) = self.refused() {
            return Err(NoPlace::No(why.to_owned()));
        }
        let state = self.state();
        if state.is_unreadable(name) {
            return Err(NoPlace::No(format!("the project {name} is not ready: {UNREADABLE}")));
        }
        let (Some(project), Some(held)) = (state.project(name), state.slots.get(name)) else {
            return Err(NoPlace::No(format!("the project {name} is not in this workspace (bin/board project list)")));
        };
        let mut settings = BTreeMap::new();
        if let Some(declared) = state.reading(name).and_then(|reading| reading.contract.settings().ok().flatten()) {
            let is_a_secret = |setting: &str| secrets.iter().any(|secret| **secret == *setting);
            let given = self.for_account(|account| values::for_programs(name, declared, state.values.of(name), account, is_a_secret));
            settings = given.map_err(|why| {
                self.0.with.log.info("projects.settings-missing", &[("project", &name)]);
                NoPlace::Waits(why)
            })?;
        }
        if !state.is_ready(project) {
            let how = state.standing(name).state;
            let how = if how == How::Missing { json!("not fetched yet") } else { json!(how) };
            return Err(NoPlace::No(format!("the project {name} is not ready ({})", how.as_str().unwrap_or_default())));
        }
        Ok((project.clone(), self.room(held.slot).clone(), settings))
    }

    /// Runs a command of a project's that an assistant calls.
    pub async fn run(&self, name: &str, command: &str, args: Vec<String>) -> Result<Ran, NotRun> {
        let found = {
            let state = self.state();
            let project = state.project(name).filter(|project| state.is_ready(project));
            project.and_then(|project| Some((project.clone(), state.slots.get(name).filter(|held| held.env.is_some())?.clone())))
        };
        let Some((project, held)) = found else {
            return Err(commands::not_run("not_ready", format!("the project {name} has no commands that run now (bin/board project list shows its state)")));
        };
        let Parts { users, env, person, log, .. } = &self.0.with;
        let (room, runs) = &self.0.rooms[&held.slot];
        let env = place::for_commands(&project, room, env, person.zone().name());
        let ran = runs.run(users, env, (&project, &held), (command, args)).await;
        match &ran {
            Ok(ran) => log.info("projects.command", &[("project", &name), ("command", &command), ("ended", &ran.how())]),
            Err(why) => log.warn("projects.command-refused", &[("project", &name), ("code", &why.code)]),
        }
        ran
    }

    /// The folders of the commands that an assistant may call now.
    pub fn commands_path(&self) -> Vec<PathBuf> {
        let state = self.state();
        let ready = state.agreed.iter().flat_map(|agreed| agreed.projects.values()).filter(|project| state.is_ready(project));
        let held = ready.filter_map(|project| state.slots.get(&project.name)).filter(|held| held.env.is_some() && !held.commands.is_empty());
        held.map(|held| commands::folder(held.slot)).collect()
    }

    /// The lock that a project of packages is at.
    pub fn packages_at(&self, name: &str) -> Option<Sha256> {
        Some(self.state().project(name)?.packages()?.lock().sha256())
    }

    /// Whether this secret is one that a repository is fetched with. No script gets it.
    pub fn is_fetch_secret(&self, secret: &SecretName) -> bool {
        let state = self.state();
        let mut repositories = state.agreed.iter().flat_map(|agreed| agreed.projects.values()).filter_map(Project::repository);
        repositories.any(|repository| repository.fetch_secret.as_ref().is_some_and(|fetch| fetch.name == *secret))
    }

    pub fn list(&self) -> List {
        let state = self.state();
        let one = |name: &Name, about: Value, folder: Option<&str>| {
            let (Standing { state: how, message, .. }, held) = (state.standing(name), state.slots.get(name));
            let folder = held.zip(folder).map(|(held, inner)| self.room(held.slot).folder().join(inner));
            Listed { about, state: how, env: held.and_then(|held| held.env), message, user: held.map(|held| User::Project(held.slot).name()), folder }
        };
        let agreed = state.agreed.clone().unwrap_or_default();
        let unreadable = agreed.unreadable.iter().map(|name| one(name, json!({ "source": null, "name": name }), None));
        let known = agreed.projects.values().map(|project| one(&project.name, agreed::listed(project), Some(if project.packages().is_some() { "env" } else { "repo" })));
        List { projects: unreadable.chain(known).collect(), slots: MAX, refused: self.refused() }
    }

    /// The settings that a project declares and their names, or why nothing can be said of it.
    pub async fn settings(&self, name: &str) -> Result<(String, Vec<String>), String> {
        let project = self.known(name).await?;
        let state = self.state();
        let reading = state.reading(&project.name);
        let text = self.for_account(|account| shown::settings(&project, reading, state.values.of(&project.name), account));
        let declared = reading.and_then(|reading| reading.contract.settings().ok().flatten());
        Ok((text, declared.iter().flat_map(|settings| &settings.all).map(|setting| setting.name.to_string()).collect()))
    }

    /// The commands that a project offers the assistant.
    pub async fn commands(&self, name: &str) -> Result<String, String> {
        let project = self.known(name).await?;
        Ok(shown::commands(&project, self.state().reading(&project.name)))
    }

    /// A project that the person agreed to. The hub is asked first when it was not yet.
    async fn known(&self, name: &str) -> Result<Project, String> {
        self.have_been_told().await?;
        let state = self.state();
        if state.is_unreadable(name) {
            return Err(format!("{name}: {UNREADABLE}"));
        }
        state.project(name).cloned().ok_or_else(|| format!("there is no project {name}"))
    }

    async fn have_been_told(&self) -> Result<(), String> {
        if let Some(why) = self.refused() {
            return Err(why.to_owned());
        }
        if self.state().agreed.is_none() {
            self.follow().await;
        }
        let is_told = self.state().agreed.is_some();
        is_told.then_some(()).ok_or_else(|| "the server cannot be asked for the projects now; try again in a minute".to_owned())
    }

    /// Why there are none here, if it is so.
    fn refused(&self) -> Option<&'static str> {
        (!self.0.with.users.are_apart()).then_some(NONE_HERE)
    }

    fn for_account<T>(&self, does: impl FnOnce(FromAccount<'_>) -> T) -> T {
        let person = &self.0.with.person;
        does(FromAccount { time_zone: person.zone().name(), language: person.language() })
    }

    fn room(&self, slot: Slot) -> &Room {
        &self.0.rooms[&slot].0
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl State {
    fn project(&self, name: &str) -> Option<&Project> {
        self.agreed.as_ref()?.projects.get(name)
    }

    fn is_unreadable(&self, name: &str) -> bool {
        self.agreed.as_ref().is_some_and(|agreed| agreed.unreadable.contains(name))
    }

    fn standing(&self, name: &Name) -> Standing {
        self.standings.get(name).cloned().unwrap_or_default()
    }

    /// Whether its room holds what the person agreed to, whole.
    fn is_ready(&self, project: &Project) -> bool {
        self.standings.get(&project.name).is_some_and(|standing| standing.state == How::Ready && agreed::is_in(project, &standing.holds))
    }

    /// What its main package says of itself, at the version that the person agreed to.
    fn reading(&self, name: &Name) -> Option<&slots::Reading> {
        let lock = self.project(name)?.packages()?.lock().sha256();
        self.slots.get(name)?.contract.as_ref().filter(|reading| reading.lock == lock)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Of a workspace that has no users for them.
    pub fn none(repository: &Arc<Repository>, secrets: &Secrets, hub: &Hub) -> Projects {
        let log = Log::new(Box::new(drop));
        let with = Parts {
            repository: Arc::clone(repository),
            users: Users::together(),
            secrets: secrets.clone(),
            database: crate::database::tests::none(hub),
            allowance: crate::allowance::tests::of_nothing(hub),
            person: Person::default(),
            reports: Reports::new(log.clone()),
            hub: hub.clone(),
            env: BTreeMap::new(),
            stand_ins: StandIns::default(),
            log,
        };
        Projects::open(with, &repository.folder().join("..")).unwrap()
    }
}
