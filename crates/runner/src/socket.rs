//! The socket of `bin/board`, by which a program in the workspace speaks with the hub without a token of its own.
//!
//! The runner looks at whose the program is ([`Callers`]) and passes on what that one may do. The script of a tile may read
//! and write that tile's own data and say its own lines in Today, with the workspace's token; a few things more the runner
//! does itself, or asks for in the script's place, and it names the tile there, whatever the script says. A run of an agent
//! has the paths of its kind ([`run_paths`]), with its own token, which it never sees. Whatever else either asks for is
//! refused here and never reaches the hub.

mod at_home;
mod door;
mod mail;
mod projects;
mod readers;
mod see;

use std::convert::Infallible;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Query, Request};
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::names::TileName;
use tilee_rules::passed_files::GIVEN_MAX_BYTES;
use tilee_rules::run_paths::{self, RunKind};
use tokio::net::UnixListener;
use tokio::sync::Semaphore;
use tokio::time::Instant;

use crate::allowance::Allowance;
use crate::board::Board;
use crate::callers::{Caller, Does, Run, Script};
use crate::database::Database;
use crate::hub::Passed;
use crate::kept::{Kept, NotKept, Span};
use crate::mail::Mail;
use crate::projects::Projects;
use crate::scripts::Readers;
use crate::see::Sees;
use crate::users::Users;
use at_home::AtHome;
pub use door::Door;
use door::{Answers, No, Peer, WITHIN, body, forbidden, is, is_of_script, no};

/// How long the hub has for a file.
const FILE_WITHIN: Duration = Duration::from_secs(120);
/// A key and a note, or a path and a name.
const ASKING_MAX: usize = 8 * 1024;
/// So many files are held on their way to the hub at once.
const GIVING: usize = 2;
/// A script that asks for a routine again and again reaches the hub no more often than this.
const GAP: Duration = Duration::from_secs(10);
/// So long a "may not" holds, which names no time.
const NOT_ALLOWED: Duration = Duration::from_secs(60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

const NAME: HeaderName = HeaderName::from_static("x-file-name");
const TILE: HeaderName = HeaderName::from_static("x-file-widget");
const KEY: HeaderName = HeaderName::from_static("x-file-key");

/// What does what is asked for there.
#[derive(Clone)]
pub struct Parts {
    pub door: Door,
    pub board: Board,
    pub database: Database,
    pub allowance: Allowance,
    pub projects: Projects,
    pub kept: Kept,
    pub mail: Mail,
    pub readers: Readers,
    pub sees: Sees,
    pub users: Users,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Socket {
    parts: Parts,
    giving: Arc<Semaphore>,
}

impl IntoResponse for NotKept {
    fn into_response(self) -> Response {
        let status = match &*self.code {
            "invalid" | "invalid_path" | "invalid_name" | "not_a_file" => StatusCode::BAD_REQUEST,
            "path_not_allowed" | "symlink_refused" | "unreadable" => StatusCode::FORBIDDEN,
            "not_found" => StatusCode::NOT_FOUND,
            "too_large" => StatusCode::PAYLOAD_TOO_LARGE,
            "busy" | "too_often" => StatusCode::TOO_MANY_REQUESTS,
            "failed" => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::CONFLICT,
        };
        (status, Json(json!({ "error": self }))).into_response()
    }
}

impl Socket {
    pub fn new(parts: Parts) -> Self {
        Self { parts, giving: Arc::new(Semaphore::new(GIVING)) }
    }
}

/// The socket as it is to be served, and where programs find it.
pub fn ready(front: std::os::unix::net::UnixListener) -> io::Result<(UnixListener, PathBuf)> {
    let path = front.local_addr()?.as_pathname().map(Path::to_owned).ok_or_else(|| io::Error::other("the socket of bin/board has no path"))?;
    front.set_nonblocking(true)?;
    Ok((UnixListener::from_std(front)?, path))
}

/// Answers there for as long as this is held.
pub async fn serve(socket: Socket, listener: UnixListener) -> Infallible {
    door::serve(socket, listener).await
}

/// The same at a connector.
pub async fn serve_at_home(door: Door, listener: UnixListener) -> Infallible {
    door::serve(AtHome(door), listener).await
}

impl Answers for Socket {
    async fn answer(&self, peer: &Peer, path: &str, request: Request) -> Result<Response, No> {
        let door = &self.parts.door;
        let caller = door.caller(peer).await.ok_or_else(|| {
            let why = "this process does not belong to a run or a script that is going";
            let said = format!(
                "The runner did not pass this on: {why}. bin/board works only from the commands of a run of the board's chat or a routine, and from a widget's refresh or connect script or job."
            );
            forbidden("not_placed", why, said)
        })?;
        if let Some(tile) = path.strip_prefix("/runner/offers/").and_then(|rest| rest.strip_suffix("/check")) {
            return self.check_offer(&caller, tile, request.method()).await;
        }
        match path {
            "/runner/window-end" => door.end_window(&caller, request.method()),
            "/runner/routine-run" => self.ask_for_routine(&caller, request).await,
            "/runner/files/give" => self.give(&caller, request).await,
            "/runner/files/keep" => self.keep(&caller, request).await,
            "/runner/files/kept" => self.show_kept(request).await,
            "/runner/intake" => self.read_file(&caller, request).await,
            "/runner/see" => self.see(&caller, request).await,
            "/runner/mail" => self.mail(&caller, peer.user, request).await,
            "/runner/connections" => self.connections(&caller, peer.user, request.method()),
            "/runner/usage" => {
                is(request.method(), &Method::GET)?;
                Ok(Json(self.parts.allowance.view()).into_response())
            }
            "/runner/db/ensure" => self.make_database(&caller, request.method()).await,
            path if path == "/runner/projects" || path.starts_with("/runner/projects/") => self.projects(&caller, path, request).await,
            path if path.starts_with("/api/") => {
                let with = match &*caller {
                    Caller::Script(script) => Self::may_script(&caller, script, request.method(), path)?,
                    Caller::Run(run) => Self::may_run(run, request.method(), path)?,
                };
                door.pass_on(&caller, path, with, request).await
            }
            _ => Err(no(StatusCode::NOT_FOUND, "not_found", "the runner passes on /api/ paths only")),
        }
    }

    fn log(&self) -> &Log {
        &self.parts.door.log
    }
}

impl Socket {
    /// A script's own tile, and nothing else of the hub.
    fn may_script(caller: &Caller, Script { tile, .. }: &Script, method: &Method, path: &str) -> Result<HeaderMap, No> {
        if !is_of_script(tile, method, path) {
            let said = format!(
                "A refresh or connect script or a job may read and write the data of its own widget ({tile}) and say its lines in Today (bin/board now say {tile}), and nothing else."
            );
            return Err(forbidden("not_for_scripts", caller.to_string(), said));
        }
        Ok(HeaderMap::new())
    }

    /// What a run of its kind may ask for. The hub knows it by its token.
    fn may_run(run: &Run, method: &Method, path: &str) -> Result<HeaderMap, No> {
        // Which of the assistant's runs it is, the hub looks at.
        let kind = if run.kind == RunKind::Builder { RunKind::Builder } else { RunKind::Assistant };
        if !run_paths::may(kind, method.as_str(), path) {
            let shown: String = path.chars().take(120).collect();
            let kind = if kind == RunKind::Builder { "builder's" } else { "assistant's or routine's" };
            return Err(forbidden("token_not_allowed", format!("not for run {}, {run}", run.id), format!("A {kind} run may not {method} {shown} through the runner.")));
        }
        let mut token = HeaderValue::try_from(format!("Bearer {}", run.token)).map_err(|_| no(StatusCode::INTERNAL_SERVER_ERROR, "no_token", "The run has no token."))?;
        token.set_sensitive(true);
        Ok([(AUTHORIZATION, token)].into_iter().collect())
    }

    /// Has the hub judge the copy of a tile that the builder prepared for the library, as it is in the folder now.
    async fn check_offer(&self, caller: &Caller, tile: &str, method: &Method) -> Result<Response, No> {
        let Caller::Run(run @ Run { kind: RunKind::Builder, .. }) = caller else {
            return Err(forbidden("token_not_allowed", format!("not a builder run: {caller}"), "Only a builder run checks a prepared offer.".to_owned()));
        };
        is(method, &Method::POST)?;
        let bad_name = |_| no(StatusCode::BAD_REQUEST, "invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters");
        let tile = TileName::try_from(tile).map_err(bad_name)?;
        let copy = self.parts.board.prepared(&tile).await.map_err(|refusal| {
            self.parts.door.log.warn("socket.offer-check-failed", &[("run", &run.id), ("widget", &tile), ("error", &refusal)]);
            no(StatusCode::BAD_GATEWAY, "forward_failed", "The runner could not check the prepared copy.")
        })?;
        let not_there = || no(StatusCode::NOT_FOUND, "not_prepared", format!("offers/{tile}/ does not exist: run bin/board library prepare {tile} first"));
        let body = serde_json::to_vec(&copy.ok_or_else(not_there)?).unwrap_or_default();
        const PATH: &str = "/api/library/check";
        let mut with = Self::may_run(run, method, PATH)?;
        with.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        Ok(self.parts.door.to_hub(caller, Method::POST, PATH, with, body.into(), WITHIN).await?.into_response())
    }

    /// Something is about to use the database for the first time. Whoever only reads in it has nothing to read then.
    async fn make_database(&self, caller: &Caller, method: &Method) -> Result<Response, No> {
        #[derive(Serialize)]
        struct Made {
            ok: bool,
            #[serde(skip_serializing_if = "Option::is_none")]
            error: Option<String>,
        }
        if matches!(caller, Caller::Run(run) if run.kind != RunKind::Builder) {
            let said = "An assistant or routine run reads the database only and does not create one.";
            return Err(forbidden("token_not_allowed", format!("would make the database: {caller}"), said.to_owned()));
        }
        is(method, &Method::POST)?;
        let error = self.parts.database.ensure().await.err();
        let status = if error.is_none() { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
        Ok((status, Json(Made { ok: error.is_none(), error })).into_response())
    }

    /// Asks the hub for a run of the routine of the script's own tile.
    async fn ask_for_routine(&self, caller: &Caller, request: Request) -> Result<Response, No> {
        /// All that is taken of what the script says.
        #[derive(Default, Serialize, Deserialize)]
        struct Asking {
            #[serde(default, skip_serializing_if = "Option::is_none")]
            key: Option<String>,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            note: Option<String>,
        }
        #[derive(Serialize)]
        struct Asks<'a> {
            widget: &'a str,
            by: Does,
            #[serde(flatten)]
            asking: Asking,
        }
        let Caller::Script(Script { tile, does: by @ (Does::Refresh | Does::Job), asked, .. }) = caller else {
            let said = format!(
                "Only a widget's refresh script or job asks for a run of that widget's routine, and this request came from {caller}. To try it, run the script with bin/board refresh <widget>."
            );
            return Err(forbidden("not_a_widget_script", format!("routine run: {caller}"), said));
        };
        is(request.method(), &Method::POST)?;
        let sent = body(request, ASKING_MAX, || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "a key and a note are far smaller than this")).await?;
        let asking = if sent.trim_ascii().is_empty() { Ok(Asking::default()) } else { serde_json::from_slice(&sent) };
        let asking = asking.map_err(|_| no(StatusCode::BAD_REQUEST, "invalid_body", "the body is { \"key\"?, \"note\"? }, each text"))?;

        let Ok(mut asked) = asked.try_lock() else {
            let said = "this script asked already, and that answer is still on its way; nothing was started or queued; ask again when it has come";
            return Err(no(StatusCode::CONFLICT, "routine_running", said));
        };
        if let Some((answer, until)) = asked.as_ref()
            && let Some(left) = until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())
        {
            self.parts.door.log.seldom("socket.routine-run-held", &[("widget", tile)]);
            // What was started once is not said to be started again: another key would be taken for done.
            return Ok(if answer.status.is_success() { lately(left) } else { answer.clone().into_response() });
        }
        let body = serde_json::to_vec(&Asks { widget: tile, by: *by, asking }).unwrap_or_default();
        let json = [(CONTENT_TYPE, HeaderValue::from_static("application/json"))];
        let answer = self.parts.door.to_hub(caller, Method::POST, "/api/workspace/routines/run", json.into_iter().collect(), body.into(), WITHIN).await?;
        self.parts.door.log.info("socket.routine-run", &[("caller", caller), ("status", &answer.status.as_u16())]);
        *asked = Some((answer.clone(), Instant::now() + holds(&answer)));
        Ok(answer.into_response())
    }

    /// Hands a file to the hub: a picture of a tile, or one for its person. A script has its own tile, and the assistant none.
    async fn give(&self, caller: &Caller, request: Request) -> Result<Response, No> {
        is(request.method(), &Method::POST)?;
        let headers = request.headers();
        let tile = headers.get(TILE).map(|tile| tile.to_str().unwrap_or_default().trim()).filter(|tile| !tile.is_empty());
        if let Some(tile) = tile {
            let (why, shown) = (format!("{caller} tried --widget {}", tile.escape_debug()), tile.escape_debug());
            match caller {
                Caller::Script(Script { tile: own, .. }) if *tile != **own => {
                    let said = format!("A script or job of widget \"{own}\" may only keep pictures for \"{own}\", not for \"{shown}\".");
                    return Err(forbidden("wrong_widget", why, said));
                }
                Caller::Run(run) if run.kind != RunKind::Builder => {
                    let said = "Only a widget script, a job, or a builder run may keep pictures for a widget; give a chat file without --widget instead.";
                    return Err(forbidden("not_for_assistant", why, said.to_owned()));
                }
                _ => {}
            }
        }
        let Ok(_one) = self.giving.try_acquire() else {
            let busy = no(StatusCode::SERVICE_UNAVAILABLE, "busy", "Two files are on their way to the hub already; give this one again in a moment.");
            return Ok(([(RETRY_AFTER, "10")], busy).into_response());
        };
        let mut with: HeaderMap = [NAME, TILE, KEY].into_iter().filter_map(|name| Some((name.clone(), headers.get(name)?.clone()))).collect();
        with.insert(CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
        let too_large = || no(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large", "the file is larger than 20 MB");
        let file = body(request, GIVEN_MAX_BYTES as usize, too_large).await?;
        Ok(self.parts.door.to_hub(caller, Method::POST, "/api/workspace/files", with, file, FILE_WITHIN).await?.into_response())
    }

    /// Keeps a file as it is, for the script's own tile and as far as the script may read it. Whoever goes away meanwhile
    /// has none kept.
    async fn keep(&self, caller: &Caller, request: Request) -> Result<Response, No> {
        #[derive(Deserialize)]
        struct Keep {
            path: String,
            name: Option<String>,
        }
        let Caller::Script(Script { tile, user, .. }) = caller else {
            let said = format!("Only a widget's script or job keeps a file in /files/kept/, and this request came from {caller}.");
            return Err(forbidden("not_a_script_or_job", format!("file keep: {caller}"), said));
        };
        is(request.method(), &Method::POST)?;
        let sent = body(request, ASKING_MAX, || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "a path and a name are far smaller than this")).await?;
        let invalid = |_| no(StatusCode::BAD_REQUEST, "invalid_body", "the body is { \"path\": \"<absolute path>\", \"name\"? }");
        let Keep { path, name } = serde_json::from_slice(&sent).map_err(invalid)?;
        let kept = self.parts.kept.keep(tile, *user, &path, name).await;
        Ok(kept.map_or_else(IntoResponse::into_response, |file| Json(json!({ "ok": true, "file": file })).into_response()))
    }

    async fn show_kept(&self, request: Request) -> Result<Response, No> {
        is(request.method(), &Method::GET)?;
        let Query(span) = Query::<Span>::try_from_uri(request.uri()).map_err(|_| no(StatusCode::BAD_REQUEST, "invalid", "offset and limit are whole numbers"))?;
        Ok(self.parts.kept.look(span).await.map(Json).into_response())
    }
}

/// How long an answer of the hub's to a script that asks for a routine is given again without asking.
fn holds(answer: &Passed) -> Duration {
    #[derive(Deserialize)]
    struct Said {
        error: Why,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Why {
        #[serde(default)]
        code: String,
        opens_at: Option<Time>,
    }
    let Ok(Said { error: Why { code, opens_at } }) = serde_json::from_slice(&answer.body) else { return GAP };
    let opens_in = opens_at.map(|at| Duration::from_millis(at.0.saturating_sub(now().0).try_into().unwrap_or_default()));
    match answer.status {
        StatusCode::CONFLICT | StatusCode::TOO_MANY_REQUESTS => opens_in.unwrap_or_default().clamp(GAP, DAY),
        StatusCode::FORBIDDEN if code == "not_allowed" => NOT_ALLOWED,
        _ => GAP,
    }
}

fn lately(left: Duration) -> Response {
    let opens_at = Time(now().0.saturating_add(left.as_millis().try_into().unwrap_or(i64::MAX)));
    let said = format!("this script asked less than 10 seconds ago; nothing was started or queued; ask again from {opens_at}");
    (StatusCode::CONFLICT, Json(json!({ "error": { "code": "asked_lately", "message": said, "opensAt": opens_at } }))).into_response()
}

fn now() -> Time {
    std::time::SystemTime::now().into()
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::Value;
    use tilee_stand_ins::Reply;
    use tilee_workspace::start::FileSpace;

    use super::*;
    use crate::board::Awaited;
    use crate::person::Person;
    use crate::reports::Reports;
    use crate::scripts::ReaderParts;
    use crate::scripts::tests::{Stand, refresh, write};
    use crate::settings::StandIns;
    use crate::uploads::Uploads;
    use crate::users::User;

    /// A workspace whose scripts have a socket, which `s <method> <path> [curl's other words]` asks and which tells the answer.
    async fn stand(script: &str) -> Stand {
        let stand = Stand::with(&[("clock", refresh(&[]), "#!/bin/sh\n")], json!({})).await;
        let listener = UnixListener::bind(stand.workspace.path("../board.sock")).unwrap();
        tokio::spawn(serve(socket(&stand), listener));
        run(&stand, script).await;
        stand
    }

    fn socket(stand: &Stand) -> Socket {
        let log = Log::new(Box::new(drop));
        let Stand { workspace, scripts, callers, secrets, hub, .. } = stand;
        let projects = crate::projects::tests::none(&workspace.repository, secrets, hub);
        let of_board = crate::board::Parts {
            repository: Arc::clone(&workspace.repository),
            secrets: secrets.clone(),
            scripts: scripts.clone(),
            projects: projects.clone(),
            reports: Reports::new(log.clone()),
            hub: hub.clone(),
            log: log.clone(),
        };
        let board = Board::new(of_board, Awaited::new(None, None));
        let (database, allowance, kept) = (crate::database::tests::none(hub), crate::allowance::tests::of_nothing(hub), crate::kept::tests::of_nothing(hub));
        let (repository, users) = (Arc::clone(&workspace.repository), Users::together());
        let uploads = Uploads { space: FileSpace::Missing, allowance: allowance.clone(), hub: hub.clone(), users: users.clone(), log: log.clone() };
        let of_mail = crate::mail::Parts {
            users: users.clone(),
            secrets: secrets.clone(),
            uploads: uploads.clone(),
            stand_ins: StandIns::default(),
            reports: Reports::new(log.clone()),
            log: log.clone(),
        };
        let mail = Mail::open(of_mail, workspace.path("../mail.json")).unwrap();
        let person = Person::default();
        let sees = Sees::new(crate::see::Parts {
            repository: Arc::clone(&repository),
            secrets: secrets.clone(),
            users: users.clone(),
            person: person.clone(),
            reports: Reports::new(log.clone()),
            hub: hub.clone(),
            log: log.clone(),
        });
        let readers = Readers::new(ReaderParts { repository, users: users.clone(), uploads, person, hub: hub.clone(), log: log.clone() });
        let door = Door::new(callers.clone(), scripts.refreshes().clone(), hub.clone(), &log);
        Socket::new(Parts { door, board, database, allowance, projects, kept, mail, readers, sees, users })
    }

    async fn run(stand: &Stand, script: &str) {
        let ask = "s() { how=$1; path=$2; shift 2; curl -s --max-time 20 --unix-socket ../../../board.sock -w ' %{http_code}\\n' -X $how \"$@\" http://board$path; }";
        write(&stand.workspace, "clock", &refresh(&[]), &format!("#!/bin/sh\n{ask}\n({script}) > said 2>&1\n"));
        assert_eq!(stand.asks("refresh", json!({ "widget": "clock" })).await["ok"], true);
    }

    fn said(stand: &Stand) -> Vec<(Value, String)> {
        let said = stand.workspace.read("widgets/clock/said");
        let parts = said.lines().map(|line| line.rsplit_once(' ').unwrap());
        parts.map(|(body, status)| (serde_json::from_str(body).unwrap_or_default(), status.to_owned())).collect()
    }

    fn codes(stand: &Stand) -> Vec<String> {
        said(stand).into_iter().map(|(body, status)| format!("{status} {}", body["error"]["code"].as_str().unwrap_or("ok"))).collect()
    }

    #[tokio::test]
    async fn a_script_has_its_own_tile_and_nothing_else() {
        let stand = stand(
            "s GET /api/data/clock?a=1; s PUT /api/data/clock -d '{\"x\":1}'; s PUT /api/tile-lines/clock -d '[]'; s GET /api/data/other; s DELETE /api/data/clock; s GET /api/%64ata/clock; s GET /x; s GET /runner/window-end",
        )
        .await;
        assert_eq!(codes(&stand), ["200 ok", "200 ok", "200 ok", "403 not_for_scripts", "403 not_for_scripts", "403 not_for_scripts", "404 not_found", "405 method_not_allowed"]);
        let asked: Vec<_> = stand.web.asked().into_iter().filter(|asked| asked.path.starts_with("/api/data") || asked.path.starts_with("/api/tile")).collect();
        let paths: Vec<_> = asked.iter().map(|asked| format!("{} {} {}", asked.method, asked.path, String::from_utf8_lossy(&asked.body))).collect();
        assert_eq!(paths, ["GET /api/data/clock?a=1 ", "PUT /api/data/clock {\"x\":1}", "PUT /api/tile-lines/clock []"]);
        assert!(asked.iter().all(|asked| asked.header("authorization") == Some("Bearer bw_1")));

        // A process that is of no script, such as this one.
        let output =
            tokio::process::Command::new("curl").args(["-s", "--unix-socket"]).arg(stand.workspace.path("../board.sock")).arg("http://board/api/data/clock").output().await;
        let refused: Value = serde_json::from_slice(&output.unwrap().stdout).unwrap();
        assert_eq!(refused["error"]["code"], "not_placed");
    }

    #[tokio::test]
    async fn a_run_has_the_paths_of_its_kind_and_its_own_token() {
        let stand = stand("true").await;
        let token = format!("br_{}", "x".repeat(43));
        // What this process starts is of the run.
        let ask = async |kind, words: &[&str]| {
            let run = Run { id: "r1".to_owned().try_into().unwrap(), kind, token: token.clone().try_into().unwrap(), message: String::new(), opens_pages: false };
            let known = stand.callers.begin(run, None).await;
            known.has_started(rustix::process::getpid());
            let mut curl = tokio::process::Command::new("curl");
            curl.args(["-s", "-w", " %{http_code}", "--unix-socket"]).arg(stand.workspace.path("../board.sock"));
            let (path, more) = words.split_last().unwrap();
            let said = String::from_utf8(curl.args(more).arg(format!("http://board{path}")).output().await.unwrap().stdout).unwrap();
            let (body, status) = said.rsplit_once(' ').unwrap();
            let code = serde_json::from_str::<Value>(body).unwrap_or_default()["error"]["code"].as_str().unwrap_or("ok").to_owned();
            format!("{status} {code}")
        };
        assert_eq!(ask(RunKind::Assistant, &["/api/data/clock"]).await, "200 ok");
        assert_eq!(ask(RunKind::Assistant, &["-X", "DELETE", "/api/data/clock"]).await, "403 token_not_allowed");
        assert_eq!(ask(RunKind::Routine, &["-X", "POST", "/api/library/check"]).await, "403 token_not_allowed");
        assert_eq!(ask(RunKind::Assistant, &["-X", "POST", "/runner/routine-run"]).await, "403 not_a_widget_script");
        assert_eq!(ask(RunKind::Builder, &["-X", "POST", "/runner/window-end"]).await, "403 not_a_refresh_script");
        assert_eq!(ask(RunKind::Assistant, &["-H", "x-file-widget: clock", "-d", "x", "/runner/files/give"]).await, "403 not_for_assistant");
        assert_eq!(ask(RunKind::Builder, &["-H", "x-file-widget: clock", "-d", "x", "/runner/files/give"]).await, "200 ok");
        assert_eq!(ask(RunKind::Assistant, &["-X", "POST", "/runner/offers/clock/check"]).await, "403 token_not_allowed");
        assert_eq!(ask(RunKind::Builder, &["-X", "POST", "/runner/offers/clock/check"]).await, "404 not_prepared");
        // Mail is read, and a file for a tile, only where whoever does it is a user of their own.
        assert_eq!(ask(RunKind::Assistant, &["-d", "{}", "/runner/mail"]).await, "403 mail_not_here");
        assert_eq!(ask(RunKind::Builder, &["-d", "{}", "/runner/mail"]).await, "403 not_for_builder");
        assert_eq!(ask(RunKind::Assistant, &["/runner/connections"]).await, "200 ok");
        for (asked, refused) in [
            (r#"{ "widget": "../x", "file": "/files/a" }"#, "400 invalid_widget_name"),
            (r#"{ "widget": "clock", "file": "/files/../a" }"#, "400 invalid_file"),
            (r#"{ "widget": "clock", "file": "/files/a" }"#, "422 intake_fence"),
        ] {
            assert_eq!(ask(RunKind::Assistant, &["-d", asked, "/runner/intake"]).await, refused);
        }
        // So is a tile drawn, and for whoever makes it alone.
        let look = r#"{ "widget": "clock" }"#;
        assert_eq!(ask(RunKind::Assistant, &["-d", look, "/runner/see"]).await, "403 token_not_allowed");
        assert_eq!(ask(RunKind::Builder, &["-d", look, "/runner/see"]).await, "422 no_fence");
        assert_eq!(ask(RunKind::Builder, &["-d", r#"{ "widget": "../x" }"#, "/runner/see"]).await, "400 invalid_widget_name");
        stand.workspace.write("offers/clock/widget.json", "{}");
        assert_eq!(ask(RunKind::Builder, &["-X", "POST", "/runner/offers/clock/check"]).await, "200 ok");
        let asked = stand.web.asked();
        let of = |path: &str| asked.iter().rfind(|asked| asked.path == path).unwrap();
        assert_eq!(of("/api/data/clock").header("authorization"), Some(&*format!("Bearer {token}")));
        assert_eq!(of("/api/workspace/files").header("authorization"), Some("Bearer bw_1"));
        let checked = of("/api/library/check");
        assert_eq!(checked.header("authorization"), Some(&*format!("Bearer {token}")));
        let copy = json!({ "widget": "clock", "files": [{ "path": "widget.json", "content": "{}" }], "problems": [] });
        assert_eq!(serde_json::from_slice::<Value>(&checked.body).unwrap(), copy);
    }

    #[tokio::test]
    async fn a_script_gives_files_for_its_own_tile() {
        let big = "head -c 20971521 /dev/zero > big; s POST /runner/files/give --data-binary @big; rm big";
        let stand = stand(&format!(
            "s POST /runner/files/give -H 'x-file-name: a%20b' --data-binary x; s POST /runner/files/give -H 'x-file-widget: other' -H 'x-file-key: k' -d x; {big}"
        ))
        .await;
        assert_eq!(codes(&stand), ["200 ok", "403 wrong_widget", "413 file_too_large"]);
        let given = stand.web.asked().into_iter().find(|asked| asked.path == "/api/workspace/files").unwrap();
        assert_eq!((given.header("x-file-name"), given.header("content-type"), given.body.as_slice()), (Some("a%20b"), Some("application/octet-stream"), &b"x"[..]));
    }

    #[tokio::test]
    async fn a_script_asks_for_its_routine_once_in_a_while() {
        let ask = "s POST /runner/routine-run -d '{\"key\":\"k\",\"widget\":\"other\"}'";
        let stand = stand(&format!("s POST /runner/routine-run -d 7; {ask}; {ask}; s POST /runner/window-end")).await;
        assert_eq!(codes(&stand), ["400 invalid_body", "200 ok", "409 asked_lately", "409 no_window"]);
        let asked: Vec<_> = stand.web.asked().into_iter().filter(|asked| asked.path == "/api/workspace/routines/run").collect();
        assert_eq!(asked.iter().map(|asked| serde_json::from_slice(&asked.body).unwrap()).collect::<Vec<Value>>(), [json!({ "widget": "clock", "by": "refresh", "key": "k" })]);
        // The next run of the script may ask again.
        run(&stand, ask).await;
        assert_eq!(codes(&stand), ["200 ok"]);
    }

    #[test]
    fn a_no_holds_as_long_as_it_says() {
        let holds = |status: u16, body: Value| holds(&Passed { status: StatusCode::from_u16(status).unwrap(), content_type: None, body: body.to_string().into() }).as_secs();
        assert_eq!(holds(200, json!({ "run": "r" })), 10);
        assert_eq!(holds(403, json!({ "error": { "code": "not_allowed", "message": "" } })), 60);
        assert_eq!(holds(403, json!({ "error": { "code": "other" } })), 10);
        let opens = |seconds: i64| json!({ "error": { "code": "limit", "opensAt": Time(now().0 + seconds * 1000) } });
        assert!((3598..=3600).contains(&holds(429, opens(3600))));
        assert_eq!((holds(409, opens(2)), holds(409, opens(1_000_000)), holds(500, opens(3600))), (10, 86_400, 10));
    }

    #[tokio::test]
    async fn no_more_than_two_files_are_on_their_way() {
        let going = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&going);
        let (_web, hub) = crate::hub::tests::hub(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            std::future::pending::<Reply>()
        })
        .await;
        let stand = stand("true").await;
        let mut socket = socket(&stand);
        socket.parts.door.hub = hub;
        let caller = Arc::new(Caller::Script(Script::new("clock".try_into().unwrap(), Does::Refresh, User::Script)));
        let give = || {
            let (socket, caller) = (socket.clone(), Arc::clone(&caller));
            tokio::spawn(async move { socket.give(&caller, Request::post("/runner/files/give").body("x".into()).unwrap()).await })
        };
        let _two = [give(), give()];
        while going.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let third = give().await.unwrap().unwrap();
        assert_eq!((third.status(), third.headers().get(RETRY_AFTER)), (StatusCode::SERVICE_UNAVAILABLE, Some(&HeaderValue::from_static("10"))));
    }
}
