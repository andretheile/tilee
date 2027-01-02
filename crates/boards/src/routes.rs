//! What is asked of the boards over the web.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{get, post, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Stream, Topic};
use tilee_kit::typed::{Body, Done};
use tilee_kit::{Answer, By, Caller, Everyone, Refusal, Routes, Run, Sent, Time, Who, typed};
use tilee_rules::board::{Arrangement, Board as Layout, Entry, TileRef, layout_from_page, order_from_page};
use tilee_rules::json;
use tilee_rules::manifest::Reach;
use tilee_rules::names::TileName;
use tilee_rules::problems::{Level, Problem};
use tilee_rules::theme::{ForPage, OwnLook, Theme};
use tilee_storage::sharing::Told;
use tilee_storage::tiles::ProposalAnswer;
use tilee_workspaces::{Pairing, Status};

use crate::commits::{self, Commits};
use crate::contents::{Attempt, Base, Data, Held, Writer, Written, not_shared, unknown_tile};
use crate::earlier::History;
use crate::edit::Edit;
use crate::faults::Fault;
use crate::handover::HandOverStands;
use crate::own::Answered;
use crate::past::{Past, TilePast};
use crate::proposed::Waiting;
use crate::reading::{Ended, Reading};
use crate::shown::{Fields, OnBoard, To};
use crate::upload::{self, Upload, is_commit};
use crate::{Boards, TileId, View, standard_look};

/// At most this many pages of a person hear what happens. One more ends the oldest's connection.
const STREAMS: usize = 12;
const FAULT_MOST: usize = 64 * 1024;
const EDIT_MOST: usize = 64 * 1024;
const RESTORE_MOST: usize = 16 * 1024;
const ANSWER_MOST: usize = 1024;
/// What the runner says of a reading beside the contents.
const READ_BESIDE: usize = 32 * 1024;

pub(crate) fn routes(boards: &Boards) -> Routes {
    let on = || boards.clone();
    let of_parts = on();
    let routes = Routes::new()
        .at("/api/board", Who::PERSON, typed::get(board).saying(move |form| of_parts.say(form)).with_state(on()))
        .at("/api/data/{tile}", Who::PERSON | Who::WORKSPACE | Who::CONNECTOR | Who::READING_APP | Who::WRITING_APP, typed::get(data).put(put_data).with_state(on()))
        .at("/api/check", Who::PERSON | Who::WORKSPACE, typed::get(check).with_state(on()))
        .at("/api/events", Who::PERSON, get(events).with_state(on()))
        .at("/api/widget-errors", Who::PERSON, typed::post(fault).with_state(on()))
        .at("/api/widgets/{tile}/contents", Who::PERSON, typed::get(earlier).delete(forget_earlier).with_state(on()))
        .at("/api/widgets/{tile}/contents/undo", Who::PERSON, typed::post(undo).with_state(on()))
        .at("/api/widgets/{tile}/contents/{id}/restore", Who::PERSON, typed::post(put_back).with_state(on()))
        .at("/api/workspace/look", Who::WORKSPACE, post(judge_look));
    if boards.0.kit.settings.is_local() {
        // Its board is a folder, which is changed there.
        return routes;
    }
    routes
        .at("/api/layout", Who::PERSON, typed::put(put_layout).with_state(on()))
        .at("/api/theme", Who::PERSON, typed::put(put_theme).with_state(on()))
        .at("/api/looks/{name}", Who::PERSON, typed::delete(remove_look).with_state(on()))
        .at("/api/widgets/{tile}", Who::PERSON, typed::delete(remove).with_state(on()))
        .at("/api/history", Who::PERSON, typed::get(history).with_state(on()))
        .at("/api/me/workspace", Who::PERSON, typed::get(pairing).with_state(on()))
        .at("/api/history/restore", Who::PERSON, typed::post(restore).with_state(on()))
        .at("/api/widgets/{tile}/history", Who::PERSON, typed::get(tile_history).with_state(on()))
        .at("/api/widgets/{tile}/history/restore", Who::PERSON, typed::post(restore_tile).with_state(on()))
        .at("/api/workspace/runs/{run}/undo", Who::WORKSPACE, post(undo_last).with_state(on()))
        .at("/api/proposed", Who::PERSON, typed::get(proposed).with_state(on()))
        .at("/api/proposed/{id}", Who::PERSON, typed::get(proposal).with_state(on()))
        .at("/api/proposed/{id}/take", Who::PERSON, typed::post(take_over).with_state(on()))
        .at("/api/proposed/{id}/undo", Who::PERSON, typed::post(undo_proposal).with_state(on()))
        .at("/api/proposed/{id}/close", Who::PERSON, typed::post(close).with_state(on()))
        .at("/api/me/workspace/left", Who::PERSON, get(left).with_state(on()))
        .at("/api/intakes/{id}", Who::PERSON, typed::get(reading).with_state(on()))
        .at("/api/workspace/intakes/{id}", Who::WORKSPACE, post(was_read).with_state(on()))
        .at("/api/workspace/handover", Who::WORKSPACE, get(handover).with_state(on()))
        .at("/api/workspace/snapshot/{view}", Who::WORKSPACE, put(snapshot).with_state(on()))
        .at("/api/workspace/history", Who::WORKSPACE, put(put_history).with_state(on()))
}

/// A board as its page gets it.
// The parts add theirs, whose types they alone know (`Part::says`).
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "BoardResponse")]
pub(crate) struct Page<'a> {
    app_name: &'a str,
    mode: Mode,
    /// The handle of the account.
    user: String,
    widget_origin: &'a str,
    #[schemars(with = "Layout")]
    board: &'a Fields,
    theme: ForPage<'a>,
    /// What the board had before the server gave every board the standard look.
    #[serde(skip_serializing_if = "Option::is_none")]
    look_before: Option<ForPage<'a>>,
    /// The person's own.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    looks: Vec<Named<'a>>,
    /// By their names on the board. Of one that cannot be shown, `problems` says why.
    #[schemars(with = "BTreeMap<String, OnBoard<'a>>")]
    widgets: &'a BTreeMap<String, Fields>,
    problems: Vec<Problem>,
    #[serde(flatten)]
    of_a_server: Option<OfServer<'a>>,
    #[serde(flatten)]
    #[schemars(skip)]
    more: &'a Fields,
}

/// Whether the hub is of one board, which is a folder beside it, or has accounts.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "HubMode")]
enum Mode {
    Local,
    Server,
}

/// A look of the person's own, for them to choose.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "OwnLook")]
struct Named<'a> {
    name: &'a TileName,
    #[serde(flatten)]
    look: &'a OwnLook,
}

/// What there is only on a hub with accounts.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OfServer<'a> {
    view: View,
    has_unpublished_changes: bool,
    workspace: Status,
    /// The sites that the board shows in a frame. The page's document has to allow each of them.
    frame_hosts: &'a BTreeSet<String>,
    /// Whether people may have pages here.
    pages: bool,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(inline)]
struct Look {
    /// On a hub with accounts; the draft, unless it is said.
    #[schemars(with = "Option<View>")]
    view: Option<String>,
    /// `1` when the person comes to the board anew.
    visit: Option<String>,
}

async fn board(State(boards): State<Boards>, caller: Caller, Query(Look { view, visit }): Query<Look>) -> Answer<typed::Written<Page<'static>>> {
    let settings = &boards.0.kit.settings;
    let view = match view {
        Some(view) if !settings.is_local() => View::named(&view).ok_or_else(|| Refusal::invalid("invalid_view", "view is \"draft\" or \"published\""))?,
        _ => View::Draft,
    };
    let (account, workspaces) = (Arc::clone(&caller.account), boards.0.workspaces.clone());
    let mut shown = boards.show(caller, view, To::Page { visit: visit.is_some_and(|visit| visit == "1") }).await?;
    let of_the_account = move |everyone: &Everyone<'_>| -> Answer<_> {
        let user = everyone.handle(&account)?.ok_or_else(|| Refusal::unknown("not_signed_in", "this account is gone"))?;
        Ok((user, workspaces.status(everyone, &account)?, standard_look::before(everyone, &account)?))
    };
    let (user, workspace, before) = boards.0.kit.look_at_all(of_the_account).await?;
    let problems = shown.wrong();
    let before = before.map(|before| standard_look::read(&before, &shown.board.looks));
    let of_a_server = OfServer { view, has_unpublished_changes: !shown.board.is_same_as(&shown.other), workspace, frame_hosts: &shown.frames, pages: settings.pages };
    Ok(typed::Written::<Page<'static>>::json(Page {
        app_name: &settings.name,
        mode: if settings.is_local() { Mode::Local } else { Mode::Server },
        user,
        widget_origin: settings.tiles.as_str(),
        board: &shown.layout,
        theme: shown.board.theme.for_page(),
        look_before: before.as_ref().map(Theme::for_page),
        looks: shown.board.looks.iter().map(|(name, look)| Named { name, look }).collect(),
        widgets: &shown.tiles,
        problems,
        of_a_server: (!settings.is_local()).then_some(of_a_server),
        more: &shown.answer,
    }))
}

async fn data(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>) -> Answer<Json<Held>> {
    let (tile, attempt, keeps) = boards.own_tile(caller, &name, false).await?;
    let judges = boards.clone();
    let held = boards.held(&tile, true, move |everyone| judges.judge(&attempt, everyone).map(drop)).await?;
    // What is still there under the name, from a tile that was there before, is not given for it.
    Ok(Json(if keeps { held } else { Held::default() }))
}

/// What a write of a tile's data is made from.
#[derive(Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct MadeFrom {
    /// The `updatedAt` that the change was made from; empty where nothing was stored. Left out, it replaces whatever is
    /// there.
    base: Option<String>,
    /// `1` when the person looked at the tile as it was then.
    looked: Option<String>,
}

impl MadeFrom {
    /// Who makes the write, and what has to be there for it.
    pub fn read(&self, caller: &Caller) -> Answer<(Writer, Base)> {
        let writer = Writer::of(caller);
        let writer = if self.looked.as_deref() == Some("1") { writer.looking() } else { writer };
        Ok((writer, Base::asked(self.base.as_deref())?))
    }
}

/// A write that was made.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PutDataResponse")]
pub struct Wrote {
    updated_at: Time,
    by: Option<Told>,
}

async fn put_data(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>, Query(made): Query<MadeFrom>, sent: Body<Value>) -> Answer<Json<Wrote>> {
    let (tile, _, _) = boards.own_tile(caller.clone(), &name, true).await?;
    let (writer, base) = made.read(&caller)?;
    let data = boards.sent(&caller, sent.sent()).await?;
    Ok(Json(Wrote::of(&*boards.write(&writer, &tile, base, data).await?)))
}

impl Wrote {
    #[must_use]
    pub fn of(written: &Written) -> Self {
        Self { updated_at: written.updated_at, by: written.writer.told.clone() }
    }
}

async fn earlier(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>) -> Answer<Json<History>> {
    Ok(Json(boards.history_of(&boards.own(&caller.account, &name).await?).await?))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "EarlierForgotten")]
struct Forgotten {
    /// How many there were.
    deleted: usize,
}

async fn forget_earlier(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>) -> Answer<Json<Forgotten>> {
    let tile = boards.own(&caller.account, &name).await?;
    Ok(Json(Forgotten { deleted: boards.forget_earlier(&tile).await? }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PutBack {
    /// The version of the contents that the person looks at, or nothing for none.
    base: String,
    /// They want it although the tile may not show it correctly.
    #[serde(default)]
    other_version: bool,
}

async fn put_back(State(boards): State<Boards>, caller: Caller, Path((name, id)): Path<(String, String)>, sent: Body<PutBack>) -> Answer<Json<Wrote>> {
    let tile = boards.own(&caller.account, &name).await?;
    let PutBack { base, other_version } = sent.json(RESTORE_MOST).await?;
    let base = Base::asked(Some(&base))?;
    Ok(Json(Wrote::of(&*boards.put_back(&Writer::of(&caller), &tile, number(&id), base, other_version).await?)))
}

/// The person undoes what their assistant did.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UndoRun {
    /// Whose change of the tile is undone.
    pub run: String,
    /// They want it although the tile may not show it correctly.
    #[serde(default)]
    pub other_version: bool,
}

async fn undo(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>, sent: Body<UndoRun>) -> Answer<Json<Wrote>> {
    let tile = boards.own(&caller.account, &name).await?;
    let UndoRun { run, other_version } = sent.json(RESTORE_MOST).await?;
    Ok(Json(Wrote::of(&*boards.undo(&Writer::of(&caller), &tile, &run, other_version).await?)))
}

/// "Undo that", said to the assistant in a chat.
async fn undo_last(State(boards): State<Boards>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Wrote>> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Asked {
        widget: String,
    }
    let By::Run(Run { id, .. }) = &caller.by else {
        return Err(Refusal::forbidden("run_token_required", "this undo is for the run of an assistant in a chat, with its run token"));
    };
    if **id != *run {
        return Err(Refusal::missing("unknown_run", "there is no such run"));
    }
    boards.count(&caller)?;
    let Asked { widget } = sent.json(RESTORE_MOST).await?;
    let name = TileRef::try_from(&*widget).map_err(|_| Refusal::invalid("invalid_widget_name", "widget is the name of a tile, or @owner/name"))?;
    let tile = boards.meant(&caller.account, &name).await?.ok_or_else(not_shared)?;
    Ok(Json(Wrote::of(&*boards.undo_last(&Writer::of(&caller), &tile).await?)))
}

/// What is asked for by a number that the page was given. No other text is one of something that is kept.
fn number(id: &str) -> i64 {
    id.parse().unwrap_or_default()
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProposedResponse")]
struct AllProposed {
    /// The newest first.
    proposed: Vec<Waiting>,
}

async fn proposed(State(boards): State<Boards>, caller: Caller) -> Answer<Json<AllProposed>> {
    all_proposed(&boards, &caller).await
}

async fn all_proposed(boards: &Boards, caller: &Caller) -> Answer<Json<AllProposed>> {
    Ok(Json(AllProposed { proposed: boards.proposed(&caller.account).await? }))
}

/// One that still waits, with the whole contents.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProposedLookResponse")]
struct WithData {
    proposed: Waiting,
    /// What the tile would hold.
    data: Data,
}

async fn proposal(State(boards): State<Boards>, caller: Caller, Path(id): Path<String>) -> Answer<Json<WithData>> {
    let (proposed, data) = boards.proposal(&caller.account, number(&id)).await?;
    Ok(Json(WithData { proposed, data }))
}

async fn take_over(State(boards): State<Boards>, caller: Caller, Path(id): Path<String>) -> Answer<Json<AllProposed>> {
    boards.take_over(&caller, number(&id)).await?;
    all_proposed(&boards, &caller).await
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UndoProposed {
    #[serde(default)]
    other_version: bool,
}

async fn undo_proposal(State(boards): State<Boards>, caller: Caller, Path(id): Path<String>, sent: Body<UndoProposed>) -> Answer<Json<AllProposed>> {
    let UndoProposed { other_version } = sent.json(ANSWER_MOST).await?;
    boards.undo_proposal(&caller, number(&id), other_version).await?;
    all_proposed(&boards, &caller).await
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CloseProposed {
    answer: No,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum No {
    No,
    /// It is to be made again.
    Again,
}

async fn close(State(boards): State<Boards>, caller: Caller, Path(id): Path<String>, sent: Body<CloseProposed>) -> Answer<Json<AllProposed>> {
    let CloseProposed { answer } = sent.json(ANSWER_MOST).await?;
    let answer = match answer {
        No::No => ProposalAnswer::No,
        No::Again => ProposalAnswer::Again,
    };
    boards.close(&caller, number(&id), answer).await?;
    all_proposed(&boards, &caller).await
}

async fn reading(State(boards): State<Boards>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Reading>> {
    Ok(Json(boards.reading(&caller.account, &id)?))
}

async fn was_read(State(boards): State<Boards>, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    let ended = Data::around(sent, READ_BESIDE).await?;
    let ended = Ended::deserialize(ended).map_err(|error| Refusal::invalid("invalid_body", error.to_string()))?;
    boards.was_read(&caller, &id, ended).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "WorkspacePairing")]
struct WithHandOver {
    #[serde(flatten)]
    pairing: Pairing,
    #[serde(flatten)]
    handover: HandOverStands,
}

/// Where the board of a person lives, what else they may choose, and how its hand-over to their workspace stands.
async fn pairing(State(boards): State<Boards>, caller: Caller) -> Answer<Json<WithHandOver>> {
    let (workspaces, account) = (boards.0.workspaces.clone(), Arc::clone(&caller.account));
    let look = move |everyone: &Everyone<'_>| Ok((workspaces.pairing(everyone, &caller)?, everyone.moving(&caller.account)?.handover));
    let (pairing, waits) = boards.0.kit.look_at_all(look).await?;
    Ok(Json(WithHandOver { pairing, handover: boards.hand_over_stands(&account, waits).await? }))
}

async fn events(State(boards): State<Boards>, caller: Caller) -> Stream {
    let person = caller.person().unwrap_or(&caller.account);
    let stream = boards.0.kit.live.open().of(&caller).at_most(STREAMS, person).hearing(Topic::Account(Arc::clone(&caller.account)));
    let stream = if caller.runs_server() { stream.hearing(Topic::Operators) } else { stream };
    // The workspace wakes for a page of its account, and does not sleep while one is open. What a token listens to is none.
    let is_page = matches!(caller.by, By::Session { .. });
    let stream = if is_page { stream.keeping(boards.0.workspaces.page(&caller.account)) } else { stream };
    boards.parts().iter().fold(stream, |stream, part| part.opens(&caller, stream))
}

/// What is wrong with the draft, for whoever is building it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CheckResponse")]
struct Check {
    ok: bool,
    problems: Vec<Problem>,
    runtime_errors: Vec<Fault>,
    /// How many pages show the board. Without any, nobody can say what goes wrong in it.
    viewers: usize,
}

async fn check(State(boards): State<Boards>, caller: Caller) -> Answer<Json<Check>> {
    let account = Arc::clone(&caller.account);
    let mut shown = boards.show(caller, View::Draft, To::Builder).await?;
    let (runtime_errors, problems) = (boards.faults(&account, &shown.board), shown.wrong());
    Ok(Json(Check {
        ok: runtime_errors.is_empty() && problems.iter().all(|problem| problem.level != Level::Error),
        problems,
        runtime_errors,
        viewers: boards.0.kit.live.hearing(&Topic::Account(account)),
    }))
}

/// Something went wrong in a tile while a page showed it.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TileFailed")]
struct Failed {
    widget: TileName,
    message: String,
    #[serde(default)]
    stack: String,
    #[serde(default)]
    view: View,
}

async fn fault(State(boards): State<Boards>, caller: Caller, sent: Body<Failed>) -> Answer<Json<Done>> {
    let Failed { widget, message, stack, view } = sent.json(FAULT_MOST).await?;
    let tile = TileId { owner: caller.account, name: widget };
    boards.fails(&tile, view, &message, &stack).await?;
    Ok(Json(Done::IT_IS))
}

/// By this an upload says which hand-over it is made from.
const HANDOVER: &str = "x-board-handover";

async fn handover(State(boards): State<Boards>, caller: Caller) -> Answer<Json<serde_json::Value>> {
    boards.counts(&boards.0.takings_over, &caller, "hand-over")?;
    Ok(Json(json!({ "handover": boards.hands_over(&caller).await? })))
}

async fn snapshot(State(boards): State<Boards>, caller: Caller, Path(view): Path<String>, headers: HeaderMap, sent: Sent) -> Answer<Json<serde_json::Value>> {
    let view = View::named(&view).ok_or_else(|| Refusal::missing("unknown_snapshot", "the snapshot kind is \"draft\" or \"published\""))?;
    boards.counts(&boards.0.uploads, &caller, "snapshot")?;
    let takes = headers.get(HANDOVER).and_then(|id| id.to_str().ok()).map(str::to_owned);
    boards.is_awaited(&caller, takes.clone()).await?;
    let upload = boards.0.space.take_in(&caller.account, sent, upload::MOST, move |body| Upload::read(&body, view)).await?;
    boards.take(&caller, view, upload, takes).await?;
    Ok(Json(json!({ "ok": true })))
}

/// What a workspace did not take of the board that the hub handed over, as a file.
async fn left(State(boards): State<Boards>, caller: Caller) -> Answer<Response> {
    let left = boards.left(&caller.account).await?.ok_or_else(|| Refusal::missing("not_found", "nothing of a hand-over is kept for this account"))?;
    let name = format!("attachment; filename=\"board-not-taken-{}.json\"", &left.at.to_string()[..10]);
    let body = json!({ "handover": left.id, "at": left.at, "until": left.until, "by": left.by, "files": left.files });
    Ok(([(header::CONTENT_DISPOSITION, name.as_str()), (header::CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

async fn put_history(State(boards): State<Boards>, caller: Caller, sent: Sent) -> Answer<Json<serde_json::Value>> {
    boards.counts(&boards.0.commits, &caller, "history")?;
    let commits = boards.0.space.take_in(&caller.account, sent, commits::MOST, |body| Commits::read(&body)).await?;
    boards.keep_commits(&caller, commits).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn history(State(boards): State<Boards>, caller: Caller) -> Answer<Json<Past>> {
    Ok(Json(boards.past(&caller.account).await?))
}

async fn tile_history(State(boards): State<Boards>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<TilePast>> {
    Ok(Json(boards.past_of(&caller.account, tile_name(&tile)?).await?))
}

/// A change that was made, or that the workspace was asked for.
type Edited = (StatusCode, typed::Written<Answered<'static>>);

/// The state that somebody goes back to.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "RestoreAsked")]
struct Back {
    sha: String,
}

async fn restore(State(boards): State<Boards>, caller: Caller, sent: Body<Back>) -> Answer<Edited> {
    let state = state(sent).await?;
    Ok(boards.change(&caller, Edit::Restore { state, tile: None }).await?.answer())
}

async fn restore_tile(State(boards): State<Boards>, caller: Caller, Path(tile): Path<String>, sent: Body<Back>) -> Answer<Edited> {
    let tile = tile_name(&tile)?;
    let state = state(sent).await?;
    Ok(boards.change(&caller, Edit::Restore { state, tile: Some(tile) }).await?.answer())
}

async fn state(sent: Body<Back>) -> Answer<String> {
    let Back { sha } = sent.json(RESTORE_MOST).await?;
    if is_commit(&sha) { Ok(sha) } else { Err(Refusal::invalid("invalid_body", "sha: sha must be a commit sha")) }
}

/// What is sent of an arrangement or a look. `None` when it is no JSON.
async fn sent_edit<T>(sent: Body<T>) -> Answer<Option<Value>> {
    Ok(json::parse(&String::from_utf8_lossy(&sent.sent().bytes(EDIT_MOST).await?)).ok())
}

/// `{ "pinned" }` arranges the board, and `{ "page" }` the person's public page.
async fn put_layout(State(boards): State<Boards>, caller: Caller, sent: Body<Arrangement>) -> Answer<Edited> {
    let body = sent_edit(sent).await?.unwrap_or_default();
    let is_page = body.get("page").is_some();
    if is_page && !boards.0.kit.settings.pages {
        return Err(Refusal::conflict("pages_off", "this server has no pages (PAGES is off)"));
    }
    let draft = boards.board(&caller.account, View::Draft).await?;
    let has = |tile: &str| draft.has(tile);
    let wrong = |why| Refusal::invalid("invalid_layout", why);
    let edit = if is_page {
        Edit::Page(order_from_page(&body, has).map_err(wrong)?)
    } else {
        let layout = layout_from_page(&body, has).map_err(wrong)?;
        for tile in layout.iter().flat_map(Entry::tiles).filter(|tile| !tile.name.is_own() && !draft.layout.has(&tile.name.to_string())) {
            if !boards.is_shared_with(&caller.account, &tile.name).await? {
                return Err(wrong(format!("{} is not shared with you", tile.name)));
            }
        }
        Edit::Layout(layout)
    };
    Ok(boards.change(&caller, edit).await?.answer())
}

async fn put_theme(State(boards): State<Boards>, caller: Caller, sent: Body<Theme>) -> Answer<Edited> {
    let sent = sent_edit(sent).await?.unwrap_or_default();
    let draft = boards.board(&caller.account, View::Draft).await?;
    let theme = Theme::from_page(&sent, &draft.looks).map_err(|why| Refusal::invalid("invalid_theme", why))?;
    Ok(boards.change(&caller, Edit::Theme(theme)).await?.answer())
}

async fn remove_look(State(boards): State<Boards>, caller: Caller, Path(name): Path<String>) -> Answer<Edited> {
    let name: Option<TileName> = name.try_into().ok();
    let draft = boards.board(&caller.account, View::Draft).await?;
    let name = name.filter(|name| draft.looks.has(name)).ok_or_else(|| Refusal::missing("unknown_look", "there is no such look on the board"))?;
    Ok(boards.change(&caller, Edit::Look { name, text: None, wear: None }).await?.answer())
}

/// The text of a look's file, before it is on the board: what the board would show of it, or everything that is wrong.
async fn judge_look(sent: Sent) -> Answer<Json<Value>> {
    let text = sent.bytes(EDIT_MOST).await?;
    Ok(Json(match OwnLook::read(&String::from_utf8_lossy(&text)) {
        Ok(look) => json!({ "look": look, "moved": look.moved() }),
        Err(faults) => json!({ "problems": faults }),
    }))
}

async fn remove(State(boards): State<Boards>, caller: Caller, Path(tile): Path<String>) -> Answer<Edited> {
    Ok(boards.change(&caller, Edit::Remove(tile_name(&tile)?)).await?.answer())
}

/// The name of a tile as a request has it.
pub(crate) fn tile_name(name: &str) -> Answer<TileName> {
    name.try_into().map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))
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
    pub(crate) async fn own_tile(&self, caller: Caller, name: &str, writes: bool) -> Answer<(TileId, Attempt, bool)> {
        let tile = self.own(&caller.account, name).await?;
        let (draft, published) = (self.board(&caller.account, View::Draft).await?, self.board(&caller.account, View::Published).await?);
        let keeps = draft.tiles.get(&tile.name).is_none_or(|tile| tile.manifest.kind.reach() != Reach::Owner);
        // An app learns nothing of what the assistant knows, not even that there is a tile of it.
        if !keeps && matches!(caller.by, By::App { .. }) {
            return Err(unknown_tile(&tile.name));
        }
        Ok((tile.clone(), Attempt { caller, tile, writes, published }, keeps))
    }
}
