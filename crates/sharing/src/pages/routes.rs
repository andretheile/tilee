//! `/api/pages`: the page of an account, for whoever comes by.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{MethodRouter, get};
use serde_json::{Value, json};
use tilee_boards::{Address, Held, TileId};
use tilee_kit::clients::Client;
use tilee_kit::live::{Stream, Topic};
use tilee_kit::{Answer, Caller, Refusal, Routes, Who};
use tilee_rules::names::TileName;

use super::{Guest, Sight, no_page};
use crate::Sharing;
use crate::others::frame;

type Asked = Query<HashMap<String, String>>;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    let read_only = || MethodRouter::new().put(nothing).post(nothing).patch(nothing).delete(nothing);
    Routes::new()
        .at("/api/pages/{handle}", Who::STRANGERS, get(page).with_state(this()))
        .at("/api/pages/{handle}", Who::STRANGERS, read_only())
        .at("/api/pages/{handle}/data/{tile}", Who::STRANGERS, get(data).with_state(this()))
        .at("/api/pages/{handle}/data/{tile}", Who::STRANGERS, read_only())
        .at("/api/pages/{handle}/events", Who::STRANGERS, get(events).with_state(this()))
        .at("/api/pages/{handle}/events", Who::STRANGERS, read_only())
        .at("/api/pages/{handle}/{*rest}", Who::STRANGERS, read_only())
}

async fn page(State(this): State<Arc<Sharing>>, caller: Option<Caller>, Path(handle): Path<String>, Query(mut asked): Asked) -> Answer<Json<Value>> {
    let Guest { owner, visitor, viewer } = this.comes(handle, caller.as_ref(), asked.remove("as")).await?;
    let sight = this.sight(&owner, &visitor).await?.ok_or_else(no_page)?;
    let frames = sight.frames();
    let Sight { whose, page, theme, layout, tiles, picture } = sight;
    let tiles = tiles.into_iter().map(|(name, tile)| {
        let url = this.shows(&tile.manifest, &tile.look, Address::OnPage { tile: tile.look.tile.clone(), visitor: visitor.clone() });
        let mut shown = json!({ "manifest": tile.manifest, "revision": tile.look.revision, "url": url });
        if let Some(embed) = &tile.manifest.embed {
            shown["embed"] = frame(embed);
        }
        if let Some(site) = &tile.look.site {
            shown["site"] = json!(site);
        }
        (name, shown)
    });
    Ok(Json(json!({
        "appName": this.kit.settings.name,
        "owner": { "handle": whose.handle, "name": whose.name, "about": page.about, "kind": whose.kind },
        "theme": theme.for_visitors(),
        "layout": layout,
        "widgets": tiles.collect::<BTreeMap<TileName, Value>>(),
        "background": picture.map(|picture| json!({ "url": picture.address })),
        "indexing": page.indexing,
        "viewer": viewer,
        "frameHosts": frames,
    })))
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
