//! The scripts that fetch the contents of tiles, as the hub and the person hear of them: each runs whenever its time has
//! come or somebody asks for it, once the hub has said how they were before this start.
//!
//! Which scripts there are, and how one of them is run, is for whoever has them: a workspace ([`super::Scripts`]) or a
//! connector ([`crate::connector`]).

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tilee_rules::triggers::Refresh;

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_clock::{Clock, Time};
use tilee_log::Log;
use tilee_rules::manifest::Refreshing;
use tilee_rules::names::TileName;
use tokio::sync::{Notify, oneshot, watch};
use tokio::time::{Instant, timeout};

use super::schedule::{Came, Declared, NoWindow, Ran, Schedules, Status};
use crate::hub::{Hub, Patience};
use crate::person::{Person, Said};
use crate::reports::{Kind, NotSent, Report, Reports};
use crate::secrets::News;
use crate::triggers::{Answer, Kinds};

/// The clock may be set, and the machine may have stood still: so when the next one is due is looked at this often.
const LOOK: Duration = Duration::from_secs(60);

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Refreshes(Arc<Inner>);

struct Inner {
    /// Where the hub keeps how they are.
    path: &'static str,
    schedules: Mutex<Schedules>,
    /// Something changed when the next one is due.
    changed: Notify,
    stage: watch::Sender<Stage>,
    person: Person,
    hub: Hub,
    reports: Reports,
    clock: Clock,
    log: Log,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// Nobody knows yet how the scripts were before this start.
    Begins,
    Goes,
    /// None starts any more, and the one that runs is ended.
    Ends,
}

impl Refreshes {
    pub fn new(path: &'static str, person: Person, hub: Hub, reports: Reports, log: Log) -> Self {
        let (schedules, changed, stage) = (Mutex::default(), Notify::new(), watch::Sender::new(Stage::Begins));
        Self(Arc::new(Inner { path, schedules, changed, stage, person, hub, reports, clock: Clock::new(), log }))
    }

    /// Takes how they were before this start from the hub, which kept it.
    pub async fn recall(&self) {
        #[derive(Deserialize)]
        struct Before {
            #[serde(flatten)]
            person: Said,
            #[serde(default)]
            widgets: BTreeMap<String, Value>,
        }
        let Inner { path, hub, log, .. } = &*self.0;
        match Patience::ENDLESS.with(|| hub.get::<Before>(path), |_, _| {}).await {
            Ok(Before { person, widgets }) => {
                self.are_for(&person);
                let known = |(tile, status): (String, Value)| Some((tile.as_str().try_into().ok()?, Status::deserialize(status).ok()?));
                self.schedules().recall(widgets.into_iter().filter_map(known).collect());
            }
            Err(refused) => log.warn("refresh.seed-refused", &[("error", &refused)]),
        }
    }

    /// See [`Schedules::declare`].
    pub fn declare(&self, declared: Declared, unreadable: &[TileName]) {
        self.change(|schedules, now| schedules.declare(declared, unreadable, now));
    }

    /// See [`Schedules::has`].
    pub fn has(&self, tile: &TileName) -> bool {
        self.schedules().has(tile)
    }

    /// All that there is to know of them before one runs is known.
    pub fn begin(&self) {
        self.0.stage.send_if_modified(|stage| *stage == Stage::Begins && std::mem::replace(stage, Stage::Goes) == Stage::Begins);
        self.0.reports.changed(Kind::Scripts);
    }

    /// Waits until it is time for one, and until `turn` is free, which it has from then on. None starts any more after a
    /// `None`. Whoever takes turns of two kinds has two running at once.
    pub async fn next<'a>(&'a self, turn: &'a tokio::sync::Mutex<()>) -> Option<Due<'a>> {
        self.begun().await;
        loop {
            let (now, next) = (self.0.clock.now(), self.schedules().next());
            let due_in = next.map(|next| Duration::from_millis(next.0.saturating_sub(now.0).try_into().unwrap_or_default()));
            if due_in.is_none_or(|due_in| !due_in.is_zero()) {
                let _ = timeout(due_in.unwrap_or(LOOK).min(LOOK), self.0.changed.notified()).await;
                continue;
            }
            let turn = turn.lock().await;
            if *self.0.stage.borrow() == Stage::Ends {
                return None;
            }
            // Which one is first may be another by now.
            let Some((tile, script, sent)) = self.change(Schedules::begin) else { continue };
            // Of what was sent the log has only how much it is.
            self.0.log.info("refresh.start", &[("widget", &tile), ("command", &script.script.command), ("sent", &sent.as_ref().map_or(0, String::len))]);
            return Some(Due { tile, script, sent, refreshes: self, since: Instant::now(), _turn: turn });
        }
    }

    /// The hub asks for a tile's script to run at once, also to take what was sent to the tile, and waits for it. `look` is
    /// done before, for whoever may not know of its latest change.
    pub fn answer<F: Future<Output = ()> + Send + 'static>(&self, kinds: &mut Kinds, look: impl Fn() -> F + Send + Sync + 'static) {
        let this = self.clone();
        kinds.add(move |Refresh { widget, sent }| this.clone().run_now(widget, sent, look()));
    }

    async fn run_now(self, tile: TileName, sent: Option<String>, look: impl Future<Output = ()>) -> Answer {
        self.begun().await;
        look.await;
        let (asked, answer) = oneshot::channel();
        self.change(|schedules, now| schedules.ask(&tile, sent, asked, now));
        let ends = || Answer::failed("the runner is shutting down".into());
        tokio::select! {
            answer = answer => answer.unwrap_or_else(|_| ends()),
            () = self.ending() => ends(),
        }
    }

    /// The person changed a tile's own script, and looks at what comes of it.
    pub fn changed(&self, tile: &TileName) {
        self.change(|schedules, now| schedules.changed(tile, now));
    }

    /// Something is new of a secret.
    pub fn hear(&self, news: &News) {
        self.change(|schedules, now| match news {
            News::Entered(secret) => schedules.secret_entered(secret, now),
            News::Changed(secret) => schedules.secret_changed(secret),
        });
    }

    /// See [`Schedules::end_window`].
    pub fn end_window(&self, tile: &TileName) -> Result<(Time, bool), NoWindow> {
        let ended = self.change(|schedules, now| schedules.end_window(tile, now));
        if let Ok((_, false)) = ended {
            self.0.log.info("refresh.window-ended", &[("widget", tile)]);
        }
        ended
    }

    /// Why this is no moment to stop the workspace, if it is none.
    pub fn is_busy(&self) -> Option<&'static str> {
        if *self.0.stage.borrow() == Stage::Begins {
            return Some("the refresh scripts have not started yet");
        }
        self.schedules().is_busy(self.0.clock.now())
    }

    /// None starts by itself until this is dropped.
    pub fn pause(&self) -> impl Drop + use<> {
        struct Paused(Refreshes);
        impl Drop for Paused {
            fn drop(&mut self) {
                self.0.change(|schedules, _| schedules.go_on());
            }
        }
        self.change(|schedules, _| schedules.pause());
        Paused(self.clone())
    }

    /// None starts any more.
    pub fn end(&self) {
        self.0.stage.send_replace(Stage::Ends);
    }

    /// Waits until none starts any more, for whoever runs one.
    pub async fn ending(&self) {
        let _ = self.0.stage.subscribe().wait_for(|stage| *stage == Stage::Ends).await;
    }

    async fn begun(&self) {
        let _ = self.0.stage.subscribe().wait_for(|stage| *stage != Stage::Begins).await;
    }

    /// How they are, for the hub, whose answer says where their person is now.
    pub fn report(&self) -> impl Report + use<> {
        Statuses { refreshes: self.clone(), sent: None }
    }

    /// Takes what the hub says of the person with its answers.
    fn are_for(&self, person: &Said) {
        self.0.person.is(person);
        let zone = self.0.person.zone();
        self.change(|schedules, _| schedules.set_zone(zone));
    }

    fn change<T>(&self, change: impl FnOnce(&mut Schedules, Time) -> T) -> T {
        let changed = change(&mut self.schedules(), self.0.clock.now());
        self.0.changed.notify_one();
        self.0.reports.changed(Kind::Scripts);
        changed
    }

    pub(super) fn schedules(&self) -> MutexGuard<'_, Schedules> {
        self.0.schedules.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One that is to run now, and nothing else on its turn until this is dropped.
pub struct Due<'a> {
    pub tile: TileName,
    pub script: Refreshing,
    /// What was sent to the tile, for this run to take.
    pub sent: Option<String>,
    refreshes: &'a Refreshes,
    since: Instant,
    _turn: tokio::sync::MutexGuard<'a, ()>,
}

impl Due<'_> {
    /// This came of it.
    pub fn has(self, ran: Ran) {
        let Self { tile, script, refreshes, since, .. } = &self;
        let (log, ms) = (&refreshes.0.log, since.elapsed().as_millis());
        match &ran.came {
            Came::Well => log.info("refresh.done", &[("widget", tile), ("ms", &ms)]),
            Came::Held(why) => log.warn("refresh.not-started", &[("widget", tile), ("reason", &why.text)]),
            Came::Waits(why) => log.info("refresh.not-started", &[("widget", tile), ("reason", &why.text)]),
            Came::Offline(why) => log.info("refresh.no-internet", &[("widget", tile), ("reason", &why.text.lines().last().unwrap_or_default())]),
            Came::Failed(why) => log.warn("refresh.failed", &[("widget", tile), ("ms", &ms), ("reason", &why.text.lines().last().unwrap_or_default())]),
        }
        refreshes.change(|schedules, now| schedules.ended(tile, script, ran, now));
    }
}

struct Statuses {
    refreshes: Refreshes,
    sent: Option<Value>,
}

impl Report for Statuses {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        async move {
            let Inner { path, stage, .. } = &*self.refreshes.0;
            // Until then it would take away what the hub has.
            if *stage.borrow() == Stage::Begins {
                return Ok(false);
            }
            let now = json!({ "widgets": self.refreshes.schedules().statuses() });
            if !anew && self.sent.as_ref() == Some(&now) {
                return Ok(false);
            }
            let person = hub.put_for::<Said>(path, &now).await?;
            self.sent = Some(now);
            self.refreshes.are_for(&person);
            Ok(true)
        }
        .boxed()
    }
}
