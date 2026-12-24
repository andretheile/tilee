//! The board's own assistant, to which an app can hand something that it cannot do itself.
//!
//! What an app sends goes into the conversation about the whole board, with the app's name on it. It is kept with a key in
//! which the person's yes to the app is, so that no app reads what another one asked.
//!
//! A call is held for less than a minute in all: what stands between an app's maker and this server often cuts off what is
//! silent for longer.

use std::pin::Pin;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_kit::secrets::random;
use tilee_kit::{Answer, RunKind};
use tilee_rules::text;
use tilee_storage::WorkspaceMode;
use tokio::time::{Instant, timeout_at};

use super::schema::object;
use super::text::{answer, shorter};
use super::{Call, Does, Done, NotDone, Told, Tool, runs};
use crate::store::Store;

const LONGEST_CALL: Duration = Duration::from_secs(55);
const WAITS: u64 = 45;
const LONGEST_NOTE: usize = 2000;
/// So many calls of one person's apps wait at once. One more is told at once how it stands.
const MOST_WAIT: usize = 4;
/// So many messages a person's apps send in an hour.
pub(crate) const MOST_ASKED: usize = 20;

/// An answer that comes later.
pub type Later<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;

/// What the apps need of the chat, which is built at the same time.
pub trait Assistant: Send + Sync {
    /// What goes on in the account's workspace right now.
    fn at_work(&self, account: &str) -> Later<Vec<RunKind>>;

    /// Has the assistant do what an app asks, and gives the run that does it. `None` when nothing is left to do for a run.
    fn takes(&self, account: &str, asked: Asked) -> Later<Option<String>>;

    /// How a run stands.
    fn report(&self, account: &str, run: &str) -> Later<Option<Report>>;

    /// Comes when a run is over.
    fn over(&self, account: &str, run: &str) -> Later<()>;
}

/// What an app asks of the assistant.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asked {
    pub text: String,
    /// The same key is taken once, and the run it was given is given again.
    pub key: String,
    /// The app, as the person knows it.
    pub app: String,
    /// How long it may wait for a workspace that is asleep.
    pub waits: Duration,
}

/// How a run stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub status: Status,
    /// The key of the message that asked for it.
    pub key: Option<String>,
    pub answer: Option<String>,
    pub failure: Option<String>,
    /// What it suggests to have built.
    pub suggestion: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl Status {
    fn is_over(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }
}

pub(super) fn tools() -> [Tool; 2] {
    let wait = || json!({ "type": "integer", "minimum": 0, "maximum": LONGEST_CALL.as_secs(), "description": "seconds to wait for the answer, at most 55 (default 45)" });
    [
        Tool {
            name: "ask_assistant",
            title: "Ask the board's assistant",
            about: "Hands a request to the person's own assistant on their board, which can reach more of the board than these tools (files, its database, the web as the person set it). It takes \
                    seconds to minutes: this waits up to wait_seconds, and get_assistant_reply reads the answer later. A key makes a retry safe: the same key returns the same run.",
            right: "board:assistant",
            does: Does::HandsOn,
            takes: object(
                &["message"],
                [
                    ("message", json!({ "type": "string", "minLength": 1, "maxLength": 8000, "description": "the request, in the person's words" })),
                    (
                        "key",
                        json!({ "type": "string", "pattern": "^[A-Za-z0-9_-]{8,40}$", "description": "8 to 40 letters, digits, \"-\" and \"_\": the same key again returns the same run" }),
                    ),
                    ("wait_seconds", wait()),
                ],
            ),
            run: runs(ask),
        },
        Tool {
            name: "get_assistant_reply",
            title: "Get the assistant's answer",
            about: "The status of a request ask_assistant handed to the board's assistant, and once it has ended its answer; waits up to wait_seconds for the end.",
            right: "board:assistant",
            does: Does::Reads,
            takes: object(
                &["run"],
                [("run", json!({ "type": "string", "pattern": "^run_[A-Za-z0-9_-]{8,64}$", "description": "the run ask_assistant returned" })), ("wait_seconds", wait())],
            ),
            run: runs(reply),
        },
    ]
}

impl Call {
    /// What the key of every message begins with that comes through this yes of the person.
    fn key(&self) -> String {
        let grant = &self.access.grant;
        format!("mcp-{}-", &grant[grant.len().saturating_sub(8)..])
    }

    async fn still(&self) -> Result<(), NotDone> {
        let token = self.access.token.clone();
        let holds = self.apps.kit.look_at_all(move |everyone| Store::of(everyone).holds(&token)).await?;
        if holds { Ok(()) } else { Err(NotDone::new("invalid_token", "this app's access has ended")) }
    }
}

#[derive(Deserialize)]
struct Ask {
    message: String,
    key: Option<String>,
    wait_seconds: Option<u64>,
}

async fn ask(call: Call, Ask { message, key, wait_seconds }: Ask) -> Done {
    let begun = Instant::now();
    let left = || LONGEST_CALL.saturating_sub(begun.elapsed());
    let waits = Duration::from_secs(wait_seconds.unwrap_or(WAITS));
    call.no_page_at_work().await?;
    let text = text::trim(&message);
    if text.is_empty() {
        return Err(NotDone::new("empty_message", "the message is empty"));
    }
    if text.starts_with('/') {
        return Err(NotDone::new("commands_on_board_only", "a message that starts with \"/\" is a command of the board, which the person gives on the board itself"));
    }
    let (apps, account) = (&call.apps, call.account());
    let is_given = key.is_some();
    let key = call.key() + &key.unwrap_or_else(random::<12>);
    if is_given {
        #[derive(Deserialize)]
        struct Run {
            id: String,
        }
        let key = key.clone();
        let taken = apps.kit.look(account, move |own| Ok(own.taken(&key)?.and_then(|taken| taken.run).map(|run| run.read::<Run>()).transpose()?)).await?;
        if let Some(Run { id }) = taken {
            return told(&call, &id, waits.min(left())).await;
        }
    }
    let of = account.to_owned();
    let mode = apps.kit.look_at_all(move |everyone| Ok(everyone.account(&of)?.map(|account| account.workspace_mode))).await?;
    if mode == Some(WorkspaceMode::Hub) {
        return Err(NotDone::new("no_workspace", "this board has no workspace of its own, so no assistant answers there; its data and Today still work"));
    }
    if !apps.assistant.at_work(account).await?.is_empty() {
        let busy = "one of the board's own runs is going right now; while it runs an app cannot message the assistant. Try again when it has finished";
        return Err(NotDone::new("assistant_busy", busy));
    }
    call.still().await?;
    if apps.asked.take(account.into(), apps.kit.clock.now()).is_err() {
        return Err(NotDone::new("too_many_messages", format!("apps may send the assistant at most {MOST_ASKED} messages an hour; try again later")));
    }
    let asked = Asked { text: text.to_owned(), key, app: call.access.app_name.clone(), waits: left() };
    match apps.assistant.takes(account, asked).await? {
        Some(run) => told(&call, &run, waits.min(left())).await,
        None => Err(NotDone::new("not_sent", "the board took this message as a command of its own; nothing went to the assistant")),
    }
}

#[derive(Deserialize)]
struct Reply {
    run: String,
    wait_seconds: Option<u64>,
}

async fn reply(call: Call, Reply { run, wait_seconds }: Reply) -> Done {
    call.no_page_at_work().await?;
    told(&call, &run, Duration::from_secs(wait_seconds.unwrap_or(WAITS))).await
}

/// How a run stands, after waiting for its end for so long.
async fn told(call: &Call, run: &str, waits: Duration) -> Done {
    let (assistant, account) = (&call.apps.assistant, call.account());
    let until = Instant::now() + waits;
    // It may end while it is asked how it stands.
    let over = assistant.over(account, run);
    let its_own = async || {
        let report = assistant.report(account, run).await?;
        let is_its = |report: &Report| report.key.as_ref().is_some_and(|key| key.starts_with(&call.key()));
        report.filter(is_its).ok_or_else(|| NotDone::new("unknown_run", "there is no run of a message this app sent with this id"))
    };
    let mut report = its_own().await?;
    if !report.status.is_over()
        && !waits.is_zero()
        && let Some(_waiting) = call.apps.waiting.open(account.into(), MOST_WAIT)
        && timeout_at(until, over).await.is_ok()
    {
        report = its_own().await?;
    }
    // The person may have taken it away meanwhile, and then this is no longer for the app.
    call.still().await?;
    let mut says = json!({ "run": run, "status": report.status });
    if report.status.is_over() {
        let more = [
            ("answer", report.answer.map(|text| answer(&text))),
            ("failure", report.failure.map(|text| shorter(&text, LONGEST_NOTE))),
            ("build_suggestion", report.suggestion.map(|text| shorter(&text, LONGEST_NOTE))),
        ];
        for (name, text) in more {
            if let Some(text) = text {
                says[name] = text.into();
            }
        }
    }
    Ok(Told::of_board(says))
}
