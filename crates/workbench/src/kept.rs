//! The originals that tiles keep in a workspace, such as the files of a watch. The workspace alone knows them: their
//! person looks through them here, removes some, and has their checksums computed again.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{Body, Done, get, post};
use tilee_kit::{Answer, Caller, Kit, Refusal, Routes, Who};
use tilee_rules::hash::Sha256;
use tilee_rules::names::{KeptFile, KeptName, TileName};
use tilee_rules::triggers::{KeptList, KeptRemove, KeptVerify};
use tilee_workspaces::{Trigger, Unanswered, Why, Workspaces};

use crate::reply::{Failure, Reply};
use crate::secrets::Secrets;

pub(crate) struct Kept {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    secrets: Arc<Secrets>,
    looks: Rate<Arc<str>>,
    removals: Rate<Arc<str>>,
    checks: Rate<Arc<str>>,
}

/// How many files a page of the list has at most, and how many are removed at once.
const PAGE: usize = 200;
/// How many are checked at once, where not all are.
const CHECKED: usize = 5000;
const BODY: usize = 64 * 1024;
/// How long the workspace may take to answer.
const ANSWERS: Duration = Duration::from_secs(20);

impl Kept {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, secrets: &Arc<Secrets>) -> Arc<Self> {
        let [minute, hour] = [60, 60 * 60].map(Duration::from_secs);
        Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            secrets: Arc::clone(secrets),
            looks: Rate::new(60, minute).forgetting(),
            removals: Rate::new(30, minute).forgetting(),
            checks: Rate::new(10, hour).forgetting(),
        })
    }

    fn counts(&self, rate: &Rate<Arc<str>>, caller: &Caller) -> Answer<()> {
        rate.take(Arc::clone(&caller.account), self.kit.clock.now()).map_err(crate::too_often)
    }

    async fn ask<T: DeserializeOwned + Send + 'static>(&self, caller: &Caller, trigger: Trigger) -> Result<Result<T, Failure>, Unanswered> {
        let trigger = trigger.wakes(Why::Database).only_asks().within(ANSWERS);
        self.workspaces.ask_for::<Reply<T, Failure>>(&caller.account, trigger).await.map(|Reply(answer)| answer)
    }
}

type This = State<Arc<Kept>>;

pub(crate) fn routes(this: &Arc<Kept>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new().at("/api/kept", Who::PERSON, get(look).with_state(state())).at("/api/kept/remove", Who::PERSON, post(remove).with_state(state())).at(
        "/api/kept/verify",
        Who::PERSON,
        post(verify).with_state(state()),
    )
}

/// A page of the list, as the workspace gives it and the page gets it.
#[derive(Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Files {
    files: Vec<File>,
    /// Of all, and not of this page.
    total: u32,
    bytes: u64,
    /// Files in the folder that somebody put there by hand.
    unrecorded: u64,
    /// A check is under way.
    verifying: bool,
    last_check: Option<Check>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "KeptFileInfo")]
struct File {
    /// The tile whose script or job kept it.
    widget: TileName,
    name: KeptName,
    bytes: u64,
    sha256: Sha256,
    kept_at: String,
    /// What the last check found.
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    checked_at: Option<String>,
}

#[derive(Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "KeptStatus")]
enum Status {
    Unchecked,
    Ok,
    Changed,
    Missing,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "KeptCheck")]
struct Check {
    at: String,
    checked: u64,
    changed: u64,
    missing: u64,
}

/// Why the page gets no list.
#[derive(Clone, Copy, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "NoKeptFiles")]
enum NoList {
    WorkspaceOffline,
    NotProtected,
    NoFileSpace,
    Unavailable,
}

/// Which page of the list: from which file on, and how many at most.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "KeptPart")]
struct Part {
    offset: Option<String>,
    limit: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Kept")]
struct Shown {
    available: bool,
    reason: Option<NoList>,
    #[serde(flatten)]
    files: Files,
}

async fn look(State(this): This, caller: Caller, Query(Part { offset, limit }): Query<Part>) -> Answer<Json<Shown>> {
    let number = |given: Option<String>, else_is| given.map_or(Some(else_is), |given| given.parse::<u32>().ok().map(|number| number as usize));
    let (offset, limit) = number(offset, 0).zip(number(limit, 50).filter(|limit| (1..=PAGE).contains(limit))).ok_or_else(|| {
        let message = format!("offset is a whole number, limit 1 to {PAGE}");
        Refusal::invalid("invalid_page", message)
    })?;
    this.counts(&this.looks, &caller)?;
    let found = if this.secrets.is_protected(&caller.account).await? {
        match this.ask::<Files>(&caller, Trigger::new(KeptList { offset, limit })).await {
            Ok(Ok(files)) if files.files.len() <= PAGE => Ok(files),
            Ok(Err(why)) if why.code == "no_file_space" => Err(NoList::NoFileSpace),
            Err(Unanswered::Away) => Err(NoList::WorkspaceOffline),
            _ => Err(NoList::Unavailable),
        }
    } else {
        Err(NoList::NotProtected)
    };
    Ok(Json(Shown { available: found.is_ok(), reason: found.as_ref().err().copied(), files: found.unwrap_or_default() }))
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "KeptFiles")]
struct These {
    refs: Vec<KeptFile>,
}

/// What a workspace says that it removed.
#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "KeptRemoved")]
struct Removed {
    removed: Vec<KeptFile>,
    failed: Vec<Left>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "KeptNotRemoved")]
struct Left {
    r#ref: String,
    message: String,
}

async fn remove(State(this): This, caller: Caller, sent: Body<These>) -> Answer<Json<Removed>> {
    let These { refs } = sent.json(BODY).await?;
    if !(1..=PAGE).contains(&refs.len()) {
        return Err(Refusal::invalid("invalid_body", format!("expected {{ \"refs\": [\"<widget>/<name>\", ...] }}, 1 to {PAGE} kept files")));
    }
    this.counts(&this.removals, &caller)?;
    if !this.secrets.is_protected(&caller.account).await? {
        return Err(Refusal::conflict("not_protected", "this workspace does not run with separate users"));
    }
    let removed = match this.ask::<Removed>(&caller, Trigger::new(KeptRemove { refs: refs.into_iter().collect() })).await {
        Ok(Ok(removed)) => removed,
        Ok(Err(why)) => return Err(Refusal::conflict("not_removed", why.message)),
        Err(why @ (Unanswered::Away | Unanswered::TooSlow)) => return Err(why.into()),
        Err(why) => return Err(Refusal::conflict("not_removed", why.to_string())),
    };
    this.kit.live.tell(&Topic::Account(caller.account), &Event::changed("kept"));
    Ok(Json(removed))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "KeptToCheck")]
struct Checks {
    refs: Option<Vec<KeptFile>>,
}

/// The workspace says when it began, and shows on the page how far it is.
async fn verify(State(this): This, caller: Caller, sent: Body<Checks>) -> Answer<(StatusCode, Json<Done>)> {
    let Checks { refs } = sent.json(BODY).await?;
    if refs.as_ref().is_some_and(|refs| refs.len() > CHECKED) {
        return Err(Refusal::invalid("invalid_body", format!("at most {CHECKED} kept files are checked at once, or all")));
    }
    this.counts(&this.checks, &caller)?;
    let trigger = Trigger::new(KeptVerify { refs: refs.map(|refs| refs.into_iter().collect()) }).wakes(Why::Database);
    let outcome = this.workspaces.ask(&caller.account, trigger).await?.outcome().await;
    if outcome.timed_out {
        return Err(Unanswered::TooSlow.into());
    }
    if !outcome.ok {
        let message = Some(outcome.message.text).filter(|message| !message.is_empty()).unwrap_or_else(|| "the check did not start".to_owned());
        return Err(Refusal::conflict("not_started", message));
    }
    Ok((StatusCode::ACCEPTED, Json(Done::IT_IS)))
}
