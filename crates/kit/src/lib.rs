//! What every area of Tilee's hub uses: who asks and what they may, how something is refused, what is stored, and how
//! pages are told what happened.
//!
//! An area is made with the [`Kit`] and gives its [`Routes`]:
//!
//! ```
//! use std::sync::Arc;
//!
//! use axum::extract::{Path, State};
//! use axum::routing::put;
//! use serde::{Deserialize, Serialize};
//! use tilee_kit::live::{Event, Topic};
//! use tilee_kit::{Answer, Caller, Kit, Record, Routes, Sent, Who};
//!
//! #[derive(Deserialize, Serialize)]
//! struct Wish {
//!     id: String,
//!     text: String,
//! }
//!
//! impl Record for Wish {
//!     const KIND: &'static str = "wish";
//!
//!     fn id(&self) -> &str {
//!         &self.id
//!     }
//! }
//!
//! pub fn routes(kit: &Arc<Kit>) -> Routes {
//!     Routes::new().at("/api/wishes/{wish}", Who::PERSON, put(wish).with_state(Arc::clone(kit)))
//! }
//!
//! async fn wish(State(kit): State<Arc<Kit>>, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<()> {
//!     let wish = Wish { id, text: sent.json(1000).await? };
//!     let (live, pages) = (kit.live.clone(), Topic::Account(caller.account.clone()));
//!     let change = kit.change_as(&caller, move |own| {
//!         own.put(&wish)?;
//!         own.after(move || live.tell(&pages, &Event::changed("wishes")));
//!         Ok(())
//!     });
//!     change.await
//! }
//! ```

mod access;
mod addresses;
pub mod archive;
mod caller;
pub mod clients;
mod commands;
mod confirm;
mod cookies;
pub mod limits;
pub mod live;
mod names;
mod news;
pub mod numbers;
mod refusal;
pub mod secrets;
mod sent;
pub mod settings;
mod tuning;
mod turns;
pub mod typed;
mod work;

use std::any::Any;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Map, Value};
use tilee_events::Events;
use tilee_storage::{Directory, Forgotten, Options, Pending, RetiredKey, Scrubbed, Store};

use clients::Client;
use confirm::Confirming;
use limits::Rate;
use live::Live;
use news::News;
use numbers::Numbers;
use secrets::ServerSecret;
use settings::{Env, Settings, Wrong};

pub use access::{Inside, Routes, Token, Who, bearer};
pub use caller::{By, Caller, Run, RunKind};
pub use commands::{Commands, Console, Failed, Order, columns, moment};
pub use confirm::{Asks, Confirmed, Password, Place, WithPassword};
pub use cookies::{Cookie, SessionCookie};
pub use news::{Deleted, Deleting, Suspended};
pub use refusal::{Answer, Broke, Refusal};
pub use sent::{Parts, Sent, read_json, read_part};
pub use tilee_log::Log;
pub use tilee_storage::{Account, Clock, DueRecord, Everyone, Own, Record, Time};
pub use tuning::Tuning;
pub use turns::{Turn, Turns};
pub use work::{Going, Round, Work, aside};

/// What there is once in a hub.
pub struct Kit {
    pub settings: Settings,
    pub tuning: Tuning,
    pub clock: Clock,
    /// An account goes in as `@` and its number (`&format_args!("@{account}")`), and is written with its handle. Its number
    /// is told to nobody.
    pub log: Log,
    pub secret: ServerSecret,
    pub session: SessionCookie,
    pub live: Live,
    pub work: Work,
    pub numbers: Numbers,
    directory: Arc<Directory>,
    store: Store,
    news: News,
    confirming: Confirming,
    offered: Mutex<BTreeSet<&'static str>>,
    addresses: addresses::Keys,
    events: Option<Events>,
    strangers: Rate<Client>,
}

/// How often a client may ask for what strangers find, a minute.
const STRANGERS: usize = 120;
/// What happens many times over, such as a wrong password, is told once with its number, after so long.
const COUNTED: Duration = Duration::from_secs(60);

impl Kit {
    /// Opens what is stored. A data folder that has nothing yet gets what it needs. This is done inside the async runtime,
    /// where all [`Work`] goes on then.
    pub fn open(env: &Env, tuning: Tuning, clock: Clock, log: Log) -> Result<Arc<Self>, Wrong> {
        let settings = Settings::read(env)?;
        let data = settings.data_dir.as_path();
        let cannot = |what: &dyn std::fmt::Display| Wrong(format!("DATA_DIR {} cannot be used: {what}", data.display()));
        std::fs::create_dir_all(data).map_err(|error| cannot(&error))?;
        let secret = ServerSecret::load_or_make(data).map_err(|error| cannot(&error))?;
        let directory = if settings.is_local() {
            Directory::alone(data, clock.clone())
        } else {
            Directory::open(data, tilee_storage::Settings { pages: settings.pages, retired: RetiredKey::of(secret.bytes()) }, clock.clone())
        };
        let events = env.get("EVENTS_TOKEN_FILE").map(|_| {
            let (now, count_for) = (clock.clone(), tuning.wait("events", COUNTED));
            Events::open(tilee_events::Options { file: &data.join("events.sqlite"), clock: Box::new(move || now.now().0), count_for: count_for.as_millis() as i64 })
        });
        let directory = Arc::new(directory.map_err(|error| cannot(&error))?);
        let log = names::known_to(&directory, &log);
        let store = Store::new(data, &Options::with(settings.data_limit), clock.clone());
        let numbers = Numbers::default();
        directory.watched(waits(&numbers, "directory"));
        store.watched(&waits(&numbers, "accounts"));
        let live = Live::new();
        live.counted(&numbers);
        Ok(Arc::new(Self {
            directory,
            store,
            events: events.transpose().map_err(|error| cannot(&error))?,
            session: SessionCookie::new(&settings),
            live,
            numbers,
            news: News::default(),
            confirming: Confirming::default(),
            offered: Mutex::default(),
            addresses: addresses::Keys::of(&secret),
            work: Work::new(tuning.clone(), log.clone()),
            strangers: Rate::new(STRANGERS, Duration::from_secs(60)).forgetting(),
            settings,
            tuning,
            clock,
            log,
            secret,
        }))
    }

    /// Has `work` find something of an account, after all that was asked of it before.
    pub fn look<T: Send + 'static>(&self, account: &str, work: impl FnOnce(&Account<'_>) -> Answer<T> + Send + 'static) -> Pending<T, Refusal> {
        self.store.look(account, work)
    }

    /// Has `work` change something of an account: all of it, or nothing when it refuses. No other change of the account
    /// comes between.
    pub fn change<T: Send + 'static>(&self, account: &str, work: impl FnOnce(&Own<'_>) -> Answer<T> + Send + 'static) -> Pending<T, Refusal> {
        self.store.change(account, work)
    }

    /// Has `work` find something in what is between the accounts, after all that was asked before.
    pub fn look_at_all<T: Send + 'static>(&self, work: impl FnOnce(&Everyone<'_>) -> Answer<T> + Send + 'static) -> Pending<T, Refusal> {
        self.directory.look(work)
    }

    /// Has `work` change something between the accounts: all of it, or nothing when it refuses. No other change comes
    /// between.
    pub fn change_all<T: Send + 'static>(&self, work: impl FnOnce(&Everyone<'_>) -> Answer<T> + Send + 'static) -> Pending<T, Refusal> {
        self.directory.change(work)
    }

    /// Changes something of an account if `may` allows it, which is decided by what is between the accounts, such as a
    /// share. Once that is taken back, no change that it allowed comes any more: whatever is asked of the account after
    /// that finds this change done.
    pub async fn change_if<R, T>(
        self: &Arc<Self>,
        account: &str,
        may: impl FnOnce(&Everyone<'_>) -> Answer<R> + Send + 'static,
        work: impl FnOnce(&Own<'_>, R) -> Answer<T> + Send + 'static,
    ) -> Answer<T>
    where
        R: Send + 'static,
        T: Send + 'static,
    {
        let (kit, account) = (Arc::clone(self), account.to_owned());
        let change = self.look_at_all(move |everyone| {
            let right = may(everyone)?;
            Ok(kit.change(&account, move |own| work(own, right)))
        });
        change.await?.await
    }

    /// Changes something of the caller's own account, if they may still act for it: what they sent may have taken its
    /// time.
    pub async fn change_as<T: Send + 'static>(self: &Arc<Self>, caller: &Caller, work: impl FnOnce(&Own<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let asks = caller.clone();
        self.change_if(&caller.account, move |everyone| asks.still(everyone), |own, ()| work(own)).await
    }

    /// Makes the areas. What they have to do of themselves, such as with what waited since the hub was stopped, begins once
    /// all are there, and what they tell is heard then. So an area may count on those that are made after it.
    pub fn makes<T>(&self, areas: impl FnOnce() -> T) -> T {
        self.work.may_go(false);
        let made = self.news.makes(areas);
        self.work.may_go(true);
        made
    }

    /// Tells the other areas that something happened. `news` is a type of the area that tells it. What belongs to a change
    /// is told once that is kept: `own.after(move || kit.tell(&Arrived { … }))`.
    pub fn tell<N: Any + Clone + Send + Sync>(&self, news: &N) {
        self.news.tell(news);
    }

    /// Has `hears` do something about each piece of news of this type. It is called where the news is told, mostly on the
    /// thread of a change, so it has to be quick; what takes time goes into [`Work::begin`].
    pub fn on<N: Any + Send + Sync>(&self, hears: impl Fn(&N) + Send + Sync + 'static) {
        self.news.on(hears);
    }

    /// Has the person who asks show again that it is them, with their password or a sign-in at a service of theirs from
    /// just before. What comes back belongs into the answer.
    pub async fn confirm(&self, asks: Asks, password: Password, place: Place) -> Answer<Confirmed> {
        if self.settings.is_local() {
            return Err(Refusal::missing("not_found", "server mode only"));
        }
        self.confirming.ask(asks, password, place).await
    }

    /// Says how a person shows it.
    pub fn confirms_with<F: Future<Output = Answer<Confirmed>> + Send + 'static>(&self, how: impl Fn(Asks, Password, Place) -> F + Send + Sync + 'static) {
        self.confirming.with(how);
    }

    /// Says that this server has something that an operator can leave out, by the name that the page knows it by, such as
    /// `telegram`. An area says it when it is made.
    pub fn offers(&self, what: &'static str) {
        self.offers_if(what, true);
    }

    /// Says whether it has that at the moment, of something that comes and goes while the hub is there.
    pub fn offers_if(&self, what: &'static str, has: bool) {
        let mut offered = self.offered.lock().unwrap_or_else(PoisonError::into_inner);
        if has {
            offered.insert(what)
        } else {
            offered.remove(what)
        };
    }

    /// All that it has of these.
    #[must_use]
    pub fn offered(&self) -> BTreeSet<&'static str> {
        self.offered.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// The records of this kind that are due now, of every account.
    pub fn due_now<R: Record>(&self) -> Pending<Vec<DueRecord>> {
        self.store.due_now::<R>()
    }

    /// Those that are due by `until`, which may be later than now.
    pub fn due_by<R: Record>(&self, until: Time) -> Pending<Vec<DueRecord>> {
        self.store.due_by::<R>(until)
    }

    /// Goes over the files of all accounts and deletes what was kept there for long enough, such as earlier contents of
    /// tiles. The answer is who has copies of notes there, for others to see.
    pub async fn sweep_files(&self) -> Answer<Vec<String>> {
        Ok(self.store.sweep().await?.showing)
    }

    /// What `look` finds in every account that has a run of an agent that waits or goes now, each with the account.
    pub fn where_runs_go<T: Send + 'static>(&self, look: fn(&Account<'_>) -> tilee_storage::Result<T>) -> Pending<Vec<(String, T)>> {
        self.store.where_runs_go(look)
    }

    /// Deletes what an account that is deleted has for itself, and takes its name out of what all others have. Files that
    /// still have something of it in them are to be [written anew](Self::scrub) later.
    pub async fn forget(&self, account: &str, handle: &str) -> Answer<Forgotten> {
        self.store.delete(account).await?;
        let person = tilee_storage::Person { id: account.to_owned(), handle: handle.to_owned() };
        Ok(self.store.forget_person(person, [], true).await?)
    }

    /// Writes what an account has anew, so that nothing is left in its file of what was deleted.
    pub async fn scrub(&self, account: &str) -> Answer<Scrubbed> {
        Ok(self.store.scrub(account).await?)
    }

    /// Ends the live connections whose session or token holds no longer: of this account or person, or all.
    pub async fn end_those_who_may_not(&self, only: Option<&str>) {
        self.live.recheck(&self.directory, only, None).await;
    }

    /// The same for a person who goes on with this session under a new secret. What their browser has open with the old one
    /// ends a moment later: it comes back by itself, and by then it has the new one.
    pub async fn end_those_before_renewal(self: &Arc<Self>, person: &Arc<str>, session: &str) {
        /// The answer with the new secret is there by then.
        const MOMENT: Duration = Duration::from_secs(2);
        self.live.recheck(&self.directory, Some(person), Some(session)).await;
        let (kit, person) = (Arc::clone(self), Arc::clone(person));
        self.work.stay(async move {
            tokio::time::sleep(MOMENT).await;
            kit.end_those_who_may_not(Some(&person)).await;
        });
    }

    /// Tells the server's monitoring that something happened (`docs/events.md`), if there is one. An account goes in by
    /// its id, and comes out under a name that leads nobody back to it.
    pub fn happened<const N: usize>(&self, kind: &str, fields: [(&str, Value); N]) {
        let Some(events) = &self.events else { return };
        let fields: Map<String, Value> = fields.into_iter().map(|(name, value)| (name.to_owned(), value)).collect();
        if let Err(error) = events.tell(kind, fields) {
            self.log.warn("event-lost", &[("error", &error)]);
        }
    }

    /// What was told to the monitoring.
    #[must_use]
    pub fn events(&self) -> Option<&Events> {
        self.events.as_ref()
    }

    /// Counts a request of somebody who may be a stranger, and refuses it after too many of the last minute. It is for what
    /// is found at a route where that depends on more than the route, which else says [`Who::STRANGERS`].
    pub fn count_stranger(&self, client: clients::Client) -> Answer<()> {
        self.strangers.take(client, self.clock.now()).map_err(|wait| Refusal::too_many(wait, "too many requests; try again in a minute"))
    }

    /// Ends all work and closes what is stored, after what was asked before.
    pub async fn close(&self) {
        self.work.end().await;
        if let Err(error) = self.store.close().await {
            self.log.warn("store-not-closed", &[("error", &error)]);
        }
        if let Some(Err(error)) = self.events().map(|events| events.keep(true)) {
            self.log.warn("events-not-kept", &[("error", &error)]);
        }
        self.directory.close();
    }
}

/// Keeps how long what is asked of storage waits for its thread and then takes. When a hub has more to do than it can, it is
/// seen here first.
fn waits(numbers: &Numbers, storage: &'static str) -> tilee_storage::Watch {
    let numbers = numbers.of("storage", storage);
    let waited = numbers.times("tilee_storage_wait_ms", "How long a question to storage waited for its turn, in milliseconds.");
    let took = numbers.times("tilee_storage_work_ms", "How long storage took for a question, in milliseconds.");
    Arc::new(move |waits, takes| {
        waited.took(waits);
        took.took(takes);
    })
}

/// By chance, from 0 up to 1.
fn chance() -> f64 {
    let mut bytes = [0; 4];
    // Without chance it is the middle.
    if aws_lc_rs::rand::fill(&mut bytes).is_err() {
        return 0.5;
    }
    f64::from(u32::from_le_bytes(bytes)) / (f64::from(u32::MAX) + 1.0)
}
