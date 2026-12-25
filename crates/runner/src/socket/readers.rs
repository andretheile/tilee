//! `bin/board data propose <tile> --file <path>`: a run has a tile's own reader read a file.

use axum::Json;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tilee_rules::names::TileName;

use super::{No, Socket, body, forbidden, is, no};
use crate::callers::Caller;
use crate::scripts::{NotProposed, is_in_files};

const ASKING_MAX: usize = 16 * 1024;

impl Socket {
    pub(super) async fn read_file(&self, caller: &Caller, request: Request) -> Result<Response, No> {
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Asked {
            widget: Value,
            file: Value,
        }
        let Caller::Run(run) = caller else {
            let said = "A tile's own reader of a file works for a run of the board's chat or a routine, not for a script or a job.";
            return Err(forbidden("not_for_scripts", format!("file reader: {caller}"), said.to_owned()));
        };
        is(request.method(), &Method::POST)?;
        let too_large = || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "a tile's name and a file's path are far smaller than this");
        let asked = body(request, ASKING_MAX, too_large).await?;
        let Asked { widget, file } = serde_json::from_slice(&asked).map_err(|_| no(StatusCode::BAD_REQUEST, "invalid_json", "expected a JSON object"))?;
        let tile = widget.as_str().and_then(|name| TileName::try_from(name).ok());
        let tile =
            tile.ok_or_else(|| no(StatusCode::BAD_REQUEST, "invalid_widget_name", "the tile is one of the board, by its name; a tile somebody shares has no reader here"))?;
        let not_one = "the file is one of the file space, by its whole path, such as /files/uploads/2026-01-31/plan.xlsx";
        let file = file.as_str().filter(|file| is_in_files(file)).ok_or_else(|| no(StatusCode::BAD_REQUEST, "invalid_file", not_one))?;

        let refused = |code: String, said: String, more: Value| {
            let mut answer = json!({ "error": { "code": code, "message": said } });
            answer["tail"] = more;
            (StatusCode::UNPROCESSABLE_ENTITY, Json(answer)).into_response()
        };
        Ok(match self.parts.readers.read_for_run(&run.id, &tile, file).await {
            Ok((answer, unsure)) => {
                let mut said: Map<String, Value> = serde_json::from_slice(&answer.body).unwrap_or_default();
                said.insert("unsure".to_owned(), json!(unsure));
                (answer.status, Json(said)).into_response()
            }
            Err(NotProposed::Refused(why)) => refused("not_its_file".to_owned(), why, Value::Null),
            Err(NotProposed::Failed(why, said, tail)) => refused(format!("intake_{why}"), said, tail.into()),
            Err(NotProposed::Hub(failure)) => return Err(failure.into()),
        })
    }
}
