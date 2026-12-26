//! Routines as the page, a workspace, a run and an app ask for them.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use jiff::civil::Date;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_chat::Run;
use tilee_kit::typed::{self, Body, get, patch};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::names::TileName;

use super::asked::{Ask, Asked, asked_on};
use super::routine::{Cause, Routine, Shown};
use super::turns::{Around, runs_of_day, today};
use super::wanted::{New, Wanted, Wants, read_change, read_new, read_proposal};
use super::{A_DAY, MOST, Routines, gone};

const LARGE: usize = 32 * 1024;

pub(crate) fn of(routines: &Arc<Routines>) -> Routes {
    if routines.kit.settings.is_local() {
        return Routes::new();
    }
    let on = || Arc::clone(routines);
    let agents = Who::PERSON | Who::WORKSPACE | Who::READING_APP | Who::WRITING_APP;
    Routes::new()
        .at("/api/routines", agents, get(list).post(make).with_state(on()))
        .at("/api/routines/{id}", Who::PERSON | Who::WORKSPACE, patch(change).delete(delete).with_state(on()))
        .at("/api/routines/{id}/change", Who::WORKSPACE, post(propose).with_state(on()))
        .at("/api/routines/{id}/change", Who::PERSON, typed::delete(refuse).with_state(on()))
        .at("/api/routines/{id}/run", Who::PERSON, typed::post(run_now).with_state(on()))
        .at("/api/workspace/routines/run", Who::WORKSPACE, post(asked).with_state(on()))
}

fn shown(own: &tilee_kit::Account<'_>, routine: Routine, day: Date, caller: &Caller) -> Answer<Shown> {
    let asked = asked_on(own, day)?.iter().filter(|id| **id == routine.id).count();
    Ok(routine.shown(asked, matches!(caller.by, By::Session { .. })))
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Routines")]
struct All {
    routines: Vec<Shown>,
    /// How many runs of routines began today, on the person's day.
    runs_today: usize,
    daily_limit: usize,
    /// The one that their times are meant in.
    timezone: String,
}

async fn list(State(routines): State<Arc<Routines>>, caller: Caller) -> Answer<Json<All>> {
    let account = caller.account.clone();
    let zone = routines.zone(&account).await?;
    let look = routines.kit.look(&account, move |own| {
        let day = today(own.now(), &zone);
        let all = own.all::<Routine>()?.into_iter().map(|routine| shown(own, routine, day, &caller)).collect::<Answer<_>>()?;
        Ok(Json(All { routines: all, runs_today: runs_of_day(own, day)?, daily_limit: A_DAY, timezone: zone.name().to_owned() }))
    });
    look.await
}

/// A tile that somebody names has to be on the board, or to be with the routine already.
fn are_there<'a>(around: &Around, mut named: impl Iterator<Item = &'a TileName>, now: Option<&Routine>) -> Answer<()> {
    let is_known = |tile: &TileName| {
        around.board.has(tile) || now.is_some_and(|Routine { does, may, asks, .. }| does.widget.as_ref() == Some(tile) || may.writes.contains(tile) || asks.writes.contains(tile))
    };
    match named.find(|tile| !is_known(tile)) {
        Some(tile) => Err(Refusal::missing("unknown_widget", format!("there is no widget \"{tile}\" in the workspace (widgets/{tile}/)"))),
        None => Ok(()),
    }
}

async fn make(State(routines): State<Arc<Routines>>, caller: Caller, sent: Body<New>) -> Answer<(StatusCode, Json<Shown>)> {
    let new = read_new(&sent.any_json(LARGE).await?).map_err(|why| Refusal::invalid("invalid_body", why))?;
    let around = routines.around(&caller.account).await?;
    let (on, by) = (Arc::clone(&routines), caller.clone());
    let make = routines.kit.change_as(&caller, move |own| {
        let new = New { wanted: new.wanted.allowed(Wants::of(&by, &on.chat, own)?, None)?, ..new };
        are_there(&around, new.wanted.tiles(), None)?;
        if own.all::<Routine>()?.len() >= MOST {
            return Err(Refusal::conflict("too_many_routines", format!("you can have at most {MOST} routines")));
        }
        let routine = Routine::new(new, own.now(), &around.zone);
        on.put(own, &routine)?;
        shown(own, routine, today(own.now(), &around.zone), &by)
    });
    Ok((StatusCode::CREATED, Json(make.await?)))
}

async fn change(State(routines): State<Arc<Routines>>, caller: Caller, Path(id): Path<String>, sent: Body<Wanted>) -> Answer<Json<Shown>> {
    let wanted = read_change(&sent.any_json(LARGE).await?).map_err(|why| Refusal::invalid("invalid_body", why))?;
    let around = routines.around(&caller.account).await?;
    let (on, by) = (Arc::clone(&routines), caller.clone());
    let change = routines.kit.change_as(&caller, move |own| {
        let now = own.get::<Routine>(&id)?.ok_or_else(gone)?;
        let wanted = wanted.allowed(Wants::of(&by, &on.chat, own)?, Some(&now))?;
        are_there(&around, wanted.tiles(), Some(&now))?;
        let routine = now.with(wanted, own.now(), &around.zone);
        on.put(own, &routine)?;
        shown(own, routine, today(own.now(), &around.zone), &by)
    });
    Ok(Json(change.await?))
}

/// An agent would have a routine do something else. One that its person allowed goes on as it is until they say yes, which
/// their page does with [`change`]. One that waits for them anyway is changed as it stands.
async fn propose(State(routines): State<Arc<Routines>>, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<Json<Shown>> {
    let wanted = read_proposal(&sent.json(LARGE).await?).map_err(|why| Refusal::invalid("invalid_body", why))?;
    let around = routines.around(&caller.account).await?;
    let (on, by) = (Arc::clone(&routines), caller.clone());
    let change = routines.kit.change_as(&caller, move |own| {
        let now = own.get::<Routine>(&id)?.ok_or_else(gone)?;
        let who = Wants::of(&by, &on.chat, own)?;
        let routine = if now.approved {
            let Wants::Agent { run, .. } = who else { return Err(Refusal::forbidden("token_not_allowed", "an agent proposes a change of a routine")) };
            let same = || Refusal::conflict("same_routine", "the routine does all of that already");
            now.with_change(wanted, run, own.now()).ok_or_else(same)?
        } else {
            now.clone().with(wanted.allowed(who, Some(&now))?, own.now(), &around.zone)
        };
        on.put(own, &routine)?;
        shown(own, routine, today(own.now(), &around.zone), &by)
    });
    Ok(Json(change.await?))
}

/// The person would have a routine go on as it is.
async fn refuse(State(routines): State<Arc<Routines>>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Shown>> {
    let around = routines.around(&caller.account).await?;
    let (on, by) = (Arc::clone(&routines), caller.clone());
    let change = routines.kit.change_as(&caller, move |own| {
        let mut routine = own.get::<Routine>(&id)?.ok_or_else(gone)?;
        routine.change = None;
        on.put(own, &routine)?;
        shown(own, routine, today(own.now(), &around.zone), &by)
    });
    Ok(Json(change.await?))
}

#[derive(Serialize, JsonSchema)]
struct Done {
    ok: bool,
}

async fn delete(State(routines): State<Arc<Routines>>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    let on = Arc::clone(&routines);
    routines.kit.change_as(&caller, move |own| on.delete(own, &id)).await?;
    Ok(Json(Done { ok: true }))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "RoutineBegun")]
struct Begun {
    run: Run,
}

/// The person wants it now. It may be switched off, and its own times stay.
async fn run_now(State(routines): State<Arc<Routines>>, caller: Caller, Path(id): Path<String>) -> Answer<(StatusCode, Json<Begun>)> {
    let around = routines.around(&caller.account).await?;
    let on = Arc::clone(&routines);
    let begins = routines.kit.change_as(&caller, move |own| {
        let routine = own.get::<Routine>(&id)?.ok_or_else(gone)?;
        if !routine.approved {
            return Err(Refusal::conflict("not_approved", "this routine waits for you to allow it in the routines panel; it does not run before that"));
        }
        let run = on.begins(own, routine, Cause::User, None, &around)??;
        on.tell(own);
        Ok(run)
    });
    let run = begins.await?;
    Ok((StatusCode::ACCEPTED, Json(Begun { run: routines.chat.stands(&caller.account, run.id).await? })))
}

/// A tile's script asks, by way of the workspace, which knows whose script it is.
async fn asked(State(routines): State<Arc<Routines>>, caller: Caller, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    if !matches!(caller.by, By::Workspace { .. }) {
        let message = "only the workspace's runner asks for a run of a widget's routine, for the refresh script or job it runs";
        return Err(Refusal::forbidden("token_not_allowed", message));
    }
    let ask = Ask::read(&sent.json(LARGE).await?).map_err(|why| Refusal::invalid("invalid_body", why))?;
    let around = routines.around(&caller.account).await?;
    let on = Arc::clone(&routines);
    Ok(match routines.kit.change_as(&caller, move |own| on.asked(own, ask, &around)).await? {
        Asked::Begun { run, today, most } => {
            let run = routines.chat.stands(&caller.account, run).await?;
            (StatusCode::ACCEPTED, Json(json!({ "started": true, "run": run.id, "eventRunsToday": today, "maxEventRuns": most })))
        }
        Asked::Before { run, at } => (StatusCode::OK, Json(json!({ "started": false, "done": true, "at": at, "run": run }))),
    })
}
