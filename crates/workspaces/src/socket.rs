//! Where the provisioners of the server's machines reach the hub: a socket in a folder that only they and the hub have, and
//! not one of the ports. A provisioner comes with the token of its machine, which counts nowhere else.
//!
//! What it sends is another program's word: each part is checked, and nothing of it reaches a person.

use std::io::ErrorKind;
use std::os::unix::fs::{FileTypeExt as _, MetadataExt as _, PermissionsExt as _, chown};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use std::{fs, io};

use axum::extract::{Extension, Path as Named, Request, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tilee_kit::live::Stream;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Broke, Kit, Log, Refusal, Sent, Time, secrets};
use tilee_rules::text;
use tokio::net::{UnixListener, UnixStream};
use tokio::time::timeout;

use crate::jobs::{Jobs, Said, Step};
use crate::machines::{self, Inventory};

/// The longest path that every system takes.
const PATH_MAX: usize = 100;
/// The most of what a provisioner says of a job: a message of 500 characters, each of them escaped, and an image.
const REPORT: usize = 8 * 1024;
const INVENTORY: usize = 256 * 1024;
const COMMAND: usize = 4 * 1024;
const MESSAGE: usize = 500;

/// Why a job did not end well, as a provisioner says it. The hub's own words for it are others.
const CODES: [&str; 11] =
    ["invalid_job", "busy", "exists_unmanaged", "not_managed", "full", "memory_budget", "image_missing", "hub_missing", "prepare_failed", "start_failed", "docker_error"];

const WRONG_REPORT: &str = r#"the body is { "step": "accepted" | "network" | "volumes" | "prepare" | "start" } (accepted of a create also with "token": the first 16 hexadecimal characters of its SHA-256), { "held": true, "until" }, or { "done": true, "ok", "code", "message" (at most 500 characters), "image" }"#;
const WRONG_INVENTORY: &str = r#"the body is { "machine", "workspaces": [{ "handle", "running", "managed", "memory", "deleteAt" }], "capacity": { "maxWorkspaces", "workspaces", "memoryBudget", "memoryCommitted" } }"#;

/// What an administrator's command said.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Printed {
    pub code: u8,
    pub out: Vec<String>,
    pub err: Vec<String>,
}

type Commands = dyn Fn(Vec<String>) -> Pin<Box<dyn Future<Output = Printed> + Send>> + Send + Sync;

#[derive(Clone)]
struct Socket {
    kit: Arc<Kit>,
    jobs: Jobs,
    commands: Arc<Commands>,
}

/// The machine whose provisioner asks, and the hash of the token that it came with.
#[derive(Clone)]
struct Machine {
    name: Arc<str>,
    token: Arc<str>,
}

/// Where the socket is, if there is one: `PROVISIONER_SOCKET`.
pub(crate) fn place(env: &Env) -> Result<Option<PathBuf>, Wrong> {
    let Some(path) = env.get("PROVISIONER_SOCKET") else { return Ok(None) };
    let is_plain = |part: &str| !matches!(part, "" | "." | "..") && !part.contains('\0');
    if !path.strip_prefix('/').is_some_and(|path| path.split('/').all(is_plain)) {
        return Err(Wrong(format!("PROVISIONER_SOCKET must be the absolute path of the socket, such as /run/board-provision/hub.sock; got \"{path}\"")));
    }
    if path.len() > PATH_MAX {
        return Err(Wrong(format!("PROVISIONER_SOCKET may have at most {PATH_MAX} bytes, the limit of a Unix socket's path; got {}", path.len())));
    }
    Ok(Some(path.into()))
}

/// The socket at this place, and what answers there. It goes when the hub ends.
pub(crate) async fn open<F>(place: &Path, kit: &Arc<Kit>, jobs: &Jobs, commands: impl Fn(Vec<String>) -> F + Send + Sync + 'static) -> Result<(UnixListener, Router), Wrong>
where
    F: Future<Output = Printed> + Send + 'static,
{
    let listener = bind(place, 0o660, &kit.log).await.map_err(|why| Wrong(format!("PROVISIONER_SOCKET: the hub cannot listen on {}: {why}", place.display())))?;
    let place = Place(place.to_owned());
    kit.work.stay(async move {
        let _place = place;
        std::future::pending().await
    });
    Ok((listener, router(Socket { kit: Arc::clone(kit), jobs: jobs.clone(), commands: Arc::new(move |args| Box::pin(commands(args))) })))
}

/// Where a socket is, which goes when this is dropped.
pub(crate) struct Place(pub PathBuf);

impl Drop for Place {
    fn drop(&mut self) {
        _ = fs::remove_file(&self.0);
    }
}

fn router(socket: Socket) -> Router {
    Router::new()
        .route("/api/provisioner/jobs", get(line))
        .route("/api/provisioner/jobs/{job}/events", post(report))
        .route("/api/provisioner/inventory", put(inventory))
        .route("/api/provisioner/admin", post(command))
        .method_not_allowed_fallback(nothing)
        .route_layer(from_fn_with_state(socket.clone(), enter))
        .fallback(nothing)
        .with_state(socket)
}

async fn nothing() -> Refusal {
    Refusal::missing("not_found", "not found")
}

/// Lets in who has a machine's token.
async fn enter(State(socket): State<Socket>, mut request: Request, next: Next) -> Response {
    let mut response = match machine(&socket, request.headers()).await {
        Ok(machine) => {
            request.extensions_mut().insert(machine);
            request.extensions_mut().insert(socket.kit.tuning.clone());
            next.run(request).await
        }
        Err(refusal) => refusal.into_response(),
    };
    if let Some(Broke(why)) = response.extensions().get() {
        socket.kit.log.warn("request-failed", &[("route", &"/api/provisioner"), ("error", why)]);
    }
    response.headers_mut().entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    response
}

async fn machine(socket: &Socket, headers: &HeaderMap) -> Answer<Machine> {
    let sent = headers.get(header::AUTHORIZATION);
    let sent = sent.ok_or_else(|| Refusal::unknown("token_required", "send the provisioner's token: Authorization: Bearer bp_…"))?;
    let secret = sent.to_str().ok().and_then(|sent| sent.strip_prefix("Bearer ")).filter(|secret| secret.starts_with("bp_"));
    let token: Arc<str> = secrets::hash(secret.unwrap_or_default()).into();
    let hash = Arc::clone(&token);
    match socket.kit.look_at_all(move |everyone| machines::with_token(everyone, &hash)).await? {
        Some(name) => Ok(Machine { name: name.into(), token }),
        None => Err(Refusal::unknown("invalid_token", "the provisioner's token is not valid (it may have been replaced: provisioner-token in the admin CLI)")),
    }
}

async fn line(State(socket): State<Socket>, Extension(machine): Extension<Machine>) -> Stream {
    socket.jobs.open(&machine.name, &machine.token)
}

async fn report(State(socket): State<Socket>, Extension(machine): Extension<Machine>, Named(job): Named<String>, sent: Sent) -> Answer<Json<Value>> {
    let said: Report = read(sent, REPORT, WRONG_REPORT).await?;
    let said = said.checked().ok_or_else(|| Refusal::invalid("invalid_body", WRONG_REPORT))?;
    socket.kit.change_all(move |everyone| socket.jobs.take(everyone, &machine.name, &job, said)).await?;
    Ok(done())
}

async fn inventory(State(socket): State<Socket>, Extension(machine): Extension<Machine>, sent: Sent) -> Answer<Json<Value>> {
    let sent = sent.bytes(INVENTORY).await?;
    let wrong = |why: String| Refusal::invalid("invalid_body", why);
    let inventory = Inventory::read(&sent).ok_or_else(|| wrong(WRONG_INVENTORY.to_owned()))?;
    if *inventory.machine != *machine.name {
        return Err(wrong(format!("this token is the machine \"{}\"'s", machine.name)));
    }
    let said = String::from_utf8_lossy(&sent).into_owned();
    socket.kit.change_all(move |everyone| socket.jobs.has(everyone, inventory, &said)).await?;
    Ok(done())
}

/// Has a machine's scripts ask what they would ask the hub's commands for on its own machine: some of these, and only about
/// workspaces that the hub had made on theirs.
async fn command(State(socket): State<Socket>, Extension(machine): Extension<Machine>, sent: Sent) -> Answer<Json<Printed>> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Asked {
        args: Vec<String>,
    }
    const WRONG: &str = r#"the body is { "args": ["<command>", "<handle>", ...] }"#;
    let Asked { args } = read(sent, COMMAND, WRONG).await?;
    if !(1..=12).contains(&args.len()) || args.iter().any(|arg| arg.len() > 200) {
        return Err(Refusal::invalid("invalid_body", WRONG));
    }
    let refused = |code, why| Ok(Json(Printed { code, out: Vec::new(), err: vec![why] }));
    let name = args[0].clone();
    let is_about_one = matches!(name.as_str(), "agents" | "busy" | "hold" | "wake" | "workspace-token" | "revoke-token" | "separate-users");
    let is_list = matches!(name.as_str(), "busy" | "workspaces");
    match args.get(1).cloned() {
        Some(handle) if is_about_one => {
            if !made_here(&socket.kit, &machine, vec![handle.clone()]).await?[0] {
                return refused(1, format!("the hub had no workspace of \"{handle}\" made on this machine"));
            }
            Ok(Json((socket.commands)(args).await))
        }
        None if is_list => {
            let mut printed = (socket.commands)(args).await;
            // Each line is about one, whose handle it begins with.
            let handle = |line: &String| line.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-'))).next().unwrap_or_default().to_owned();
            let mut is_here = made_here(&socket.kit, &machine, printed.out.iter().map(handle).collect()).await?.into_iter();
            printed.out.retain(|_| is_here.next().unwrap_or(false));
            Ok(Json(printed))
        }
        _ => refused(2, format!("\"{name}\" cannot be asked from another machine; run it on the hub's own")),
    }
}

async fn made_here(kit: &Kit, machine: &Machine, handles: Vec<String>) -> Answer<Vec<bool>> {
    let machine = Arc::clone(&machine.name);
    kit.look_at_all(move |everyone| handles.iter().map(|handle| machines::made(everyone, &machine, handle)).collect()).await
}

fn done() -> Json<Value> {
    Json(json!({ "ok": true }))
}

async fn read<T: DeserializeOwned>(sent: Sent, most: usize, otherwise: &'static str) -> Answer<T> {
    serde_json::from_slice(&sent.bytes(most).await?).map_err(|_| Refusal::invalid("invalid_body", otherwise))
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Report {
    Step(StepSaid),
    Held(HeldSaid),
    Done(DoneSaid),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepSaid {
    step: String,
    #[serde(default, deserialize_with = "no_null")]
    token: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HeldSaid {
    held: bool,
    until: Option<Time>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DoneSaid {
    done: bool,
    ok: bool,
    code: Option<String>,
    #[serde(default)]
    message: String,
    image: Option<String>,
}

/// Where it stands, it says something.
fn no_null<'de, D: Deserializer<'de>>(from: D) -> Result<Option<String>, D::Error> {
    String::deserialize(from).map(Some)
}

impl Report {
    fn checked(self) -> Option<Said> {
        match self {
            Self::Step(StepSaid { step, token }) => match Step::of(&step)? {
                Step::Accepted => token.as_deref().is_none_or(is_token).then_some(Said::Accepts { token }),
                step => token.is_none().then_some(Said::Is { step }),
            },
            Self::Held(HeldSaid { held, until }) => held.then_some(Said::Holds { until }),
            Self::Done(DoneSaid { done, ok, code, message, image }) => {
                let is_code = code.as_deref().map_or(ok, |code| !ok && CODES.contains(&code));
                let is = done && is_code && message.chars().count() <= MESSAGE && image.as_deref().is_none_or(is_image);
                is.then(|| Said::Ended { failed: code, message: text::trim(&text::spaced(&message, text::is_hidden)).to_owned(), image })
            }
        }
    }
}

/// The first characters of a token's hash.
fn is_token(text: &str) -> bool {
    text.len() == 16 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// The name of an image, as Docker writes it.
fn is_image(text: &str) -> bool {
    let is_first = |byte: u8| byte.is_ascii_alphanumeric();
    text.len() <= 255 && text.bytes().next().is_some_and(is_first) && text.bytes().all(|byte| is_first(byte) || b"._/:@-".contains(&byte))
}

/// The socket at this place, for the group that its folder belongs to. One that an earlier run left is taken away, and
/// nothing else that is there.
pub(crate) async fn bind(place: &Path, mode: u32, log: &Log) -> Result<UnixListener, String> {
    let folder = place.parent().unwrap_or(Path::new("/"));
    let there = folder.display();
    let group = match fs::metadata(folder) {
        Ok(found) if found.is_dir() => found.gid(),
        Ok(_) => return Err(format!("{there} is not a folder")),
        Err(error) if error.kind() == ErrorKind::NotFound => return Err(format!("its folder {there} does not exist (on a server, the volume board-provision)")),
        Err(error) => return Err(format!("its folder {there} cannot be read ({error})")),
    };
    match fs::symlink_metadata(place) {
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
        Ok(found) if !found.file_type().is_socket() => return Err("a file of that name exists and is not a socket; it is left alone".to_owned()),
        Ok(_) if matches!(timeout(Duration::from_secs(1), UnixStream::connect(place)).await, Ok(Ok(_))) => return Err("another process listens on it (a second hub?)".to_owned()),
        Ok(_) => {
            fs::remove_file(place).map_err(|error| error.to_string())?;
            log.info("socket.left-behind", &[("removed", &place.display())]);
        }
    }
    let open = || -> io::Result<UnixListener> {
        let listener = UnixListener::bind(place)?;
        fs::set_permissions(place, fs::Permissions::from_mode(mode))?;
        Ok(listener)
    };
    let listener = open().map_err(|error| if error.kind() == ErrorKind::PermissionDenied { format!("the hub's user may not write in {there}") } else { error.to_string() })?;
    // The folder gives it its group anyway, if it is made as it should be.
    if let Err(error) = chown(place, None, Some(group)) {
        log.warn("socket.group", &[("group", &group), ("error", &error)]);
    }
    Ok(listener)
}
