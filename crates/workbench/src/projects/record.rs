//! What is on record of a project: what its person agreed to, which is all that its workspace follows, and what the
//! workspace said of it since.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize, Serializer};
use tilee_kit::{Account, Answer, Own, Time};
use tilee_rules::hash::Sha256;
use tilee_rules::projects::contract::Contract;
use tilee_rules::projects::{self, Address, Commit, FetchSecret, Hosts, Licence, List, Lock, Locked, Name, PackageName, Text};
use tilee_storage::Record;

use super::request::{self, Kind, Request};
use super::settings;
use super::taken::Offerers;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Project {
    #[serde(flatten)]
    pub about: About,
    #[serde(flatten)]
    pub of: Of,
}

/// What a page is shown of every project, whatever it is made of.
#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct About {
    pub name: Name,
    pub hosts: Hosts,
    /// What it is for, as its person read it.
    pub purpose: String,
    /// When they agreed to it as it is.
    pub agreed_at: Time,
    state: State,
    env: Option<Runs>,
    /// What the workspace says of the state.
    message: Option<String>,
}

impl About {
    /// Whether the workspace has set it up.
    pub fn is_ready(&self) -> bool {
        self.state == State::Ready
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "lowercase")]
pub(super) enum Of {
    Repository(Box<Repository>),
    Packages(Box<Packages>),
}

#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProjectRepository")]
pub(super) struct Repository {
    #[serde(rename = "url")]
    pub address: Address,
    pub commit: Commit,
    pub fetch_secret: Option<FetchSecret>,
    licence: Option<Licence>,
    committed_at: Option<Text<40>>,
    /// The commit that the workspace has.
    state_commit: Option<Commit>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Packages {
    #[serde(flatten, serialize_with = "whole")]
    pub packages: projects::Packages,
    /// The tile of others that it came with. None: the builder asked for it.
    offered: Option<Offer>,
    /// The lock of the packages that the workspace has.
    state_lock: Option<Sha256>,
    /// What the main package says of itself. None: the workspace did not read it yet at this lock.
    pub contract: Option<Contract>,
}

/// Where a tile of others is from: an entry of the library, or an idea of a gallery.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Offer {
    pub entry: String,
    /// The gallery's name, as it was then.
    pub gallery: Option<String>,
}

impl Offer {
    /// How the page names who offers it. None: the entry is not in the library any more.
    pub fn by<'a>(&'a self, offerers: &'a Offerers) -> Option<&'a str> {
        self.gallery.as_deref().or_else(|| offerers.get(&self.entry).map(String::as_str))
    }
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProjectState")]
enum State {
    Ready,
    Fetching,
    Building,
    Failed,
    Missing,
}

/// What its programs run with.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProjectRuns")]
enum Runs {
    Python,
    Node,
}

impl Record for Project {
    const KIND: &'static str = "project";

    fn id(&self) -> &str {
        &self.about.name
    }
}

/// Packages for whoever sets them up: their lock, with its hash.
pub(super) fn whole<S: Serializer>(packages: &projects::Packages, to: S) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Whole<'a> {
        package: &'a PackageName,
        lock: &'a Lock,
        lock_sha256: Sha256,
    }
    Whole { package: &packages.main().name, lock: packages.lock(), lock_sha256: packages.lock().sha256() }.serialize(to)
}

/// What a lock says, for the page. The lock itself is long, and says nothing more to a person.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Named {
    package: PackageName,
    version: String,
    packages: Vec<Locked>,
    lock_sha256: Sha256,
}

impl From<&projects::Packages> for Named {
    fn from(packages: &projects::Packages) -> Self {
        let (main, lock) = (packages.main(), packages.lock());
        Self { package: main.name.clone(), version: main.version.clone(), packages: lock.packages().to_vec(), lock_sha256: lock.sha256() }
    }
}

/// Who offers the tile that a project came with.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Offered {
    /// None: the entry is not in the library any more.
    by: Option<String>,
}

impl Project {
    /// The tile of others that it came with.
    pub fn offer(&self) -> Option<&Offer> {
        if let Of::Packages(packages) = &self.of { packages.offered.as_ref() } else { None }
    }

    /// The account's projects, by name.
    pub fn all(own: &Account<'_>) -> Answer<Vec<Self>> {
        let mut all: Vec<Self> = own.all()?;
        all.sort_by(|a, b| a.about.name.cmp(&b.about.name));
        Ok(all)
    }

    /// What it is once its workspace carried out `request`. `before` is the project that this changes; there is none after
    /// a change of one that is gone.
    pub fn after(request: &Request, before: Option<Self>, now: Time) -> Option<Self> {
        let card = &request.card;
        if card.kind == Kind::Add {
            let about = About { name: card.name.clone(), hosts: card.hosts.clone(), purpose: card.purpose.clone(), agreed_at: now, state: State::Ready, env: None, message: None };
            let of = match &request.of {
                request::Of::Repository(asked) => {
                    let projects::Repository { address, commit, fetch_secret, licence, committed_at, .. } = (**asked).clone();
                    Of::Repository(Box::new(Repository { address, commit, fetch_secret, licence, committed_at, state_commit: None }))
                }
                request::Of::Packages(asked) => {
                    let offered = asked.take.as_ref().map(|take| take.offer.clone());
                    Of::Packages(Box::new(Packages { packages: asked.packages.clone(), offered, state_lock: None, contract: None }))
                }
            };
            return Some(Self { about, of });
        }
        let Self { about, mut of } = before?;
        match (&mut of, &request.of) {
            (Of::Repository(is), request::Of::Repository(asked)) => {
                is.commit = asked.commit.clone();
                is.licence = asked.licence.clone().or(is.licence.take());
                is.committed_at = asked.committed_at.clone().or(is.committed_at.take());
            }
            (Of::Packages(is), request::Of::Packages(asked)) => {
                if *is.packages.lock() != *asked.packages.lock() {
                    is.contract = None;
                }
                // The main package is the one it was, and stays written as it was.
                is.packages = projects::Packages::new(is.packages.main().name.clone(), asked.packages.lock().clone()).ok()?;
            }
            _ => return None,
        }
        Some(Self { about: About { hosts: card.hosts.clone(), agreed_at: now, ..about }, of })
    }
}

/// What a workspace says of how its projects are.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    pub projects: List<Reported, { projects::MAX }>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reported {
    pub name: Name,
    state: State,
    commit: Option<Commit>,
    lock: Option<Sha256>,
    env: Option<Runs>,
    message: Option<Text<300>>,
    contract: Option<Reading>,
}

/// What it read of the contract of a main package, at the version that this lock names.
#[derive(Clone, Deserialize)]
struct Reading {
    lock: Sha256,
    #[serde(flatten)]
    contract: Contract,
}

impl Project {
    /// Keeps what the workspace says of it, and gives it as it is then. None: it said nothing new.
    pub fn reported(self, own: &Own<'_>, said: Reported) -> Answer<Option<Self>> {
        let Reported { state, commit, lock, env, message, contract, .. } = said;
        let mut now = Self { about: About { state, env, message: message.map(Into::into), ..self.about.clone() }, of: self.of.clone() };
        match &mut now.of {
            Of::Repository(repository) => repository.state_commit = commit,
            Of::Packages(packages) => {
                packages.state_lock = lock;
                // What was read at another lock than that on record says nothing of this one.
                if let Some(reading) = contract.filter(|reading| reading.lock == packages.packages.lock().sha256()) {
                    packages.contract = Some(reading.contract);
                }
            }
        }
        if now == self {
            return Ok(None);
        }
        own.put(&now)?;
        Ok(Some(now))
    }
}

/// A project as its workspace follows it: all that it takes to set it up again.
#[derive(Serialize)]
pub(super) struct Followed {
    name: Name,
    hosts: Hosts,
    purpose: String,
    #[serde(flatten)]
    of: FollowedOf,
}

#[derive(Serialize)]
#[serde(tag = "source", rename_all = "lowercase")]
enum FollowedOf {
    #[serde(rename_all = "camelCase")]
    Repository { url: Address, commit: Commit, fetch_secret: Option<FetchSecret> },
    Packages {
        #[serde(flatten, serialize_with = "whole")]
        packages: projects::Packages,
    },
}

impl From<Project> for Followed {
    fn from(Project { about: About { name, hosts, purpose, .. }, of }: Project) -> Self {
        let of = match of {
            Of::Repository(repository) => {
                let Repository { address, commit, fetch_secret, .. } = *repository;
                FollowedOf::Repository { url: address, commit, fetch_secret }
            }
            Of::Packages(packages) => FollowedOf::Packages { packages: packages.packages },
        };
        Self { name, hosts, purpose, of }
    }
}

/// A project as the page shows it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Project")]
pub(super) struct Shown {
    #[serde(flatten)]
    about: About,
    #[serde(flatten)]
    of: ShownOf,
    settings: settings::Summary,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "source", rename_all = "lowercase")]
enum ShownOf {
    Repository(Box<Repository>),
    #[serde(rename_all = "camelCase")]
    Packages {
        #[serde(flatten)]
        named: Named,
        /// None: the builder asked for it.
        offered: Option<Offered>,
        state_lock: Option<Sha256>,
    },
}

impl Shown {
    pub fn of(project: Project, settings: settings::Summary, offerers: &Offerers) -> Self {
        let of = match project.of {
            Of::Repository(repository) => ShownOf::Repository(repository),
            Of::Packages(packages) => {
                let offered = packages.offered.map(|offer| Offered { by: offer.by(offerers).map(str::to_owned) });
                ShownOf::Packages { named: Named::from(&packages.packages), offered, state_lock: packages.state_lock }
            }
        };
        Self { about: project.about, of, settings }
    }
}
