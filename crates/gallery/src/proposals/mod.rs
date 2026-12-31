//! Proposing a tile or a look to the product's gallery, which is shared with everyone: on a server whose operator set up the
//! gallery's app at GitHub ([`settings`]).
//!
//! - A person proposes what they offer here already. They see the folder that the gallery would get of a tile ([`folder`]),
//!   or the look and its texts ([`looks`]), and say yes to that; it is kept as it is, and nothing leaves the server.
//! - An administrator looks at it and sends it, or not. Sending makes a pull request ([`change`], [`looks`], [`sending`]),
//!   which the gallery's maintainers take or do not take. The administrator can merge it from here if the gallery lets the app do so.
//! - How what was sent stands is asked at the gallery when somebody looks who wants to know, and when the server starts.

mod app;
mod change;
mod folder;
mod looks;
mod notices;
mod routes;
mod sending;
mod settings;
mod stored;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use tilee_check::Project;
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, aside};
use tilee_net::{Pull, Repository};
use tilee_rules::names::TileName;
use tilee_workbench::projects::{Standing, standing};
use tokio::sync::{Mutex, oneshot};
use tokio::time::timeout;

use crate::On;
use crate::followed::Kept;
use crate::library::{Offer, Offers, too_often};
use folder::{Beside, Folder, ProjectFolder, Typed};
use stored::{Offered, Proposal, State, Stored};

pub use app::App;
pub use looks::{GivesLook, SharedLook};
pub use routes::routes;
pub use settings::read as settings;
pub use stored::{Failure, Proposed, Thing, Told, counted};

/// The id of what was kept, and that of what it took the place of.
type Ids = (String, Option<String>);

/// A person may have a folder made so many times an hour.
const FOLDERS_AN_HOUR: usize = 20;
/// So long they wait for the gallery to say which version it has.
const VERSION: Duration = Duration::from_secs(10);

pub struct Proposals {
    kit: Arc<Kit>,
    repository: Repository,
    made: Rate<Arc<str>>,
    /// Held while the gallery is asked how things stand.
    asking: Mutex<()>,
}

impl Proposals {
    /// None when the operator did not set the app up.
    pub fn new(env: &Env, on: &On<'_>) -> Result<Option<Arc<Self>>, Wrong> {
        let Some(repository) = settings::open(env, on.net, &on.kit.clock)? else { return Ok(None) };
        on.kit.offers("galleryProposals");
        let made = Rate::new(FOLDERS_AN_HOUR, Duration::from_hours(1)).forgetting();
        let proposals = Arc::new(Self { kit: Arc::clone(on.kit), repository, made, asking: Mutex::default() });
        notices::begin(&proposals, on);
        proposals.ask();
        Ok(Some(proposals))
    }

    async fn look<T: Send + 'static>(&self, work: impl FnOnce(&Stored<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let at = self.repository.address();
        self.kit.look_at_all(move |everyone| work(&Stored::of(everyone, &at))).await
    }

    async fn change<T: Send + 'static>(&self, work: impl FnOnce(&Stored<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let at = self.repository.address();
        self.kit.change_all(move |everyone| work(&Stored::of(everyone, &at))).await
    }

    /// Does something to its end, also when whoever asked for it does not wait for the answer.
    async fn to_its_end<T: Send + 'static>(&self, work: impl Future<Output = Answer<T>> + Send + 'static) -> Answer<T> {
        let (tells, told) = oneshot::channel();
        self.kit.work.begin(async move { _ = tells.send(work.await) });
        told.await.map_err(Refusal::broken)?
    }

    /// Tells the pages of its person and of the administrators that something else is so with a proposal of this.
    pub(crate) fn changed(&self, of: Thing, account: Option<&Arc<str>>) {
        // The administrators have all of them in one list.
        let shown = if of == Thing::Look { "gallery-looks" } else { "library" };
        for (topic, shown) in [Some((Topic::Operators, "library")), account.map(|account| (Topic::Account(Arc::clone(account)), shown))].into_iter().flatten() {
            self.kit.live.tell(&topic, &Event::changed(shown));
            self.kit.live.tell(&topic, &Event::changed("notices"));
        }
    }

    // The person

    /// What became of proposing what an account offers, by the ids of its entries.
    pub(crate) async fn of_account(self: &Arc<Self>, account: &Arc<str>) -> Answer<HashMap<String, Proposed>> {
        let (of, now) = (Arc::clone(account), self.kit.clock.now());
        let look = self.look(move |stored| {
            let all = stored.of_account(&of)?;
            Ok((all.iter().any(|one| one.is_due(now)), stored.by_entry(all)?))
        });
        let (is_due, proposed) = look.await?;
        if is_due {
            self.ask();
        }
        Ok(proposed)
    }

    /// What this person offers here under an id, and nobody took down.
    async fn offer(&self, caller: &Caller, id: String) -> Answer<Offer> {
        let account = Arc::clone(&caller.account);
        let offer = self.kit.look_at_all(move |everyone| Ok(Offers::of(everyone).offer(&id)?.filter(|offer| offer.account == account))).await?;
        offer.ok_or_else(|| Refusal::missing("unknown_entry", "there is no such entry in the library"))
    }

    /// The project that a tile runs, beside the one that the gallery has. It goes along as its owner's workspace has it now,
    /// which has to be what the tile was offered with.
    async fn beside(&self, offer: &Offer) -> Answer<Option<Beside>> {
        let Some(offered) = &offer.project else { return Ok(None) };
        let name = offered.name.clone();
        let refused = |why: String| Err(Refusal::conflict("not_shareable", why));
        let Standing::Packages { ready: true, project: ours } = self.kit.look(&offer.account, move |own| standing(own, &name)).await? else {
            let why = "which is not a ready project of packages of your workspace now; only such a project can be shared with it";
            return refused(format!("this tile runs the project {}, {why}", offered.name));
        };
        let without_version = |project: &Project| Project { gallery_version: None, ..project.clone() }.yes();
        if without_version(&ours) != without_version(offered) {
            return refused(format!("your workspace's project {} changed since this tile was offered; offer the tile again, and share that version", offered.name));
        }
        let name = ours.name.clone();
        let theirs = self.kit.look_at_all(move |everyone| Ok(Kept::of(everyone).project_of_product(&name)?)).await?;
        Ok(Some(Beside::new(*ours, offered, theirs)))
    }

    /// Makes the folder that the gallery would get of an offer, which is as it has to be there.
    async fn folder(&self, offer: Offer, typed: Typed) -> Answer<Folder> {
        if offer.is_removed {
            return Err(Refusal::conflict("entry_removed", "an administrator removed this entry; it cannot be shared with everyone"));
        }
        typed.is_yes_to(&offer)?;
        typed.credit()?;
        let counted = self.made.take(Arc::clone(&offer.account), self.kit.clock.now());
        counted.map_err(|wait| too_often(wait, format!("at most {FOLDERS_AN_HOUR} contributions an hour; wait a little")))?;
        let beside = self.beside(&offer).await?;
        let made = aside(move || {
            let folder = Folder::make(&offer, beside, typed)?;
            Ok((folder.problems(), folder))
        });
        let (problems, folder) = made.await?;
        if problems.is_empty() {
            return Ok(folder);
        }
        let why = "the idea would not pass the gallery's check as it is; the copy is changed and offered again, or the texts are changed";
        let refusal = Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, "not_shareable", why).beside("problems", problems);
        Err(refusal.beside("files", &folder.files).beside("project", folder.project.as_ref().map(ProjectFolder::shown)))
    }

    /// Keeps a proposal of an offer for the administrators. The person saw the folder with this hash.
    async fn propose(&self, caller: &Caller, offer: Offer, typed: Typed, seen: &str) -> Answer<Proposal> {
        let (entry, version, consent) = (offer.id.clone(), offer.facts.version, typed.consent.clone());
        let folder = self.folder(offer, typed).await?;
        if folder.hash() != seen {
            let why = "the idea's files are not the ones you saw; make the folder again and look at it before you propose it";
            return Err(Refusal::conflict("changed", why));
        }
        let there = self.version_there(&folder.name).await?;
        self.keep(caller, (entry, version), move |_, stored, offered| stored.propose(offered, &folder.kept(&consent), there)).await
    }

    /// The version that the gallery has of a tile. Others put versions there too, which only the gallery itself knows. None as
    /// well when it does not answer: then the hub goes by what it knows, and the gallery is asked again before anything is sent.
    async fn version_there(&self, tile: &TileName) -> Answer<Option<u32>> {
        let asks = async { change::version_of(&self.repository.main().await?, tile).await };
        match timeout(self.kit.tuning.wait("gallery-version", VERSION), asks).await {
            Ok(Ok(there)) => Ok(there),
            Ok(Err(failure)) => self.failed(failure).await.map(|_| None),
            Err(_) => Ok(None),
        }
    }

    /// Keeps what a person proposes of this version of an entry.
    async fn keep(
        &self,
        caller: &Caller,
        (entry, version): (String, u32),
        propose: impl FnOnce(&Everyone<'_>, &Stored<'_>, &Offered<'_>) -> Answer<Ids> + Send + 'static,
    ) -> Answer<Proposal> {
        let (at, of) = (self.repository.address(), caller.clone());
        let kept = self.kit.change_all(move |everyone| {
            of.still(everyone)?;
            let stored = Stored::of(everyone, &at);
            let offered = Offered { account: &of.account, person: of.person().unwrap_or(&of.account), entry: &entry, version };
            let (id, replaced) = propose(everyone, &stored, &offered)?;
            Ok((stored.one(&id)?, replaced))
        });
        let (proposal, replaced) = kept.await?;
        if let Some(replaced) = replaced {
            self.kit.log.info("gallery.proposal-replaced", &[("proposal", &replaced), ("by", &proposal.told.id)]);
        }
        self.kit.log.info("gallery.proposed", &[("proposal", &proposal.told.id), ("name", &proposal.told.name), ("version", &proposal.told.version)]);
        self.changed(proposal.told.of, Some(&caller.account));
        Ok(proposal)
    }

    /// Takes back what waits of an entry of this account.
    async fn withdraw(&self, of: Thing, entry: String, account: &Arc<str>) -> Answer<()> {
        let id = self.change(move |stored| stored.withdraw(&entry)).await?;
        self.kit.log.info("gallery.proposal-withdrawn", &[("proposal", &id)]);
        self.changed(of, Some(account));
        Ok(())
    }

    // The administrators

    /// Does not send a proposal that waits. Its person reads why, if there is a reason.
    async fn decline(&self, id: String, reason: Option<String>) -> Answer<Proposal> {
        let declined = self.change(move |stored| stored.decline(&id, reason.as_deref())).await?;
        self.kit.log.info("gallery.proposal-declined", &[("proposal", &declined.told.id)]);
        self.changed(declined.told.of, declined.account.as_ref());
        Ok(declined)
    }

    /// The page of the tile in a proposal whose hash begins so, and what the tile is called there. Only its person and the
    /// administrators see that.
    pub async fn page(&self, viewer: &Arc<str>, id: String, hash: String) -> Answer<Option<(TileName, String)>> {
        let (viewer, kit) = (Arc::clone(viewer), Arc::clone(&self.kit));
        self.kit
            .look_at_all(move |everyone| {
                let Some((account, name, page)) = Stored::of(everyone, "").page(&id, &hash)? else { return Ok(None) };
                let may_see = account.as_deref() == Some(&*viewer) || everyone.handle(&viewer)?.is_some_and(|handle| kit.settings.is_run_by(&handle));
                Ok(may_see.then_some((name, page)))
            })
            .await
    }

    // The gallery

    /// Asks the gallery how what was sent stands, beside whatever goes on, and about each at most once a minute. When it does
    /// not answer, what was known stays.
    fn ask(self: &Arc<Self>) {
        let this = Arc::clone(self);
        self.kit.work.begin(async move {
            // One conversation is enough. What is not asked now is when somebody looks again.
            let Ok(_held) = this.asking.try_lock() else { return };
            if let Err(error) = this.ask_now().await {
                this.kit.log.warn("gallery.not-asked", &[("error", &error)]);
            }
        });
    }

    async fn ask_now(&self) -> Answer<()> {
        for proposal in self.change(|stored| Ok(stored.due()?)).await? {
            let Some(pull) = proposal.pull else { continue };
            match self.repository.pull(pull).await {
                Ok(Pull::Open) => self.stands(&proposal, State::Sent, None).await?,
                Ok(Pull::Merged) => self.stands(&proposal, State::Merged, None).await?,
                Ok(Pull::Closed) => self.stands(&proposal, State::Closed, None).await?,
                Err(failure) => {
                    self.failed(failure).await?;
                    let id = proposal.told.id.clone();
                    self.change(move |stored| Ok(stored.not_answered(&id)?)).await?;
                    if proposal.check_failed_at.is_none() {
                        self.changed(proposal.told.of, proposal.account.as_ref());
                    }
                }
            }
        }
        self.ask_about_app().await
    }
}
