//! The projects that come with tiles of others. Whoever takes such a tile was shown its project and said yes to both, so
//! nothing asks them again: the workspace sets the project up at once, and the tile follows once it is there. A project
//! that was added for a tile which does not come goes away again.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use tilee_kit::{Account, Answer, Caller, Everyone, Time, secrets};
use tilee_rules::projects::{Kind, Name};
use tilee_workspaces::Why;
use tokio::sync::oneshot;

use super::Projects;
use super::record::{Of, Offer, Project};
use super::request::{Card, Request, Status};

/// A tile of others that somebody takes, and that goes with a project.
pub struct TakenTile {
    /// The entry of the library, or the idea of a gallery, and its version.
    pub entry: String,
    pub version: u32,
    pub title: String,
    /// The name of the gallery whose idea it is.
    pub gallery: Option<String>,
    /// The account has the tile already, which runs the project in another version: so that one may be changed.
    pub may_change: bool,
}

/// What it takes to have a project.
pub enum SetUp {
    /// The workspace has it, just as it is wished.
    There,
    /// The workspace sets it up.
    Goes(Goes),
}

/// A project that is being set up. Once this is dropped nobody waits for it, and if it was added it is not kept.
pub struct Goes {
    of: Arc<Projects>,
    /// The request that the workspace carries out.
    id: String,
    ends: oneshot::Receiver<Ended>,
}

/// How it ended: with the project, or with what the workspace says went wrong.
type Ended = Result<Made, String>;

impl Goes {
    /// Waits until it is over, which takes as long as the packages take to load, or for good when the workspace is gone.
    ///
    /// # Errors
    /// The project could not be set up. That is why, in the words of the workspace.
    pub async fn ended(mut self) -> Result<Made, String> {
        (&mut self.ends).await.unwrap_or_else(|_| Err(String::new()))
    }
}

impl Drop for Goes {
    fn drop(&mut self) {
        self.of.taken.waiting().remove(&self.id);
    }
}

/// A project that was set up for a tile. If it is dropped without [`Made::keep`], a project that was added goes away again;
/// one that was changed stays as it is now.
#[must_use = "without the tile that it is for, the project goes away again"]
pub struct Made(Option<Added>);

struct Added {
    of: Arc<Projects>,
    account: Arc<str>,
    name: Name,
    /// Its person may have removed it since, and have another one of this name.
    agreed_at: Time,
}

impl Made {
    /// The tile is there.
    pub fn keep(mut self) {
        self.0 = None;
    }
}

impl Drop for Made {
    fn drop(&mut self) {
        let Some(Added { of, account, name, agreed_at }) = self.0.take() else { return };
        let kit = Arc::clone(&of.kit);
        kit.work.clone().begin(async move {
            let removes = kit.change(&account, move |own| {
                let is_there = own.get::<Project>(&name)?.is_some_and(|project| project.about.agreed_at == agreed_at);
                if is_there { of.remove(own, &name) } else { Ok(()) }
            });
            if let Err(error) = removes.await {
                kit.log.warn("projects.not-taken-back", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }
}

/// What the projects have to do with tiles of others.
#[derive(Default)]
pub(super) struct Taken {
    /// Those that wait until a project is set up, by the request that the workspace carries out.
    waiting: Mutex<HashMap<String, oneshot::Sender<Ended>>>,
    offerer: OnceLock<OffererOf>,
}

type OffererOf = Box<dyn Fn(&Everyone<'_>, &str) -> Answer<Option<String>> + Send + Sync>;

/// Who offers an entry of the library, by its id.
pub(super) type Offerers = HashMap<String, String>;

impl Taken {
    fn waiting(&self) -> MutexGuard<'_, HashMap<String, oneshot::Sender<Ended>>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Projects {
    /// Has the page name who offers a tile that a project came with, by the id of its entry in the library. None: it is not
    /// there any more.
    pub fn offered_by(&self, offerer: impl Fn(&Everyone<'_>, &str) -> Answer<Option<String>> + Send + Sync + 'static) {
        _ = self.taken.offerer.set(Box::new(offerer));
    }

    /// Who offers these. Of a gallery's idea the name is on record.
    pub(super) async fn offerers<'a>(self: &Arc<Self>, offers: impl Iterator<Item = &'a Offer>) -> Answer<Offerers> {
        let entries: HashSet<String> = offers.filter(|offer| offer.gallery.is_none()).map(|offer| offer.entry.clone()).collect();
        if entries.is_empty() {
            return Ok(Offerers::new());
        }
        let this = Arc::clone(self);
        let look = self.kit.look_at_all(move |everyone| {
            let Some(offerer) = this.taken.offerer.get() else { return Ok(Offerers::new()) };
            let named = entries.into_iter().map(|entry| Ok(offerer(everyone, &entry)?.map(|name| (entry, name))));
            named.filter_map(Result::transpose).collect()
        });
        look.await
    }

    /// Has the caller's workspace set up the project that goes with a tile. They were shown both, and said yes to both.
    ///
    /// # Errors
    /// Another project of this name is in the way, there is no room for one more, or the workspace is not connected.
    pub async fn set_up(self: &Arc<Self>, caller: &Caller, project: tilee_check::Project, tile: TakenTile) -> Answer<SetUp> {
        // Whoever waits does so before the workspace hears of it, which may answer at once.
        let (ends, end) = oneshot::channel();
        let goes = Goes { of: Arc::clone(self), id: secrets::random_id(), ends: end };
        self.taken.waiting().insert(goes.id.clone(), ends);
        self.workspaces.wake(&caller.account, Why::Project).await;
        let (this, id) = (Arc::clone(self), goes.id.clone());
        let begins = self.kit.change_as(caller, move |own| {
            let request = Request::taken(own, id, project, tile, || this.may_ask(own))?;
            let begins = request.is_some();
            request.map_or(Ok(()), |request| this.carry_out(own, request))?;
            Ok(begins)
        });
        Ok(if begins.await? { SetUp::Goes(goes) } else { SetUp::There })
    }

    /// The workspace is done with a project that came with a tile, and whoever waits for it hears that. When nobody does,
    /// because they gave up or the hub started again, it is as if the tile did not come.
    pub(super) fn is_set_up(self: &Arc<Self>, account: Arc<str>, request: Card, at: Time) {
        let Card { id, kind, name, status, message, .. } = request;
        let added = || Added { of: Arc::clone(self), account, name, agreed_at: at };
        let ended = if status == Status::Applied { Ok(Made((kind == Kind::Add).then(added))) } else { Err(message.unwrap_or_default()) };
        let waits = self.taken.waiting().remove(&id);
        // What nobody takes is dropped here, and so goes away.
        _ = waits.map(|waits| waits.send(ended));
    }
}

/// A project of the account that a tile runs.
pub enum Standing {
    None,
    /// It is a repository, which goes with no tile.
    Repository,
    Packages {
        /// Whether the workspace has set it up.
        ready: bool,
        /// As it goes with the tile to others.
        project: Box<tilee_check::Project>,
    },
}

/// How the project of this name stands, for a tile that is offered to others.
///
/// # Errors
/// The records cannot be read.
pub fn standing(own: &Account<'_>, name: &Name) -> Answer<Standing> {
    let Some(Project { about, of }) = own.get(name)? else { return Ok(Standing::None) };
    let Of::Packages(of) = of else { return Ok(Standing::Repository) };
    let ready = about.is_ready();
    let project = tilee_check::Project { name: about.name, packages: of.packages, hosts: about.hosts, purpose: about.purpose, gallery_version: None };
    Ok(Standing::Packages { ready, project: Box::new(project) })
}
