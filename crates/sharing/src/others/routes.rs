//! `/api/shared`: the tiles that others share with whoever asks, and what they hold.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{MethodRouter, delete, get, put};
use serde::Serialize;
use serde_json::{Value, json};
use tilee_boards::{Base, Held, TileId, Writer};
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Time, Who};
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_storage::sharing::Told;
use tilee_storage::{Access, Named, Visitor, Way};

use super::Theirs;
use crate::Sharing;
use crate::people::Knows;
use crate::tells::Again;

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    // Of somebody else's tile nothing can be changed but what it holds.
    let read_only = || MethodRouter::new().put(nothing_else).post(nothing_else).patch(nothing_else).delete(nothing_else);
    Routes::new()
        .at("/api/shared", Who::PERSON, get(all).with_state(this()))
        .at("/api/shared", Who::PERSON, read_only())
        .at("/api/shared/{owner}", Who::PERSON, delete(leave).with_state(this()))
        .at("/api/shared/{owner}/{tile}/data", Who::PERSON | Who::READING_APP | Who::WRITING_APP, get(data).put(put_data).with_state(this()))
        .at("/api/shared/{owner}/{tile}/data", Who::PERSON, MethodRouter::new().post(nothing_else).patch(nothing_else).delete(nothing_else))
        .at("/api/shared/{owner}", Who::PERSON, put(nothing_else).post(nothing_else).patch(nothing_else))
        .at("/api/shared/{owner}/{tile}", Who::PERSON, read_only())
        .at("/api/shared/{owner}/{tile}/{*rest}", Who::PERSON, read_only())
        .at("/api/workspace/shared-with-me", Who::WORKSPACE | Who::READING_APP, get(for_workspace).with_state(this()))
}

/// A tile in the list of what others share.
#[derive(Serialize)]
struct Listed {
    #[serde(rename = "ref")]
    address: String,
    owner: Named,
    name: TileName,
    manifest: Manifest,
    revision: String,
    via: Vec<Way>,
    access: Access,
    /// An agent has no page that could show it.
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    people: Option<Knows>,
}

impl Listed {
    fn of(tile: Theirs) -> Self {
        let address = tile.address();
        let Theirs { owner, manifest, look, via, access, .. } = tile;
        Self { address, owner, name: look.tile.name, manifest, revision: look.revision, via, access, url: None, people: None }
    }
}

async fn all(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Value>> {
    let shared = this.shared_with(&caller.account).await?.into_iter().map(|mut tile| {
        let (url, people) = (Some(this.shows_to(&caller.account, &tile)), tile.people.take());
        Listed { url, people, ..Listed::of(tile) }
    });
    Ok(Json(json!({ "widgets": shared.collect::<Vec<_>>() })))
}

async fn for_workspace(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Value>> {
    let shared = this.shared_with(&caller.account).await?.into_iter().map(Listed::of);
    Ok(Json(json!({ "widgets": shared.collect::<Vec<_>>() })))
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

async fn data(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>) -> Answer<Json<Held>> {
    let tile = this.tile_of(&owner, &tile).await?;
    let seen = this.boards.seen(Visitor::User { id: caller.account.to_string() }, &tile).await?.ok_or_else(not_shared)?;
    Ok(Json(this.boards.contents(&tile, seen.named).await?))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    updated_at: Time,
    by: Option<Told>,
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
    let tile = this.tile_of(&owner, &tile).await?;
    // Their own is not one that is shared with them.
    if tile.owner == caller.account {
        return Err(not_shared());
    }
    let base = Base::asked(asked.get("base").map(String::as_str))?;
    let data = this.boards.sent(&caller, sent).await?;
    let writer = Writer::of(&caller);
    let writer = if asked.get("looked").is_some_and(|looked| looked == "1") { writer.looking() } else { writer };
    let written = this.boards.write(&writer, &tile, base, data).await?;
    Ok(Json(Stored { updated_at: written.updated_at, by: written.writer.told.clone() }))
}

/// The person no longer wants what somebody shares with them alone; a list is left where the lists are. The answer is the
/// same whether that was anything.
async fn leave(State(this): State<Arc<Sharing>>, caller: Caller, Path(owner): Path<String>) -> Answer<Json<Value>> {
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
    Ok(Json(json!({ "ok": true })))
}

async fn nothing_else() -> Refusal {
    let why = "only the data of a widget shared with you to edit can be changed, at /api/shared/<owner>/<widget>/data";
    Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "read_only", why)
}
