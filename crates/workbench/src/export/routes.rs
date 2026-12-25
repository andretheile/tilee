//! Its routes: one for the person, and one for the workspace that is asked for its files.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderName, header};
use axum::response::IntoResponse;
use axum::routing::{post, put};
use serde::Deserialize;
use serde_json::json;
use tilee_kit::{Answer, Caller, Routes, Sent, Who};

use super::{Download, Exports};

type This = State<Arc<Exports>>;

const FROM: HeaderName = HeaderName::from_static("x-export-from");
const LEFT: HeaderName = HeaderName::from_static("x-export-left");

pub(crate) fn routes(this: &Arc<Exports>) -> Routes {
    Routes::new().at("/api/me/export", Who::PERSON, post(download).with_state(Arc::clone(this))).at(
        "/api/workspace/export/{id}",
        Who::WORKSPACE,
        put(take).with_state(Arc::clone(this)),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wanted {
    from: Option<From>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum From {
    Hub,
}

async fn download(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let Wanted { from } = sent.json(1024).await?;
    let Download { name, is_from_workspace, left, body } = this.download(caller, matches!(from, Some(From::Hub))).await?;
    // For a browser to save, never to show, and for nobody to keep.
    let headers = [
        (header::CONTENT_TYPE, "application/zip".to_owned()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}.zip\"")),
        (header::CACHE_CONTROL, "no-store".to_owned()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
        (FROM, if is_from_workspace { "workspace" } else { "hub" }.to_owned()),
        (LEFT, left.to_string()),
    ];
    Ok((headers, body))
}

async fn take(State(this): This, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    this.takes(&caller.account, &id, sent).await?;
    Ok(Json(json!({ "ok": true })))
}
