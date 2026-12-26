//! `/api/shared`: the tiles that others share with whoever asks, and what they hold.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse as _, Response};
use axum::routing::{MethodRouter, post, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Base, TileId, Writer, Written};
use tilee_kit::typed::{Done, delete, get};
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Time, Who};
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_storage::sharing::Told;
use tilee_storage::{Access, Named, Visitor};

use super::{Theirs, Via};
use crate::Sharing;
use crate::people::Knows;
use crate::servers::{From, Taken};
use crate::tells::Again;

/// The name of a run is short.
const UNDO_MOST: usize = 16 * 1024;

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    // Of somebody else's tile nothing can be changed but what it holds.
    let read_only = || MethodRouter::new().put(nothing_else).post(nothing_else).patch(nothing_else).delete(nothing_else);
    Routes::new()
        .at("/api/shared", Who::PERSON, get(all).with_state(this()))
        .at("/api/shared", Who::PERSON, read_only())
        .at("/api/shared/{owner}", Who::PERSON, delete(leave).with_state(this()))
        .at("/api/shared/{owner}/{tile}/data", Who::PERSON | Who::READING_APP | Who::WRITING_APP, axum::routing::get(data).put(put_data).with_state(this()))
        .at("/api/shared/{owner}/{tile}/data", Who::PERSON, MethodRouter::new().post(nothing_else).patch(nothing_else).delete(nothing_else))
        .at("/api/shared/{owner}/{tile}/contents/undo", Who::PERSON, post(undo).with_state(this()))
        .at("/api/shared/{owner}", Who::PERSON, put(nothing_else).post(nothing_else).patch(nothing_else))
        .at("/api/shared/{owner}/{tile}", Who::PERSON, read_only())
        .at("/api/shared/{owner}/{tile}/{*rest}", Who::PERSON, read_only())
        .at("/api/workspace/shared-with-me", Who::WORKSPACE | Who::READING_APP, axum::routing::get(for_workspace).with_state(this()))
}

/// A tile in the list of what others share, as an agent of whoever has it is told of it.
#[derive(Serialize, JsonSchema)]
struct Listed {
    #[serde(rename = "ref")]
    address: String,
    owner: Named,
    name: TileName,
    manifest: Manifest,
    revision: String,
    via: Via,
    access: Access,
}

/// A tile in the list of what others share, as their page has it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "SharedWidget")]
struct Shown {
    #[serde(flatten)]
    tile: Listed,
    /// Where its document is for whoever asked.
    url: String,
    /// The tile knows its people, and they are one of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    people: Option<Knows>,
    /// For a tile that is on another one.
    #[serde(skip_serializing_if = "Option::is_none")]
    server: Option<From>,
}

impl Listed {
    fn of(tile: Theirs) -> Self {
        let address = tile.address();
        let Theirs { owner, manifest, look, via, access, .. } = tile;
        Self { address, owner, name: look.tile.name, manifest, revision: look.revision, via: Via::Here(via), access }
    }

    /// One on another server is there to look at.
    fn of_far(Taken { address, owner, manifest, revision, .. }: Taken) -> Self {
        let name = address.name.clone();
        Self { address: address.to_string(), owner, name, manifest, revision, via: Via::SERVER, access: Access::View }
    }
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "SharedWidgets")]
struct All {
    widgets: Vec<Shown>,
}

/// Near ones first, and then those from other servers.
async fn all(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<All>> {
    let viewer = &caller.account;
    let near = this.shared_with(viewer).await?.into_iter().map(|mut tile| {
        let (url, people) = (this.shows_to(viewer, &tile), tile.people.take());
        Shown { tile: Listed::of(tile), url, people, server: None }
    });
    let (mut widgets, far) = (near.collect::<Vec<_>>(), this.taken(viewer).await?);
    widgets.extend(far.into_iter().map(|(servers, tile)| Shown { url: servers.url(viewer, &tile), server: Some(tile.server.clone()), tile: Listed::of_far(tile), people: None }));
    Ok(Json(All { widgets }))
}

async fn for_workspace(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Value>> {
    let (near, far) = (this.shared_with(&caller.account).await?, this.taken(&caller.account).await?);
    let far = far.into_iter().map(|(_, tile)| Listed::of_far(tile));
    Ok(Json(json!({ "widgets": near.into_iter().map(Listed::of).chain(far).collect::<Vec<_>>() })))
}

/// One answer for every reason: it is not shared with them, there is no such account or tile, it is not published, or it is
/// their own.
fn not_shared() -> Refusal {
    Refusal::missing("not_found", "this widget is not shared with you")
}

impl Sharing {
    /// The tile that a request names by its owner's handle, which nobody may have.
    async fn tile_of(&self, owner: &str, tile: &str) -> Answer<TileId> {
        let name = tile.try_into().map_err(|_| not_shared())?;
        let owner = self.account_called(owner).await?.ok_or_else(not_shared)?;
        Ok(TileId { owner: owner.into(), name })
    }
}

/// The tile that somebody wants to change. Their own is not one that is shared with them.
async fn tile_to_change(this: &Sharing, caller: &Caller, owner: &str, tile: &str) -> Answer<TileId> {
    Some(this.tile_of(owner, tile).await?).filter(|tile| tile.owner != caller.account).ok_or_else(not_shared)
}

async fn data(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>) -> Answer<Response> {
    if let Some((servers, tile)) = this.far(&format!("@{owner}/{tile}")) {
        return Ok(Json(servers.holds(&caller.account, tile).await?.ok_or_else(not_shared)?).into_response());
    }
    let tile = this.tile_of(&owner, &tile).await?;
    let seen = this.boards.seen(Visitor::User { id: caller.account.to_string() }, &tile).await?.ok_or_else(not_shared)?;
    Ok(Json(this.boards.contents(&tile, seen.named).await?).into_response())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    updated_at: Time,
    by: Option<Told>,
}

impl Stored {
    fn of(written: &Written) -> Self {
        Self { updated_at: written.updated_at, by: written.writer.told.clone() }
    }
}

/// Somebody who may change the tile does, as its owner does in their own; or their assistant in a chat, or an app of theirs.
/// It is recorded as theirs, whichever of these made it.
async fn put_data(
    State(this): State<Arc<Sharing>>,
    caller: Caller,
    Path((owner, tile)): Path<(String, String)>,
    Query(asked): Query<HashMap<String, String>>,
    sent: Sent,
) -> Answer<Json<Stored>> {
    let tile = tile_to_change(&this, &caller, &owner, &tile).await?;
    let base = Base::asked(asked.get("base").map(String::as_str))?;
    let data = this.boards.sent(&caller, sent).await?;
    let writer = Writer::of(&caller);
    let writer = if asked.get("looked").is_some_and(|looked| looked == "1") { writer.looking() } else { writer };
    Ok(Json(Stored::of(&*this.boards.write(&writer, &tile, base, data).await?)))
}

/// They undo what their own assistant changed there: only that one change. What the tile held before is not said.
async fn undo(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>, sent: Sent) -> Answer<Json<Stored>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Asked {
        run: String,
        #[serde(default)]
        other_version: bool,
    }
    let tile = tile_to_change(&this, &caller, &owner, &tile).await?;
    let Asked { run, other_version } = sent.json(UNDO_MOST).await?;
    Ok(Json(Stored::of(&*this.boards.undo(&Writer::of(&caller), &tile, &run, other_version).await?)))
}

/// The person no longer wants what somebody shares with them alone; a list is left where the lists are. The answer is the
/// same whether that was anything.
async fn leave(State(this): State<Arc<Sharing>>, caller: Caller, Path(owner): Path<String>) -> Answer<Json<Done>> {
    if let Some(owner) = this.account_called(&owner).await? {
        let (person, account) = (caller.account.to_string(), owner.clone());
        let left = this.change(&caller, &owner, move |everyone, _, tells| {
            if !everyone.leave(&person, &account)?.is_empty() {
                // Whoever left by themself is not told that the owner stopped.
                everyone.forget_titles(&person, &account)?;
                tells.again(Again::Shares, [&account, &person]);
                tells.shared([person]);
                tells.page();
            }
            Ok(())
        });
        left.await?;
    }
    Ok(Json(Done::IT_IS))
}

async fn nothing_else() -> Refusal {
    let why = "only the data of a widget shared with you to edit can be changed, at /api/shared/<owner>/<widget>/data";
    Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "read_only", why)
}
