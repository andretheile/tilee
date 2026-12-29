//! What an app can have done on a board: thirteen tools, which its language model chooses by what each says of itself.
//!
//! A tool uses the board as somebody outside does, by the hub's own routes ([`Call::ask`]). So all holds for an app that
//! holds there: who may do what, how much, and who is told. Around them go only reads that no route has for an app: which tiles
//! there are, and what the assistant did.
//!
//! An app may be the very one that an agent of the board uses: the agent's vendor signs in both with one account, and nothing
//! in a call tells whether it comes from the agent. So while a run goes, an app does only what that run may do itself, and
//! while one goes on a page account that the person manages, whose agents mostly have the person's own account, nothing at all.

pub(crate) mod assistant;
mod changes;
mod routines;
mod schema;
mod text;
mod tiles;
mod today;

use std::pin::Pin;
use std::sync::{Arc, LazyLock};

use axum::body::{Body, to_bytes};
use axum::http::{Method, Request, header};
use serde::de::{DeserializeOwned, IgnoredAny};
use serde_json::value::RawValue;
use serde_json::{Value, json};
use tilee_kit::{Answer, By, Caller, Inside, Refusal};
use tilee_rules::json as js;
use tower_service::Service as _;

use crate::Apps;
use crate::store::{Access, Store};

pub(crate) static ALL: LazyLock<Vec<Tool>> = LazyLock::new(|| tiles::tools().into_iter().chain(today::tools()).chain(routines::tools()).chain(assistant::tools()).collect());

pub(crate) struct Tool {
    pub name: &'static str,
    title: &'static str,
    about: &'static str,
    /// What the person has to have allowed.
    pub right: &'static str,
    does: Does,
    /// The schema of what it takes.
    takes: Value,
    run: Run,
}

/// What a tool does to the board, by which an app decides whether to ask its person first.
#[derive(Clone, Copy)]
enum Does {
    Reads,
    Adds,
    /// Doing it again changes nothing more.
    Sets,
    /// What was there is gone.
    Replaces,
    /// Somebody else does something with it, who may reach further.
    HandsOn,
}

type Done = Result<Told, NotDone>;
type Run = Box<dyn Fn(Call, Value) -> Pin<Box<dyn Future<Output = Done> + Send>> + Send + Sync>;

/// What a tool says.
struct Told {
    says: Value,
    /// There is something of the board in it, which others may have written.
    is_of_board: bool,
    has_failed: bool,
}

impl Told {
    fn of_board(says: Value) -> Self {
        Self { says, is_of_board: true, has_failed: false }
    }

    /// That something was done, in the hub's own words.
    fn done(says: Value) -> Self {
        Self { says, is_of_board: false, has_failed: false }
    }
}

/// Why a tool did not do it.
#[derive(Debug)]
enum NotDone {
    /// The app can do something about it, or its person.
    Refused {
        code: String,
        message: String,
        /// All that the board answered.
        answer: Value,
    },
    Broke(Refusal),
}

impl NotDone {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self::Refused { code: code.to_owned(), message: message.into(), answer: Value::Null }
    }
}

impl From<Refusal> for NotDone {
    fn from(refusal: Refusal) -> Self {
        if refusal.status().is_server_error() { Self::Broke(refusal) } else { Self::new(refusal.code(), format!("{refusal:#}")) }
    }
}

/// What a tool does with what it takes.
fn runs<T: DeserializeOwned, F: Future<Output = Done> + Send + 'static>(run: impl Fn(Call, T) -> F + Send + Sync + 'static) -> Run {
    Box::new(move |call, takes| match serde_json::from_value(takes) {
        Ok(takes) => Box::pin(run(call, takes)),
        Err(error) => Box::pin(std::future::ready(Err(NotDone::new("invalid_arguments", error.to_string())))),
    })
}

/// The same for one that takes nothing.
fn runs_alone<F: Future<Output = Done> + Send + 'static>(run: impl Fn(Call) -> F + Send + Sync + 'static) -> Run {
    runs(move |call, _: IgnoredAny| run(call))
}

impl Tool {
    /// As an app has it in its list.
    pub fn listed(&self) -> Value {
        let (reads, destroys, again, reaches_out) = match self.does {
            Does::Reads => (true, false, true, false),
            Does::Adds => (false, false, false, false),
            Does::Sets => (false, false, true, false),
            Does::Replaces => (false, true, true, false),
            Does::HandsOn => (false, true, false, true),
        };
        json!({
            "name": self.name,
            "title": self.title,
            "description": self.about,
            "inputSchema": self.takes,
            "annotations": { "title": self.title, "readOnlyHint": reads, "destructiveHint": destroys, "idempotentHint": again, "openWorldHint": reaches_out },
        })
    }

    /// Does it, and says what an app is told of that, also when it is not done.
    pub async fn call(&self, call: Call, takes: Option<&RawValue>) -> Answer<Value> {
        let told = match self.done(call, takes).await {
            Ok(told) if text::length(&told.says) > text::MOST => Err(NotDone::new("result_too_large", "the answer would be too large to send; ask for less")),
            told => told,
        };
        let (says, text, has_failed) = match told {
            Ok(Told { says, is_of_board, has_failed }) => {
                let text = if is_of_board { text::marked(&says) } else { says.to_string() };
                (says, text, has_failed)
            }
            Err(NotDone::Refused { code, message, .. }) => {
                let text = format!("{message} [{code}]");
                (json!({ "error": { "code": code, "message": message } }), text, true)
            }
            Err(NotDone::Broke(refusal)) => return Err(refusal),
        };
        let mut result = json!({ "content": [{ "type": "text", "text": text }], "structuredContent": says });
        if has_failed {
            result["isError"] = true.into();
        }
        Ok(result)
    }

    async fn done(&self, call: Call, takes: Option<&RawValue>) -> Done {
        let wrong = |what: String| NotDone::new("invalid_arguments", what);
        let takes = takes.map(|takes| js::parse(takes.get())).transpose().map_err(|error| wrong(error.to_string()))?;
        let takes = takes.filter(|takes| !takes.is_null()).unwrap_or_else(|| json!({}));
        schema::check(&self.takes, &takes).map_err(wrong)?;
        (self.run)(call, takes).await
    }
}

/// A tool at work for an app.
pub(crate) struct Call {
    pub apps: Arc<Apps>,
    pub access: Access,
}

const RUN_GOES: &str =
    "One of your board's own agent runs is going right now; while it runs, a connected app may only do what that run may, so this was not done. Try again when it has finished.";
const PAGE_AT_WORK: &str =
    "A page account you manage is working right now (a run or a \"Check\"); while it works, your connected apps pause, so this was not done. Try again when it has finished.";

impl Call {
    fn account(&self) -> &str {
        &self.access.account
    }

    /// Has a route of the board answer as if the app itself had asked.
    async fn ask<T: DeserializeOwned>(&self, method: Method, path: &str, body: Option<&Value>) -> Result<T, NotDone> {
        self.no_page_at_work().await?;
        let runs = self.apps.assistant.at_work(self.account()).await?;
        if !runs.iter().all(|run| run.may(&method, path.split('?').next().unwrap_or_default())) {
            return Err(NotDone::new("held_by_run", RUN_GOES));
        }
        let token = self.access.token.clone();
        let by = By::App { scopes: self.access.rights.iter().map(|&right| right.to_owned()).collect() };
        let caller = Caller::new(self.account(), by, move |everyone| Store::of(everyone).holds(&token));
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let request = Request::builder().method(method).uri(path).header(header::CONTENT_TYPE, "application/json").extension(Inside(caller)).body(body);
        let request = request.map_err(Refusal::broken)?;
        let Ok(answer) = self.apps.board.clone().call(request).await;
        let status = answer.status();
        let answer = to_bytes(answer.into_body(), usize::MAX).await.map_err(Refusal::broken)?;
        if status.is_success() {
            return Ok(serde_json::from_slice(&answer).map_err(Refusal::broken)?);
        }
        let answer: Value = serde_json::from_slice(&answer).unwrap_or_default();
        let said = |what: &str| answer["error"][what].as_str().map(str::to_owned);
        if said("code").is_some_and(|code| code == "held_by_run") {
            return Err(NotDone::new("held_by_run", RUN_GOES));
        }
        let (code, message) = (said("code").unwrap_or_else(|| "board_error".into()), said("message").unwrap_or_else(|| format!("the board answered {status}")));
        Err(NotDone::Refused { code, message, answer })
    }

    async fn no_page_at_work(&self) -> Result<(), NotDone> {
        let account = self.account().to_owned();
        let pages = self.apps.kit.look_at_all(move |everyone| Ok(everyone.managed_by(&account)?)).await?;
        for page in pages {
            if !self.apps.assistant.at_work(&page.id).await?.is_empty() {
                return Err(NotDone::new("held_by_run", PAGE_AT_WORK));
            }
        }
        Ok(())
    }
}
