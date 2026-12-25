//! `bin/board project`, and the commands of the projects, which ask for themselves by the same way.
//!
//! Any run may look at the projects. Only the builder asks for one or for a change of one, and only the assistant has their
//! commands. No script of a tile has any of it.

use axum::Json;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use tilee_rules::projects::Lock;
use tilee_rules::run_paths::RunKind;

use super::{No, Socket, body, forbidden, is, no};
use crate::callers::Caller;
use crate::projects::NotRun;

/// A lock of packages, with room for what is said beside it.
const ASKING_MAX: usize = Lock::MAX_BYTES + 64 * 1024;

impl Socket {
    pub(super) async fn projects(&self, caller: &Caller, path: &str, request: Request) -> Result<Response, No> {
        let Caller::Run(run) = caller else {
            return Err(forbidden("not_for_scripts", caller.to_string(), "bin/board project works only in a run of the board's chat.".to_owned()));
        };
        let projects = &self.parts.projects;
        let (method, parts) = (request.method().clone(), path.split('/').skip(3).collect::<Vec<_>>());
        if let [name, "run", command] = parts[..] {
            if run.kind == RunKind::Builder {
                return Err(forbidden("token_not_allowed", run.to_string(), "Only an assistant's or routine's run runs a project's command.".to_owned()));
            }
            is(&method, &Method::POST)?;
            #[derive(Default, Deserialize)]
            #[serde(default)]
            struct Call {
                args: Vec<String>,
            }
            let Call { args } = asked(request).await?;
            return Ok(Json(projects.run(name, command, args).await?).into_response());
        }
        if method != Method::GET && run.kind != RunKind::Builder {
            let said = "Only a builder run may ask to add or update a project, build its environment or show a change of it.";
            return Err(forbidden("token_not_allowed", run.to_string(), said.to_owned()));
        }
        let refused = |why: String| no(StatusCode::BAD_REQUEST, "project_refused", why);
        let done = |status, said: Result<String, String>| Ok((status, Json(json!({ "text": said.map_err(refused)? }))).into_response());
        match (method.as_str(), &parts[..]) {
            ("GET", []) => Ok(Json(projects.list()).into_response()),
            ("GET", [name, "settings"]) => {
                let (text, names) = projects.settings(name).await.map_err(refused)?;
                Ok(Json(json!({ "text": text, "names": names })).into_response())
            }
            ("GET", [name, "commands"]) => done(StatusCode::OK, projects.commands(name).await),
            ("POST", ["add"]) => done(StatusCode::ACCEPTED, projects.ask_to_add(&run.message, asked(request).await?).await),
            ("POST", [name, "update"]) => done(StatusCode::ACCEPTED, projects.ask_to_update(name, asked(request).await?).await),
            ("POST", [name, "diff"]) => done(StatusCode::OK, projects.compare(name, asked(request).await?).await),
            ("POST", [name, "env"]) => done(StatusCode::OK, projects.build_environment(name).await),
            _ => Err(no(StatusCode::NOT_FOUND, "not_found", format!("no such project path: {method} {}", path.chars().take(80).collect::<String>()))),
        }
    }
}

/// What is asked for. Something else than the form of it is as good as nothing said, but JSON it is.
async fn asked<T: DeserializeOwned + Default>(request: Request) -> Result<T, No> {
    let too_large = || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("a project request is at most {} KB", ASKING_MAX / 1024));
    let sent = body(request, ASKING_MAX, too_large).await?;
    if sent.trim_ascii().is_empty() {
        return Ok(T::default());
    }
    serde_json::from_slice(&sent).map_err(|error| {
        if error.is_data() {
            no(StatusCode::BAD_REQUEST, "project_refused", format!("the request has another form than this runner reads: {error}"))
        } else {
            no(StatusCode::BAD_REQUEST, "invalid_json", "expected a JSON object")
        }
    })
}

impl From<NotRun> for No {
    fn from(NotRun { code, message }: NotRun) -> Self {
        let status = match code {
            "no_command" => StatusCode::NOT_FOUND,
            "busy" => StatusCode::TOO_MANY_REQUESTS,
            _ => StatusCode::CONFLICT,
        };
        no(status, code, message)
    }
}
