//! The workspace's database, as the runner has it.
//!
//! The server has a supervisor of its own (`tilee_workspace::database`), which makes the database when something needs it
//! for the first time. The runner says when that is, reads in it what the hub asks for, ends the sessions of whoever has
//! ended, and has the assistant write only in the tables that the person opened to it ([`Tables`]).

mod assistant;
mod query;
mod values;

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tilee_rules::triggers::{DbInfo, DbQuery};

use serde::Serialize;
use serde::de::{DeserializeOwned, IgnoredAny};
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::projects::Name;
use tilee_workspace::database::{Ask, Asked, Bound, Said, Sessions, State};
use tilee_workspace::refusal::{Refusal, Result};
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::UnixStream;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::sync::{Semaphore, oneshot, watch};
use tokio::time::timeout;

use crate::hub::{Hub, Id, Patience, Standing};
use crate::triggers::{Answer, Kinds};
use crate::users::{Slot, User};
pub use assistant::Tables;
use query::{Contents, Found};

/// How long the first start may take, or one after a crash with much to read again.
const MAKING: Duration = Duration::from_secs(5 * 60);
/// So long somebody waits for it at a start of the workspace who goes on without it.
const STARTING: Duration = Duration::from_secs(60);
const ENDING: Duration = Duration::from_secs(10);
/// The container has 30 seconds for its end.
const STOPPING: Duration = Duration::from_secs(20);
const CALL: Duration = Duration::from_secs(20);
/// For what the runner reads itself.
const LOOKING: Duration = Duration::from_secs(10);
/// The runner has at most 5 sessions. Whoever wants one more waits.
const SESSIONS: usize = 3;
/// Whoever waits for an answer does not wait long.
const ANSWERING: Patience = Patience { least: Duration::from_millis(500), most: Duration::from_millis(500), tries: 2 };

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Database(Arc<Inner>);

struct Inner {
    now: watch::Sender<Now>,
    /// Whether a tile says that it uses it.
    is_declared: watch::Sender<bool>,
    asks: UnboundedSender<Asking>,
    sessions: Semaphore,
    hub: Hub,
    log: Log,
}

/// How it is.
#[derive(Clone)]
pub struct Now {
    pub state: State,
    /// Why, for a person.
    pub message: String,
    /// One that is being made, or that could not be, is not there.
    pub is_there: bool,
    /// How often somebody ended who may have changed what its tables are.
    edited: u64,
}

/// Something to ask the supervisor, and where the answer goes.
type Asking = (Ask, oneshot::Sender<Result<Value>>);

/// Why the hub gets no answer to its question: its word for that, and a sentence.
#[derive(Debug, PartialEq, Serialize)]
struct Failed {
    code: &'static str,
    message: String,
}

fn failed(code: &'static str, message: impl Into<String>) -> Failed {
    Failed { code, message: message.into() }
}

impl Database {
    /// `supervisor` is the way to it, which the start of the container handed over. Without one there is no database.
    pub fn open(supervisor: Option<UnixStream>, hub: Hub, log: Log) -> Self {
        let now = match supervisor {
            Some(_) => Now { state: State::Starting, message: "the database is starting".to_owned(), is_there: true, edited: 0 },
            None => Now { state: State::Failed, message: "this workspace has no database".to_owned(), is_there: false, edited: 0 },
        };
        let (asks, asked) = unbounded_channel();
        let this = Self(Arc::new(Inner { now: watch::Sender::new(now), is_declared: watch::Sender::new(false), asks, sessions: Semaphore::new(SESSIONS), hub, log }));
        if let Some(supervisor) = supervisor {
            tokio::spawn(this.clone().hear(supervisor, asked));
        }
        this
    }

    pub fn now(&self) -> Now {
        self.0.now.borrow().clone()
    }

    /// Hears of every change of [`Database::now`].
    pub fn changes(&self) -> watch::Receiver<Now> {
        self.0.now.subscribe()
    }

    /// What the hub asks of it.
    pub fn answer(&self, kinds: &mut Kinds) {
        const PATH: &str = "/api/workspace/db-answers";
        let this = self.clone();
        kinds.add_answering(move |id, query| {
            let this = this.clone();
            async move { this.tell(PATH, id, this.find(query).await).await }
        });
        let this = self.clone();
        kinds.add_answering(move |id, DbInfo {}| {
            let this = this.clone();
            async move { this.tell(PATH, id, this.contents().await).await }
        });
    }

    /// Makes it as soon as a tile says that it uses it, for as long as this is held. The hub has to have the workspace
    /// then: nothing is made for an account that it does not take.
    pub async fn keep(self) -> Infallible {
        let Inner { now, is_declared, hub, log, .. } = &*self.0;
        let (mut now, mut is_declared, mut standing) = (now.subscribe(), is_declared.subscribe(), hub.standing());
        loop {
            let is_wanted = *is_declared.borrow_and_update() && *standing.borrow_and_update() == Standing::OnLine;
            if is_wanted
                && now.borrow_and_update().state == State::Absent
                && let Err(why) = self.ensure().await
            {
                log.warn("db.not-made", &[("reason", &why)]);
            }
            tokio::select! {
                _ = now.changed() => {}
                _ = is_declared.changed() => {}
                _ = standing.changed() => {}
            }
        }
    }

    /// Whether a tile says that it uses it.
    pub fn is_declared(&self, is_declared: bool) {
        self.0.is_declared.send_replace(is_declared);
    }

    /// Something needs it: it is made when there is none yet, and ready after this, or it says why not.
    pub async fn ensure(&self) -> Result<(), String> {
        if self.now().state == State::Ready {
            return Ok(());
        }
        if *self.0.hub.standing().borrow() == Standing::Refused {
            return Err("the hub does not take this workspace now, so its database is not made".to_owned());
        }
        self.ask::<IgnoredAny>(Ask::Ensure, MAKING).await.map(drop).map_err(|refusal| refusal.message)
    }

    /// Makes the schema of a project, or puts it right, whatever a restore has brought back.
    pub async fn make_schema(&self, project: &Name) -> Result<(), String> {
        self.ensure().await?;
        self.ask::<IgnoredAny>(Ask::Schema(project.to_string()), CALL).await.map(drop).map_err(|refusal| refusal.message)
    }

    /// Has the users of a project's slot find the tables of this project, or none. The database keeps that.
    pub async fn bind(&self, slot: Slot, project: Option<&Name>) {
        if self.now().state != State::Ready {
            return;
        }
        let log = &self.0.log;
        let name = project.map_or("", |name| name);
        match self.ask::<Bound>(Ask::Bind { slot: slot.number(), schema: project.map(ToString::to_string) }, CALL).await {
            Ok(Bound { bound: false, reason, .. }) if project.is_some() => {
                log.warn("db.slot-unbound", &[("slot", &slot), ("schema", &name), ("reason", &reason.unwrap_or_default())]);
            }
            Ok(_) => {}
            Err(why) => log.warn("db.slot-failed", &[("slot", &slot), ("schema", &name), ("reason", &why)]),
        }
    }

    /// Waits until it is there or known not to be, though not for long.
    pub async fn settled(&self) {
        let _ = timeout(STARTING, self.changes().wait_for(|now| now.state != State::Starting)).await;
    }

    /// Ends every session of a user, all of whose programs have ended. It holds nobody up for long, and the supervisor
    /// ends what goes on for too long anyway.
    pub async fn end_sessions(&self, user: User) {
        if self.now().state != State::Ready {
            return;
        }
        let (user_name, log) = (user.name(), &self.0.log);
        match self.ask(Ask::End(user_name.to_owned()), ENDING).await {
            Ok(Sessions { ended: 0, left: 0 }) => {}
            Ok(Sessions { ended, left: 0 }) => log.warn("db.sessions-ended", &[("user", &user_name), ("sessions", &ended)]),
            Ok(Sessions { left, .. }) => log.error("db.sessions-not-ended", &[("user", &user_name), ("left", &left)]),
            Err(why) => log.error("db.sessions-not-ended", &[("user", &user_name), ("reason", &why)]),
        }
        if matches!(user, User::Work | User::Script | User::Job | User::Project(_)) {
            self.0.now.send_modify(|now| now.edited += 1);
        }
    }

    /// Its size in bytes, or nothing while it cannot be known.
    pub async fn size(&self) -> Option<u64> {
        let Now { state, is_there, .. } = self.now();
        if !is_there {
            return Some(0);
        }
        if state != State::Ready {
            return None;
        }
        let size = self.reads(LOOKING, query::size).await;
        size.inspect_err(|why| self.0.log.warn("db.size-failed", &[("error", &why.message)])).ok()
    }

    /// Waits until the server has ended by itself, and says why. Only a new start of the workspace brings it back.
    pub async fn ended(&self) -> String {
        let mut changes = self.changes();
        let ended = changes.wait_for(|now| now.state == State::Ended).await.map(|now| now.message.clone());
        ended.unwrap_or_default()
    }

    /// Has the server write everything down and end, before the container does.
    pub async fn stop(&self) {
        if matches!(self.now().state, State::Ready | State::Absent)
            && let Err(why) = self.ask::<IgnoredAny>(Ask::Stop, STOPPING).await
        {
            self.0.log.warn("db.stop-failed", &[("error", &why)]);
        }
    }

    async fn find(&self, query: DbQuery) -> Result<Found, Failed> {
        self.is_ready()?;
        // Without a database the query is one of a tile that has nothing in it yet.
        if !self.now().is_there {
            return Ok(Found::default());
        }
        self.reads(query::within(&query), move |end| query::run(&query, end)).await
    }

    async fn contents(&self) -> Result<Contents, Failed> {
        self.is_ready()?;
        if !self.now().is_there {
            return Ok(Contents::none());
        }
        self.reads(LOOKING, query::contents).await
    }

    /// Whether it can be asked, or known to be empty.
    fn is_ready(&self) -> Result<(), Failed> {
        let Now { state, message, .. } = self.now();
        match state {
            State::Ready | State::Absent => Ok(()),
            State::Starting => Err(failed("unavailable", "The database is starting; ask again in a moment.")),
            State::Failed | State::Ended => Err(failed("unavailable", format!("The workspace's database is not available: {message}"))),
        }
    }

    /// Reads in a session of the runner's, which is over at the moment that `read` gets.
    async fn reads<T: Send + 'static>(&self, within: Duration, read: impl FnOnce(Instant) -> Result<T, Failed> + Send + 'static) -> Result<T, Failed> {
        let _one = self.0.sessions.acquire().await;
        let read = tokio::task::spawn_blocking(move || read(Instant::now() + within)).await;
        read.unwrap_or_else(|error| Err(failed("unavailable", error.to_string())))
    }

    /// Tells the hub what it asked for, or why it cannot have it.
    async fn tell(&self, path: &str, id: Id, said: Result<impl Serialize, Failed>) -> Answer {
        let Inner { hub, log, .. } = &*self.0;
        let (body, answer) = match said {
            Ok(said) => (serde_json::to_value(said).unwrap_or_default(), Answer::yes()),
            Err(failed) => (json!({ "error": failed }), Answer::failed(failed.code.to_owned())),
        };
        let path = format!("{path}/{id}");
        if let Err(failure) = ANSWERING.with(|| hub.post(&path, &body), |_, _| {}).await {
            log.warn("db.answer-failed", &[("id", &id), ("error", &failure)]);
        }
        answer
    }

    async fn ask<T: DeserializeOwned>(&self, ask: Ask, within: Duration) -> Result<T> {
        let (answer, answered) = oneshot::channel();
        let _ = self.0.asks.send((ask, answer));
        let answer = match timeout(within, answered).await {
            Ok(Ok(answer)) => answer?,
            // There is no supervisor, or none any more.
            Ok(Err(_)) => return Err(Refusal::new("ESRCH", self.now().message)),
            Err(_) => return Err(Refusal::new("ETIMEDOUT", "no answer from the database supervisor")),
        };
        T::deserialize(answer).map_err(|error| Refusal::new("EPROTO", format!("the database supervisor answered what the runner cannot read ({error})")))
    }

    /// Passes on what is asked and what is said, for as long as the supervisor is there.
    async fn hear(self, supervisor: UnixStream, mut asked: UnboundedReceiver<Asking>) {
        let (says, mut tell) = supervisor.into_split();
        let mut says = BufReader::new(says).lines();
        let (mut waiting, mut next) = (HashMap::new(), 0);
        loop {
            tokio::select! {
                line = says.next_line() => match line.map(|line| line.map(|line| serde_json::from_str(&line))) {
                    Ok(Some(Ok(Said::Answer { id, answer }))) => {
                        let asked: Option<oneshot::Sender<_>> = waiting.remove(&id);
                        // Whoever asked may have given up.
                        let _ = asked.map(|asked| asked.send(answer));
                    }
                    Ok(Some(Ok(Said::Now { state, message }))) => self.is(state, message),
                    Ok(Some(Err(error))) => self.0.log.warn("db.not-understood", &[("error", &error)]),
                    Ok(None) | Err(_) => break,
                },
                Some((ask, answer)) = asked.recv() => {
                    next += 1;
                    waiting.insert(next, answer);
                    let mut line = serde_json::to_vec(&Asked { id: next, ask }).unwrap_or_default();
                    line.push(b'\n');
                    // When it is gone, there is nothing more to read either.
                    let _ = tell.write_all(&line).await;
                }
            }
        }
        match self.now().state {
            State::Ready => self.is(State::Ended, "the database server ended".to_owned()),
            State::Absent | State::Starting => self.is(State::Failed, "the database could not be started (its supervisor ended); the log above says why".to_owned()),
            State::Failed | State::Ended => {}
        }
    }

    /// Its supervisor says that it is so now.
    fn is(&self, state: State, message: String) {
        let message = if message.is_empty() && state != State::Ready { format!("the database is {}", state.name()) } else { message };
        match state {
            State::Ready => self.0.log.info("db.ready", &[]),
            State::Absent => self.0.log.info("db.absent", &[]),
            State::Failed => {
                self.0.log.error("db.unavailable", &[("reason", &message), ("effect", &"the workspace runs without its database; widget queries answer \"unavailable\"")]);
            }
            State::Starting | State::Ended => {}
        }
        self.0.now.send_modify(|now| {
            now.is_there = state == State::Ready || (now.is_there && state != State::Absent);
            (now.state, now.message) = (state, message);
        });
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// None, as on a developer's machine.
    pub fn none(hub: &Hub) -> Database {
        Database::open(None, hub.clone(), Log::new(Box::new(drop)))
    }
}
