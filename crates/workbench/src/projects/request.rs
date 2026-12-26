//! What a workspace asks its person for: a project, or a change of one. It is a workspace's word, which may be a
//! stranger's software, so it is kept in measure: one that waits of each project, and the newest that are over.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_channels::Notice;
use tilee_kit::{Account, Answer, Own, Refusal, Time, secrets};
use tilee_rules::hash::Sha256;
use tilee_rules::projects::{self, Changes, Hosts, Locked, Name, Repository};
use tilee_rules::text;
use tilee_storage::Record;
use tilee_workspaces::Trigger;

use super::record::{self, Named, Offer, Project};
use super::taken::{Offerers, TakenTile};

/// How long one waits for its person, and how long the workspace may be silent while it carries one out.
const WAITS: i64 = 7 * 24 * 60 * 60 * 1000;
const CARRIED_OUT: i64 = 30 * 60 * 1000;
/// How many that are over stay.
const OVER: usize = 20;
/// The longest a workspace says why one did not go well.
const WHY: usize = 300;

/// As it is kept.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Request {
    #[serde(flatten)]
    pub card: Card,
    /// When it was answered; of one that is carried out, when that began.
    answered_at: Option<Time>,
    #[serde(flatten)]
    pub of: Of,
}

/// What the page is shown of every request, whatever it is about.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Card {
    pub id: String,
    pub kind: Kind,
    pub name: Name,
    pub hosts: Hosts,
    pub purpose: String,
    pub status: Status,
    pub message: Option<String>,
    pub requested_at: Time,
    /// It took the place of one that waited, so that its person reads it again instead of answering what they read before.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    replaced: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProjectRequestKind")]
pub(super) enum Kind {
    Add,
    Update,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProjectRequestStatus")]
pub(super) enum Status {
    Pending,
    /// The person said yes, and the workspace has it in hand.
    Applying,
    Applied,
    Declined,
    Failed,
    Expired,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "lowercase")]
pub(super) enum Of {
    Repository(Box<Repository>),
    Packages(Box<Packages>),
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(from = "Kept", into = "Kept")]
pub(super) struct Packages {
    pub packages: projects::Packages,
    /// The lock that it changes.
    from: Option<Sha256>,
    changes: Option<Changes>,
    pub take: Option<Take>,
}

/// The tile of others that a person took, and that goes with a project.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Take {
    #[serde(flatten)]
    pub offer: Offer,
    version: u32,
    title: String,
}

/// Packages that are asked for, as they are kept: with what their lock names written beside it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    #[serde(flatten, serialize_with = "record::whole")]
    whole: projects::Packages,
    #[serde(skip_deserializing)]
    version: String,
    #[serde(skip_deserializing)]
    packages: Vec<Locked>,
    from_lock_sha256: Option<Sha256>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    changes: Option<Changes>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    take: Option<Take>,
}

impl From<Kept> for Packages {
    fn from(Kept { whole, from_lock_sha256, changes, take, .. }: Kept) -> Self {
        Self { packages: whole, from: from_lock_sha256, changes, take }
    }
}

impl From<Packages> for Kept {
    fn from(Packages { packages, from, changes, take }: Packages) -> Self {
        let (version, named) = (packages.main().version.clone(), packages.lock().packages().to_vec());
        Self { whole: packages, version, packages: named, from_lock_sha256: from, changes, take }
    }
}

impl Record for Request {
    const KIND: &'static str = "project-request";

    fn id(&self) -> &str {
        &self.card.id
    }

    /// When the workspace has to be done with it at the latest.
    fn due(&self) -> Option<Time> {
        self.answered_at.filter(|_| self.card.status == Status::Applying).map(|began| Time(began.0 + CARRIED_OUT))
    }
}

impl Request {
    /// All of the account, as they stand now: one that nobody answered, or of which nothing was heard, is over by itself.
    pub fn all(own: &Account<'_>) -> Answer<Vec<Self>> {
        let now = own.now().0;
        let mut all: Vec<Self> = own.all()?;
        for request in &mut all {
            let ends = match request.card.status {
                Status::Pending if now - request.card.requested_at.0 > WAITS => (Status::Expired, "Nobody answered it within a week."),
                Status::Applying if request.due().is_some_and(|due| now > due.0) => (Status::Failed, "The workspace did not say how it ended."),
                _ => continue,
            };
            request.becomes(ends.0, Some(ends.1.to_owned()), own.now());
        }
        Ok(all)
    }

    /// One that waits for its person's word.
    pub fn waiting(own: &Account<'_>, id: &str) -> Answer<Self> {
        let found = Self::all(own)?.into_iter().find(|request| request.card.id == id);
        let request = found.ok_or_else(|| Refusal::missing("not_found", "There is no such request."))?;
        if request.card.status == Status::Pending { Ok(request) } else { Err(Refusal::conflict("already_answered", "This request was answered already.")) }
    }

    /// One that the workspace carries out. Its word counts also when it comes late.
    pub(crate) fn carried_out(own: &Account<'_>, id: &str) -> Answer<Self> {
        let request = own.get::<Self>(id)?.filter(|request| request.card.status == Status::Applying);
        request.ok_or_else(|| Refusal::missing("not_found", "There is no such request being carried out."))
    }

    /// As an entry of the list behind the bell.
    pub fn notice(&self) -> Notice {
        let Card { id, kind, name, requested_at, .. } = &self.card;
        // A person knows a package by its own name, and not by the one that the workspace gave the project.
        let title = if let Of::Packages(packages) = &self.of { &*packages.packages.main().name } else { &**name };
        let facts = json!({ "kind": "project-request", "request": id, "name": name, "title": title, "change": kind });
        Notice::waiting(format!("project-request:{id}"), &facts).at(*requested_at)
    }

    fn is_open(&self) -> bool {
        matches!(self.card.status, Status::Pending | Status::Applying)
    }

    fn becomes(&mut self, status: Status, message: Option<String>, now: Time) {
        self.card.status = status;
        self.card.message = message;
        self.answered_at = Some(now);
    }

    /// Answers it, forgets those that were over the longest, and gives it as it is then.
    pub fn answer(mut self, own: &Own<'_>, status: Status, message: Option<&str>) -> Answer<Self> {
        self.becomes(status, message.map(|message| text::first_units(&text::spaced(message, text::is_control_or_bidi), WHY).to_owned()), own.now());
        own.put(&self)?;
        let mut over: Vec<_> = Self::all(own)?.into_iter().filter(|request| !request.is_open()).collect();
        over.sort_by_key(|request| std::cmp::Reverse(request.answered_at));
        for request in over.iter().skip(OVER) {
            own.delete::<Self>(&request.card.id)?;
        }
        Ok(self)
    }

    /// Keeps what a workspace asks its person, and gives its id. It takes the place of one of the same project that waits.
    /// `may` is asked last, and refuses one too many.
    pub fn keep(own: &Own<'_>, asked: projects::Request, may: impl FnOnce() -> Answer<()>) -> Answer<String> {
        let all = Self::all(own)?;
        let (kind, name) = (if asked.is_update() { Kind::Update } else { Kind::Add }, &asked.name);
        let project = own.get::<Project>(name)?;
        match (kind, &project) {
            (Kind::Add, Some(_)) => return Err(Refusal::conflict("project_exists", format!("A project named {name} exists: ask for an update instead."))),
            (Kind::Add, None) if !has_room(own, &all, name)? => {
                let most = projects::MAX;
                return Err(Refusal::conflict("too_many_projects", format!("A workspace holds at most {most} projects, those waiting for a yes included.")));
            }
            (Kind::Update, None) => return Err(Refusal::missing("unknown_project", format!("There is no project {name}."))),
            _ => {}
        }
        let of = Of::asked(asked.of, name, project.map(|project| project.of))?;
        let (applying, waiting): (Vec<_>, Vec<_>) =
            all.into_iter().filter(|other| other.card.name == *name && other.is_open()).partition(|other| other.card.status == Status::Applying);
        if !applying.is_empty() {
            return Err(Refusal::conflict("project_applying", format!("A change of {name} is being carried out; ask again when it has ended.")));
        }
        may()?;
        let card = Card {
            id: secrets::random_id(),
            kind,
            name: asked.name,
            hosts: asked.hosts,
            purpose: asked.purpose.into(),
            status: Status::Pending,
            message: None,
            requested_at: own.now(),
            replaced: !waiting.is_empty(),
        };
        for other in waiting {
            other.answer(own, Status::Declined, Some("A newer request replaced it."))?;
        }
        let request = Self { card, answered_at: None, of };
        own.put(&request)?;
        Ok(request.card.id)
    }

    /// What somebody said yes to who took a tile of others that goes with a project. None: the project is there already.
    /// It takes the place of nothing: neither of another project of this name, unless that is another version of this one
    /// and the tile runs it, nor of a request that waits. `may` is asked last, and refuses one too many.
    pub fn taken(own: &Own<'_>, id: String, project: tilee_check::Project, tile: TakenTile, may: impl FnOnce() -> Answer<()>) -> Answer<Option<Self>> {
        let tilee_check::Project { name, packages, hosts, purpose, .. } = project;
        let in_the_way = |message: String| Err(Refusal::conflict("project_in_the_way", message));
        let before = match own.get::<Project>(&name)?.map(|is| (is.about.hosts, is.of)) {
            None => None,
            Some((reached, record::Of::Packages(is))) if *is.packages.lock() == *packages.lock() && reached == hosts => return Ok(None),
            Some((_, record::Of::Packages(is))) if tile.may_change && is.packages.main().name == packages.main().name => Some(is.packages),
            Some((_, is)) => {
                let what = if matches!(is, record::Of::Packages(_)) { "with other packages or other hosts" } else { "from a repository" };
                return in_the_way(format!(
                    "Your workspace has a project named {name} already, {what}. Remove it in Settings, Projects, or ask the builder to change it, then take the tile again."
                ));
            }
        };
        let all = Self::all(own)?;
        if all.iter().any(|other| other.card.name == name && other.is_open()) {
            return in_the_way(format!("A request for a project named {name} waits in Settings, Projects. Answer it there first, then take the tile again."));
        }
        if before.is_none() && !has_room(own, &all, &name)? {
            let most = projects::MAX;
            let message = format!(
                "Your workspace holds at most {most} projects, those waiting for a yes included, and has no free place for this tile's. Remove one in Settings, Projects, then take the tile again."
            );
            return Err(Refusal::conflict("too_many_projects", message));
        }
        may()?;
        let kind = if before.is_some() { Kind::Update } else { Kind::Add };
        let card = Card { id, kind, name, hosts, purpose, status: Status::Pending, message: None, requested_at: own.now(), replaced: false };
        let (from, changes) = before.map(|is| (is.lock().sha256(), is.lock().changes_to(packages.lock()))).unzip();
        let TakenTile { entry, version, title, gallery, .. } = tile;
        let take = Some(Take { offer: Offer { entry, gallery }, version, title });
        Ok(Some(Self { card, answered_at: None, of: Of::Packages(Box::new(Packages { packages, from, changes, take })) }))
    }

    /// The tile of others that it comes with.
    pub fn offer(&self) -> Option<&Offer> {
        if let Of::Packages(packages) = &self.of { packages.take.as_ref().map(|take| &take.offer) } else { None }
    }

    /// Declines what waits for this project, which its person removed.
    pub fn end_of(own: &Own<'_>, project: &Name) -> Answer<()> {
        for request in Self::all(own)?.into_iter().filter(|request| request.card.name == *project && request.card.status == Status::Pending) {
            request.answer(own, Status::Declined, Some("The project was removed."))?;
        }
        Ok(())
    }

    /// What the workspace is told when its person says yes, unless the project is another one than when it was asked.
    pub fn trigger(&self, own: &Account<'_>) -> Answer<Trigger> {
        let Card { id, kind, name, hosts, purpose, .. } = &self.card;
        let trigger = Trigger::new("project-apply").with("id", id).with("kind", kind).with("name", name).with("hosts", hosts).with("purpose", purpose);
        let moved = |what: &str| Refusal::conflict("project_moved", format!("The project is not at the {what} this request starts from any more."));
        let project = own.get::<Project>(name)?;
        if *kind == Kind::Add && project.is_some() {
            return Err(Refusal::conflict("project_exists", "A project of this name exists."));
        }
        match &self.of {
            Of::Repository(asked) => {
                let is = project.and_then(|project| if let record::Of::Repository(is) = project.of { Some(is) } else { None });
                if is.as_ref().map(|is| &is.commit) != asked.from.as_ref() {
                    return Err(moved("commit"));
                }
                // A project keeps the secret that was agreed to with it.
                let secret = is.map_or_else(|| asked.fetch_secret.clone(), |is| is.fetch_secret);
                let trigger = trigger.with("source", "repository").with("url", &asked.address).with("commit", &asked.commit).with("fromCommit", &asked.from);
                Ok(trigger.with("fetchSecret", secret))
            }
            Of::Packages(asked) => {
                let is = project.and_then(|project| if let record::Of::Packages(is) = project.of { Some(is.packages.lock().sha256()) } else { None });
                if is != asked.from {
                    return Err(moved("lock"));
                }
                let (main, lock) = (asked.packages.main(), asked.packages.lock());
                let trigger = trigger.with("source", "packages").with("package", &main.name).with("lock", lock).with("lockSha256", lock.sha256());
                Ok(trigger.with("fromLockSha256", &asked.from))
            }
        }
    }
}

/// Whether the workspace may have another project, beside those there are and those that wait for a yes. One that is
/// asked for under the same name leaves its place.
fn has_room(own: &Account<'_>, all: &[Request], name: &Name) -> Answer<bool> {
    let asked = all.iter().filter(|request| request.card.kind == Kind::Add && request.is_open() && request.card.name != *name);
    Ok(own.all::<Project>()?.len() + asked.count() < projects::MAX)
}

impl Of {
    /// What is kept of what was asked. A change goes on from the project as it is, and leaves it of the same kind.
    fn asked(asked: projects::Of, name: &Name, project: Option<record::Of>) -> Answer<Self> {
        let refuse = |code: &str, message: String| Err(Refusal::conflict(code, message));
        match (asked, project) {
            (projects::Of::Repository(asked), None) => Ok(Self::Repository(asked)),
            (projects::Of::Repository(asked), Some(record::Of::Repository(is))) => {
                if asked.from.as_ref() != Some(&is.commit) || asked.address != is.address {
                    return refuse("project_moved", format!("{name} is not at that commit or address."));
                }
                Ok(Self::Repository(asked))
            }
            (projects::Of::Repository(_), Some(record::Of::Packages(_))) => refuse("project_kind", format!("{name} is made of packages from PyPI: an update keeps its kind.")),
            (projects::Of::Packages { packages, from }, None) => Ok(Self::Packages(Box::new(Packages { packages, from, changes: None, take: None }))),
            (projects::Of::Packages { packages, from }, Some(record::Of::Packages(is))) => {
                let (lock, main) = (is.packages.lock(), &is.packages.main().name);
                if from != Some(lock.sha256()) {
                    return refuse("project_moved", format!("{name} is not at that lock."));
                }
                if packages.main().name != *main {
                    return refuse("project_package", format!("{name} is the package {main}: an update keeps its main package."));
                }
                let changes = Some(lock.changes_to(packages.lock()));
                Ok(Self::Packages(Box::new(Packages { packages, from, changes, take: None })))
            }
            (projects::Of::Packages { .. }, Some(record::Of::Repository(_))) => refuse("project_kind", format!("{name} is a repository: an update keeps its kind.")),
        }
    }
}

/// A request as the page shows it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProjectRequest")]
pub(super) struct Shown {
    #[serde(flatten)]
    card: Card,
    /// The hosts that the project may reach now, which a change of it may change.
    current_hosts: Hosts,
    #[serde(flatten)]
    of: ShownOf,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "source", rename_all = "lowercase")]
enum ShownOf {
    Repository {
        #[serde(flatten)]
        asked: Box<Repository>,
        /// The commit that the project is at. Null: the project is new.
        #[serde(rename = "fromCommit", skip_serializing_if = "Option::is_none")]
        #[schemars(with = "Option<projects::Commit>", !skip_serializing_if)]
        is_new: Option<()>,
    },
    #[serde(rename_all = "camelCase")]
    Packages {
        #[serde(flatten)]
        named: Box<Named>,
        from_lock_sha256: Option<Sha256>,
        #[serde(skip_serializing_if = "Option::is_none")]
        changes: Option<Changes>,
        #[serde(skip_serializing_if = "Option::is_none")]
        take: Option<ShownTake>,
    },
}

/// The tile of others that it goes with.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct ShownTake {
    entry: String,
    title: String,
    /// Who offers it. None: the entry is not in the library any more.
    by: Option<String>,
}

/// The requests as the page shows them: first those that wait, then those that are carried out, then those that are over,
/// and of each the newest first.
pub(super) fn shown(mut all: Vec<Request>, projects: &[Project], offerers: &Offerers) -> Vec<Shown> {
    all.sort_by_key(|Request { card, .. }| (card.status.min(Status::Applied), std::cmp::Reverse(card.requested_at)));
    let shown = all.into_iter().map(|Request { card, of, .. }| {
        let current_hosts = projects.iter().find(|project| project.about.name == card.name).map(|project| project.about.hosts.clone()).unwrap_or_default();
        let of = match of {
            Of::Repository(asked) => ShownOf::Repository { is_new: asked.from.is_none().then_some(()), asked },
            Of::Packages(asked) => {
                let Packages { packages, from, changes, take } = *asked;
                let take = take.map(|Take { offer, title, .. }| ShownTake { by: offer.by(offerers).map(str::to_owned), entry: offer.entry, title });
                ShownOf::Packages { named: Box::new(Named::from(&packages)), from_lock_sha256: from, changes, take }
            }
        };
        Shown { card, current_hosts, of }
    });
    shown.collect()
}
