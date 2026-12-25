//! Where a person sees and starts jobs, where the builder asks for one, and where a runner says how one goes.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::post;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_kit::typed::{self, Body, Done};
use tilee_kit::{Account, Answer, By, Caller, Own, Refusal, Routes, RunKind, Sent, Who};
use tilee_rules::jobs::Ask;
use tilee_rules::names::TileName;
use tilee_rules::text;
use tilee_workspaces::{Status, Trigger, Why};

use super::Jobs;
use super::declared::{self, Declared};
use super::request::{self, Request, State as Stands};
use super::run::{End, Kept, Report, Run};
use crate::usage::Usage;

const BODY: usize = 16 * 1024;

type This = State<Arc<Jobs>>;

pub(crate) fn routes(this: &Arc<Jobs>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/jobs", Who::PERSON, typed::get(all).with_state(state()))
        .at("/api/widgets/{tile}/jobs/{job}/start", Who::PERSON, typed::post(start).with_state(state()))
        .at("/api/jobs/{run}/stop", Who::PERSON, typed::post(stop).with_state(state()))
        .at("/api/jobs/{run}/put-away", Who::PERSON, typed::post(put_away).with_state(state()))
        .at("/api/jobs/requests/{request}/start", Who::PERSON, typed::post(start_requested).with_state(state()))
        .at("/api/jobs/requests/{request}/decline", Who::PERSON, typed::post(decline).with_state(state()))
        .at("/api/workspace/jobs/requests", Who::WORKSPACE, post(ask).with_state(state()))
        .at("/api/workspace/jobs/{run}/events", Who::WORKSPACE, post(hear).with_state(state()))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Jobs")]
struct Shown {
    available: bool,
    reason: Option<NoJobs>,
    jobs: Vec<Job>,
    /// The id of the run that goes on.
    running: Option<String>,
    requests: Vec<Asked>,
    workspace: Status,
    /// The workspace has no room left, and starts none.
    over: bool,
}

/// Why the workspace runs none.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
enum NoJobs {
    NotProtected,
}

/// A job as the page shows it, with its last run.
#[derive(Serialize, JsonSchema)]
struct Job {
    widget: TileName,
    job: String,
    title: String,
    limit: String,
    command: String,
    secrets: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ask: Option<Ask>,
    digest: String,
    run: Option<Run>,
}

/// What the builder asks for, with what the job is called now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "JobRequest")]
struct Asked {
    #[serde(flatten)]
    request: Request,
    title: String,
}

async fn all(State(this): This, caller: Caller) -> Answer<Json<Shown>> {
    let account = &caller.account;
    let (draft, is_protected) = (this.draft(account).await?, this.secrets.is_protected(account).await?);
    let (of, workspaces) = (Arc::clone(account), this.workspaces.clone());
    let workspace = this.kit.look_at_all(move |everyone| workspaces.status(everyone, &of)).await?;
    let look = this.kit.look(account, move |own| {
        let runs: Vec<Kept> = own.all()?;
        let running = runs.iter().rev().find(|kept| kept.run.is_going()).map(|kept| kept.run.id.clone());
        let mut last: HashMap<_, _> = runs.into_iter().map(|Kept { run, .. }| ((run.widget.clone(), run.job.clone()), run)).collect();
        let requests = own.all::<request::Kept>()?.into_iter().map(|kept| {
            let job = declared::find(&draft, &kept.request.widget, &kept.request.job);
            let state = kept.stands(job.map(|job| job.digest()).as_deref(), own.now());
            let title = job.map_or(&kept.request.job, |job| &job.job.title).clone();
            Asked { request: kept.request.with(state), title }
        });
        let requests = requests.collect();
        let jobs = declared::all(&draft).map(|declared| {
            let Declared { tile, name, job, .. } = declared;
            Job {
                widget: tile.clone(),
                job: name.to_owned(),
                title: job.title.clone(),
                limit: job.limit.to_string(),
                command: job.command.clone(),
                secrets: job.secrets.iter().map(ToString::to_string).collect(),
                ask: job.ask.clone(),
                digest: declared.digest(),
                run: last.remove(&(tile.to_string(), name.to_owned())),
            }
        });
        let jobs = jobs.collect();
        Ok(Shown {
            available: is_protected,
            reason: (!is_protected).then_some(NoJobs::NotProtected),
            jobs,
            running,
            requests,
            workspace,
            over: own.get::<Usage>("")?.is_some_and(|usage| usage.is_over()),
        })
    });
    Ok(Json(look.await?))
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "JobStart")]
struct Start {
    /// Of what the page showed; a tool that starts a job may leave it out.
    digest: Option<String>,
    input: Option<String>,
}

async fn start(State(this): This, caller: Caller, Path((tile, job)): Path<(String, String)>, sent: Body<Start>) -> Answer<(StatusCode, Json<Started>)> {
    let Start { digest: shown, input } = sent.json_if_any(BODY).await?;
    is_input(input.as_deref())?;
    if shown.as_ref().is_some_and(|digest| digest.len() != 64 || !digest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))) {
        return Err(Refusal::invalid("invalid_body", "digest is 64 lower-case hex digits"));
    }
    this.start(caller, tile, job, input, Wanted::Shown(shown)).await
}

/// The id of its run.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "JobStarted")]
struct Started {
    id: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "JobChanged")]
struct Changed {
    run: Run,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "RequestedJobStart")]
struct StartRequested {
    input: Option<String>,
}

async fn start_requested(State(this): This, caller: Caller, Path(id): Path<String>, sent: Body<StartRequested>) -> Answer<(StatusCode, Json<Started>)> {
    let StartRequested { input } = sent.json_if_any(BODY).await?;
    is_input(input.as_deref())?;
    let of = id.clone();
    let Request { widget, job, .. } = this.kit.look(&caller.account, move |own| Ok(requested(own, &of)?.request)).await?;
    this.start(caller, widget, job, input, Wanted::Requested(id)).await
}

/// What the person wants to start.
#[derive(Clone)]
enum Wanted {
    /// The job with this digest, if the page said which it showed.
    Shown(Option<String>),
    /// What the builder asked for with this request.
    Requested(String),
}

impl Wanted {
    /// Refuses it when the job, by its digest, is another one than that, or there is none any more.
    fn is(&self, own: &Account<'_>, digest: Option<&str>) -> Answer<()> {
        match self {
            Self::Shown(Some(shown)) if digest.is_some_and(|digest| digest != shown) => {
                let message = "this job was changed after it was shown: its command, secrets, limit or question are not the ones you saw; look at it again";
                Err(Refusal::conflict("job_changed", message))
            }
            Self::Shown(_) => Ok(()),
            Self::Requested(id) => requested(own, id)?.may_start(digest, own.now()),
        }
    }
}

fn requested(own: &Account<'_>, id: &str) -> Answer<request::Kept> {
    own.get::<request::Kept>(id)?.ok_or_else(|| Refusal::missing("unknown_request", "there is no such request"))
}

impl Jobs {
    async fn start(self: Arc<Self>, caller: Caller, tile: String, name: String, input: Option<String>, wanted: Wanted) -> Answer<(StatusCode, Json<Started>)> {
        let account = &caller.account;
        let (draft, is_protected) = (self.draft(account).await?, self.secrets.is_protected(account).await?);
        let what = wanted.clone();
        // The run, and the digest of its job, unless something refuses it.
        let ready = move |own: &Account<'_>| {
            let job = declared::find(&draft, &tile, &name);
            let digest = job.as_ref().map(Declared::digest);
            what.is(own, digest.as_deref())?;
            let (Some(job), Some(digest)) = (job, digest) else {
                return Err(Refusal::missing("unknown_job", format!("widgets/{tile:.40}/widget.json declares no job \"{name:.40}\"")));
            };
            job.takes(input.as_deref(), own.now())?;
            if !is_protected {
                return Err(Refusal::conflict("not_protected", "jobs need a workspace that runs with separate users; it needs an update first"));
            }
            if own.get::<Usage>("")?.is_some_and(|usage| usage.is_over()) {
                return Err(Refusal::conflict("over_allowance", "the workspace is over its allowance for files and the database: make room first"));
            }
            if own.all::<Kept>()?.iter().any(|kept| kept.run.is_going()) {
                return Err(Refusal::conflict("job_running", "a job is running in this workspace; one runs at a time"));
            }
            Ok((Kept::new(&tile, &name, job.job.limit.ms(), input.clone(), own.now()), digest))
        };
        self.kit.look(account, ready.clone()).await?;
        // Only for a job that nothing refuses.
        self.workspaces.wake(account, Why::Job).await;
        let this = Arc::clone(&self);
        let starts = self.kit.change_as(&caller, move |own| {
            let (kept, digest) = ready(own)?;
            if let Wanted::Requested(id) = &wanted {
                requested(own, id)?.becomes(own, Stands::Started)?;
            }
            own.put(&kept)?;
            let run = &kept.run;
            let mut trigger = Trigger::new("job-start").with("id", &run.id).with("widget", &run.widget).with("job", &run.job).with("digest", digest);
            if let Some(input) = run.input() {
                trigger = trigger.with("input", input);
            }
            // The last thing that can refuse it: nothing is kept of a job of which no runner was told.
            if !this.workspaces.tell(own.id(), trigger) {
                return Err(Refusal::workspace_offline());
            }
            this.changes(own);
            Ok(kept.run.id)
        });
        Ok((StatusCode::ACCEPTED, Json(Started { id: starts.await? })))
    }

    /// Changes a run that there is.
    async fn change(self: Arc<Self>, caller: &Caller, id: String, change: impl FnOnce(&Arc<Self>, &Own<'_>, Kept) -> Answer<Run> + Send + 'static) -> Answer<Json<Changed>> {
        let this = Arc::clone(&self);
        let run = self.kit.change_as(caller, move |own| {
            let kept = own.get::<Kept>(&id)?.ok_or_else(|| Refusal::missing("unknown_job", "there is no such job"))?;
            change(&this, own, kept)
        });
        Ok(Json(Changed { run: run.await? }))
    }
}

async fn stop(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<Json<Changed>> {
    let stops = this.change(&caller, id, |this, own, mut kept| {
        if !kept.run.is_going() {
            return Err(Refusal::conflict("not_running", "this job is not running"));
        }
        if this.workspaces.tell(own.id(), Trigger::new("job-stop").with("id", &kept.run.id)) {
            kept.stops();
            own.put(&kept)?;
        } else {
            // Whatever the runner says of it later is not taken any more.
            kept = kept.ends(own, End::stopped_offline())?;
        }
        this.changes(own);
        Ok(kept.run)
    });
    stops.await
}

async fn put_away(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<Json<Changed>> {
    let puts = this.change(&caller, id, |this, own, mut kept| {
        if kept.run.is_going() {
            return Err(Refusal::conflict("not_ended", "this job is still running; its result can be put away once it has ended"));
        }
        if !kept.run.put_away {
            kept.run.put_away = true;
            own.put(&kept)?;
            this.changes(own);
        }
        Ok(kept.run)
    });
    puts.await
}

async fn decline(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    let jobs = Arc::clone(&this);
    let declines = this.kit.change_as(&caller, move |own| {
        let kept = requested(own, &id)?;
        if kept.request.state == Stands::Waiting {
            kept.becomes(own, Stands::Declined)?;
            jobs.changes(own);
        }
        Ok(())
    });
    declines.await?;
    Ok(Json(Done::IT_IS))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asks {
    widget: TileName,
    job: String,
    input: Option<String>,
}

/// The builder asks its person to start a job. Nothing starts by that.
async fn ask(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let run = match &caller.by {
        // One that a check of the builder makes is none of the chat, and nobody would see what it asks.
        By::Run(run) if run.kind == RunKind::Builder && run.id.starts_with("run_") => Arc::clone(&run.id),
        _ => return Err(Refusal::forbidden("builder_only", "only a builder run asks for a job, with its own run token; the user starts it on the page")),
    };
    let Asks { widget, job: name, input } = sent.json(BODY).await?;
    is_input(input.as_deref())?;
    let draft = this.draft(&caller.account).await?;
    let jobs = Arc::clone(&this);
    let asks = this.kit.change_as(&caller, move |own| {
        let job = declared::find(&draft, &widget, &name)
            .ok_or_else(|| Refusal::missing("unknown_job", format!("widgets/{widget}/widget.json declares no job \"{name:.40}\"; add it to \"jobs\" first")))?;
        // Without a proposed answer the page takes the default of the question.
        if input.is_some() {
            job.takes(input.as_deref(), own.now())?;
        }
        let kept = request::keep(own, &run, job, input)?;
        if kept.is_new {
            jobs.changes(own);
        } else if kept.other_input {
            let account = Arc::from(own.id());
            own.after(move || jobs.tells(&account, false));
        }
        Ok(kept)
    });
    let kept = asks.await?;
    let message = "Asked. The user starts it on the page, under your answer; nothing runs before that.";
    Ok((if kept.is_new { StatusCode::CREATED } else { StatusCode::OK }, Json(json!({ "request": kept.id, "message": message }))))
}

async fn hear(State(this): This, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    let report = Report::read(sent, BODY).await?;
    let jobs = Arc::clone(&this);
    let hears = this.kit.change_as(&caller, move |own| {
        let mut kept = own.get::<Kept>(&id)?.ok_or_else(|| Refusal::missing("unknown_job", "there is no such job of this workspace"))?;
        if !kept.run.is_going() {
            return Err(Refusal::conflict("job_ended", "this job has ended; stop it if it still runs"));
        }
        match report {
            Report::Going { progress, note } => {
                jobs.progress.take(id, own.now()).map_err(|_| Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_fast", "progress at most once a second"))?;
                kept.goes_on(progress, note);
                own.put(&kept)?;
                let account = Arc::from(own.id());
                own.after(move || jobs.tells(&account, false));
            }
            Report::Ended(end) => {
                kept.ends(own, end)?;
                jobs.changes(own);
            }
        }
        Ok(())
    });
    hears.await?;
    Ok(Json(json!({ "ok": true })))
}

/// The answer to a job's question: the value of a choice, or a day.
fn is_input(input: Option<&str>) -> Answer<()> {
    match input.map(text::units) {
        Some(0) => Err(Refusal::invalid("invalid_body", "input is the answer to the job's question")),
        Some(65..) => Err(Refusal::invalid("invalid_body", "input is at most 64 characters")),
        _ => Ok(()),
    }
}
