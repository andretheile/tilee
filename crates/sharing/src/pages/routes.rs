//! `/api/pages`: the page of an account, for whoever comes by.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{MethodRouter, get};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_boards::{Address, Held, TileId};
use tilee_kit::clients::Client;
use tilee_kit::live::{Stream, Topic};
use tilee_kit::typed;
use tilee_kit::{Answer, Caller, Refusal, Routes, Who};
use tilee_rules::board;
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_rules::theme::ForPage;
use tilee_storage::Kind;

use super::{Guest, Sight, Viewer, no_page};
use crate::Sharing;
use crate::others::{Frame, Site};

type Asked = Query<HashMap<String, String>>;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    let read_only = || MethodRouter::new().put(nothing).post(nothing).patch(nothing).delete(nothing);
    Routes::new()
        .at("/api/pages/{handle}", Who::STRANGERS, typed::get(page).with_state(this()))
        .at("/api/pages/{handle}", Who::STRANGERS, read_only())
        .at("/api/pages/{handle}/data/{tile}", Who::STRANGERS, get(data).with_state(this()))
        .at("/api/pages/{handle}/data/{tile}", Who::STRANGERS, read_only())
        .at("/api/pages/{handle}/events", Who::STRANGERS, get(events).with_state(this()))
        .at("/api/pages/{handle}/events", Who::STRANGERS, read_only())
        .at("/api/pages/{handle}/{*rest}", Who::STRANGERS, read_only())
}

/// As whom the page's owner wants to look at it; it means nothing for anybody else.
#[derive(Deserialize, JsonSchema)]
#[schemars(inline)]
struct LooksAs {
    r#as: Option<String>,
}

/// What a visitor sees of an account's page.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AccountPage")]
struct Seen {
    app_name: String,
    owner: Owner,
    theme: ForPage<'static>,
    layout: Vec<board::Tile>,
    widgets: BTreeMap<TileName, OnPage>,
    background: Option<Background>,
    /// Search engines may list it.
    indexing: bool,
    viewer: Viewer,
    /// The hosts of other sites that its tiles show.
    frame_hosts: BTreeSet<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageOwner")]
struct Owner {
    handle: String,
    name: String,
    about: String,
    kind: Kind,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PageWidget")]
struct OnPage {
    manifest: Manifest,
    revision: String,
    /// Where its document is for this visitor, or the site that it shows.
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    embed: Option<Frame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    site: Option<Site>,
}

/// The owner's picture.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Background {
    url: String,
}

async fn page(State(this): State<Arc<Sharing>>, caller: Option<Caller>, Path(handle): Path<String>, Query(LooksAs { r#as }): Query<LooksAs>) -> Answer<Json<Seen>> {
    let Guest { owner, visitor, viewer } = this.comes(handle, caller.as_ref(), r#as).await?;
    let sight = this.sight(&owner, &visitor).await?.ok_or_else(no_page)?;
    let (frame_hosts, theme) = (sight.frames(), sight.theme());
    let Sight { whose, page, layout, tiles, picture, .. } = sight;
    let widgets = tiles.into_iter().map(|(name, super::OnPage { manifest, look })| {
        let url = this.shows(&manifest, &look, Address::OnPage { tile: look.tile.clone(), visitor: visitor.clone() });
        let embed = manifest.embed.as_ref().map(Frame::of);
        (name, OnPage { manifest, revision: look.revision, url, embed, site: look.site })
    });
    Ok(Json(Seen {
        app_name: this.kit.settings.name.clone(),
        owner: Owner { handle: whose.handle, name: whose.name, about: page.about, kind: whose.kind },
        theme,
        layout,
        widgets: widgets.collect(),
        background: picture.map(|picture| Background { url: picture.address }),
        indexing: page.indexing,
        viewer,
        frame_hosts,
    }))
}

async fn data(State(this): State<Arc<Sharing>>, caller: Option<Caller>, Path((handle, tile)): Path<(String, String)>, Query(mut asked): Asked) -> Answer<Json<Held>> {
    let Guest { owner, visitor, .. } = this.comes(handle, caller.as_ref(), asked.remove("as")).await?;
    let tile = TileId { owner, name: tile.try_into().map_err(|_| no_page())? };
    let seen = this.boards.seen(visitor, &tile).await?.ok_or_else(no_page)?;
    Ok(Json(this.boards.contents(&tile, seen.named).await?))
}

/// It ends with the page, and with the session of whoever is signed in.
async fn events(State(this): State<Arc<Sharing>>, caller: Option<Caller>, client: Client, Path(handle): Path<String>, Query(mut asked): Asked) -> Answer<Stream> {
    let Guest { owner, visitor, .. } = this.comes(handle, caller.as_ref(), asked.remove("as")).await?;
    let stream = this.visits.open(&this.kit.live, &Topic::Page(Arc::clone(&owner)), client, "views of this page")?;
    let stream = if let Some(caller) = &caller { stream.of(caller) } else { stream };
    let (visit, stream) = this.visits.enter(&this, &owner, &visitor, stream);
    // What changes while this looks is seen by the next look, which waits for this one.
    let mut saw = visit.saw.lock().await;
    *saw = this.sight(&owner, &visitor).await?.ok_or_else(no_page)?.mark()?;
    drop(saw);
    Ok((this.greets)(stream))
}

async fn nothing() -> Refusal {
    Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "read_only", "a page is read-only")
}
