//! What a tile asks the database of its owner's workspace.
//!
//! A query stands in the tile's `widget.json`, and whoever sees the tile may have it answered: the owner, those it is shared
//! with, and strangers on a page or with a link. So the workspace is asked no more often than it has to be:
//!
//! - An answer is given again for some seconds ([`fresh`]), and the same question that is on its way is asked once.
//! - Few statements run at once in a workspace, and visitors never take all of these [`turns`].
//! - Everybody has a number of questions a minute, the owner one that nobody else can use up.
//!
//! The last answer to each question is kept. While the workspace gives none, that one is given, and says that it is old. A
//! workspace that sleeps is woken only for a question that was never answered.
//!
//! When such a workspace answered tells when its owner had their board open. So visitors get the answer that is kept as long
//! as it is not older than a quarter of an hour, whether the workspace is awake or not, and are not told more exactly from
//! when an answer is.

mod answer;
mod fresh;
mod parameters;
mod routes;
mod turns;

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use futures_util::FutureExt as _;
use futures_util::future::Shared;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;
use tilee_boards::{Boards, Stored, TileId, Written};
use tilee_disk::sha256;
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::{Answer, Deleted, Kit, Refusal};
use tilee_rules::json::stringify;
use tilee_storage::tiles::{self, Asker as KeptFor, Kind, NewAnswer};
use tilee_storage::{Time, WorkspaceMode};
use tilee_workspaces::{Trigger, Unanswered, Why, Workspaces};
use tokio::sync::oneshot;
use tokio::time::Instant;

use crate::reply::Reply;
use crate::secrets::Secrets;
use crate::usage::{OtherDatabase, Usage};
use answer::{Contents, Failed, Given, ROWS};
use fresh::Fresh;
use turns::{Lane, Turns};

pub(crate) use routes::routes;

pub(crate) struct Queries {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    secrets: Arc<Secrets>,
    turns: Turns,
    fresh: Fresh,
    asking: Mutex<HashMap<Asking, Shared<oneshot::Receiver<Outcome>>>>,
    limits: Limits,
    /// How long a question waits for its answer.
    waits: Duration,
}

/// The account, the question, and in which lane it waits: a visitor's never holds up the owner's.
type Asking = (Arc<str>, Arc<str>, Lane);
type Outcome = Result<Given, Failure>;

/// Who asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asker {
    Owner,
    /// Somebody who is signed in, and with whom the tile is shared.
    Shared,
    /// Whoever comes to a page, or has a link.
    Stranger,
}

impl Asker {
    fn lane(self) -> Lane {
        if self == Self::Owner { Lane::Owner } else { Lane::Visitors }
    }
}

/// One question, whose values are right for the query.
struct Question {
    tile: TileId,
    query: String,
    sql: String,
    values: Vec<Value>,
    asker: Asker,
}

/// How many questions a minute reach a workspace, or the hub on their way there.
struct Limits {
    owner: Rate<Arc<str>>,
    /// Of all visitors of a tile, by its account and name.
    tile: Rate<String>,
    /// Of all visitors of an account's tiles.
    shared: Rate<Arc<str>>,
    strangers: Rate<Arc<str>>,
    /// How often an owner looks into the database.
    looks: Rate<Arc<str>>,
}

/// What a runner may use for one query.
#[derive(Serialize)]
struct Allowed {
    ms: u128,
    rows: usize,
    bytes: usize,
}

const RUNS: Duration = Duration::from_secs(5);
/// Over all, with the wait for a turn.
const ANSWERED: Duration = Duration::from_secs(10);
/// A quarter of an hour, in milliseconds.
const QUARTER: i64 = 15 * 60 * 1000;

/// Why there is no answer.
#[derive(Clone, Debug)]
enum Failure {
    TooOften,
    Busy,
    Offline,
    NoAnswer,
    Unreadable,
    Database(Failed),
}

impl Failure {
    /// The workspace gives no answer now, and may later. The others are what it answers.
    fn passes(&self) -> bool {
        !matches!(self, Self::Database(Failed::SqlError { .. } | Failed::Timeout | Failed::TooLarge))
    }

    fn for_owner(self) -> Refusal {
        use StatusCode as S;
        let (status, code, message) = match self {
            Self::TooOften => return Self::too_many("this widget asked its workspace too often; try again in a minute"),
            Self::Busy => return Self::too_many("the workspace is busy with other queries; try again in a moment"),
            Self::Offline => (S::SERVICE_UNAVAILABLE, "workspace_offline", "the workspace is not connected"),
            Self::NoAnswer => (S::GATEWAY_TIMEOUT, "no_answer", "the workspace did not answer in time"),
            Self::Unreadable => (S::BAD_GATEWAY, "bad_answer", "the workspace answered in a way the board does not take"),
            Self::Database(Failed::Timeout) => (S::GATEWAY_TIMEOUT, "timeout", "the query took longer than 5 seconds"),
            Self::Database(Failed::TooLarge) => (S::PAYLOAD_TOO_LARGE, "too_large", "the answer is larger than 1 MB; ask for fewer columns or rows"),
            Self::Database(Failed::Unavailable) => (S::SERVICE_UNAVAILABLE, "unavailable", "the workspace's database is not available right now"),
            Self::Database(Failed::SqlError { message }) => {
                return Refusal::invalid("sql_error", if message.is_empty() { "the database refused the query".to_owned() } else { message });
            }
        };
        Refusal::new(status, code, message)
    }

    /// What the database says of a query is its owner's business.
    fn for_visitor(self) -> Refusal {
        match self {
            Self::Database(Failed::SqlError { .. }) => Refusal::new(StatusCode::BAD_GATEWAY, "query_failed", "this widget's query failed; its owner can see why"),
            other => other.for_owner(),
        }
    }

    fn too_many(message: &'static str) -> Refusal {
        Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_queries", message).retry_after(Wait(Duration::from_secs(5)))
    }
}

/// Why tiles have no database.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
enum Without {
    /// The board is kept on the hub.
    #[serde(rename = "no_workspace")]
    Workspace,
    /// Its scripts and agents run as one user, so a tile's query could do whatever an agent can.
    #[serde(rename = "not_protected")]
    Protection,
    /// Its runner is too old.
    #[serde(rename = "no_database")]
    Runner,
}

impl Queries {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards, secrets: &Arc<Secrets>) -> Arc<Self> {
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            secrets: Arc::clone(secrets),
            turns: Turns::default(),
            fresh: Fresh::default(),
            asking: Mutex::default(),
            limits: Limits::new(),
            waits: kit.tuning.wait("query", ANSWERED),
        });
        let forgets = |this: &Arc<Self>| {
            let this = Arc::downgrade(this);
            move |account: &str| {
                if let Some(this) = this.upgrade() {
                    this.fresh.forget(account);
                }
            }
        };
        // A script that wrote a tile may have changed the database before.
        let forget = forgets(&this);
        kit.on(move |Written { tile, kind, .. }: &Written| {
            if matches!(kind, Kind::Script | Kind::Builder | Kind::Assistant | Kind::Routine) {
                forget(&tile.owner);
            }
        });
        let stores = Arc::downgrade(&this);
        kit.on(move |stored: &Stored| {
            if let Some(this) = stores.upgrade() {
                this.other_queries(stored);
            }
        });
        let forget = forgets(&this);
        kit.on(move |OtherDatabase { account }: &OtherDatabase| forget(account));
        let forget = forgets(&this);
        kit.on(move |Deleted { account }: &Deleted| forget(account));
        this
    }

    /// Another board is there: a query may read something else now, and of one that is on neither view any more no answer
    /// is kept.
    fn other_queries(self: Arc<Self>, stored: &Stored) {
        self.fresh.forget(&stored.account);
        let there: Vec<_> = [&stored.now, &stored.other]
            .into_iter()
            .flat_map(|board| &board.tiles)
            .flat_map(|(tile, found)| {
                found.manifest.queries.iter().map(|(query, found)| tiles::Query { tile: tile.to_string(), query: query.clone(), sql_hash: sql_hash(&found.sql) })
            })
            .collect();
        let account = Arc::clone(&stored.account);
        let work = self.kit.work.clone();
        work.begin(async move {
            if let Err(error) = self.kit.change(&account, move |own| Ok(own.keep_answers_only(&there)?)).await {
                self.kit.log.warn("queries.not-forgotten", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }

    /// Whether the account's tiles have a database.
    async fn is_there(&self, account: &str) -> Answer<Result<(), Without>> {
        let of = account.to_owned();
        let on_hub = self.kit.look_at_all(move |everyone| Ok(everyone.account(&of)?.is_some_and(|account| account.workspace_mode == WorkspaceMode::Hub)));
        if on_hub.await? {
            return Ok(Err(Without::Workspace));
        }
        if !self.secrets.is_protected(account).await? {
            return Ok(Err(Without::Protection));
        }
        let reported = self.kit.look(account, |own| Ok(own.get::<Usage>("")?.is_some())).await?;
        Ok(if reported { Ok(()) } else { Err(Without::Runner) })
    }

    async fn ask(self: &Arc<Self>, question: Question) -> Outcome {
        // Another's workspace that sleeps at times.
        let is_told_less = question.asker != Asker::Owner && self.workspaces.may_sleep(&question.tile.owner);
        let outcome = self.finds(question, is_told_less).await;
        if is_told_less { outcome.map(Given::told_less) } else { outcome }
    }

    /// The answer from memory, from the workspace, or the last one. `kept_first`: the one that is kept will do if it is of
    /// the last quarter of an hour.
    async fn finds(self: &Arc<Self>, question: Question, kept_first: bool) -> Outcome {
        let (account, now) = (Arc::clone(&question.tile.owner), self.kit.clock.now());
        let key: Arc<str> = question.key().into();
        if let Some(given) = self.fresh.get(&account, &key, now) {
            return Ok(given);
        }
        if kept_first && let Some(last) = self.last(&question, &key).await.filter(|last| (0..QUARTER).contains(&(now.0 - last.as_of.0))) {
            return Ok(last);
        }
        let asking = (account, key, question.asker.lane());
        let (answer, begins) = match self.asking().entry(asking.clone()) {
            Entry::Occupied(asked) => (asked.get().clone(), None),
            Entry::Vacant(first) => {
                let (done, answer) = oneshot::channel();
                (first.insert(answer.shared()).clone(), Some(done))
            }
        };
        if let Some(done) = begins {
            self.begin(asking, question, done);
        }
        // The hub ends, or the work broke off.
        answer.await.unwrap_or(Err(Failure::NoAnswer))
    }

    /// Asks beside the request that wants it: whoever gives up does not end it for the others who wait, nor give its turn
    /// away while the statement still runs.
    fn begin(self: &Arc<Self>, asking: Asking, question: Question, done: oneshot::Sender<Outcome>) {
        let over = Over { queries: Arc::clone(self), asking };
        self.kit.work.begin(async move {
            let (_, key, _) = &over.asking;
            let outcome = match over.queries.asks_workspace(&question, key).await {
                Err(failure) if failure.passes() => over.queries.last(&question, key).await.ok_or(failure),
                outcome => outcome,
            };
            drop(over);
            let _ = done.send(outcome);
        });
    }

    async fn asks_workspace(&self, question: &Question, key: &Arc<str>) -> Outcome {
        let account = &question.tile.owner;
        self.limits.count(question, self.kit.clock.now()).map_err(|_| Failure::TooOften)?;
        if !self.workspaces.is_there(account) {
            if let Some(last) = self.last(question, key).await {
                return Ok(last);
            }
            let why = if question.asker == Asker::Owner { Why::Query } else { Why::Viewer };
            if !self.workspaces.wake(account, why).await {
                return Err(Failure::Offline);
            }
        }
        let until = Instant::now() + self.waits;
        let turn = self.turns.take(account, question.asker.lane()).await.ok_or(Failure::Busy)?;
        let allowed = Allowed { ms: RUNS.as_millis(), rows: ROWS, bytes: 1024 * 1024 };
        let trigger = Trigger::new("db-query").with("sql", &question.sql).with("params", &question.values).with("limits", allowed);
        let reply = self.workspaces.ask_for::<Reply<_, _>>(account, trigger.only_asks().within(until - Instant::now())).await;
        drop(turn);
        let rows = match reply {
            Ok(Reply(rows)) => Arc::new(rows.map_err(Failure::Database)?),
            Err(Unanswered::Away) => return Err(Failure::Offline),
            Err(Unanswered::TooSlow) => return Err(Failure::NoAnswer),
            Err(Unanswered::Unreadable) => return Err(Failure::Unreadable),
            Err(Unanswered::TooLarge) => return Err(Failure::Database(Failed::TooLarge)),
        };
        let given = Given { rows, as_of: self.kit.clock.now(), stale: Some(false) };
        self.fresh.put(account, key, &given);
        self.keep(question, key, &given).await;
        Ok(given)
    }

    /// Keeps the answer. Whoever asked gets it in any case.
    async fn keep(&self, question: &Question, key: &Arc<str>, given: &Given) {
        let Question { tile, query, asker, .. } = question;
        let new = NewAnswer {
            tile: tile.name.to_string(),
            query: query.clone(),
            asker: if *asker == Asker::Owner { KeptFor::Owner } else { KeptFor::Visitor },
            key: key.to_string(),
            sql_hash: sql_hash(&question.sql),
            as_of: given.as_of,
        };
        let rows = Arc::clone(&given.rows);
        let keeps = self.kit.change(&tile.owner, move |own| {
            let answer = serde_json::to_string(&*rows).map_err(Refusal::broken)?;
            Ok(own.keep_answer(&new, &answer)?)
        });
        if let Err(error) = keeps.await {
            self.kit.log.warn("queries.not-kept", &[("account", &format_args!("@{}", tile.owner)), ("error", &error)]);
        }
    }

    /// The last answer to this question, if one is kept.
    async fn last(&self, question: &Question, key: &Arc<str>) -> Option<Given> {
        let (tile, query, key, hash) = (question.tile.name.clone(), question.query.clone(), Arc::clone(key), sql_hash(&question.sql));
        let kept = self.kit.look(&question.tile.owner, move |own| Ok(own.last_answer(&tile, &query, &key, &hash)?)).await;
        let (kept, answer) = kept.ok()??;
        Some(Given { rows: Arc::new(serde_json::from_str(&answer?).ok()?), as_of: kept.as_of, stale: Some(true) })
    }

    /// Looks what is in the database, for its owner.
    async fn contents(&self, account: &Arc<str>) -> Result<Contents, Failure> {
        if !self.workspaces.wake(account, Why::Database).await {
            return Err(Failure::Offline);
        }
        let _turn = self.turns.take(account, Lane::Owner).await.ok_or(Failure::Busy)?;
        match self.workspaces.ask_for::<Reply<_, _>>(account, Trigger::new("db-info").only_asks().within(self.waits)).await {
            Ok(Reply(contents)) => contents.map_err(Failure::Database),
            Err(Unanswered::Away) => Err(Failure::Offline),
            Err(Unanswered::TooSlow) => Err(Failure::NoAnswer),
            Err(Unanswered::Unreadable | Unanswered::TooLarge) => Err(Failure::Unreadable),
        }
    }

    fn asking(&self) -> MutexGuard<'_, HashMap<Asking, Shared<oneshot::Receiver<Outcome>>>> {
        self.asking.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// When this is dropped, the question is on its way no longer, however that ended.
struct Over {
    queries: Arc<Queries>,
    asking: Asking,
}

impl Drop for Over {
    fn drop(&mut self) {
        self.queries.asking().remove(&self.asking);
    }
}

impl Question {
    /// Names it among the answers that are kept: the query's text, and the values.
    fn key(&self) -> String {
        hash(&format!("{}\n{}", sql_hash(&self.sql), stringify(&self.values.clone().into())))
    }
}

/// Names a query's text among them. Both names are those of the answers that are kept already.
fn sql_hash(sql: &str) -> String {
    hash(&format!("sql\n{sql}"))
}

fn hash(text: &str) -> String {
    let mut hash = sha256(text.as_bytes());
    hash.truncate(32);
    hash
}

impl Limits {
    fn new() -> Self {
        let a_minute = Duration::from_secs(60);
        Self {
            owner: Rate::new(300, a_minute).forgetting(),
            tile: Rate::new(60, a_minute).forgetting(),
            shared: Rate::new(200, a_minute).forgetting(),
            strangers: Rate::new(200, a_minute).forgetting(),
            looks: Rate::new(20, a_minute).forgetting(),
        }
    }

    fn count(&self, question: &Question, now: Time) -> Result<(), Wait> {
        let owner = || Arc::clone(&question.tile.owner);
        let everybodys = match question.asker {
            Asker::Owner => return self.owner.take(owner(), now),
            Asker::Shared => &self.shared,
            Asker::Stranger => &self.strangers,
        };
        self.tile.take(format!("{}/{}", question.tile.owner, question.tile.name), now)?;
        everybodys.take(owner(), now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tilee_rules::names::TileName;

    #[test]
    fn strangers_use_up_nothing_of_the_others() {
        let (limits, now) = (Limits::new(), "2026-12-24T08:00:00.000Z".parse().unwrap());
        let asks = |asker, tile: &str| {
            let tile = TileId { owner: "anna".into(), name: TileName::try_from(tile).unwrap() };
            limits.count(&Question { tile, query: String::new(), sql: String::new(), values: Vec::new(), asker }, now).is_ok()
        };
        let often = |asker, tile, most| (0..most).filter(|_| asks(asker, tile)).count();
        assert_eq!(often(Asker::Stranger, "runs", 100), 60, "of one tile");
        assert_eq!(["one", "two", "three", "four"].map(|tile| often(Asker::Stranger, tile, 50)), [50, 50, 40, 0], "of all tiles");
        assert_eq!(often(Asker::Shared, "four", 100), 60 - 50);
        assert_eq!(["five", "six", "seven", "eight"].map(|tile| often(Asker::Shared, tile, 60)), [60, 60, 60, 10]);
        assert_eq!(often(Asker::Owner, "runs", 400), 300);
    }
}
