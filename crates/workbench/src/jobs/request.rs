//! What a builder asks its person for: that they start a job.

use crate::notices::List;
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_channels::Notice;
use tilee_kit::{Answer, Own, Refusal, Time, secrets};
use tilee_storage::Record;

use super::declared::{Declared, Definition};

/// How long it waits for its person.
const WAITS: i64 = 24 * 60 * 60 * 1000;
/// How often one run of the builder may ask, and how many are kept in all.
const OF_A_RUN: usize = 5;
const KEPT: usize = 50;

/// As the pages see it.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Request {
    id: String,
    /// The builder's run that asked.
    run: String,
    pub widget: String,
    pub job: String,
    pub state: State,
    created_at: Time,
    /// What the person is shown, which is what they start.
    definition: Definition,
    /// What the builder proposes as the answer to the job's question.
    #[serde(default)]
    input: Option<String>,
}

impl Request {
    pub fn with(self, state: State) -> Self {
        Self { state, ..self }
    }

    /// As an entry of the list behind the bell.
    pub fn notice(&self, list: &List) -> Notice {
        let facts = json!({ "kind": "job-request", "request": self.id, "tile": list.tile(&self.widget), "job": self.job });
        Notice::waiting(format!("job-request:{}", self.id), &facts).at(self.created_at)
    }
}

/// As it is kept.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Kept {
    #[serde(flatten)]
    pub request: Request,
    /// Of the definition.
    digest: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "JobRequestState")]
pub(super) enum State {
    Waiting,
    Started,
    Declined,
    /// Nobody answered for a day.
    Expired,
    /// The job is another one than the builder asked for.
    Changed,
}

impl Record for Kept {
    const KIND: &'static str = "job-request";

    fn id(&self) -> &str {
        &self.request.id
    }
}

impl Kept {
    /// Whether its person can still say something to it. When the job becomes another one, it ends at once.
    pub fn waits(&self, now: Time) -> bool {
        self.request.state == State::Waiting && now.0 - self.request.created_at.0 < WAITS
    }

    /// How it stands now, when the job has this digest, or is there no more.
    pub fn stands(&self, digest: Option<&str>, now: Time) -> State {
        match self.request.state {
            State::Waiting if !self.waits(now) => State::Expired,
            State::Waiting if digest != Some(&self.digest) => State::Changed,
            state => state,
        }
    }

    /// Refuses one that its person cannot start any more.
    pub fn may_start(&self, digest: Option<&str>, now: Time) -> Answer<()> {
        let (code, message) = match self.stands(digest, now) {
            State::Waiting => return Ok(()),
            State::Expired => ("request_expired", "this request waited more than 24 hours and has ended; ask the builder again if you still want it"),
            State::Changed => ("job_changed", "this job was changed after the builder asked for it, so the request has ended; look at the job on its tile"),
            State::Started | State::Declined => ("answered", "this request was answered already"),
        };
        Err(Refusal::conflict(code, message))
    }

    pub fn becomes(self, own: &Own<'_>, state: State) -> Answer<()> {
        Ok(own.put(&Self { request: self.request.with(state), ..self })?)
    }
}

/// What came of asking.
pub(super) struct Asked {
    pub id: String,
    pub is_new: bool,
    /// It waited already, with another answer to its question.
    pub other_input: bool,
}

/// Keeps that a run asks for a job. As long as the job is the same, it asks for it once.
pub(super) fn keep(own: &Own<'_>, run: &str, job: Declared<'_>, input: Option<String>) -> Answer<Asked> {
    let (digest, all) = (job.digest(), own.all::<Kept>()?);
    let of_the_run = || all.iter().filter(|kept| kept.request.run == run);
    let is_same = |kept: &&Kept| kept.request.widget == **job.tile && kept.request.job == job.name && kept.stands(Some(&digest), own.now()) == State::Waiting;
    if let Some(mut same) = of_the_run().find(is_same).cloned() {
        let other_input = same.request.input != input;
        if other_input {
            same.request.input = input;
            own.put(&same)?;
        }
        return Ok(Asked { id: same.request.id, is_new: false, other_input });
    }
    if of_the_run().count() >= OF_A_RUN {
        return Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests", "this run asked for enough jobs"));
    }
    let id = secrets::random_id();
    let request = Request {
        id: id.clone(),
        run: run.to_owned(),
        widget: job.tile.to_string(),
        job: job.name.to_owned(),
        state: State::Waiting,
        created_at: own.now(),
        definition: job.definition(),
        input,
    };
    own.put(&Kept { request, digest })?;
    for old in all.iter().rev().skip(KEPT - 1) {
        own.delete::<Kept>(old.id())?;
    }
    Ok(Asked { id, is_new: true, other_input: false })
}
