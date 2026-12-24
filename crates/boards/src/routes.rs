//! What is asked of the boards over the web.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::routing::{get, post, put};
use serde::{Deserialize, Serialize};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Stream, Topic};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Sent, Time, Who};
use tilee_rules::manifest::Reach;
use tilee_rules::names::TileName;
use tilee_rules::problems::{Level, Problem};
use tilee_storage::sharing::Told;
use tilee_workspaces::Status;

use crate::commits::{self, Commits};
use crate::contents::{Attempt, Base, Held, Writer, unknown_tile};
use crate::faults::Fault;
use crate::shown::To;
use crate::upload::{self, Upload};
use crate::{Boards, TileId, View};

/// At most this many pages of a person hear what happens. One more ends the oldest's connection.
const STREAMS: usize = 12;
const FAULT_MOST: usize = 64 * 1024;

type Asked = Query<HashMap<String, String>>;

pub(crate) fn routes(boards: &Boards) -> Routes {
    let on = || boards.clone();
    Routes::new()
        .at("/api/data/{tile}", Who::PERSON | Who::WORKSPACE | Who::CONNECTOR | Who::READING_APP | Who::WRITING_APP, get(data).put(put_data).with_state(on()))
        .at("/api/check", Who::PERSON | Who::WORKSPACE, get(check).with_state(on()))
        .at("/api/events", Who::PERSON, get(events).with_state(on()))
        .at("/api/widget-errors", Who::PERSON, post(fault).with_state(on()))
        .at("/api/history", Who::PERSON, get(history).with_state(on()))
        .at("/api/workspace/snapshot/{view}", Who::WORKSPACE, put(snapshot).with_state(on()))
        .at("/api/workspace/history", Who::WORKSPACE, put(put_history).with_state(on()))
}

async fn data(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>) -> Answer<Json<Held>> {
    let (tile, attempt, keeps) = boards.own_tile(caller, &name, false).await?;
    let judges = boards.clone();
    let held = boards.held(&tile, true, move |everyone| judges.judge(&attempt, everyone).map(drop)).await?;
    // What is still there under the name, from a tile that was there before, is not given for it.
    Ok(Json(if keeps { held } else { Held::default() }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    updated_at: Time,
    by: Option<Told>,
}

async fn put_data(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>, Query(asked): Asked, sent: Sent) -> Answer<Json<Stored>> {
    let (tile, _, _) = boards.own_tile(caller.clone(), &name, true).await?;
    let base = Base::asked(asked.get("base").map(String::as_str))?;
    let data = boards.sent(&caller, sent).await?;
    let writer = Writer::of(&caller);
    let writer = if asked.get("looked").is_some_and(|looked| looked == "1") { writer.looking() } else { writer };
    let written = boards.write(&writer, &tile, base, data).await?;
    Ok(Json(Stored { updated_at: written.updated_at, by: written.writer.told.clone() }))
}

async fn events(State(boards): State<Boards>, caller: Caller) -> Stream {
    let person = caller.person().unwrap_or(&caller.account);
    let stream = boards.0.kit.live.open().of(&caller).at_most(STREAMS, person).hearing(Topic::Account(Arc::clone(&caller.account)));
    // The workspace wakes for a page of its account, and does not sleep while one is open. What a token listens to is none.
    let is_page = matches!(caller.by, By::Session { .. });
    let stream = if is_page { stream.keeping(boards.0.workspaces.page(&caller.account)) } else { stream };
    boards.parts().iter().fold(stream, |stream, part| part.opens(&caller, stream))
}

/// What is wrong with the draft, for whoever is building it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Check {
    ok: bool,
    problems: Vec<Problem>,
    runtime_errors: Vec<Fault>,
    /// How many pages show the board. Without any, nobody can say what goes wrong in it.
    viewers: usize,
}

async fn check(State(boards): State<Boards>, caller: Caller) -> Answer<Json<Check>> {
    let account = Arc::clone(&caller.account);
    let shown = boards.show(caller, View::Draft, To::Builder).await?;
    let (runtime_errors, problems) = (boards.faults(&account, &shown.board), shown.wrong());
    Ok(Json(Check {
        ok: runtime_errors.is_empty() && problems.iter().all(|problem| problem.level != Level::Error),
        problems,
        runtime_errors,
        viewers: boards.0.kit.live.hearing(&Topic::Account(account)),
    }))
}

/// Something went wrong in a tile while a page showed it.
#[derive(Deserialize)]
struct Failed {
    widget: TileName,
    message: String,
    #[serde(default)]
    stack: String,
    #[serde(default)]
    view: View,
}

async fn fault(State(boards): State<Boards>, caller: Caller, sent: Sent) -> Answer<Json<serde_json::Value>> {
    let Failed { widget, message, stack, view } = sent.json(FAULT_MOST).await?;
    let tile = TileId { owner: caller.account, name: widget };
    boards.fails(&tile, view, &message, &stack).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn snapshot(State(boards): State<Boards>, caller: Caller, Path(view): Path<String>, sent: Sent) -> Answer<Json<serde_json::Value>> {
    let view = View::named(&view).ok_or_else(|| Refusal::missing("unknown_snapshot", "the snapshot kind is \"draft\" or \"published\""))?;
    boards.counts(&boards.0.uploads, &caller, "snapshot")?;
    let upload = boards.0.space.take_in(&caller.account, sent, upload::MOST, move |body| Upload::read(body, view)).await?;
    let account = Arc::clone(&caller.account);
    boards.take(&account, view, upload, move |everyone| caller.still(everyone)).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn put_history(State(boards): State<Boards>, caller: Caller, sent: Sent) -> Answer<Json<serde_json::Value>> {
    boards.counts(&boards.0.commits, &caller, "history")?;
    let commits = boards.0.space.take_in(&caller.account, sent, commits::MOST, Commits::read).await?;
    boards.keep_commits(&caller, commits).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Serialize)]
struct History {
    #[serde(flatten)]
    commits: commits::Shown,
    workspace: Status,
}

async fn history(State(boards): State<Boards>, caller: Caller) -> Answer<Json<History>> {
    let (account, workspaces) = (Arc::clone(&caller.account), boards.0.workspaces.clone());
    let workspace = boards.0.kit.look_at_all(move |everyone| workspaces.status(everyone, &account)).await?;
    Ok(Json(History { commits: boards.commits(&caller.account).await?, workspace }))
}

impl Base {
    /// `?base=`: the `updatedAt` that the change was made from; empty or `null` where nothing was stored. Left out, the
    /// write replaces whatever is there.
    pub fn asked(base: Option<&str>) -> Answer<Self> {
        Ok(match base {
            None => Self::Any,
            Some("" | "null") => Self::Nothing,
            Some(time) => {
                Self::From(time.parse().map_err(|_| Refusal::invalid("invalid_base", "base is the updatedAt the change was based on, or empty for \"nothing stored yet\""))?)
            }
        })
    }
}

impl Boards {
    /// Counts an upload before any of it is read.
    fn counts(&self, uploads: &Rate<Arc<str>>, caller: &Caller, what: &str) -> Answer<()> {
        let taken = uploads.take(Arc::clone(&caller.account), self.0.kit.clock.now());
        taken.map_err(|wait| Refusal::too_many(wait, format!("too many {what} uploads for this workspace; try again in a moment")))
    }

    /// The tile of their own that a request names, and whether something is kept for it.
    async fn own_tile(&self, caller: Caller, name: &str, writes: bool) -> Answer<(TileId, Attempt, bool)> {
        let name: TileName =
            name.try_into().map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))?;
        let (draft, published) = (self.board(&caller.account, View::Draft).await?, self.board(&caller.account, View::Published).await?);
        let keeps = draft.tiles.get(&name).is_none_or(|tile| tile.manifest.kind.reach() != Reach::Owner);
        // An app learns nothing of what the assistant knows, not even that there is a tile of it.
        let is_told = keeps || !matches!(caller.by, By::App { .. });
        if !is_told || !draft.has(&name) && !published.has(&name) {
            return Err(unknown_tile(&name));
        }
        let tile = TileId { owner: Arc::clone(&caller.account), name };
        Ok((tile.clone(), Attempt { caller, tile, writes, published }, keeps))
    }
}
