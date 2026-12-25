//! `bin/board see <tile>`: a builder's run has the tile that it makes drawn, and gets the picture's path.

use axum::Json;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_rules::names::TileName;
use tilee_rules::run_paths::RunKind;
use tilee_workspace::request::Failure;

use super::{ASKING_MAX, No, Socket, body, forbidden, is, no};
use crate::callers::{Caller, Run};
use crate::see::{Of, With};

/// As much as a tile holds.
const DATA_MAX: usize = 1 << 20;

impl Socket {
    pub(super) async fn see(&self, caller: &Caller, request: Request) -> Result<Response, No> {
        #[derive(Deserialize)]
        struct Asked {
            widget: String,
            /// What it becomes with its newer version, in place of the tile itself.
            #[serde(default)]
            update: bool,
            /// As a new tile is, before anything is in it.
            #[serde(default)]
            empty: bool,
            /// This in the place of what is in the tile.
            data: Option<Value>,
        }
        let Caller::Run(Run { kind: RunKind::Builder, .. }) = caller else {
            return Err(forbidden("token_not_allowed", format!("not a builder run: {caller}"), "Only a builder run has a tile drawn.".to_owned()));
        };
        is(request.method(), &Method::POST)?;
        let asked = body(request, DATA_MAX + ASKING_MAX, || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "a tile holds at most 1 MB")).await?;
        let Asked { widget, update, empty, data } =
            serde_json::from_slice(&asked).map_err(|_| no(StatusCode::BAD_REQUEST, "invalid_body", "the body is { \"widget\": \"<name>\" }"))?;
        let tile = TileName::try_from(&*widget).map_err(|_| no(StatusCode::BAD_REQUEST, "invalid_widget_name", "the tile is one of the board, by its name"))?;
        let with = if empty { With::Other(Value::Null) } else { data.map_or(With::Own, With::Other) };
        Ok(match self.parts.sees.look(&tile, if update { Of::Update } else { Of::Tile }, with).await {
            Ok(look) => Json(look).into_response(),
            Err(Failure { code, message, .. }) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": { "code": code, "message": message } }))).into_response(),
        })
    }
}
